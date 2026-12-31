import "dotenv/config";
import { OUTLET_NAMES } from "./lib/outlets";
import { readCashierPasswords } from "./lib/cashierPasswords";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

export const env = {
  databaseUrl: required("DATABASE_URL"),
  jwtSecret: required("JWT_SECRET"),
  sessionTtlDays: Number(process.env.SESSION_TTL_DAYS ?? 30),
  reconciliationCodeTtlSeconds: Number(process.env.RECONCILIATION_CODE_TTL_SECONDS ?? 300),

  // Google Sign-In: the "Web application" OAuth client ID from Google Cloud
  // Console (not the Android client) - used as the audience when verifying
  // ID tokens from the mobile app. See lib/googleAuth.ts.
  googleClientId: required("GOOGLE_CLIENT_ID"),

  port: Number(process.env.PORT ?? 4000),

  // Admin dashboard: a single shared password for now (see README - this is
  // a deliberate MVP shortcut, not left required() so the app still boots
  // for people who haven't set it up yet; the login route itself rejects
  // all attempts if it's unset, so the dashboard just stays inaccessible
  // rather than the whole server refusing to start).
  // The one person allowed into the admin dashboard (verified through Google;
  // she then sets her own password). Empty = nobody can sign in.
  adminEmail: (process.env.ADMIN_EMAIL ?? "").trim().toLowerCase(),
  // More people with the whole admin dashboard (comma-separated). Google sign-in every time: the one admin
  // password stays ADMIN_EMAIL's, and only she can change it.
  moreAdminEmails: (process.env.MORE_ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean),
  // The tech person: signs in to the admin dashboard with Google and sees only the Tickets page, with the
  // employees' Technical Issue tickets (routes/tickets.ts). Empty = HR (ADMIN_EMAIL) gets those tickets too.
  techEmail: (process.env.TECH_EMAIL ?? "").trim().toLowerCase(),
  // Digitory's back office, for the nightly reconcile (lib/digitory.ts, lib/reconRuns.ts): the owner's login and
  // account. The nightly job runs only with RECON_NIGHTLY=on (set on the live server alone) and an email.
  digitory: {
    apiUrl: (process.env.DIGITORY_API_URL || "https://rms-api.digitory.com").replace(/\/+$/, ""),
    email: (process.env.DIGITORY_EMAIL ?? "").trim(),
    password: process.env.DIGITORY_PASSWORD ?? "",
    accountId: Number(process.env.DIGITORY_ACCOUNT_ID || 18),
  },
  reconNightly: process.env.RECON_NIGHTLY === "on" && !!(process.env.DIGITORY_EMAIL ?? "").trim(),
  // Who is emailed when the nightly fetch fails three times. Default: the tech person, else the admin.
  reconAlertEmail: (process.env.RECON_ALERT_EMAIL || process.env.TECH_EMAIL || process.env.ADMIN_EMAIL || "").trim(),
  // A Google Chat space told each night whether the reconcile ran (a webhook link: anyone with it can post there).
  reconChatWebhook: (process.env.RECON_GCHAT_WEBHOOK ?? "").trim(),
  // Each new ticket is emailed to its team's inbox (routes/tickets.ts) from the SMTP mailbox below (lib/mail.ts).
  // Empty inbox = no email for that kind of ticket; empty SMTP_HOST = no email at all.
  ticketInbox: { TECHNICAL: (process.env.TICKET_EMAIL_TECH ?? "").trim(), HR_BENEFITS: (process.env.TICKET_EMAIL_HR ?? "").trim() },
  ticketCc: (process.env.TICKET_EMAIL_CC ?? "").trim(), // copied on every ticket email; comma-separated, empty = none
  // Phone sign-in codes are sent from this WhatsApp Business number with this approved template (lib/whatsapp.ts).
  whatsapp: {
    apiUrl: process.env.WHATSAPP_API_URL || "https://graph.facebook.com/v21.0",
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID ?? "",
    token: process.env.WHATSAPP_ACCESS_TOKEN ?? "",
    templateName: process.env.WHATSAPP_TEMPLATE_NAME ?? "",
    templateLanguage: process.env.WHATSAPP_TEMPLATE_LANGUAGE || "en",
  },
  smtp: {
    host: process.env.SMTP_HOST ?? "",
    port: Number(process.env.SMTP_PORT || 465),
    user: process.env.SMTP_USER ?? "",
    pass: process.env.SMTP_PASS ?? "",
  },
  // Testing-phase tools in the admin dashboard (the "Update balance" tab).
  // Leave unset in production: the tab disappears and its endpoint 404s.
  testTools: process.env.ENABLE_TEST_TOOLS === "true",
  adminSessionTtlHours: Number(process.env.ADMIN_SESSION_TTL_HOURS ?? 12),

  // Server screen (/cashier): one password per outlet, CASHIER_PASSWORD_<OUTLET> (CASHIER_PASSWORD_TOIT_INDIRANAGAR,
  // CASHIER_PASSWORD_TOIT_MAHADEVAPURA, CASHIER_PASSWORD_TOIT_PUNE). The password a screen signs in with decides which outlet it shows; an outlet
  // without one has no screen. Changing an outlet's password signs out that outlet's screens only (see lib/jwt.ts).
  cashierPasswords: readCashierPasswords(OUTLET_NAMES),
  cashierSessionTtlDays: Number(process.env.CASHIER_SESSION_TTL_DAYS ?? 14),
};
