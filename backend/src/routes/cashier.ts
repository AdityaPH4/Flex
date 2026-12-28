import { Router } from "express";
import crypto from "crypto";
import { z } from "zod";
import { prisma } from "../db";
import { env } from "../env";
import { signCashierToken } from "../lib/jwt";
import { OUTLET_NAMES } from "../lib/outlets";
import { roundMoney } from "../lib/money";
import { startOfDayIST } from "../lib/istDay";
import { requireCashier } from "../middleware/cashierAuth";
import { redeemVoucher, previewDiscount, OPEN_BILL_MAX_AGE_MS } from "../lib/voucher";
import type { Prisma } from "@prisma/client";

// The till-side screen (backend/public/cashier). It shows each bill the moment
// an employee pays (part of) it from their phone, with every payer's OTP, so the
// cashier can check the amounts against the bill and type the codes into
// Digitory. Read-only: nothing here verifies, consumes or changes a payment.
export const cashierRouter = Router();

// Cap on one day's list. A day at one outlet is a few hundred rows at most;
// this only stops a runaway query, and the response says when it kicked in.
const MAX_TRANSACTIONS = 1000;

function constantTimeEquals(a: string, b: string): boolean {
  // Hash both sides first so a length difference can't leak through an early return.
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

// Login throttle: a shared password is guessable if nothing slows guessing
// down. In-memory and per client IP (server.ts trusts Caddy's
// X-Forwarded-For, so req.ip is the real address) - a restart simply resets
// it, which is fine for what it's guarding.
const MAX_FAILED_LOGINS = 10;
const FAILED_LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOCKOUT_MS = 5 * 60 * 1000;
const failedLogins = new Map<string, { count: number; firstAt: number; lockedUntil: number }>();

function pruneFailedLogins(now: number) {
  if (failedLogins.size < 500) return;
  for (const [key, entry] of failedLogins) {
    if (entry.lockedUntil <= now && now - entry.firstAt > FAILED_LOGIN_WINDOW_MS) {
      failedLogins.delete(key);
    }
  }
}

const loginSchema = z.object({ password: z.string().min(1).max(200) });

cashierRouter.post("/login", (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid_body" });
  }
  if (!env.cashierPassword) {
    return res.status(503).json({ error: "cashier_screen_not_configured" });
  }

  const now = Date.now();
  const key = req.ip ?? "unknown";
  pruneFailedLogins(now);
  const entry = failedLogins.get(key);
  if (entry && entry.lockedUntil > now) {
    return res.status(429).json({
      error: "too_many_attempts",
      retryAfterSeconds: Math.ceil((entry.lockedUntil - now) / 1000),
    });
  }

  if (!constantTimeEquals(parsed.data.password, env.cashierPassword)) {
    const current =
      entry && now - entry.firstAt <= FAILED_LOGIN_WINDOW_MS
        ? entry
        : { count: 0, firstAt: now, lockedUntil: 0 };
    current.count += 1;
    failedLogins.set(
      key,
      current.count >= MAX_FAILED_LOGINS
        ? { count: 0, firstAt: now, lockedUntil: now + LOCKOUT_MS }
        : current
    );
    return res.status(401).json({ error: "invalid_password" });
  }

  failedLogins.delete(key);
  res.json({ token: signCashierToken(), expiresInDays: env.cashierSessionTtlDays });
});

cashierRouter.get("/outlets", requireCashier, (_req, res) => {
  res.json({ outlets: OUTLET_NAMES });
});

type PayerRow = Prisma.BenefitTransactionGetPayload<{
  include: { employee: { select: { name: true; employeeCode: true } }; reconciliationCodes: true; group: true; voucher: { select: { percent: true } } };
}>;

