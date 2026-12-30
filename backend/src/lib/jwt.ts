import crypto from "crypto";
import jwt from "jsonwebtoken";
import { env } from "../env";

export interface SessionTokenPayload {
  sessionId: string;
  employeeId: string;
  deviceId: string;
}

export function signSessionToken(payload: SessionTokenPayload): string {
  return jwt.sign(payload, env.jwtSecret, {
    expiresIn: `${env.sessionTtlDays}d`,
  });
}

export function verifySessionToken(token: string): SessionTokenPayload {
  // Throws if invalid/expired - caller (auth middleware) should catch.
  return jwt.verify(token, env.jwtSecret) as SessionTokenPayload;
}

// --- admin dashboard tokens --------------------------------------------
//
// Deliberately a separate token shape from employee sessions (different
// payload, different claim name) so an employee's session token can never
// be replayed against admin routes even if someone tried. Short-lived
// relative to employee sessions - the shorter TTL limits how long a leaked token
// stays useful.

export interface AdminTokenPayload {
  isAdmin: true;
  email: string;
}

type Staff = { adminEmail: string; moreAdminEmails: string[]; techEmail: string };
const isAdminEmail = (email: string, s: Staff = env) => !!email && (email === s.adminEmail || s.moreAdminEmails.includes(email));

/** What a Google sign-in to the admin dashboard gets: the whole dashboard, the Tickets page only, or nothing. Admin wins over tech. */
export function googleRole(email: string, s: Staff = env): "admin" | "tech" | null {
  if (isAdminEmail(email, s)) return "admin";
  return s.techEmail && email === s.techEmail ? "tech" : null;
}

export function signAdminToken(email: string = env.adminEmail): string {
  return jwt.sign({ isAdmin: true, email } satisfies AdminTokenPayload, env.jwtSecret, {
    expiresIn: `${env.adminSessionTtlHours}h`,
  });
}

export function verifyAdminToken(token: string): AdminTokenPayload {
  const payload = jwt.verify(token, env.jwtSecret) as AdminTokenPayload;
  // email check: tokens from the old shared-password days carry none and die here, and so does anyone taken off the list
  if (payload.isAdmin !== true || !isAdminEmail(payload.email)) throw new Error("not an admin token");
  return payload;
}

// --- tech person tokens (admin dashboard, Tickets page only) -----------
//
// Its own shape again (no isAdmin, no sessionId, no cashier role), so it opens nothing but the ticket
// routes (routes/tickets.ts). Dies when TECH_EMAIL changes or is emptied.

export interface TechTokenPayload {
  role: "tech";
  email: string;
}

export function signTechToken(): string {
  return jwt.sign({ role: "tech", email: env.techEmail } satisfies TechTokenPayload, env.jwtSecret, {
    expiresIn: `${env.adminSessionTtlHours}h`,
  });
}

export function verifyTechToken(token: string): TechTokenPayload {
  const payload = jwt.verify(token, env.jwtSecret) as TechTokenPayload;
  if (payload.role !== "tech" || !env.techEmail || payload.email !== env.techEmail) throw new Error("not a tech token");
  return payload;
}

// --- cashier screen tokens ---------------------------------------------
//
// Its own token shape again, so neither an employee session nor an admin
// token can be used on the cashier feed (and a cashier token has no
// sessionId / isAdmin, so it can't be replayed anywhere else either). The
// token names the outlet whose password signed it in (the screen sees only
// that outlet) and carries a short fingerprint of that password: change an
// outlet's CASHIER_PASSWORD_<OUTLET> and every token issued under the old one
// stops working, which is the only way to sign out a lost till tablet.

export interface CashierTokenPayload {
  role: "cashier";
  outlet: string;
  pwv: string;
}

/** A fingerprint of the outlet's current password; null when the outlet has none (no screen). */
function cashierPasswordVersion(outlet: string): string | null {
  const password = Object.hasOwn(env.cashierPasswords, outlet) ? env.cashierPasswords[outlet] : "";
  if (!password) return null;
  return crypto.createHash("sha256").update(`cashier:${outlet}:${password}`).digest("hex").slice(0, 16);
}

export function signCashierToken(outlet: string): string {
  const pwv = cashierPasswordVersion(outlet);
  if (!pwv) throw new Error(`no server-screen password for ${outlet}`);
  return jwt.sign({ role: "cashier", outlet, pwv } satisfies CashierTokenPayload, env.jwtSecret, {
    expiresIn: `${env.cashierSessionTtlDays}d`,
  });
}

export function verifyCashierToken(token: string): CashierTokenPayload {
  const payload = jwt.verify(token, env.jwtSecret) as CashierTokenPayload;
  // A token from before outlets had their own passwords has no outlet: refused, so that screen signs in again.
  if (payload.role !== "cashier" || typeof payload.outlet !== "string" || !payload.pwv || payload.pwv !== cashierPasswordVersion(payload.outlet)) {
    throw new Error("not a valid cashier token");
  }
  return payload;
}
