import type { Prisma, PrismaClient } from "@prisma/client";
import { roundMoney } from "./money";

type Db = PrismaClient | Prisma.TransactionClient;

// Reconciliation against Digitory's "Discount Report" export (the admin uploads it; the page reads the file and
// sends one entry per order). Each order the cashier settled through Treat carries the bill's Treat OTP in its
// Discount Comment. The OTP leads to the Treat bill (BillGroup, or a single payment from before bills shared one
// code); the order then has to be for that same bill number, and its Discount Amount has to equal what Treat
// recorded for the bill (every payer plus any voucher the cashier applied).

export interface ReportOrder {
  orderNo: string; // Digitory's Order Number = the bill number the employee typed
  date?: string; // "04-Nov-2026"
  time?: string; // "16:14:49"
  cashier?: string; // Digitory's Employee Name: whoever settled the order
  discountName?: string;
  discountAmount: number | null;
  totalSales?: number | null;
  discountReason?: string;
  comment?: string; // Discount Comment: where the cashier types the Treat OTP
}

export interface ReportInput {
  from?: string; // the report's "From : 01-Nov-2026"
  to?: string;
  outlet?: string;
  orders: ReportOrder[];
}

// What a report order turned out to be. Every category but "matched" is something to follow up, and the admin page
// gives each its own tab.
export type ReconCategory =
  | "matched"
  | "amountMismatch" // the order's Discount Amount differs from Treat's total for the bill (or has no amount)
  | "wrongBill" // the OTP is real but belongs to a different bill number
  | "twoOutlets" // otherwise fine, but Treat has this bill number at another outlet too: check which outlet the order is from
  | "notAccepted" // the bill is in Treat but the cashier never pressed Accept
  | "rejected" // every Treat payment on the bill was rejected, yet Digitory gave a discount
  | "duplicateOtp" // one OTP on more than one order in the report
  | "unknownOtp" // Treat never issued this OTP around that date (often a typo)
  | "noOtp"; // no OTP in the comment at all

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "04-Nov-2026" -> { y: 2026, m: 11, d: 4 }; anything else -> null. */
export function reportDay(raw?: string) {
  const m = raw?.trim().match(/^(\d{1,2})[-/ ]([A-Za-z]{3})[A-Za-z]*[-/ ](\d{4})$/);
  if (!m) return null;
  const month = MONTHS.indexOf(m[2].toLowerCase());
  return month < 0 ? null : { y: Number(m[3]), m: month + 1, d: Number(m[1]) };
}

const monthKey = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
const shiftMonth = (y: number, m: number, by: number) => {
  const t = y * 12 + (m - 1) + by;
  return monthKey(Math.floor(t / 12), (t % 12) + 1);
};

// The OTP the cashier typed: 6 digits, possibly written "488 855" or "488-855", never part of a longer number
// (an 8-digit bill number) or a shorter one standing alone (a 4-digit wallet number such as "2333 - Injamamul").
const OTP_RE = /(?<!\d)(\d{3})[ -]?(\d{3})(?!\d)/g;
export const otpsIn = (comment?: string) => [...(comment ?? "").matchAll(OTP_RE)].map((m) => m[1] + m[2]);

