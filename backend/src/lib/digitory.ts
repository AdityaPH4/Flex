// Digitory's back office (rms-pos.digitory.com), spoken to the way its own website does, recorded from the owner
// clicking through it on 2026-12-29: sign in with email + password -> a token; ask for the Discount Report as a CSV
// (the "Export" button) for one day, every store, Open Discount only; sign out. No browser involved.
// Not an official API: if Digitory changes its website, this stops with "bad_answer" and the nightly job emails.
import { env } from "../env";

// The two headers Digitory's website sends with every request (constants in its public JavaScript, not secrets).
const APP_HEADERS = {
  "App-Id": "backOffice-ui",
  "App-Code": "jqtaQVTXe0t/NLXThL9PW2si5s9p4al8vS2vedyUHYTSak1qI2m26h75teKvFh0X",
  Accept: "application/json, text/plain, */*",
};
const OPEN_DISCOUNT = "3"; // the report's "Discount Type" filter: how Treat payments are entered in Digitory
const TIMEOUT_MS = 60_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export type Day = { y: number; m: number; d: number };
/** { y: 2026, m: 12, d: 28 } -> "28-Dec-2026", the date format Digitory's report takes. */
export const digitoryDate = (day: Day) => `${String(day.d).padStart(2, "0")}-${MONTHS[day.m - 1]}-${day.y}`;

/** Why a fetch failed: not set up, Digitory said no to the login, Digitory unreachable, or an answer we don't know. */
export class DigitoryError extends Error {
  constructor(public code: "not_configured" | "login_refused" | "unreachable" | "bad_answer", message: string) {
    super(message);
  }
}

async function call(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(`${env.digitory.apiUrl}${path}`, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    throw new DigitoryError("unreachable", `Couldn't reach Digitory (${(err as Error).message}).`);
  }
}

/** Signs in, downloads that day's Open Discount report for every store as CSV text, and signs out. */
export async function fetchDiscountReportCsv(day: Day): Promise<{ csv: string; storeIds: number[] }> {
  const { email, password, accountId } = env.digitory;
  if (!email || !password) throw new DigitoryError("not_configured", "The Digitory login isn't set on the server (DIGITORY_EMAIL, DIGITORY_PASSWORD).");

  const login = await call("/login", {
    method: "POST",
    headers: { ...APP_HEADERS, "Content-Type": "application/json" },
    body: JSON.stringify({ emailID: email, password, deviceId: null }),
  });
  const signedIn = (await login.json().catch(() => null)) as { loggedInEmployee?: { token?: string; stores?: { id: number }[] }; message?: string } | null;
  if (login.status >= 500) throw new DigitoryError("unreachable", `Digitory's sign-in answered ${login.status}.`);
  if (login.status === 403) throw new DigitoryError("login_refused", `Digitory wants this login's email verified first${signedIn?.message ? ` (${signedIn.message})` : ""}: click VERIFY in Digitory and accept its email.`);
  if (login.status === 206) throw new DigitoryError("login_refused", "Digitory asks this login for an OTP or an account choice, so the automatic sign-in can't go on.");
  if (login.status !== 200) throw new DigitoryError("login_refused", `Digitory refused the sign-in (${login.status}${signedIn?.message ? `: ${signedIn.message}` : ""}). Check DIGITORY_EMAIL and DIGITORY_PASSWORD.`);
  const token = signedIn?.loggedInEmployee?.token;
  if (!token) throw new DigitoryError("bad_answer", "Digitory's sign-in answer had no token (it may ask for an OTP now).");
  const auth = { Authorization: `Bearer ${token}` };

  try {
    // Every store the login can see, so a new outlet is included without a change here.
    const storeIds = (signedIn?.loggedInEmployee?.stores ?? []).map((s) => s.id).filter((id) => Number.isInteger(id));
    if (!storeIds.length) throw new DigitoryError("bad_answer", "Digitory's login lists no stores, so there is no report to ask for.");
    const date = digitoryDate(day);
    const form = new URLSearchParams();
    form.append("fromDate", date);
    form.append("toDate", date);
    form.append("reportType", "Csv");
    form.append("discountReasonID", "");
    for (const id of storeIds) form.append("storeIDs[]", String(id));
    form.append("discountType", OPEN_DISCOUNT);
    const res = await call(`/api/v1/accounts/${accountId}/exportDiscountReport`, {
      method: "POST",
      headers: { ...APP_HEADERS, ...auth, "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    if (res.status >= 500) throw new DigitoryError("unreachable", `Digitory's report answered ${res.status}.`);
    const type = res.headers.get("content-type") ?? "";
    const csv = await res.text();
    if (res.status !== 200 || !type.includes("csv")) throw new DigitoryError("bad_answer", `Digitory didn't send the report CSV (${res.status}, ${type || "no type"}).`);
    return { csv, storeIds };
  } finally {
    // Ends the session like the website's Sign out, so nightly sessions don't pile up. Never fails the fetch.
    await call("/logout", { method: "POST", headers: { ...APP_HEADERS, ...auth, "Content-Type": "application/json" }, body: "{}" }).catch(() => {});
  }
}
