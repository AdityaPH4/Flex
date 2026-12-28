import crypto from "crypto";
import type { Voucher } from "@prisma/client";
import { prisma } from "../db";
import { getOrCreatePeriod } from "./period";
import { effectiveAllowance, walletEnded } from "./lastDay";
import { EmployeeInactiveError, InsufficientBalanceError, WalletNotValidError } from "./spend";
import { groupForPayment, recordGroupCode } from "./billGroup";
import { discountFor } from "./discount";

// A voucher is a multiple of this many rupees.
export const VOUCHER_STEP = 500;
// The longest note an employee can put on a voucher.
export const VOUCHER_NOTE_MAX = 60;

const periodKeyOf = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}`;
export const currentPeriodKey = () => {
  const now = new Date();
  return periodKeyOf(now.getFullYear(), now.getMonth() + 1);
};

/**
 * Sets `amount` aside from the employee's redeemable balance and returns the new voucher.
 * With `percent` it is a discount voucher and `amount` is its ceiling (the whole ceiling is held).
 *
 * Same discipline as recordBenefitSpend (CLAUDE.md #3): the balance check and the hold
 * are ONE atomic UPDATE (`used + held + amount <= LEAST(allowance, cap)`), so a voucher
 * and a till payment racing for the same rupees can't both win.
 */
export async function createVoucher(employeeId: string, amount: number, note?: string, percent?: number) {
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
            amount, // a discount voucher's ceiling: the most it can take off a bill
            note: note || null,
            percent: percent ?? null,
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

export type RedeemError =
  | "voucher_not_found" | "voucher_used" | "voucher_revoked" | "voucher_expired" | "voucher_not_valid" | "voucher_in_use"
  | "is_discount_voucher" // a discount voucher typed into "Apply voucher" (it needs the bill amount)
  | "not_discount_voucher" // a fixed voucher typed into "Discount voucher"
  | "discount_too_small" // the bill is so small the discount comes to under Rs 1
  | "bill_has_discount" // the bill has a discount voucher: no other voucher of either kind can join it
  | "bill_has_voucher" // a discount voucher on a bill that already has a voucher
  | "over_bill_amount"; // the bill's lines plus this discount would come to more than the bill
export type RedeemResult = { txnId: string } | { error: RedeemError };

// A refusal found after the voucher was already reserved: thrown so the whole transaction rolls back.
class Refused extends Error {
  constructor(readonly code: RedeemError) { super(code); }
}

// A bill stays on the cashier's live board until someone accepts it (or every payer is rejected),
// but never past this age: older unaccepted bills are only under "All Transactions", and a voucher
// still pending on one is released to the next till (nobody can answer that card any more).
export const OPEN_BILL_MAX_AGE_MS = 24 * 60 * 60 * 1000;

type VoucherWithOwner = Voucher & { employee: { active: boolean; walletValidTo: Date | null; lastWorkingDay: Date | null } };

/** Why this voucher can't be used right now, or null. Shared by applying and by the cashier's discount preview. */
function unusable(v: VoucherWithOwner | null, now: Date): RedeemError | null {
  if (!v) return "voucher_not_found";
  if (v.status === "used") return "voucher_used";
  if (v.status === "revoked") return "voucher_revoked";
  if (v.periodKey !== currentPeriodKey()) return "voucher_expired";
  // Same rule as spending: someone who can no longer spend can't have a guest spend for them.
  if (!v.employee.active || walletEnded(v.employee.walletValidTo, v.employee.lastWorkingDay, now)) return "voucher_not_valid";
  return null;
}

// Codes repeat across months; the newest one is this month's (or the latest that ever existed).
const findByCode = (db: Pick<typeof prisma, "voucher">, code: string) =>
  db.voucher.findFirst({ where: { code }, orderBy: { createdAt: "desc" }, include: { employee: true } });

/** The cashier's preview for a discount voucher on a bill of `billAmount`: nothing changes. */
export async function previewDiscount(
  code: string,
  billAmount: number
): Promise<{ percent: number; ceiling: number; discount: number } | { error: RedeemError }> {
  const v = await findByCode(prisma, code);
  const bad = unusable(v, new Date());
  if (bad) return { error: bad };
  if (v!.percent === null) return { error: "not_discount_voucher" as const };
  const ceiling = Number(v!.amount);
  const discount = discountFor(billAmount, v!.percent, ceiling);
  if (discount < 1) return { error: "discount_too_small" as const };
  return { percent: v!.percent, ceiling, discount };
}

/**
 * The cashier applies a voucher to a bill. The use is recorded as a BenefitTransaction on that
 * bill (one more payer on its card), but nothing is spent yet: the voucher goes active -> pending
 * and the owner's balance and voucher list look exactly as before. Only the cashier's Accept
 * (routes/cashier.ts) makes it used (`held` -> `used`); Reject gives it back as active.
 *
 * A fixed voucher's line is its full amount. A discount voucher needs `billAmount` (the bill total
 * the cashier types): its line is percent% of it, up to the voucher's amount (the ceiling). Each
 * kind is refused without / with `billAmount`, so a code typed in the wrong box changes nothing.
 *
 * The status flip (active -> pending) decides a race between two tills typing the same code.
 */
export async function redeemVoucher(
  code: string,
  bill: { billNo: string; outletName: string | null; billAmount?: number }
): Promise<RedeemResult> {
  try {
    return await prisma.$transaction(async (tx): Promise<RedeemResult> => {
      const v = await findByCode(tx, code);
      const now = new Date();
      const bad = unusable(v, now);
      if (bad) return { error: bad };
      const voucher = v!;
      const isDiscount = voucher.percent !== null;
      if (isDiscount && bill.billAmount === undefined) return { error: "is_discount_voucher" };
      if (!isDiscount && bill.billAmount !== undefined) return { error: "not_discount_voucher" };
      const amount = isDiscount ? discountFor(bill.billAmount!, voucher.percent!, Number(voucher.amount)) : Number(voucher.amount);
      if (amount < 1) return { error: "discount_too_small" };

      if (voucher.status === "pending") {
        // Already on a bill at a till. Once that card is too old to be on the board the line is dead: take the voucher back.
        const open = { voucherId: voucher.id, status: "confirmed", acceptedAt: null };
        const line = await tx.benefitTransaction.findFirst({ where: open });
        if (line && now.getTime() - line.createdAt.getTime() < OPEN_BILL_MAX_AGE_MS) return { error: "voucher_in_use" };
        await tx.benefitTransaction.updateMany({ where: open, data: { status: "void", voidedAt: now } });
        await tx.voucher.updateMany({ where: { id: voucher.id, status: "pending" }, data: { status: "active" } });
      }

      const flipped = await tx.voucher.updateMany({ where: { id: voucher.id, status: "active" }, data: { status: "pending" } });
      if (flipped.count === 0) return { error: "voucher_in_use" };

      // The voucher joins the bill like any payer: it shows the bill's one OTP. If nobody has paid this bill yet,
      // the voucher opens it (and so creates the OTP), and whoever pays the same bill afterwards gets that same code.
      // groupForPayment also locks the bill, so the two checks below can't race another till on the same bill.
      const grp = await groupForPayment(tx, { outletName: bill.outletName, billNo: bill.billNo });

      // Fixed vouchers stack on a bill; a discount voucher never shares a bill with any other voucher.
      // (An employee's own payment is not a voucher: it can share a bill with either.)
      if (grp) {
        const lines = await tx.benefitTransaction.findMany({
          where: { groupId: grp.group.id, status: "confirmed" },
          select: { amount: true, voucherId: true, voucher: { select: { percent: true } } },
        });
        if (lines.some((l) => l.voucher?.percent != null)) throw new Refused("bill_has_discount");
        if (isDiscount && lines.some((l) => l.voucherId)) throw new Refused("bill_has_voucher");
        const onBill = lines.reduce((sum, l) => sum + Number(l.amount), 0);
        if (isDiscount && onBill + amount > bill.billAmount! + 1e-9) throw new Refused("over_bill_amount");
      }

      // No balance moves here (held stays held until Accept), so no balance check is needed either.
      const txn = await tx.benefitTransaction.create({
        data: {
          employeeId: voucher.employeeId,
          periodId: voucher.periodId,
          outletName: bill.outletName,
          billNo: bill.billNo,
          groupId: grp?.group.id ?? null,
          amount,
          billAmount: isDiscount ? bill.billAmount : null,
          notes: `${isDiscount ? "Discount voucher" : "Voucher"} ${voucher.code}`,
          voucherId: voucher.id,
          idempotencyKey: `voucher-${crypto.randomUUID()}`,
        },
      });
      if (grp?.created) await recordGroupCode(tx, grp.group, txn, voucher.employee);
      return { txnId: txn.id };
    });
  } catch (err) {
    if (err instanceof Refused) return { error: err.code };
    throw err;
  }
}

/**
 * What the app sees. "expired" is worked out here: an active voucher from an earlier month.
 * `onBill` = the open line the cashier put this voucher on (bill + outlet). A voucher is "pending"
 * to its owner (the app shows "In progress") only while that line is still waiting for Accept/Reject;
 * a voucher left "pending" on a card nobody answered for 24 hours (see redeemVoucher) reads as active again.
 */
export function voucherView(v: Voucher, onBill?: { billNo: string | null; outletName: string | null } | null) {
  const [year, month] = v.periodKey.split("-").map(Number);
  const status = v.status === "pending" ? (onBill ? "pending" : "active") : v.status;
  return {
    ...(status === "pending" && onBill ? { bill: { billNo: onBill.billNo, outlet: onBill.outletName } } : {}),
    id: v.id,
    code: v.code,
    amount: Number(v.amount),
    percent: v.percent, // null = a fixed voucher; a number = percent% off one bill, up to amount
    status: status === "active" && v.periodKey !== currentPeriodKey() ? "expired" : status,
    createdAt: v.createdAt,
    usedAt: v.usedAt,
    revokedAt: v.revokedAt,
    note: v.note,
    validTill: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10), // last day of its month, YYYY-MM-DD
  };
}