// One line on a bill's card: an employee's payment, or a voucher applied to the bill
// (`voucher: true`, the name and ID are the voucher owner's).
// `amount` is what the employee redeems from their allowance - their own choice. The rest of
// the bill (cash, card, ...) is the cashier's business outside this system, so no cash figure
// is sent or shown (an old payment's `cashAmount` column is simply ignored).
const payerOf = (t: PayerRow) => ({
  id: t.id,
  employeeName: t.employee.name,
  employeeCode: t.employee.employeeCode,
  voucher: !!t.voucherId,
  percent: t.voucher?.percent ?? null, // a discount voucher line: percent% of billAmount (amount = the discount)
  billAmount: t.billAmount === null ? null : Number(t.billAmount),
  code: t.group?.code ?? t.reconciliationCodes[0]?.code ?? null, // the bill's one OTP (a voucher line is on the bill too)
  amount: Number(t.amount),
  accepted: !!t.acceptedAt,
  createdAt: t.createdAt.toISOString(),
});

const paymentsQuerySchema = z.object({
  outlet: z.string().trim().min(1).max(120).optional(),
  since: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// A bill can be paid by several employees (a table splitting one bill, each
// from their own allowance). The cashier sees ONE card per bill number with
// every payer on it, so the live feed is a list of bills, not of payments.
// A bill stays on the live board until it is accepted (or every payer is rejected):
// there is no time limit, only the safety cap OPEN_BILL_MAX_AGE_MS so bills nobody
// answered for a day (and every unaccepted row from before "Accept" existed) don't
// pile up on the screen; those are still under "All Transactions".
//
// A freshly opened screen (no `since`) gets every bill that still has an unaccepted
// payer. After that the screen polls about once a second, passing `since` = the
// previous response's serverTime minus a minute of overlap, and gets only the bills
// that changed (a new payer, a rejection, an acceptance); it replaces a bill's card
// whenever it comes back (a new payer makes the whole bill come back) - the overlap
// is what stops a row from being missed if it commits a moment after a later one
// (or after a poll).
cashierRouter.get("/payments", requireCashier, async (req, res) => {
  const parsed = paymentsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid_query" });
  }
  const { outlet, since, limit } = parsed.data;

  // Taken before the query so the next poll's overlap covers anything that
  // commits while this one is running.
  const serverTime = new Date();
  const oldest = new Date(serverTime.getTime() - OPEN_BILL_MAX_AGE_MS);
  // A poll after a long gap (screen asleep, connection down) still never reaches past the cap.
  const from = since && new Date(since) > oldest ? new Date(since) : oldest;
  const outletFilter = outlet ? { outletName: outlet } : {};

  // A bill is "touched" by a new payment, a rejection or an acceptance (so every
  // cashier screen sees it change, not just the one that tapped it).
  const touched = await prisma.benefitTransaction.findMany({
    where: {
      billNo: { not: null },
      ...outletFilter,
      OR: since
        ? [
            { status: "confirmed", createdAt: { gt: from } },
            { status: "void", voidedAt: { gt: from } },
            { status: "confirmed", acceptedAt: { gt: from } },
          ]
        : [{ status: "confirmed", acceptedAt: null, createdAt: { gt: from } }],
    },
    select: { outletName: true, billNo: true },
    distinct: ["outletName", "billNo"],
    orderBy: { createdAt: "desc" },
    take: limit,
  });

  const rows = touched.length
    ? await prisma.benefitTransaction.findMany({
        where: {
          status: "confirmed",
          createdAt: { gt: oldest },
          OR: touched.map((b) => ({ outletName: b.outletName, billNo: b.billNo })),
        },
        include: {
          employee: { select: { name: true, employeeCode: true } },
          // The OTP the employee's app generated for this payment (the cashier
          // types it into Digitory); null for the second or so before it exists.
          reconciliationCodes: { orderBy: { createdAt: "desc" }, take: 1 },
          group: true,
          voucher: { select: { percent: true } },
        },
        orderBy: { createdAt: "asc" },
      })
    : [];

  const bills = new Map<string, typeof rows>();
  for (const t of rows) {
    const key = `${t.outletName ?? ""}|${t.billNo}`;
    bills.set(key, [...(bills.get(key) ?? []), t]);
  }

  const payments = [...bills.entries()]
    .map(([id, list]) => {
      const payers = list.map(payerOf);
      // The card's one OTP: the bill's shared code (voucher lines are on the bill too and share it).
      const groups = new Map(list.flatMap((t) => (t.group ? [[t.group.id, t.group] as const] : [])));
      const group = groups.size === 1 ? [...groups.values()][0] : null;
      return {
        id,
        billNo: list[0].billNo,
        outlet: list[0].outletName,
        code: group?.code ?? null,
        amount: roundMoney(payers.reduce((n, p) => n + p.amount, 0)),
        createdAt: payers[0].createdAt, // first payer
        lastAt: payers[payers.length - 1].createdAt, // latest payer
        payments: payers,
      };
    })
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));

  // Touched bills with no confirmed payment left (every payer rejected): the
  // screen must drop them, they are not in `payments` any more.
  const gone = touched
    .map((b) => `${b.outletName ?? ""}|${b.billNo}`)
    .filter((id) => !bills.has(id));

  res.set("Cache-Control", "no-store");
  res.json({
    serverTime: serverTime.toISOString(),
    payments,
    gone,
  });
});

