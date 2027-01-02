import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { env } from "../env";
import { googleRole, signAdminToken, signTechToken } from "../lib/jwt";
import { verifyGoogleIdToken } from "../lib/googleAuth";
import { hashPassword, verifyPassword } from "../lib/adminPassword";
import { requireAdmin } from "../middleware/adminAuth";
import { EVENT_LOG_DAYS, setLog } from "../lib/eventLog";
import { describeActivity } from "../lib/activityText";
import { getOrCreatePeriod, listCurrentBalancesForActiveEmployees } from "../lib/period";
import { effectiveAllowance } from "../lib/lastDay";
import { roundMoney } from "../lib/money";
import { reconcileDiscountReport } from "../lib/reconcile";
import { dayBefore, dayDate, fetchAndReconcile, istDay, runView, runsForDay, saveUploadRun, ymd } from "../lib/reconRuns";

export const adminRouter = Router();

const loginSchema = z.object({ password: z.string().min(1).max(200) });
const googleSchema = z.object({ idToken: z.string().min(1) });
const passwordSchema = z.object({ password: z.string().min(10).max(200) });

// Login throttle: there is exactly one admin account, so the count is for the
// account, not per address - 5 wrong passwords from anyone and password
// sign-in is locked for 8 hours. Google sign-in (her email only) is the way
// back in and lifts the lock. In memory: a server restart clears it.
const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MS = 8 * 60 * 60 * 1000;
const lock = { count: 0, lockedUntil: 0 };

// What the login page needs to draw the Google button.
adminRouter.get("/config", (_req, res) => {
  res.json({ googleClientId: env.googleClientId, testTools: env.testTools });
});

adminRouter.post("/login", async (req, res) => {
  setLog(res, { actor: "admin" }); // a wrong password is worth a line in the log too
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid_body" });
  }
  const now = Date.now();
  if (lock.lockedUntil > now) {
    return res.status(429).json({
      error: "too_many_attempts",
      retryAfterSeconds: Math.ceil((lock.lockedUntil - now) / 1000),
    });
  }
  const cred = env.adminEmail
    ? await prisma.adminCredential.findUnique({ where: { email: env.adminEmail } })
    : null;
  if (!cred) return res.status(409).json({ error: "password_not_set" });
  if (!verifyPassword(parsed.data.password, cred.passwordHash)) {
    // A lock that has run out starts a fresh count.
    const count = (lock.lockedUntil === 0 ? lock.count : 0) + 1;
    lock.count = count >= MAX_FAILED_LOGINS ? 0 : count;
    lock.lockedUntil = count >= MAX_FAILED_LOGINS ? now + LOCKOUT_MS : 0;
    return res.status(401).json({ error: "invalid_password", attemptsLeft: Math.max(0, MAX_FAILED_LOGINS - count) });
  }
  lock.count = 0;
  lock.lockedUntil = 0;
  res.json({ token: signAdminToken(), expiresInHours: env.adminSessionTtlHours });
});

// First sign-in, or a forgotten password: Google proves the person owns the
// admin email. Anyone else's Google account is refused.
adminRouter.post("/google", async (req, res) => {
  setLog(res, { actor: "admin" });
  const parsed = googleSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  let email: string;
  try {
    ({ email } = await verifyGoogleIdToken(parsed.data.idToken));
  } catch {
    return res.status(401).json({ error: "invalid_google_token" });
  }
  // The tech person gets the Tickets page only (no password: Google every time). An admin wins if both are the same.
  const role = googleRole(email);
  if (role === "tech") {
    setLog(res, { detail: { role: "tech" } });
    return res.json({ token: signTechToken(), expiresInHours: env.adminSessionTtlHours, role: "tech" });
  }
  if (role !== "admin") {
    return res.status(403).json({ error: "not_an_admin" });
  }
  // MORE_ADMIN_EMAILS: the whole dashboard, Google every time (the password is ADMIN_EMAIL's alone).
  if (email !== env.adminEmail) {
    return res.json({ token: signAdminToken(email), expiresInHours: env.adminSessionTtlHours, role: "admin", googleOnly: true });
  }
  lock.count = 0;
  lock.lockedUntil = 0;
  const cred = await prisma.adminCredential.findUnique({ where: { email } });
  res.json({ token: signAdminToken(), expiresInHours: env.adminSessionTtlHours, passwordSet: !!cred, role: "admin" });
});

adminRouter.use(requireAdmin);

// Sets (or changes) her own password.
adminRouter.post("/password", async (req, res) => {
  if (res.locals.adminEmail !== env.adminEmail) return res.status(403).json({ error: "not_password_owner" });
  const parsed = passwordSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "password_too_short", minLength: 10 });
  const passwordHash = hashPassword(parsed.data.password);
  await prisma.adminCredential.upsert({
    where: { email: env.adminEmail },
    create: { email: env.adminEmail, passwordHash },
    update: { passwordHash },
  });
  res.json({ ok: true });
});

// One row per active employee with their current balance - the main table.
adminRouter.get("/employees", async (_req, res) => {
  const balances = await listCurrentBalancesForActiveEmployees(prisma);
  res.json({ employees: balances });
});

