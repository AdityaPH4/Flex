import type { Voucher } from "../api/types";

// A voucher is always a multiple of this many rupees (the server enforces it too).
export const VOUCHER_STEP = 500;
export const VOUCHER_NOTE_MAX = 60;
// A discount voucher's "up to" amount moves in these steps (the server enforces it too, backend/src/lib/discount.ts).
export const DISCOUNT_STEP = 50;

/** "20% off · up to ₹500" */
export const discountLabel = (v: Pick<Voucher, "percent" | "amount">) => `${v.percent}% off · up to ${formatRupees(v.amount)}`; // same limit as the server (backend/src/lib/voucher.ts)

// Voucher amounts are whole rupees, so no ".00" here (balances elsewhere keep formatMoney).
export const formatRupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

// "954018" -> "954 018": easier to read aloud and to type at the till.
export const formatVoucherCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

// "2026-11-30" -> "30 Nov 2026" (UTC, so the day never shifts with the phone's timezone).
export const formatDay = (ymd: string) =>
  new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

// Opens WhatsApp's own share screen with the message filled in; the employee picks who gets it.
// Nothing is sent from our side, so no WhatsApp Business account is involved.
export function whatsappShareUrl(v: Voucher): string {
  const text =
    (v.percent != null
      ? `Hello! You've been gifted a TOIT discount voucher: *${v.percent}% off your bill, up to ${formatRupees(v.amount)}*.\n\n`
      : `Hello! You've been gifted a TOIT voucher worth *${formatRupees(v.amount)}*.\n\n`) +
    `Your voucher code: *${v.code}*\n` +
    `Simply share this code with the cashier when you settle your bill.\n\n` +
    `A few things to keep in mind:\n` +
    `• It is valid till ${formatDay(v.validTill)}.\n` +
    `• It can be used on food and drinks.\n` +
    `• It can't be used for alcoholic beverages to take away.\n` +
    `• You're welcome to use it at any TOIT outlet.\n` +
    (v.percent != null
      ? `• It can be used on one bill only.\n\n`
      : `• Please use the full amount on a single bill, as it can't be split across visits.\n\n`) +
    `We hope you enjoy your time at TOIT!`;
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
