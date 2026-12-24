import { Router } from "express";
import crypto from "crypto";
import { z } from "zod";
import { prisma } from "../db";
import { env } from "../env";
import { requireAuth, type AuthedRequest } from "../middleware/auth";
import { getOrCreatePeriod } from "../lib/period";
import { recordBenefitSpend, InsufficientBalanceError, WalletNotValidError, EmployeeInactiveError } from "../lib/spend";
import { roundMoney } from "../lib/money";
import { effectiveAllowance, walletEnded } from "../lib/lastDay";
import { createVoucher, revokeVoucher, voucherView, VOUCHER_STEP, VOUCHER_NOTE_MAX, OPEN_BILL_MAX_AGE_MS } from "../lib/voucher";
import { DISCOUNT_STEP } from "../lib/discount";
import type { Prisma } from "@prisma/client";

type TransactionWithOutlet = Prisma.BenefitTransactionGetPayload<{
  include: { outlet: true; reconciliationCodes: true; group: true };
}>;

export const meRouter = Router();
meRouter.use(requireAuth);

function publicEmployeeView(employee: {
  id: string;
  employeeCode: string;
  name: string;
  photoUrl: string | null;
  designation: string | null;
  department: string | null;
}) {
  return {
    id: employee.id,
    employeeCode: employee.employeeCode,
    name: employee.name,
    photoUrl: employee.photoUrl,
    designation: employee.designation,
    department: employee.department,
  };
}

meRouter.get("/", async (req: AuthedRequest, res) => {
  const employee = await prisma.employee.findUniqueOrThrow({
    where: { id: req.auth!.employeeId },
    include: { homeOutlet: true, role: true },
  });
  res.json({
    ...publicEmployeeView(employee),
    role: employee.role.name,
    homeOutlet: employee.homeOutlet?.name ?? null,
  });
});

meRouter.get("/benefits/current", async (req: AuthedRequest, res) => {
  const period = await getOrCreatePeriod(prisma, req.auth!.employeeId);
  const { walletValidFrom, walletValidTo, lastWorkingDay } = await prisma.employee.findUniqueOrThrow({
    where: { id: req.auth!.employeeId },
    select: { walletValidFrom: true, walletValidTo: true, lastWorkingDay: true },
  });
  const used = Number(period.used);
  const held = Number(period.held);
  const allowance = effectiveAllowance(Number(period.allowance), lastWorkingDay, period.year, period.month, used);
  const ended = walletEnded(walletValidTo, lastWorkingDay);
  const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null); // YYYY-MM-DD, same as the admin export
  // The wallet ends at whichever comes first.
  const validTo = [day(walletValidTo), day(lastWorkingDay)].filter(Boolean).sort()[0] ?? null;
  res.json({
    year: period.year,
    month: period.month,
    allowance,
    used,
    held, // set aside in active vouchers
    remaining: ended ? 0 : Math.max(0, roundMoney(allowance - used - held)), // redeemable
    validFrom: day(walletValidFrom),
    validTo,
    ended, // the app shows "No balance detected / Please contact HR" instead of the wallet
  });
});

const listTransactionsQuerySchema = z.object({
  year: z.coerce.number().int().optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().uuid().optional(),
});

// One payment as the app shows it (History, Home, "Payment in progress").
const transactionView = (t: TransactionWithOutlet) => ({
  id: t.id,
  outlet: t.outlet?.name ?? t.outletName ?? "TOIT",
  amount: Number(t.amount),
  cashAmount: t.cashAmount != null ? Number(t.cashAmount) : null,
  billNo: t.billNo,
  occurredAt: t.occurredAt,
  notes: t.notes,
  voucher: !!t.voucherId, // paid with a voucher of this employee's, applied by the cashier
  status: t.status,
  reconciliationCode: t.voucherId ? null : t.group?.code ?? t.reconciliationCodes[0]?.code ?? null, // one OTP per bill; a voucher line has none (only the voucher's code)
});