// TESTING PHASE ONLY (ENABLE_TEST_TOOLS=true): set each listed wallet's
// remaining balance for this month to exactly new_balance, by moving the
// month's allowance to used + new_balance. All-or-nothing: an unknown wallet or
// a bad number rejects the whole file. For someone with an LWD the prorated cap
// still applies on top. Remove with the env var (and this block) for production.
const updateBalanceSchema = z.object({
  rows: z
    .array(z.object({ wallet: z.string().trim().min(1), new_balance: z.coerce.number().min(0).max(10_000_000) }))
    .min(1)
    .max(2000),
});

adminRouter.post("/test/update-balance", async (req, res) => {
  if (!env.testTools) return res.status(404).json({ error: "not_found" });
  const parsed = updateBalanceSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: "invalid_rows",
      issues: parsed.error.issues.map((i) => ({ row: Number(i.path[1]) + 2, field: String(i.path[2] ?? ""), message: i.message })),
    });
  }
  const employees = await prisma.employee.findMany({ where: { employeeCode: { in: parsed.data.rows.map((r) => r.wallet) } } });
  const byCode = new Map(employees.map((e) => [e.employeeCode, e]));
  const unknown = parsed.data.rows.filter((r) => !byCode.has(r.wallet)).map((r) => r.wallet);
  if (unknown.length) return res.status(400).json({ error: "unknown_wallets", wallets: unknown });

  const results = [];
  for (const r of parsed.data.rows) {
    const e = byCode.get(r.wallet)!;
    const period = await getOrCreatePeriod(prisma, e.id);
    const newBalance = roundMoney(r.new_balance);
    await prisma.benefitPeriod.update({ where: { id: period.id }, data: { allowance: roundMoney(Number(period.used) + newBalance) } });
    results.push({ wallet: e.employeeCode, name: e.name, used: Number(period.used), newBalance });
  }
  setLog(res, { detail: { updated: results.length } });
  console.log(`[admin] test tool: updated balance of ${results.length} wallet(s)`);
  res.json({ updated: results.length, results });
});

// Takes back whatever is left of this month's balance (the period's allowance
// is lowered to exactly what they've used, so remaining becomes 0) and signs the
// employee out of the app on every device. Any employee - the admin decides.
// They can sign in again, but see ₹0 until next month's allowance starts.
// "Undo revoke" (below) gives the balance and the vouchers it cancelled back.
adminRouter.post("/employees/:employeeCode/revoke-balance", async (req, res) => {
  const employee = await prisma.employee.findUnique({ where: { employeeCode: req.params.employeeCode } });
  if (!employee) return res.status(404).json({ error: "employee_not_found" });

  const period = await getOrCreatePeriod(prisma, employee.id);
  const revoked = roundMoney(Math.max(0, effectiveAllowance(Number(period.allowance), employee.lastWorkingDay, period.year, period.month) - Number(period.used)));
  const now = new Date(); // the period and the vouchers it cancels share this time: that is how "Undo revoke" finds them
  const [, vouchers, , sessions] = await prisma.$transaction([
    prisma.benefitPeriod.update({
      where: { id: period.id },
      data: {
        allowance: period.used,
        held: 0, // their active vouchers die with the revoke (next statement), so nothing stays set aside
        revokedAt: now,
        // Revoking again while already at 0 must not overwrite the real allowance with "used".
        allowanceBeforeRevoke:
          Number(period.allowance) > Number(period.used) || period.allowanceBeforeRevoke == null ? period.allowance : period.allowanceBeforeRevoke,
      },
    }),
    // A guest holding a code must not be able to spend on someone who was just cut off.
    prisma.voucher.updateMany({ where: { periodId: period.id, status: { in: ["active", "pending"] } }, data: { status: "revoked", revokedAt: now } }),
    // ...including one already on a bill at a till, whose unaccepted line is dropped so Accept/Reject can't revive it.
    prisma.benefitTransaction.updateMany({
      where: { periodId: period.id, voucherId: { not: null }, status: "confirmed", acceptedAt: null },
      data: { status: "void", voidedAt: new Date() },
    }),
    prisma.session.updateMany({ where: { employeeId: employee.id, revokedAt: null }, data: { revokedAt: new Date() } }),
    // Revoking again (a re-import had given balance back): what the earlier revoke cancelled moves to this time too.
    ...(period.revokedAt
      ? [prisma.voucher.updateMany({ where: { periodId: period.id, status: "revoked", revokedAt: cancelledBy(period.revokedAt) }, data: { revokedAt: now } })]
      : []),
  ]);
  console.log(`[admin] revoked balance of ${revoked} for ${employee.employeeCode} (${period.year}-${period.month}), signed out ${sessions.count} session(s), cancelled ${vouchers.count} voucher(s)`);
  setLog(res, { detail: { name: employee.name, revoked, signedOut: sessions.count, vouchersCancelled: vouchers.count } });
  res.json({ employeeCode: employee.employeeCode, revoked, remaining: 0, signedOut: sessions.count });
});

// The vouchers a balance revoke cancelled: their revokedAt is the revoke's own time (revokes before
// 2026-12-03 stamped the two a few ms apart, hence the second either side). The employee's own
// cancellations happen while they are signed in, never in that second.
const cancelledBy = (revokedAt: Date) => ({ gte: new Date(revokedAt.getTime() - 1000), lte: new Date(revokedAt.getTime() + 1000) });