// The cashier turns one payment down (wrong amount, not the employee's bill,
// ...): the payment is voided and its allowance amount goes back to that
// month's balance, in one transaction. The employee's app notices on its next
// status check, shows a message and goes back to the form with that bill filled
// in; they pay again. Safe to repeat: a second reject of the same payment
// changes nothing. Refused once the bill was accepted.
cashierRouter.post("/payments/:id/reject", requireCashier, async (req, res) => {
  const id = z.string().trim().min(1).max(64).safeParse(req.params.id);
  if (!id.success) return res.status(400).json({ error: "invalid_id" });

  const outcome = await prisma.$transaction(async (tx) => {
    const t = await tx.benefitTransaction.findUnique({
      where: { id: id.data },
      include: { employee: { select: { employeeCode: true } } },
    });
    if (!t) return "not_found" as const;
    // Once accepted, the employee has already seen "Payment successful" - too late to reject.
    if (t.acceptedAt) return "already_accepted" as const;
    const voided = await tx.benefitTransaction.updateMany({
      where: { id: t.id, status: "confirmed", acceptedAt: null },
      data: { status: "void", voidedAt: new Date() },
    });
    if (voided.count === 0) return "already_rejected" as const;
    if (t.voucherId) {
      // A voucher line: nothing was spent yet (the voucher is "pending" until Accept), so it just goes back to active.
      // shortcut: a line from before vouchers waited for Accept has its voucher already "used" and the amount in
      // `used`; the second branch undoes that. Delete it once no such line can be left.
      const back = await tx.voucher.updateMany({ where: { id: t.voucherId, status: "pending" }, data: { status: "active" } });
      if (back.count === 0) {
        const legacy = await tx.voucher.updateMany({ where: { id: t.voucherId, status: "used" }, data: { status: "active", usedAt: null } });
        if (legacy.count) {
          await tx.$executeRaw`
            UPDATE "BenefitPeriod" SET used = GREATEST(used - ${t.amount}, 0), held = held + ${t.amount}, "updatedAt" = now() WHERE id = ${t.periodId}
          `;
        }
      }
    } else {
      await tx.$executeRaw`
        UPDATE "BenefitPeriod" SET used = GREATEST(used - ${t.amount}, 0), "updatedAt" = now() WHERE id = ${t.periodId}
      `;
    }
    console.log(`[cashier] rejected payment ${t.id} (bill ${t.billNo}, ${t.amount})`);
    return "rejected" as const;
  });
  if (outcome === "not_found") return res.status(404).json({ error: "payment_not_found" });
  if (outcome === "already_accepted") return res.status(409).json({ error: "already_accepted" });
  res.json({ status: outcome });
});