// Everyone paying the same bill as this payment (same outlet + bill number, the cashier board's 24-hour
// window): who, how much, and the bill's total - what the cashier's card shows. Voucher lines are included
// (they are on the card too), flagged.
async function billOf(t: { billNo: string | null; outletName: string | null }, viewerId: string) {
  if (!t.billNo) return null;
  const lines = await prisma.benefitTransaction.findMany({
    where: { status: "confirmed", billNo: t.billNo, outletName: t.outletName, createdAt: { gt: new Date(Date.now() - OPEN_BILL_MAX_AGE_MS) } },
    include: { employee: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
  });
  return {
    total: roundMoney(lines.reduce((n, l) => n + Number(l.amount), 0)),
    payers: lines.map((l) => ({ name: l.employee.name, amount: Number(l.amount), you: l.employeeId === viewerId, voucher: !!l.voucherId })),
  };
}

meRouter.get("/benefits/transactions", async (req: AuthedRequest, res) => {
  const parsed = listTransactionsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid_query", details: parsed.error.flatten() });
  }
  const { year, month, limit, cursor } = parsed.data;

  // A voucher the cashier hasn't accepted isn't spent yet, so it isn't in the owner's history either.
  const where: any = { employeeId: req.auth!.employeeId, OR: [{ voucherId: null }, { acceptedAt: { not: null } }] };
  if (year && month) {
    where.period = { year, month };
  }

  const rows = await prisma.benefitTransaction.findMany({
    where,
    include: {
      outlet: true,
      group: true,
      // Most recent code only - a transaction can have more than one if the
      // person tapped "New code" again, but the history view only ever
      // wants to show the one that's actually still valid to read out.
      reconciliationCodes: { orderBy: { createdAt: "desc" }, take: 1 },
    },
    orderBy: { occurredAt: "desc" },
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  res.json({
    transactions: page.map(transactionView),
    nextCursor: hasMore ? page[page.length - 1].id : null,
  });
});

// The employee's own payments the cashier hasn't answered yet (neither accepted nor rejected):
// the app shows them as "Payment in progress" on Home. Same 24-hour cap as the cashier board, so
// a payment nobody ever answered (or one from before "Accept" existed) doesn't stay here forever.
meRouter.get("/benefits/transactions/in-progress", async (req: AuthedRequest, res) => {
  const rows = await prisma.benefitTransaction.findMany({
    where: {
      employeeId: req.auth!.employeeId,
      status: "confirmed",
      voucherId: null,
      acceptedAt: null,
      createdAt: { gt: new Date(Date.now() - OPEN_BILL_MAX_AGE_MS) },
    },
    include: { outlet: true, group: true, reconciliationCodes: { orderBy: { createdAt: "desc" }, take: 1 } },
    orderBy: { createdAt: "desc" },
  });
  res.set("Cache-Control", "no-store");
  res.json({ transactions: rows.map(transactionView) });
});

// Where is this payment at the till? The app checks while it shows "Payment in
// progress": accepted -> success tick; void (rejected) -> back to the filled-in form.
meRouter.get("/benefits/transactions/:id/status", async (req: AuthedRequest, res) => {
  const t = await prisma.benefitTransaction.findUnique({ where: { id: req.params.id } });
  if (!t || t.employeeId !== req.auth!.employeeId) return res.status(404).json({ error: "transaction_not_found" });
  res.set("Cache-Control", "no-store");
  // `bill`: who else is paying this bill and the bill's total, refreshed on every check.
  const bill = t.status === "confirmed" && !t.acceptedAt ? await billOf(t, req.auth!.employeeId) : null;
  res.json({ id: t.id, status: t.status, accepted: !!t.acceptedAt, bill });
});

// 1,000,000 rupees is already far beyond any plausible single purchase at a
// restaurant/retail outlet - this is purely a sanity ceiling, not a real
// spending limit (that's what the allowance balance check is for). It
// exists to reject an obviously-wrong input (a fat-fingered extra zero, or
// a deliberately huge cashAmount - which is never checked against the
// balance, so nothing else would catch it) with a clear validation error,
// well clear of the BenefitTransaction.amount/cashAmount Decimal(10,2)
// columns' actual overflow point (99,999,999.99).
const MAX_SANE_AMOUNT = 1_000_000;

const createTransactionSchema = z.object({
  amount: z.number().positive().multipleOf(0.01).max(MAX_SANE_AMOUNT),
  cashAmount: z.number().nonnegative().multipleOf(0.01).max(MAX_SANE_AMOUNT).optional(),
  outletId: z.string().uuid().optional(),
  outletName: z.string().trim().min(1).max(120),
  // Mandatory: the bill number is now what the cashier and the reconciliation go by.
  billNo: z.string().trim().regex(/^\d{8}$/, "bill number must be exactly 8 digits"),
  occurredAt: z.string().datetime().optional(),
  notes: z.string().max(280).optional(),
  idempotencyKey: z.string().min(8).max(128),
});

// Employee self-entry: "I already used my benefit at the outlet, recording it now."
// Identity comes only from req.auth.employeeId - there is no employeeId field
// accepted in the body, so this can never be used to spend someone else's balance.
meRouter.post("/benefits/transactions", async (req: AuthedRequest, res) => {
  const parsed = createTransactionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });
  }
  const body = parsed.data;

  try {
    const txn = await recordBenefitSpend({
      employeeId: req.auth!.employeeId,
      amount: body.amount,
      cashAmount: body.cashAmount,
      billNo: body.billNo,
      outletId: body.outletId ?? null,
      outletName: body.outletName ?? null,
      notes: body.notes ?? null,
      occurredAt: body.occurredAt ? new Date(body.occurredAt) : new Date(),
      idempotencyKey: body.idempotencyKey,
    });
    const period = await getOrCreatePeriod(prisma, req.auth!.employeeId, txn.occurredAt);
    const lwd = (await prisma.employee.findUniqueOrThrow({ where: { id: req.auth!.employeeId }, select: { lastWorkingDay: true } })).lastWorkingDay;
    const used = Number(period.used);
    const held = Number(period.held);
    const allowance = effectiveAllowance(Number(period.allowance), lwd, period.year, period.month, used);
    res.status(201).json({
      transaction: {
        id: txn.id,
        amount: Number(txn.amount),
        occurredAt: txn.occurredAt,
      },
      balance: {
        allowance,
        used,
        held,
        remaining: Math.max(0, roundMoney(allowance - used - held)),
      },
    });
  } catch (err) {
    if (err instanceof InsufficientBalanceError) {
      return res.status(409).json({ error: "insufficient_balance" });
    }
    if (err instanceof WalletNotValidError) {
      return res.status(403).json({ error: "wallet_not_valid" });
    }
    if (err instanceof EmployeeInactiveError) {
      // Same status/code requireAuth already uses for this exact situation,
      // so the mobile client's existing "a 401 means the session is dead,
      // sign out" handling covers this automatically too.
      return res.status(401).json({ error: "employee_inactive" });
    }
    throw err;
  }
});