// Gives back a revoked balance: this month's allowance returns to what it was
// just before the revoke, the vouchers the revoke cancelled work again (their
// amounts set aside again), and Google sign-in works again (auth.ts).
adminRouter.post("/employees/:employeeCode/undo-revoke", async (req, res) => {
  const employee = await prisma.employee.findUnique({ where: { employeeCode: req.params.employeeCode }, include: { role: true } });
  if (!employee) return res.status(404).json({ error: "employee_not_found" });
  const period = await getOrCreatePeriod(prisma, employee.id);
  if (!period.revokedAt) return res.status(409).json({ error: "not_revoked" });
  // Revokes made before allowanceBeforeRevoke existed fall back to the role's monthly allowance.
  const allowance = roundMoney(Math.max(Number(period.used), Number(period.allowanceBeforeRevoke ?? employee.role.monthlyAllowance)));
  const revokedAt = period.revokedAt;
  const restored = await prisma.$transaction(async (tx) => {
    // Conditional on the revoke still being there, so two clicks can't give the vouchers back twice.
    const undone = await tx.benefitPeriod.updateMany({ where: { id: period.id, revokedAt }, data: { allowance, revokedAt: null, allowanceBeforeRevoke: null } });
    if (undone.count === 0) return null;
    const vouchers = await tx.voucher.findMany({ where: { periodId: period.id, status: "revoked", revokedAt: cancelledBy(revokedAt) } });
    if (vouchers.length === 0) return vouchers;
    // Back as active (one that was on a bill lost that line at the revoke), its amount set aside again.
    await tx.voucher.updateMany({ where: { id: { in: vouchers.map((v) => v.id) } }, data: { status: "active", revokedAt: null } });
    await tx.benefitPeriod.update({ where: { id: period.id }, data: { held: { increment: roundMoney(vouchers.reduce((n, v) => n + Number(v.amount), 0)) } } });
    return vouchers;
  });
  if (!restored) return res.status(409).json({ error: "not_revoked" });
  const remaining = roundMoney(Math.max(0, effectiveAllowance(allowance, employee.lastWorkingDay, period.year, period.month) - Number(period.used)));
  setLog(res, { detail: { name: employee.name, allowance, remaining, vouchersRestored: restored.length } });
  res.json({ employeeCode: employee.employeeCode, allowance, remaining, vouchersRestored: restored.length });
});

// The activity log (lib/eventLog.ts): what was done in the admin portal, newest first, as plain sentences
// (lib/activityText.ts), never older than EVENT_LOG_DAYS. `search` matches words in those sentences.
// Only admin actions are ever written, so a few dozen rows a month: no paging needed.
const eventsQuerySchema = z.object({
  search: z.string().trim().min(1).max(100).optional(),
  days: z.coerce.number().int().min(1).max(EVENT_LOG_DAYS).default(EVENT_LOG_DAYS),
});

adminRouter.get("/events", async (req, res) => {
  const parsed = eventsQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "invalid_query" });
  const { search, days } = parsed.data;

  const rows = await prisma.eventLog.findMany({
    where: { actor: "admin", at: { gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000) } },
    orderBy: [{ at: "desc" }, { id: "desc" }],
    take: 1000,
  });
  const needle = search?.toLowerCase();
  const events = rows.flatMap((r) => {
    const d = describeActivity(r.event, r.detail, r.status, r.error);
    if (!d || (needle && !`${d.what} ${d.problem ?? ""}`.toLowerCase().includes(needle))) return [];
    return [{ id: r.id, at: r.at, what: d.what, ok: d.ok, problem: d.problem }];
  });
  res.json({ events: events.slice(0, 300) });
});

// The four lists HR works with: everyone, and who joined / left / was revoked THIS calendar month.
// One definition, used by the dashboard's roster-changes panels and by the export below, so they always agree.
// Joiners = created this month (the only way an Employee row is created is the import). Leavers = inactive
// and last touched this month (only the import's roster-diff ever sets active:false). If nothing in the table
// predates this month there is no real "last month's roster" to compare with (e.g. the table was cleared and
// fully reimported), so joiners and leavers are empty rather than "everyone is new".
const ROSTER_CATEGORIES = {
  all: "All employees",
  joiners: "New joiners",
  leavers: "Left this month",
  revoked: "Revoked this month",
} as const;
type RosterCategory = keyof typeof ROSTER_CATEGORIES;

async function rosterWhere(category: RosterCategory): Promise<Prisma.EmployeeWhereInput> {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  if (category === "all") return { active: true };
  if (category === "revoked") return { benefitPeriods: { some: { year: now.getFullYear(), month: now.getMonth() + 1, revokedAt: { not: null } } } };
  const hasPriorData = await prisma.employee.findFirst({ where: { createdAt: { lt: monthStart } }, select: { id: true } });
  if (!hasPriorData) return { id: { in: [] } };
  return category === "joiners" ? { createdAt: { gte: monthStart } } : { active: false, updatedAt: { gte: monthStart } };
}