const normBill = (raw: string | null | undefined) => (raw ?? "").trim().toLowerCase().replace(/^0+(?=\d)/, "");
const paise = (n: number) => Math.round(n * 100);
const rupees = (n: number) => `₹${roundMoney(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// A business day runs 7am to 3am (BR-28): a report "From 01-Nov To 07-Nov" covers 01-Nov 03:00 IST up to
// 08-Nov 03:00 IST, so a bill accepted at 1am on the 8th still belongs to the 7th.
const IST_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const businessDayStart = (day: { y: number; m: number; d: number }) => new Date(Date.UTC(day.y, day.m - 1, day.d, 3, 0) - IST_MS);

type Line = Prisma.BenefitTransactionGetPayload<{ include: { employee: { select: { name: true } } } }>;
type Payer = { name: string; amount: number; voucher: boolean; payments: number };

// One line per person on the bill: someone who paid the same bill twice (two Add Payments) is shown once with
// the two amounts added up and `payments` = 2. Their vouchers stay a separate line. The bill's total is the same either way.
export function payersOf(lines: { employeeId: string; employee: { name: string }; amount: unknown; voucherId: string | null }[]): Payer[] {
  const byPerson = new Map<string, Payer>();
  for (const l of lines) {
    const key = `${l.employeeId}|${l.voucherId ? "voucher" : "own"}`;
    const p = byPerson.get(key) ?? { name: l.employee.name, amount: 0, voucher: !!l.voucherId, payments: 0 };
    p.amount = roundMoney(p.amount + Number(l.amount));
    p.payments++;
    byPerson.set(key, p);
  }
  return [...byPerson.values()];
}

export async function reconcileDiscountReport(db: Db, input: ReportInput) {
  const orders = input.orders.map((o) => ({ o, otps: otpsIn(o.comment), day: reportDay(o.date) }));

  // Every code the report mentions, with the payment it was issued for.
  const allOtps = [...new Set(orders.flatMap((x) => x.otps))];
  const codeRows = allOtps.length
    ? await db.reconciliationCode.findMany({
        where: { code: { in: allOtps } },
        include: { transaction: { include: { employee: { select: { name: true } } } } },
      })
    : [];
  const groupIds = [...new Set(codeRows.map((r) => r.transaction?.groupId).filter((g): g is string => !!g))];
  // Digitory numbers bills per outlet, so one number can be two different bills at two outlets (BRD S-16).
  const billNos = [...new Set(codeRows.map((r) => r.transaction?.billNo).filter((b): b is string => !!b))];
  const sameNumber = billNos.length
    ? await db.benefitTransaction.findMany({ where: { billNo: { in: billNos } }, select: { billNo: true, outletName: true, createdAt: true } })
    : [];
  const groupLines: Line[] = groupIds.length
    ? await db.benefitTransaction.findMany({
        where: { groupId: { in: groupIds } },
        include: { employee: { select: { name: true } } },
        orderBy: { createdAt: "asc" },
      })
    : [];

  // How many orders in this report carry each OTP (one bill's OTP on two orders is a problem in itself).
  const ordersPerOtp = new Map<string, number>();
  for (const x of orders) for (const otp of new Set(x.otps)) ordersPerOtp.set(otp, (ordersPerOtp.get(otp) ?? 0) + 1);

  const matched: ReturnType<typeof rowOf>[] = [];
  const needsLook: ReturnType<typeof rowOf>[] = [];
  const noOtp: ReturnType<typeof rowOf>[] = [];

  function rowOf(o: ReportOrder) {
    return {
      orderNo: o.orderNo,
      date: o.date ?? null,
      time: o.time ?? null,
      cashier: o.cashier ?? null,
      discountName: o.discountName ?? null,
      discountReason: o.discountReason ?? null,
      discountAmount: o.discountAmount,
      comment: o.comment ?? null,
      category: "matched" as ReconCategory,
      otp: null as string | null,
      treatBillNo: null as string | null,
      treatOutlet: null as string | null,
      treatAmount: null as number | null,
      payers: [] as Payer[],
      problem: null as string | null,
    };
  }

  for (const { o, otps, day } of orders) {
    const row = rowOf(o);
    if (otps.length === 0) {
      row.problem = "No Treat OTP in the discount comment, so this discount can't be traced to Treat.";
      row.category = "noOtp";
      noOtp.push(row);
      continue;
    }

    // Codes repeat across months, so the one issued around the order's date wins: its own month first,
    // then the month before (a bill just after midnight on the 1st), then the month after.
    const months = day ? [monthKey(day.y, day.m), shiftMonth(day.y, day.m, -1), shiftMonth(day.y, day.m, 1)] : null;
    const rank = (periodKey: string) => (months ? months.indexOf(periodKey) : 0);
    let hit: (typeof codeRows)[number] | undefined;
    for (const otp of otps) {
      hit = codeRows.filter((r) => r.code === otp && rank(r.periodKey) >= 0 && r.transaction).sort((a, b) => rank(a.periodKey) - rank(b.periodKey))[0];
      if (hit) break;
    }
    row.otp = hit?.code ?? otps[0];
    if (!hit?.transaction) {
      row.problem = "Treat never issued this OTP around that date. Check the comment for a typo.";
      row.category = "unknownOtp";
      needsLook.push(row);
      continue;
    }

    const t = hit.transaction;
    const lines: Line[] = t.groupId ? groupLines.filter((l) => l.groupId === t.groupId) : [t];
    const live = lines.filter((l) => l.status === "confirmed");
    row.treatBillNo = t.billNo;
    row.treatOutlet = t.outletName;
    row.treatAmount = roundMoney(live.reduce((n, l) => n + Number(l.amount), 0));
    row.payers = payersOf(live);

    const repeats = ordersPerOtp.get(row.otp) ?? 0;
    const flag = (category: ReconCategory, problem: string) => {
      row.category = category;
      row.problem = problem;
    };
    if (repeats > 1) flag("duplicateOtp", `The same OTP is on ${repeats} orders in this report.`);
    else if (normBill(t.billNo) !== normBill(o.orderNo)) flag("wrongBill", `This OTP belongs to bill ${t.billNo ?? "(none)"} in Treat, not to this order.`);
    else if (live.length === 0) flag("rejected", "Every Treat payment on this bill was rejected on the server screen.");
    else if (live.some((l) => !l.acceptedAt)) flag("notAccepted", "The server hasn't pressed Accept on this bill in Treat yet.");
    else if (o.discountAmount == null) flag("amountMismatch", "The order has no discount amount to compare.");
    else if (paise(o.discountAmount) !== paise(row.treatAmount)) {
      flag("amountMismatch", `Digitory discount ${rupees(o.discountAmount)}, Treat ${rupees(row.treatAmount)} (difference ${rupees(Math.abs(o.discountAmount - row.treatAmount))}).`);
    }
    if (normBill(t.billNo) === normBill(o.orderNo)) {
      const outletKey = (name: string | null) => (name ?? "").trim().toLowerCase();
      const elsewhere = [
        ...new Set(
          sameNumber
            .filter((x) => normBill(x.billNo) === normBill(t.billNo) && outletKey(x.outletName) !== outletKey(t.outletName))
            .filter((x) => Math.abs(x.createdAt.getTime() - t.createdAt.getTime()) < 31 * DAY_MS)
            .map((x) => x.outletName ?? "an outlet with no name")
        ),
      ];
      if (elsewhere.length) {
        const note = `Bill ${t.billNo} is also in Treat at ${elsewhere.join(", ")}. Check this order is from ${t.outletName ?? "the OTP's outlet"}.`;
        if (row.problem) row.problem += ` ${note}`;
        else flag("twoOutlets", note);
      }
    }
    (row.problem ? needsLook : matched).push(row);
  }

  // Bills Treat accepted during the report's business days whose OTP is not on any order in the report:
  // redeemed in Treat but never settled in Digitory (or settled without the code in the comment).
  const fromDay = reportDay(input.from);
  const toDay = reportDay(input.to);
  const missing: { billNo: string | null; outlet: string | null; otp: string | null; treatAmount: number; payers: Payer[]; acceptedAt: string }[] = [];
  if (fromDay && toDay) {
    const seen = new Set(allOtps);
    const accepted = await db.benefitTransaction.findMany({
      where: {
        status: "confirmed",
        acceptedAt: { gte: businessDayStart(fromDay), lt: new Date(businessDayStart(toDay).getTime() + DAY_MS) },
      },
      include: { employee: { select: { name: true } }, group: true, reconciliationCodes: { orderBy: { createdAt: "desc" }, take: 1 } },
      orderBy: { acceptedAt: "asc" },
    });
    const bills = new Map<string, typeof accepted>();
    for (const l of accepted) bills.set(l.groupId ?? l.id, [...(bills.get(l.groupId ?? l.id) ?? []), l]);
    for (const list of bills.values()) {
      const first = list[0];
      const otp = first.group?.code ?? first.reconciliationCodes[0]?.code ?? null;
      if (otp && seen.has(otp)) continue;
      missing.push({
        billNo: first.billNo,
        outlet: first.outletName,
        otp,
        treatAmount: roundMoney(list.reduce((n, l) => n + Number(l.amount), 0)),
        payers: payersOf(list),
        acceptedAt: first.acceptedAt!.toISOString(),
      });
    }
  }

  const withOtp = [...matched, ...needsLook];
  const byCategory: Record<ReconCategory | "missing", number> = {
    matched: 0, amountMismatch: 0, wrongBill: 0, twoOutlets: 0, notAccepted: 0, rejected: 0, duplicateOtp: 0, unknownOtp: 0, noOtp: 0, missing: missing.length,
  };
  for (const r of [...withOtp, ...noOtp]) byCategory[r.category]++;
  return {
    report: { from: input.from ?? null, to: input.to ?? null, outlet: input.outlet ?? null, orders: input.orders.length },
    summary: {
      matched: matched.length,
      needsLook: needsLook.length,
      noOtp: noOtp.length,
      missing: missing.length,
      byCategory,
      // What the orders carrying a Treat OTP discounted in Digitory, against what Treat recorded for those bills.
      digitoryTotal: roundMoney(withOtp.reduce((n, r) => n + (r.discountAmount ?? 0), 0)),
      treatTotal: roundMoney(withOtp.reduce((n, r) => n + (r.treatAmount ?? 0), 0)),
      // Discounts on orders with no OTP at all (not traceable to Treat).
      noOtpTotal: roundMoney(noOtp.reduce((n, r) => n + (r.discountAmount ?? 0), 0)),
    },
    matched,
    needsLook,
    noOtp,
    missing,
  };
}