// ---------- vouchers ----------
// Part of the redeemable balance, set aside under a 6-digit code someone else can use
// at the till (lib/voucher.ts). The employee creates, lists and revokes their own here.

// A fixed voucher: amount in VOUCHER_STEP multiples. A discount voucher (percent given): percent% off one
// bill, up to amount, which moves in DISCOUNT_STEP multiples.
const createVoucherSchema = z
  .object({
    amount: z.number().int().positive().max(MAX_SANE_AMOUNT),
    percent: z.number().int().min(1).max(100).optional(),
    note: z.string().trim().max(VOUCHER_NOTE_MAX).optional(), // who it's for, the owner's own reminder
  })
  .refine((b) => b.amount % (b.percent === undefined ? VOUCHER_STEP : DISCOUNT_STEP) === 0, "amount is not a whole step");

meRouter.get("/benefits/vouchers", async (req: AuthedRequest, res) => {
  const rows = await prisma.voucher.findMany({
    where: { employeeId: req.auth!.employeeId },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  // The lines the cashier has put pending vouchers on (same 24-hour window as the cashier board).
  const pendingIds = rows.filter((v) => v.status === "pending").map((v) => v.id);
  const lines = pendingIds.length
    ? await prisma.benefitTransaction.findMany({
        where: { voucherId: { in: pendingIds }, status: "confirmed", acceptedAt: null, createdAt: { gt: new Date(Date.now() - OPEN_BILL_MAX_AGE_MS) } },
        select: { voucherId: true, billNo: true, outletName: true },
      })
    : [];
  const lineOf = new Map(lines.map((l) => [l.voucherId, l]));
  res.set("Cache-Control", "no-store");
  res.json({ vouchers: rows.map((v) => voucherView(v, lineOf.get(v.id))) });
});

meRouter.post("/benefits/vouchers", async (req: AuthedRequest, res) => {
  const parsed = createVoucherSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });
  }
  try {
    const voucher = await createVoucher(req.auth!.employeeId, parsed.data.amount, parsed.data.note, parsed.data.percent);
    res.status(201).json({ voucher: voucherView(voucher) });
  } catch (err) {
    // Same answers (and codes) as a till payment, so the app's existing handling reads the same way.
    if (err instanceof InsufficientBalanceError) return res.status(409).json({ error: "insufficient_balance" });
    if (err instanceof WalletNotValidError) return res.status(403).json({ error: "wallet_not_valid" });
    if (err instanceof EmployeeInactiveError) return res.status(401).json({ error: "employee_inactive" });
    throw err;
  }
});