// Persistent "this month's roster changes" - unlike the joiners/leavers echoed
// back from a single /employees/import call (which only reflect that one
// upload and only exist in the browser tab that ran it), this is derived
// straight from the Employee table so it survives a page reload and shows up
// even if nobody in the current session ran the import themselves. Joiners =
// created this calendar month (the only way an Employee row is created is
// via import, so this is exactly "new wallet_no first seen this month").
// Leavers = currently inactive whose record was last touched this calendar
// month (the only thing that ever sets active:false is the import's
// roster-diff, so this is exactly "present last import, absent from the most
// recent one, this month").
adminRouter.get("/employees/roster-changes", async (_req, res) => {
  const now = new Date();

  // Balances revoked this month (same calendar month getOrCreatePeriod uses).
  const revokedPeriods = await prisma.benefitPeriod.findMany({
    where: { year: now.getFullYear(), month: now.getMonth() + 1, revokedAt: { not: null } },
    include: { employee: { select: { employeeCode: true, name: true } } },
    orderBy: { revokedAt: "desc" },
  });
  const revoked = revokedPeriods.map((p) => ({ employeeCode: p.employee.employeeCode, name: p.employee.name, revokedAt: p.revokedAt }));

  const [joiners, leavers] = await Promise.all([
    prisma.employee.findMany({ where: await rosterWhere("joiners"), orderBy: { createdAt: "desc" } }),
    prisma.employee.findMany({ where: await rosterWhere("leavers"), orderBy: { updatedAt: "desc" } }),
  ]);

  res.json({
    joiners: joiners.map((e) => ({ employeeCode: e.employeeCode, name: e.name })),
    leavers: leavers.map((e) => ({ employeeCode: e.employeeCode, name: e.name })),
    revoked,
  });
});

// Tries a few common spreadsheet date formats before giving up (null): the import
// schema then refuses the row as "not a date" rather than saving it blank.
function parseFlexibleDate(raw: string | undefined): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // DD-MMM-YYYY, DD/MM/YYYY, DD-MM-YYYY or DD.MM.YYYY, always day first (India). A two-digit year follows
  // Excel's rule (00-29 = 2000s, 30-99 = 1900s). Left to JavaScript's own parser below, dots and two-digit
  // years came out month first: 01.12.2026 and 01-12-26 were saved as 12 Jan 2026.
  const dmy = trimmed.match(/^(\d{1,2})[-/.]([A-Za-z]{3,9}|\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/);
  if (dmy) {
    const [, d, m, yy] = dmy;
    const y = yy.length === 4 ? Number(yy) : Number(yy) + (Number(yy) < 30 ? 2000 : 1900);
    const monthNum = /^\d+$/.test(m) ? Number(m) - 1 : new Date(`${m} 1, 2000`).getMonth();
    const date = new Date(y, monthNum, Number(d));
    // 31/13/2026 or 30-Feb-2026 is a typo, not a date: never roll it over into another month.
    return date.getDate() === Number(d) && date.getMonth() === monthNum ? date : null;
  }

  const fallback = new Date(trimmed);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

// Last working day: a calendar day, stored as that date at 00:00 UTC (@db.Date).
// parseFlexibleDate builds local-time dates, so read its year/month/day back out.
function parseDay(raw: string): Date | null {
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    const d = new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
    return d.toISOString().startsWith(raw) ? d : null;
  }
  const d = parseFlexibleDate(raw);
  return d ? new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())) : null;
}

function parseFlexibleBoolean(raw: string | undefined): boolean {
  if (!raw) return false;
  return ["1", "true", "yes", "y"].includes(raw.trim().toLowerCase());
}

// Export of one of four lists (?category=, default all): everyone, new joiners, who left this month, or
// whose balance was revoked this month (ROSTER_CATEGORIES). Every list has the exact column shape
// /employees/import expects - the starting template an admin edits (e.g. just the `amount` column for
// whoever's allowance changed) and re-uploads next month - mirroring the wallet system's own "Register
// Master-Wallet" upload format so HR never has to maintain two different file shapes. The revoked list adds
// one trailing "Revoked on" column (the import ignores columns it doesn't know).
const exportQuerySchema = z.object({ category: z.enum(["all", "joiners", "leavers", "revoked"]).default("all") });

adminRouter.get("/employees/export", async (req, res) => {
  const parsed = exportQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "invalid_query" });
  const { category } = parsed.data;
  const balances = await listCurrentBalancesForActiveEmployees(prisma, new Date(), await rosterWhere(category));
  setLog(res, { detail: { category: ROSTER_CATEGORIES[category], count: balances.length } });
  const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }); // 2026-12-02
  res.json({
    category,
    employees: balances.map((b) => ({
      wallet_no: b.employeeCode,
      ref_no: b.designation ?? b.roleName,
      amount: b.allowance,
      limit: b.walletLimit ?? "",
      customer_name: b.name,
      phone_number: b.phone ?? "",
      email_id: b.email,
      enable_otp: b.otpEnabled ? "1" : "0",
      valid_from: b.walletValidFrom ? b.walletValidFrom.toISOString().slice(0, 10) : "",
      valid_to: b.walletValidTo ? b.walletValidTo.toISOString().slice(0, 10) : "",
      Grade: b.grade ?? "",
      DOJ: b.dateOfJoining ? b.dateOfJoining.toISOString().slice(0, 10) : "",
      "Cost Center": b.homeOutlet ?? "",
      LWD: b.lastWorkingDay ? b.lastWorkingDay.toISOString().slice(0, 10) : "",
      ...(category === "revoked" ? { "Revoked on": b.revokedAt ? day(b.revokedAt) : "" } : {}),
    })),
  });
});

