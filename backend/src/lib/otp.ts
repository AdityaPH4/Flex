// Phone sign-in codes (routes/auth.ts). The raw code is only ever sent on WhatsApp, never stored or logged.
import crypto from "crypto";

/** 6-digit numeric code. */
export function generateOtpCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
}

// Salted with the phone number: enough for a short-lived, single-use code.
export function hashOtpCode(code: string, phone: string): string {
  return crypto.createHash("sha256").update(`${phone}:${code}`).digest("hex");
}

export function verifyOtpCode(code: string, phone: string, hash: string): boolean {
  return crypto.timingSafeEqual(Buffer.from(hashOtpCode(code, phone)), Buffer.from(hash));
}

/** The 10-digit Indian mobile number in a typed or stored phone ("+91 98765 43210", "09876543210"), or null. */
export function phone10(raw: string | null | undefined): string | null {
  const digits = (raw ?? "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}
