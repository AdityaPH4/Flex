// TOIT's business day runs 7am to 3am (India time): a payment at 1am on the 22nd belongs to the 21st.
// IST is a fixed UTC+05:30, so plain arithmetic is exact and never depends on the phone's time zone.
const IST_MS = 5.5 * 60 * 60 * 1000;
const CUTOFF_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The business day of an instant, as the UTC midnight of that date: format it with `timeZone: "UTC"`. */
export function businessDay(at: string | Date): Date {
  return new Date(Math.floor((new Date(at).getTime() + IST_MS - CUTOFF_MS) / DAY_MS) * DAY_MS);
}

/** "Today" / "Yesterday" / "21 Nov" - by business day. */
export function formatBusinessDay(at: string | Date, now: Date = new Date()): string {
  const days = Math.round((businessDay(now).getTime() - businessDay(at).getTime()) / DAY_MS);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return businessDay(at).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

/** "November 2026" - the month of the business day, so 1am on 1 Dec is still November. */
export function businessMonthLabel(at: string | Date): string {
  return businessDay(at).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
}

/** "21 Nov 2026, 1:00 am": the business day with the real (IST) clock time. */
export function formatBusinessDateTime(at: string | Date): string {
  const day = businessDay(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const clock = new Date(new Date(at).getTime() + IST_MS);
  const h = clock.getUTCHours();
  return `${day}, ${h % 12 || 12}:${String(clock.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}
