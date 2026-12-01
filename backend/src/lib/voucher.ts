import crypto from "crypto";
import type { Voucher } from "@prisma/client";
import { prisma } from "../db";
import { env } from "../env";
import { getOrCreatePeriod } from "./period";
import { effectiveAllowance, walletEnded } from "./lastDay";
import { EmployeeInactiveError, InsufficientBalanceError, WalletNotValidError } from "./spend";

// A voucher is a multiple of this many rupees.
export const VOUCHER_STEP = 500;

const periodKeyOf = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}`;
export const currentPeriodKey = () => {
  const now = new Date();
  return periodKeyOf(now.getFullYear(), now.getMonth() + 1);
};

/**
 * Sets `amount` aside from the employee's redeemable balance and returns the new voucher.
 *
 * Same discipline as recordBenefitSpend (CLAUDE.md #3): the balance check and the hold
 * are ONE atomic UPDATE (`used + held + amount <= LEAST(allowance, cap)`), so a voucher
 * and a till payment racing for the same rupees can't both win.
 */
export async function createVoucher(employeeId: string, amount: number) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const employee = await tx.employee.findUniqueOrThrow({ where: { id: employeeId } });
        if (!employee.active) throw new EmployeeInactiveError();
        const now = new Date();
        if ((employee.walletValidFrom && now < employee.walletValidFrom) || walletEnded(employee.walletValidTo, employee.lastWorkingDay, now)) {
          throw new WalletNotValidError();
        }

        const period = await getOrCreatePeriod(tx, employeeId, now);
        const cap = effectiveAllowance(Number(period.allowance), employee.lastWorkingDay, period.year, period.month);
        const held = await tx.$queryRaw<{ id: string }[]>`
          UPDATE "BenefitPeriod"
          SET held = held + ${amount}, "updatedAt" = now()
          WHERE id = ${period.id} AND used + held + ${amount} <= LEAST(allowance, ${cap})
          RETURNING id
        `;
        if (held.length === 0) throw new InsufficientBalanceError();

        return tx.voucher.create({
          data: {
            // Not a secret and not a security boundary: whoever has the code can use it, by design.
            code: crypto.randomInt(0, 1_000_000).toString().padStart(6, "0"),
            periodKey: periodKeyOf(period.year, period.month),
            employeeId,
            periodId: period.id,
            amount,
          },
        });
      });
    } catch (err: any) {
      // The 6 digits are already a voucher this month: the whole transaction (hold included) rolled back, draw again.
      if (err?.code === "P2002") continue;
      throw err;
    }
  }
  throw new Error("could not generate a unique voucher code");
}

/** The employee takes an unused voucher back: it stops working and its amount returns to their redeemable balance. */
export async function revokeVoucher(employeeId: string, voucherId: string) {
  return prisma.$transaction(async (tx) => {
    const v = await tx.voucher.findUnique({ where: { id: voucherId } });
    if (!v || v.employeeId !== employeeId) return "not_found" as const;
    if (v.status !== "active") return "not_active" as const;
    if (v.periodKey !== currentPeriodKey()) return "expired" as const;

    // The status flip decides who wins if two requests (or the cashier) get here together.
    const flipped = await tx.voucher.updateMany({ where: { id: v.id, status: "active" }, data: { status: "revoked", revokedAt: new Date() } });
    if (flipped.count === 0) return "not_active" as const;

    await tx.$executeRaw`UPDATE "BenefitPeriod" SET held = GREATEST(held - ${v.amount}, 0), "updatedAt" = now() WHERE id = ${v.periodId}`;
    return "ok" as const;
  });
}

export type RedeemResult =
  | { txnId: string }
  | { error: "voucher_not_found" | "voucher_used" | "voucher_revoked" | "voucher_expired" | "voucher_not_valid" | "voucher_in_use" };

// A bill stays on the cashier's live board until someone accepts it (or every payer is rejected),
// but never past this age: older unaccepted bills are only under "All Transactions", and a voucher
// still pending on one is released to the next till (nobody can answer that card any more).
export const OPEN_BILL_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * The cashier applies a voucher to a bill. The use is recorded as a BenefitTransaction on that
 * bill (one more payer on its card), but nothing is spent yet: the voucher goes active -> pending
 * and the owner's balance and voucher list look exactly as before. Only the cashier's Accept
 * (routes/cashier.ts) makes it used (`held` -> `used`); Reject gives it back as active.
 *
 * The status flip (active -> pending) decides a race between two tills typing the same code.
 */
export async function redeemVoucher(code: string, bill: { billNo: string; outletName: string | null }): Promise<RedeemResult> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await prisma.$transaction(async (tx): Promise<RedeemResult> => {
        // Codes repeat across months; the newest one is this month's (or the latest that ever existed).
        const v = await tx.voucher.findFirst({ where: { code }, orderBy: { createdAt: "desc" }, include: { employee: true } });
        if (!v) return { error: "voucher_not_found" };
        if (v.status === "used") return { error: "voucher_used" };
        if (v.status === "revoked") return { error: "voucher_revoked" };
        if (v.periodKey !== currentPeriodKey()) return { error: "voucher_expired" };
        const now = new Date();
        // Same rule as spending: someone who can no longer spend can't have a guest spend for them.
        if (!v.employee.active || walletEnded(v.employee.walletValidTo, v.employee.lastWorkingDay, now)) return { error: "voucher_not_valid" };

        if (v.status === "pending") {
          // Already on a bill at a till. Once that card is too old to be on the board the line is dead: take the voucher back.
          const open = { voucherId: v.id, status: "confirmed", acceptedAt: null };
          const line = await tx.benefitTransaction.findFirst({ where: open });
          if (line && now.getTime() - line.createdAt.getTime() < OPEN_BILL_MAX_AGE_MS) return { error: "voucher_in_use" };
          await tx.benefitTransaction.updateMany({ where: open, data: { status: "void", voidedAt: now } });
          await tx.voucher.updateMany({ where: { id: v.id, status: "pending" }, data: { status: "active" } });
        }

        const flipped = await tx.voucher.updateMany({ where: { id: v.id, status: "active" }, data: { status: "pending" } });
        if (flipped.count === 0) return { error: "voucher_in_use" };

        // No balance moves here (held stays held until Accept), so no balance check is needed either.
        const txn = await tx.benefitTransaction.create({
          data: {
            employeeId: v.employeeId,
            periodId: v.periodId,
            outletName: bill.outletName,
            billNo: bill.billNo,
            amount: v.amount,
            notes: `Voucher ${v.code}`,
            voucherId: v.id,
            idempotencyKey: `voucher-${crypto.randomUUID()}`,
          },
        });
        // The OTP the cashier types into Digitory for this line, like every other payer's.
        await tx.reconciliationCode.create({
          data: {
            code: crypto.randomInt(0, 1_000_000).toString().padStart(6, "0"),
            periodKey: currentPeriodKey(),
            employeeId: v.employeeId,
            employeeName: v.employee.name,
            employeeCode: v.employee.employeeCode,
            transactionId: txn.id,
            context: `Voucher · ${bill.outletName ?? "TOIT"} · ₹${Number(v.amount)}`,
            expiresAt: new Date(now.getTime() + env.reconciliationCodeTtlSeconds * 1000),
          },
        });
        return { txnId: txn.id };
      });
    } catch (err: any) {
      // That OTP is already taken this month: the whole transaction rolled back, draw again.
      if (err?.code === "P2002") continue;
      throw err;
    }
  }
  throw new Error("could not generate a unique code");
}

/** What the app sees. "expired" is worked out here: an active voucher from an earlier month. */
export function voucherView(v: Voucher) {
  const [year, month] = v.periodKey.split("-").map(Number);
  // "pending" (on a bill at the till, not accepted yet) still looks like an unused voucher to its owner.
  const status = v.status === "pending" ? "active" : v.status;
  return {
    id: v.id,
    code: v.code,
    amount: Number(v.amount),
    status: status === "active" && v.periodKey !== currentPeriodKey() ? "expired" : status,
    createdAt: v.createdAt,
    usedAt: v.usedAt,
    revokedAt: v.revokedAt,
    validTill: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10), // last day of its month, YYYY-MM-DD
  };
}