// Every column but phone_number, enable_otp and LWD is required, and every value has to read cleanly (a date
// that isn't a date is a problem, never a blank). See the route below: the import is all-or-nothing.
const isDate = (v: string) => parseFlexibleDate(v) !== null;
const importRowSchema = z.object({
  wallet_no: z.string().trim().min(1),
  customer_name: z.string().trim().min(1),
  email_id: z.string().trim().email(),
  ref_no: z.string().trim().min(1),
  amount: z.coerce.number().positive().multipleOf(0.01),
  // Optional: the number phone sign-in looks up (WhatsApp code; any usual format, see phone10 in lib/otp.ts).
  // Column absent = leave what is stored alone; present = the file wins, an empty cell clears it.
  phone_number: z.string().trim().optional(),
  "Cost Center": z.string().trim().min(1),
  // Not z.coerce.number() alone - an empty cell would coerce to Number("") = 0,
  // which passes .nonnegative() silently instead of being caught as missing.
  // Preprocess (not .pipe(z.string()...)) so this still accepts a real
  // number too - re-importing this endpoint's own /export output sends
  // limit as an actual number, not a string.
  limit: z.preprocess(
    (val) => (val === "" || val === null || val === undefined ? undefined : val),
    z.coerce.number().int().nonnegative()
  ),
  // Optional: empty = off (Digitory's wallet OTP flag, nothing to do with login);
  // column absent = leave what is stored alone.
  enable_otp: z.string().trim().optional(),
  valid_from: z.string().trim().min(1).refine(isDate),
  valid_to: z.string().trim().min(1).refine(isDate),
  Grade: z.string().trim().min(1),
  DOJ: z.string().trim().min(1).refine(isDate),
  // The one optional column: last working day, empty for everyone who isn't
  // leaving. Column absent from the file = leave what is stored alone; column
  // present = the file is the truth (an empty cell clears it).
  LWD: z
    .string()
    .trim()
    .refine((v) => v === "" || parseDay(v) !== null)
    .optional(),
});

// What is wrong with a filled-in cell, in the admin's words (an empty required cell is just "missing").
const DATE_PROBLEM = "not a date (write like 01-Dec-2026)";
const IMPORT_PROBLEM: Record<string, string> = {
  email_id: "not a valid email",
  amount: "must be a number above 0",
  limit: "must be a whole number",
  valid_from: DATE_PROBLEM,
  valid_to: DATE_PROBLEM,
  DOJ: DATE_PROBLEM,
  LWD: DATE_PROBLEM,
};
const blankCell = (v: unknown) => v === undefined || v === null || String(v).trim() === "";

const importSchema = z.object({
  rows: z.array(z.record(z.string(), z.unknown())).min(1).max(2000),
});

// Why one import row could not be saved, in words the admin can act on.
async function describeSaveError(err: unknown, email: string, walletNo: string): Promise<string> {
  const e = err as { code?: string; meta?: { target?: unknown } };
  if (e?.code === "P2002" && JSON.stringify(e.meta?.target ?? "").toLowerCase().includes("email")) {
    const owner = await prisma.employee.findUnique({ where: { email: email.toLowerCase() } });
    return owner && owner.employeeCode !== walletNo
      ? `email_id already belongs to wallet ${owner.employeeCode} (${owner.name})`
      : "email_id is already used by another wallet";
  }
  return "could not be saved: check this row's values"; // the database's own words go to the server log only
}

// One thing wrong with the file. `row` is the row's position in the upload (1 = first data row; the admin page
// turns it into the row number Excel shows); null = the file as a whole. `field` null = the whole row.
type ImportProblem = { row: number | null; wallet_no: string | null; field: string | null; message: string };