// The cashier applies a voucher to a bill: the voucher's full value becomes one more line on
// that bill's card (a card of its own if nobody else has paid the bill - a guest paying with
// a voucher); the cashier collects the rest of the bill outside this system. The voucher is
// only reserved ("pending") until the cashier presses Accept, which makes it used and moves
// its amount from the owner's `held` to `used`; "Reject" on that line gives it back, with
// nothing to undo. Answers with the new line so the screen can show it at once.
const applyVoucherSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/),
  billNo: z.string().trim().regex(/^\d{8}$/), // same rule as an employee's payment (routes/me.ts)
  outlet: z.string().trim().min(1).max(120).nullable(),
});

cashierRouter.post("/vouchers/apply", requireCashier, async (req, res) => {
  const parsed = applyVoucherSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  const { code, billNo, outlet } = parsed.data;

  const result = await redeemVoucher(code, { billNo, outletName: outlet });
  if ("error" in result) {
    return res.status(result.error === "voucher_not_found" ? 404 : 409).json({ error: result.error });
  }
  const row = await prisma.benefitTransaction.findUniqueOrThrow({
    where: { id: result.txnId },
    include: { employee: { select: { name: true, employeeCode: true } }, reconciliationCodes: { orderBy: { createdAt: "desc" }, take: 1 }, group: true, voucher: { select: { percent: true } } },
  });
  console.log(`[cashier] voucher ${row.voucherId} applied to bill ${billNo} (${row.amount})`);
  res.json({ payment: payerOf(row) });
});

// Discount vouchers (percent% off one bill, up to a ceiling): the cashier types the bill number, the
// bill total and the code; the discount is worked out here (lib/discount.ts). It joins the bill like a
// voucher and, like one, is only spent on Accept. Never on a bill with another voucher of either kind, and never
// more than the bill.
const billAmountSchema = z.coerce.number().positive().multipleOf(0.01).max(1_000_000);
const voucherErrorStatus = (e: string) => (e === "voucher_not_found" ? 404 : 409);

cashierRouter.get("/vouchers/:code/discount", requireCashier, async (req, res) => {
  const code = z.string().regex(/^\d{6}$/).safeParse(req.params.code);
  const billAmount = billAmountSchema.safeParse(req.query.billAmount);
  if (!code.success || !billAmount.success) return res.status(400).json({ error: "invalid_body" });
  const result = await previewDiscount(code.data, billAmount.data);
  if ("error" in result) return res.status(voucherErrorStatus(result.error)).json({ error: result.error });
  res.json(result);
});

const applyDiscountSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/),
  billNo: z.string().trim().regex(/^\d{8}$/),
  billAmount: billAmountSchema,
  outlet: z.string().trim().min(1).max(120), // needed: the bill's other vouchers are checked on the outlet's bill
});

cashierRouter.post("/vouchers/apply-discount", requireCashier, async (req, res) => {
  const parsed = applyDiscountSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  const { code, billNo, billAmount, outlet } = parsed.data;
  const result = await redeemVoucher(code, { billNo, outletName: outlet, billAmount });
  if ("error" in result) return res.status(voucherErrorStatus(result.error)).json({ error: result.error });
  const row = await prisma.benefitTransaction.findUniqueOrThrow({
    where: { id: result.txnId },
    include: { employee: { select: { name: true, employeeCode: true } }, reconciliationCodes: { orderBy: { createdAt: "desc" }, take: 1 }, group: true, voucher: { select: { percent: true } } },
  });
  console.log(`[cashier] discount voucher ${row.voucherId} applied to bill ${billNo} (${row.amount} of ${billAmount})`);
  res.json({ payment: payerOf(row) });
});

