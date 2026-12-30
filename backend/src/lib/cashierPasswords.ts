import crypto from "crypto";

// Server-screen passwords, one per outlet (since 2026-12-30): the password a till signs in with decides which
// outlet's payments that screen sees and acts on. Each lives in its own env var, named after the outlet.

/** The env var holding an outlet's password: TOIT Indiranagar -> CASHIER_PASSWORD_TOIT_INDIRANAGAR. */
export const cashierPasswordVar = (outlet: string) => "CASHIER_PASSWORD_" + outlet.toUpperCase().replace(/[^A-Z0-9]+/g, "_");

/** The outlets that have a password set, with it. An outlet without one has no server screen. */
export function readCashierPasswords(outlets: readonly string[], source: Record<string, string | undefined> = process.env) {
  const passwords: Record<string, string> = {};
  for (const outlet of outlets) {
    const password = source[cashierPasswordVar(outlet)];
    if (password) passwords[outlet] = password;
  }
  return passwords;
}

function constantTimeEquals(a: string, b: string): boolean {
  // Hash both sides first so a length difference can't leak through an early return.
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

// Capitals and spaces at either end don't count (2026-12-30): tablet keyboards capitalise the first letter, and a
// till must never be stuck at the sign-in screen (the owner wants no blockers there).
const loose = (password: string) => password.trim().toLowerCase();

/** Every outlet whose password this is (one, normally). All are checked, so the time taken doesn't tell which matched. */
export function outletsForPassword(password: string, passwords: Record<string, string>): string[] {
  return Object.entries(passwords)
    .filter(([, p]) => constantTimeEquals(loose(password), loose(p)))
    .map(([outlet]) => outlet);
}