// Monthly bulk import, matching the wallet system's own "Register
// Master-Wallet" upload format exactly (see schema.prisma's wallet_* fields
// for the full mapping). Creates or updates employees by wallet_no
// (= employeeCode) and sets each one's CURRENT month's balance afresh: the
// allowance becomes the file's amount and the month's spending count restarts
// at 0, so what was spent before the upload no longer counts (the person's rule,
// 2026-12-03: "counting starts from the moment the balance is updated"). Money
// set aside in still-active vouchers stays set aside.
// Role and Outlet are found-or-created by name (ref_no / Cost Center) rather
// than rejected when unmatched - this file is the source of truth for those
// names, not our seed data.
//
// All-or-nothing (the person's rule, 2026-12-03: "any error means reject all"): the whole file is checked
// first (required cells, readable values, no wallet or email twice, no email that is already another wallet's
// login), then saved in ONE transaction, leavers included. Any problem, found before or during the save, and
// nothing at all changes; the admin gets every problem back, row by row.
adminRouter.post("/employees/import", async (req, res) => {
  const parsed = importSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });
  }

  const problems: ImportProblem[] = [];
  const validated: { row: number; data: z.infer<typeof importRowSchema> }[] = [];
  parsed.data.rows.forEach((raw, index) => {
    const result = importRowSchema.safeParse(raw);
    if (result.success) return void validated.push({ row: index + 1, data: result.data });
    const walletNo = blankCell(raw.wallet_no) ? null : String(raw.wallet_no).trim();
    const fields = new Set(result.error.issues.map((i) => String(i.path[0] ?? ""))); // one problem per cell
    for (const field of fields) {
      const zodMessage = result.error.issues.find((i) => String(i.path[0] ?? "") === field)!.message;
      problems.push({ row: index + 1, wallet_no: walletNo, field, message: blankCell(raw[field]) ? "missing" : IMPORT_PROBLEM[field] ?? zodMessage });
    }
  });

  // The same wallet or email twice in the file, or an email that already is another wallet's Google login.
  const walletRows = new Map<string, number>();
  const emailWallets = new Map<string, string>();
  for (const { row, data } of validated) {
    const email = data.email_id.toLowerCase();
    if (walletRows.has(data.wallet_no)) {
      problems.push({ row, wallet_no: data.wallet_no, field: "wallet_no", message: "in the file twice" });
    } else walletRows.set(data.wallet_no, row);
    const other = emailWallets.get(email);
    if (other !== undefined && other !== data.wallet_no) {
      problems.push({ row, wallet_no: data.wallet_no, field: "email_id", message: `also on wallet ${other} in this file` });
    } else emailWallets.set(email, data.wallet_no);
  }
  const owners = await prisma.employee.findMany({ where: { email: { in: [...emailWallets.keys()] } }, select: { email: true, employeeCode: true, name: true } });
  const ownerByEmail = new Map(owners.map((o) => [o.email, o]));
  for (const { row, data } of validated) {
    const owner = ownerByEmail.get(data.email_id.toLowerCase());
    if (owner && owner.employeeCode !== data.wallet_no) {
      problems.push({ row, wallet_no: data.wallet_no, field: "email_id", message: `already belongs to wallet ${owner.employeeCode} (${owner.name})` });
    }
  }

  const reject = (list: ImportProblem[]) => {
    setLog(res, { detail: { rejected: true, problems: list.length } });
    return res.status(400).json({ error: "import_rejected", message: "Nothing was imported.", problems: list.sort((a, b) => (a.row ?? 0) - (b.row ?? 0)) });
  };
  if (problems.length > 0) return reject(problems);

  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;

  // Every result row echoes back the full set of import columns so the
  // dashboard can show exactly what was saved, without a separate lookup.
  type ImportResultRow = {
    wallet_no: string;
    ref_no: string | null;
    amount: number | null;
    limit: number | null;
    customer_name: string | null;
    phone_number: string | null;
    email_id: string | null;
    enable_otp: boolean | null;
    valid_from: string | null;
    valid_to: string | null;
    Grade: string | null;
    DOJ: string | null;
    "Cost Center": string | null;
    LWD: string | null;
    status: "created" | "updated";
  };
  let saving = -1; // index into `validated` of the row being saved, to name it if the save fails
  let saved: { results: ImportResultRow[]; leavers: { employeeCode: string; name: string }[] };
  try {
    saved = await prisma.$transaction(
      async (tx) => {
        // HR re-uploads the ENTIRE roster every time (confirmed, not a delta) - so
        // "who was active before this import" doubles as "last month's roster",
        // and anyone missing from this upload has left. Snapshotted before any
        // writes below.
        const previouslyActive = await tx.employee.findMany({ where: { active: true } });

        // Fetched once and matched case-insensitively - the wallet upload's ref_no/
        // Cost Center casing can vary between rows/months for what's meant to be
        // the same role or outlet ("Crew" vs "CREW"), and an exact-match upsert
        // would silently create a duplicate for every casing variant.
        const [existingRoles, existingOutlets] = await Promise.all([tx.role.findMany(), tx.outlet.findMany()]);
        const roleByName = new Map(existingRoles.map((r) => [r.name.toLowerCase(), r]));
        const outletByName = new Map(existingOutlets.map((o) => [o.name.toLowerCase(), o]));

        const results: ImportResultRow[] = [];
        for (const [i, { data }] of validated.entries()) {
          saving = i;
          const costCenter = data["Cost Center"];

          let role = roleByName.get(data.ref_no.toLowerCase());
          if (!role) {
            role = await tx.role.create({ data: { name: data.ref_no, monthlyAllowance: data.amount } });
            roleByName.set(data.ref_no.toLowerCase(), role);
          }

          let outlet = outletByName.get(costCenter.toLowerCase());
          if (!outlet) {
            outlet = await tx.outlet.create({ data: { name: costCenter } });
            outletByName.set(costCenter.toLowerCase(), outlet);
          }

          const existing = await tx.employee.findUnique({ where: { employeeCode: data.wallet_no } });
          const employeeFields = {
            name: data.customer_name,
            email: data.email_id.toLowerCase(),
            ...(data.phone_number !== undefined ? { phone: data.phone_number || null } : {}),
            designation: data.ref_no,
            roleId: role.id,
            homeOutletId: outlet.id,
            walletLimit: data.limit ?? null,
            ...(data.enable_otp !== undefined ? { otpEnabled: parseFlexibleBoolean(data.enable_otp) } : {}),
            grade: data.Grade || null,
            dateOfJoining: parseFlexibleDate(data.DOJ),
            walletValidFrom: parseFlexibleDate(data.valid_from),
            walletValidTo: parseFlexibleDate(data.valid_to),
            ...(data.LWD !== undefined ? { lastWorkingDay: data.LWD ? parseDay(data.LWD) : null } : {}),
            // Being present in ANY upload means active, full stop - this is what
            // lets a previously-deactivated employee (a false-positive leaver, or
            // someone who genuinely rejoined) come back to life simply by
            // reappearing in the next roster upload, rather than staying stuck
            // inactive forever once marked as a leaver.
            active: true,
          };
          const employee = await tx.employee.upsert({
            where: { employeeCode: data.wallet_no },
            create: { employeeCode: data.wallet_no, ...employeeFields },
            update: employeeFields,
          });

          await tx.benefitPeriod.upsert({
            where: { employeeId_year_month: { employeeId: employee.id, year, month } },
            create: { employeeId: employee.id, year, month, allowance: data.amount, used: 0 },
            // shortcut: a payment made before the upload but rejected after it still takes its amount off `used`
            // (never below 0), so it can add to the fresh balance; store the upload time if that ever matters.
            update: { allowance: data.amount, used: 0 },
          });

          results.push({
            wallet_no: data.wallet_no,
            ref_no: data.ref_no,
            amount: data.amount,
            limit: data.limit ?? null,
            customer_name: data.customer_name,
            phone_number: data.phone_number || null,
            email_id: data.email_id.toLowerCase(),
            enable_otp: parseFlexibleBoolean(data.enable_otp),
            valid_from: data.valid_from || null,
            valid_to: data.valid_to || null,
            Grade: data.Grade || null,
            DOJ: data.DOJ || null,
            "Cost Center": costCenter || null,
            LWD: data.LWD || null,
            status: existing ? "updated" : "created",
          });
        }
        saving = -1;

        // Anyone active before this import but absent from it entirely has left -
        // deactivate them (this is what already gates login, see requireAuth) and
        // call it out explicitly rather than silently dropping them off the table.
        const leaverEmployees = previouslyActive.filter((e) => !walletRows.has(e.employeeCode));
        if (leaverEmployees.length > 0) {
          await tx.employee.updateMany({ where: { id: { in: leaverEmployees.map((e) => e.id) } }, data: { active: false } });
        }
        return { results, leavers: leaverEmployees.map((e) => ({ employeeCode: e.employeeCode, name: e.name })) };
      },
      // 2000 rows is a few thousand queries: far past Prisma's 5 s default.
      { maxWait: 10_000, timeout: 120_000 }
    );
  } catch (err) {
    // The transaction rolled back: nothing was saved, nobody was switched off.
    const failed = validated[saving];
    const message = failed ? await describeSaveError(err, failed.data.email_id, failed.data.wallet_no) : "could not be saved, try again";
    console.error(`[admin] import rejected while saving${failed ? ` row ${failed.row} (${failed.data.wallet_no})` : ""}:`, err);
    return reject([{ row: failed?.row ?? null, wallet_no: failed?.data.wallet_no ?? null, field: null, message }]);
  }

  const { results, leavers } = saved;
  const summary = {
    total: results.length,
    created: results.filter((r) => r.status === "created").length,
    updated: results.filter((r) => r.status === "updated").length,
    errors: 0, // all-or-nothing: a file with any error is rejected above
  };
  setLog(res, { detail: { ...summary, leavers: leavers.length } });
  res.json({ results, summary, leavers });
});

