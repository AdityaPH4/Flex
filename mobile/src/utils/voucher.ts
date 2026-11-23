import type { Voucher } from "../api/types";

// A voucher is always a multiple of this many rupees (the server enforces it too).
export const VOUCHER_STEP = 500;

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
    `Here's a TOIT voucher worth ${formatRupees(v.amount)}.\n` +
    `Show this code at the till: ${v.code}\n` +
    `Valid till ${formatDay(v.validTill)}.`;
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