// The cashier accepts a whole bill (every payer on the card) after a confirmation
// on the screen. Each payer's app is polling and turns "Payment in progress" into
// the success tick. Rejected payments are skipped; safe to repeat.
const acceptBodySchema = z.object({ ids: z.array(z.string().trim().min(1).max(64)).min(1).max(50) });

cashierRouter.post("/payments/accept", requireCashier, async (req, res) => {
  const parsed = acceptBodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  const now = new Date();
  const count = await prisma.$transaction(async (tx) => {
    const rows = await tx.benefitTransaction.findMany({
      where: { id: { in: parsed.data.ids }, status: "confirmed", acceptedAt: null },
      select: { id: true, voucherId: true, periodId: true, amount: true },
    });
    let accepted = 0;
    for (const t of rows) {
      // The stamp decides a race with Reject on the same line.
      const stamped = await tx.benefitTransaction.updateMany({ where: { id: t.id, status: "confirmed", acceptedAt: null }, data: { acceptedAt: now } });
      if (stamped.count === 0) continue;
      accepted++;
      if (!t.voucherId) continue;
      // A voucher line: only now is the voucher used up, its amount moving from the owner's `held` to `used`.
      // (Not "pending" = a line from before vouchers waited for Accept: already settled, nothing to move.)
      const used = await tx.voucher.updateMany({ where: { id: t.voucherId, status: "pending" }, data: { status: "used", usedAt: now } });
      if (used.count === 0) continue;
      // A fixed voucher held exactly its line. A discount voucher held its whole ceiling but spends only the
      // discount: the rest of the ceiling goes back to the owner's redeemable balance.
      const v = await tx.voucher.findUniqueOrThrow({ where: { id: t.voucherId }, select: { amount: true, percent: true } });
      const release = v.percent === null ? t.amount : v.amount;
      await tx.$executeRaw`
        UPDATE "BenefitPeriod" SET held = GREATEST(held - ${release}, 0), used = used + ${t.amount}, "updatedAt" = now() WHERE id = ${t.periodId}
      `;
    }
    return accepted;
  });
  res.json({ accepted: count });
});

const transactionsQuerySchema = z.object({
  outlet: z.string().trim().min(1).max(120).optional(),
});

// Every payment recorded since midnight IST, newest first, one row per
// employee payment - what the "All Transactions" tab lists and searches. A
// payment whose app never got an OTP is still listed (`code` is null).
// Voided payments are left out, same as the live feed.
cashierRouter.get("/transactions", requireCashier, async (req, res) => {
  const parsed = transactionsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid_query" });
  }
  const { outlet } = parsed.data;

  const serverTime = new Date();
  const dayStart = startOfDayIST(serverTime);

  const rows = await prisma.benefitTransaction.findMany({
    where: {
      status: "confirmed",
      createdAt: { gte: dayStart },
      ...(outlet ? { outletName: outlet } : {}),
    },
    include: {
      employee: { select: { name: true, employeeCode: true } },
      reconciliationCodes: { orderBy: { createdAt: "desc" }, take: 1 },
      group: true,
      voucher: { select: { percent: true } },
    },
    orderBy: { createdAt: "desc" },
    take: MAX_TRANSACTIONS + 1,
  });

  const truncated = rows.length > MAX_TRANSACTIONS;
  const transactions = rows.slice(0, MAX_TRANSACTIONS).map((t) => {
    return {
      id: t.id,
      code: t.group?.code ?? t.reconciliationCodes[0]?.code ?? null,
      employeeName: t.employee.name,
      employeeCode: t.employee.employeeCode,
      voucher: !!t.voucherId,
      outlet: t.outletName,
      billNo: t.billNo,
      amount: Number(t.amount),
      createdAt: t.createdAt.toISOString(),
    };
  });

  res.set("Cache-Control", "no-store");
  res.json({
    serverTime: serverTime.toISOString(),
    dayStart: dayStart.toISOString(),
    truncated,
    transactions,
  });
});