// The Digitory reconciliation codes, newest first - lets an admin cross-
// reference "who does this code in Digitory's export belong to?" without
// needing direct database access.
adminRouter.get("/reconciliation-codes", async (req, res) => {
  const listQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    cursor: z.string().uuid().optional(),
  });
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid_query" });
  }
  const { limit, cursor } = parsed.data;

  const rows = await prisma.reconciliationCode.findMany({
    orderBy: { createdAt: "desc" },
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  res.json({
    codes: page.map((c) => ({
      id: c.id,
      code: c.code,
      employeeName: c.employeeName,
      employeeCode: c.employeeCode,
      context: c.context,
      createdAt: c.createdAt,
    })),
    nextCursor: hasMore ? page[page.length - 1].id : null,
  });
});

/*
 * SUPERSEDED - kept for reference, not deleted (may come back).
 *
 * This matched an uploaded export against our own 6-digit ReconciliationCode
 * table. The real wallet ledger export has no code column at all - it
 * identifies employees by Wallet #, so reconciliation below now matches on
 * that instead. The in-app "read this code to the cashier" flow (see
 * routes/me.ts, ReconciliationCode model) is untouched by this - only the
 * admin-side matching mechanism changed.
 *
 * const reconcileSchema = z.object({
 *   rows: z
 *     .array(
 *       z.object({
 *         code: z.string().min(1),
 *         amount: z.number().optional(),
 *         date: z.string().optional(),
 *         outlet: z.string().optional(),
 *       })
 *     )
 *     .min(1)
 *     .max(5000),
 * });
 *
 * adminRouter.post("/reconcile", async (req, res) => {
 *   const parsed = reconcileSchema.safeParse(req.body);
 *   if (!parsed.success) {
 *     return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });
 *   }
 *   const normalize = (code) => code.trim().padStart(6, "0");
 *   const rows = parsed.data.rows.map((r) => ({ ...r, code: normalize(r.code) }));
 *   const found = await prisma.reconciliationCode.findMany({
 *     where: { code: { in: rows.map((r) => r.code) } },
 *   });
 *   const foundByCode = new Map(found.map((f) => [f.code, f]));
 *   const results = rows.map((row) => {
 *     const match = foundByCode.get(row.code);
 *     return {
 *       code: row.code,
 *       amount: row.amount ?? null,
 *       date: row.date ?? null,
 *       outlet: row.outlet ?? null,
 *       matched: Boolean(match),
 *       employeeName: match?.employeeName ?? null,
 *       employeeCode: match?.employeeCode ?? null,
 *       generatedAt: match?.createdAt ?? null,
 *     };
 *   });
 *   const matchedCount = results.filter((r) => r.matched).length;
 *   res.json({
 *     results,
 *     summary: { total: results.length, matched: matchedCount, unmatched: results.length - matchedCount },
 *   });
 * });
 */