meRouter.post("/benefits/vouchers/:id/revoke", async (req: AuthedRequest, res) => {
  const outcome = await revokeVoucher(req.auth!.employeeId, req.params.id);
  if (outcome === "not_found") return res.status(404).json({ error: "voucher_not_found" });
  if (outcome === "expired") return res.status(409).json({ error: "voucher_expired" });
  if (outcome === "not_active") return res.status(409).json({ error: "voucher_not_active" });
  const voucher = await prisma.voucher.findUniqueOrThrow({ where: { id: req.params.id } });
  res.json({ voucher: voucherView(voucher) });
});

const reconciliationCodeSchema = z.object({
  context: z.string().max(120).optional(),
  transactionId: z.string().uuid().optional(),
});

function generateNumericCode(): string {
  // 6 digits, human-readable - this gets read aloud and typed into Digitory
  // by hand, so it needs to be short and unambiguous, not cryptographically
  // opaque. It is NOT a secret and NOT a security boundary - see the
  // ReconciliationCode model comment for why.
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
}

// Issues a short numeric code and stores it against the authenticated
// employee for later reconciliation against Digitory's own records.
//
// This endpoint does NOT verify, consume, or authorize anything - it only
// records "this code was generated for this employee at this time". Digitory
// performs the actual payment once the cashier types the code in there; nothing
// in this app calls Digitory and nothing in Digitory calls back here.
meRouter.post("/benefits/reconciliation-code", async (req: AuthedRequest, res) => {
  const parsed = reconciliationCodeSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });
  }

  const employee = await prisma.employee.findUniqueOrThrow({
    where: { id: req.auth!.employeeId },
  });

  // If this code is for a specific self-recorded spend, confirm that spend
  // actually belongs to the person asking - never let someone generate a
  // code that looks linked to another employee's transaction.
  let context = parsed.data.context;
  if (parsed.data.transactionId) {
    const txn = await prisma.benefitTransaction.findUnique({
      where: { id: parsed.data.transactionId },
    });
    if (!txn || txn.employeeId !== employee.id) {
      return res.status(404).json({ error: "transaction_not_found" });
    }
    if (txn.groupId) {
      // One OTP per bill: nothing new is issued, the app just gets the bill's code.
      const g = await prisma.billGroup.findUniqueOrThrow({ where: { id: txn.groupId } });
      return res.status(201).json({
        code: g.code,
        expiresAt: new Date(Date.now() + env.reconciliationCodeTtlSeconds * 1000),
        expiresInSeconds: env.reconciliationCodeTtlSeconds,
      });
    }
    context =
      context ??
      (txn.cashAmount
        ? `${txn.outletName ?? "TOIT"} · ₹${Number(txn.amount)} + ₹${Number(txn.cashAmount)} cash`
        : `${txn.outletName ?? "TOIT"} · ₹${Number(txn.amount)}`);
  }

  const expiresAt = new Date(Date.now() + env.reconciliationCodeTtlSeconds * 1000);

  // Scoped to the calendar month, not globally - see the periodKey comment
  // on the ReconciliationCode model. Digitory's ledger export (once it
  // carries this code) only ever needs to disambiguate codes issued within
  // the same month it's reconciling, so reuse across different months is
  // fine and expected.
  const now = new Date();
  const periodKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

  // Unique-constraint retry: astronomically unlikely with 1,000,000 possible
  // codes per month, but cheap to guard against rather than assume away.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const created = await prisma.reconciliationCode.create({
        data: {
          code: generateNumericCode(),
          periodKey,
          employeeId: employee.id,
          employeeName: employee.name,
          employeeCode: employee.employeeCode,
          transactionId: parsed.data.transactionId,
          context: context ?? "Benefit redemption",
          expiresAt,
        },
      });
      return res.status(201).json({
        code: created.code,
        expiresAt: created.expiresAt,
        expiresInSeconds: env.reconciliationCodeTtlSeconds,
      });
    } catch (err: any) {
      if (err?.code === "P2002") continue; // unique constraint hit - retry with a new code
      throw err;
    }
  }
  res.status(500).json({ error: "could_not_generate_code" });
});
