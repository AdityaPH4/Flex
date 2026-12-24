import crypto from "crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { env } from "../env";
import { currentPeriodKey, OPEN_BILL_MAX_AGE_MS } from "./voucher";

type Db = PrismaClient | Prisma.TransactionClient;

// One bill = one BillGroup: every employee paying the same bill number at the same outlet shares it, and so
// shares ONE OTP and one cashier card (see the BillGroup model in schema.prisma).

async function freshCode(tx: Db, periodKey: string): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
    // Codes are unique per month across ALL codes (ReconciliationCode's own constraint is the backstop).
    if (!(await tx.reconciliationCode.findFirst({ where: { code, periodKey }, select: { id: true } }))) return code;
  }
  throw new Error("could not generate a unique code");
}

export interface GroupForPayment {
  group: { id: string; outletName: string; billNo: string; code: string; periodKey: string };
  created: boolean; // true = first payment on this bill: the caller writes the OTP's ReconciliationCode row once it has the payment
}

/**
 * Finds (or opens) the group a new payment belongs to: the one already open for this outlet + bill number
 * (24 hours, like the cashier board), or a new one with a fresh code. Runs inside the payment's own database
 * transaction, so a payment that fails (say, not enough balance) leaves no group behind, and two people
 * paying a brand-new bill at the same moment end up in ONE group, not two.
 */
export async function groupForPayment(tx: Db, p: { outletName: string | null; billNo: string | null }): Promise<GroupForPayment | null> {
  if (!p.outletName || !p.billNo) return null; // a payment without a bill (only from before the bill number was mandatory)

  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${p.outletName + "|" + p.billNo}))`;

  const open = await tx.billGroup.findFirst({
    where: { outletName: p.outletName, billNo: p.billNo, createdAt: { gt: new Date(Date.now() - OPEN_BILL_MAX_AGE_MS) } },
    orderBy: { createdAt: "desc" },
  });
  if (open) return { group: open, created: false };

  const periodKey = currentPeriodKey();
  const group = await tx.billGroup.create({
    data: { outletName: p.outletName, billNo: p.billNo, code: await freshCode(tx, periodKey), periodKey },
  });
  return { group, created: true };
}

/** Writes the group's OTP into ReconciliationCode (the admin's list of every OTP, and the per-month uniqueness) once its first payment exists. */
export async function recordGroupCode(
  tx: Db,
  g: GroupForPayment["group"],
  txn: { id: string },
  employee: { id: string; name: string; employeeCode: string }
) {
  await tx.reconciliationCode.create({
    data: {
      code: g.code,
      periodKey: g.periodKey,
      employeeId: employee.id,
      employeeName: employee.name,
      employeeCode: employee.employeeCode,
      transactionId: txn.id,
      context: `Bill ${g.billNo} · ${g.outletName}`,
      expiresAt: new Date(Date.now() + env.reconciliationCodeTtlSeconds * 1000),
    },
  });
}