/*
 * SUPERSEDED - kept for reference, not deleted (may come back).
 *
 * This matched an uploaded wallet-ledger export by employeeCode (= Wallet #),
 * which was itself a stand-in for code-based matching adopted only because
 * the real ledger sample we had at the time carried no OTP column. Digitory's
 * ledger export is now expected to carry an OTP column (the same code
 * generated in routes/me.ts's "read this code to the cashier" flow), so
 * matching goes back to that code - see the active handler below.
 *
 * const ledgerRowSchema = z.object({
 *   walletNo: z.string().trim().min(1),
 *   event: z.string().optional(),
 *   transactionId: z.string().optional(),
 *   paymentName: z.string().optional(),
 *   amount: z.number().optional(),
 *   balance: z.number().optional(),
 *   dateTime: z.string().optional(),
 *   user: z.string().optional(),
 *   status: z.string().optional(),
 * });
 *
 * const reconcileSchema = z.object({
 *   rows: z.array(ledgerRowSchema).min(1).max(5000),
 * });
 *
 * adminRouter.post("/reconcile", async (req, res) => {
 *   const parsed = reconcileSchema.safeParse(req.body);
 *   if (!parsed.success) {
 *     return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });
 *   }
 *   const rows = parsed.data.rows;
 *   const employees = await prisma.employee.findMany({
 *     where: { employeeCode: { in: rows.map((r) => r.walletNo) } },
 *   });
 *   const employeeByCode = new Map(employees.map((e) => [e.employeeCode, e]));
 *   const results = rows.map((row) => {
 *     const employee = employeeByCode.get(row.walletNo);
 *     return {
 *       walletNo: row.walletNo,
 *       matched: Boolean(employee),
 *       employeeName: employee?.name ?? null,
 *       employeeCode: employee?.employeeCode ?? null,
 *     };
 *   });
 *   const matchedCount = results.filter((r) => r.matched).length;
 *   res.json({ results, summary: { total: results.length, matched: matchedCount, unmatched: results.length - matchedCount } });
 * });
 */

// Reconcile against Digitory's "Discount Report" (lib/reconcile.ts): the admin page reads the CSV and sends
// one entry per order (Order Number, Date, Time, Employee Name, Discount Name, Discount Amount, Discount
// Reason, Discount Comment) plus the report's From / To dates. Matched by the Treat OTP in the Discount Comment.
const reportOrderSchema = z.object({
  orderNo: z.string().trim().min(1).max(40),
  date: z.string().trim().max(40).optional(),
  time: z.string().trim().max(20).optional(),
  cashier: z.string().trim().max(120).optional(),
  discountName: z.string().trim().max(200).optional(),
  discountAmount: z.number().nullable(),
  totalSales: z.number().nullable().optional(),
  discountReason: z.string().trim().max(200).optional(),
  comment: z.string().trim().max(500).optional(),
});

const reconcileSchema = z.object({
  from: z.string().trim().max(40).optional(),
  to: z.string().trim().max(40).optional(),
  outlet: z.string().trim().max(200).optional(),
  orders: z.array(reportOrderSchema).min(1).max(5000),
});

adminRouter.post("/reconcile", async (req, res) => {
  const parsed = reconcileSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });
  }
  const result = await reconcileDiscountReport(prisma, parsed.data);
  const run = await saveUploadRun(parsed.data, result, res.locals.adminEmail); // the Reconcile page's history
  setLog(res, {
    detail: {
      orders: parsed.data.orders.length,
      matched: result.summary.matched,
      needsLook: result.summary.needsLook,
      noOtp: result.summary.noOtp,
      missing: result.summary.missing,
      from: parsed.data.from,
      to: parsed.data.to,
    },
  });
  res.json({ ...result, runId: run.id });
});

// ---------------- Reconcile history: the 4 AM nightly fetch, "Fetch from Digitory now", uploads ----------------
// (lib/reconRuns.ts). The page picks a day (the day before by default) and shows that day's runs and results.

const dayParam = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .transform((s, ctx) => {
    const [y, m, d] = s.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "not a day" });
      return z.NEVER;
    }
    return { y, m, d };
  });
const notFuture = (day: { y: number; m: number; d: number }) => dayDate(day).getTime() <= dayDate(istDay(new Date())).getTime();

adminRouter.get("/recon-runs", async (req, res) => {
  const parsed = z.object({ day: dayParam.optional() }).safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "invalid_day" });
  const day = parsed.data.day ?? dayBefore(istDay(new Date()));
  res.json({ day: ymd(day), runs: (await runsForDay(day)).map((r) => runView(r, false)) });
});

adminRouter.get("/recon-runs/:id", async (req, res) => {
  const run = await prisma.reconRun.findUnique({ where: { id: req.params.id } });
  if (!run) return res.status(404).json({ error: "not_found" });
  res.json({ run: runView(run, true) });
});

adminRouter.post("/recon-runs/fetch", async (req, res) => {
  const parsed = z.object({ day: dayParam }).safeParse(req.body);
  if (!parsed.success || !notFuture(parsed.data.day)) return res.status(400).json({ error: "invalid_day" });
  const { run, errorCode } = await fetchAndReconcile({ day: parsed.data.day, source: "fetch", by: res.locals.adminEmail });
  const s = run.summary as { matched?: number; needsLook?: number; noOtp?: number; missing?: number } | null;
  setLog(res, { detail: { day: ymd(parsed.data.day), orders: run.orders, matched: s?.matched, needsLook: s?.needsLook, noOtp: s?.noOtp, missing: s?.missing } });
  if (run.status !== "ok") return res.status(502).json({ error: errorCode, message: run.error, run: runView(run, false) });
  res.json({ run: runView(run, true) });
});
