// The outlets with a server screen (Indiranagar and Mahadevapura since 2026-12-30, Pune since 2026-12-31; TOIT Bagmane was renamed
// TOIT Mahadevapura on 2026-12-29). The names must match OUTLETS in mobile/app/record-benefit.tsx: the app
// sends one of those exact strings as BenefitTransaction.outletName, and each server screen shows only its
// own outlet's payments. Each outlet here has its own password, CASHIER_PASSWORD_<OUTLET>
// (lib/cashierPasswords.ts), and the password a screen signs in with decides its outlet.
// Add an outlet here, and its password to the server's .env, when its till comes on.
export const OUTLET_NAMES = ["TOIT Indiranagar", "TOIT Mahadevapura", "TOIT Pune"];
