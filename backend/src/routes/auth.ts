import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db";
import { env } from "../env";
import { verifyGoogleIdToken } from "../lib/googleAuth";
import { signSessionToken } from "../lib/jwt";
import { generateOtpCode, hashOtpCode, phone10, verifyOtpCode } from "../lib/otp";
import { sendWhatsAppCode } from "../lib/whatsapp";
import { requireAuth, type AuthedRequest } from "../middleware/auth";

export const authRouter = Router();

/**
 * Whether this employee may sign in (Google or phone). Switched off, or this month's balance revoked and not given
 * back since (e.g. by a re-import): refused exactly like an unknown account. Next month's allowance lets them in.
 */
async function maySignIn(employee: { id: string; active: boolean } | null) {
  if (!employee?.active) return false;
  const now = new Date();
  const period = await prisma.benefitPeriod.findUnique({
    where: { employeeId_year_month: { employeeId: employee.id, year: now.getFullYear(), month: now.getMonth() + 1 } },
  });
  return !(period?.revokedAt && Number(period.allowance) <= Number(period.used));
}

async function startSession(employeeId: string, deviceId: string, deviceName?: string) {
  const session = await prisma.session.create({ data: { employeeId, deviceId, deviceName } });
  return { token: signSessionToken({ sessionId: session.id, employeeId, deviceId }), sessionExpiresInDays: env.sessionTtlDays };
}

const device = { deviceId: z.string().min(8), deviceName: z.string().optional() };
const googleVerifySchema = z.object({ idToken: z.string().min(20), ...device });

authRouter.post("/google/verify", async (req, res) => {
  const parsed = googleVerifySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });
  }
  const { idToken, deviceId, deviceName } = parsed.data;

  let email: string;
  try {
    ({ email } = await verifyGoogleIdToken(idToken));
  } catch {
    return res.status(401).json({ error: "invalid_google_token" });
  }

  const employee = await prisma.employee.findUnique({ where: { email } });
  if (!employee || !(await maySignIn(employee))) {
    // Internal employee-only system: it's fine to say plainly that the Google account isn't registered (an
    // HR/admin-provisioning flow, not public signup).
    return res.status(404).json({ error: "google_account_not_registered" });
  }
  res.json(await startSession(employee.id, deviceId, deviceName));
});

// ---------------- phone sign-in: a 6-digit code on WhatsApp ----------------

const CODE_MINUTES = 10;
const MAX_TRIES = 5;
const RESEND_SECONDS = 30;
const MAX_CODES = 3; // per number, in CODES_WINDOW_MINUTES (each WhatsApp message is paid)
const CODES_WINDOW_MINUTES = 15;
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

const phoneRequestSchema = z.object({ phone: z.string().max(20) });
const phoneVerifySchema = z.object({ phone: z.string().max(20), code: z.string().regex(/^\d{6}$/), ...device });

authRouter.post("/phone/request", async (req, res) => {
  const parsed = phoneRequestSchema.safeParse(req.body);
  const phone = parsed.success ? phone10(parsed.data.phone) : null;
  if (!phone) return res.status(400).json({ error: "invalid_phone" });

  // shortcut: matches in JS over the active roster (a few hundred rows); store a normalised phone column past thousands
  const owners = (await prisma.employee.findMany({ where: { active: true, phone: { not: null } }, select: { id: true, active: true, phone: true } }))
    .filter((e) => phone10(e.phone) === phone);
  if (owners.length > 1) return res.status(409).json({ error: "phone_shared" });
  if (!owners.length || !(await maySignIn(owners[0]))) return res.status(404).json({ error: "phone_not_registered" });

  const recent = await prisma.phoneLoginCode.findMany({
    where: { phone, createdAt: { gte: minutesAgo(CODES_WINDOW_MINUTES) } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  const tooSoon = recent.length > 0 && recent[0].createdAt > new Date(Date.now() - RESEND_SECONDS * 1000);
  if (tooSoon || recent.length >= MAX_CODES) return res.status(429).json({ error: "too_many_codes" });

  const code = generateOtpCode();
  const row = await prisma.phoneLoginCode.create({
    data: { employeeId: owners[0].id, phone, codeHash: hashOtpCode(code, phone), expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000) },
  });
  try {
    await sendWhatsAppCode(phone, code);
  } catch (err) {
    await prisma.phoneLoginCode.delete({ where: { id: row.id } }); // never sent, so it doesn't count against the limit
    console.error(`phone sign-in: WhatsApp code to ...${phone.slice(-4)} failed:`, (err as Error).message);
    return res.status(502).json({ error: "whatsapp_failed" });
  }
  res.json({ ok: true, resendAfterSeconds: RESEND_SECONDS, expiresInMinutes: CODE_MINUTES });
});

authRouter.post("/phone/verify", async (req, res) => {
  const parsed = phoneVerifySchema.safeParse(req.body);
  const phone = parsed.success ? phone10(parsed.data.phone) : null;
  if (!parsed.success || !phone) return res.status(400).json({ error: "invalid_body" });
  const { code, deviceId, deviceName } = parsed.data;

  // Only the newest code for the number counts: asking for a new one retires the old.
  const row = await prisma.phoneLoginCode.findFirst({
    where: { phone },
    orderBy: { createdAt: "desc" },
    include: { employee: { select: { id: true, active: true } } },
  });
  if (!row || row.usedAt || row.expiresAt < new Date() || row.attempts >= MAX_TRIES) {
    return res.status(400).json({ error: "code_expired" });
  }
  if (!verifyOtpCode(code, phone, row.codeHash)) {
    // Conditional, so parallel wrong guesses can't go past MAX_TRIES.
    await prisma.phoneLoginCode.updateMany({ where: { id: row.id, attempts: { lt: MAX_TRIES } }, data: { attempts: { increment: 1 } } });
    return res.status(400).json({ error: "wrong_code" });
  }
  // Single use: only the request that sets usedAt gets a session.
  const { count } = await prisma.phoneLoginCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  if (count === 0) return res.status(400).json({ error: "code_expired" });
  if (!(await maySignIn(row.employee))) return res.status(404).json({ error: "phone_not_registered" });
  res.json(await startSession(row.employee.id, deviceId, deviceName));
});

authRouter.post("/logout", requireAuth, async (req: AuthedRequest, res) => {
  await prisma.session.update({
    where: { id: req.auth!.sessionId },
    data: { revokedAt: new Date() },
  });
  res.json({ ok: true });
});
