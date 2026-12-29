// Turns one activity-log row into a sentence an HR person can read: no routes, no status codes, no jargon.
// The facts it uses (names, counts, a label like "New joiners") are put in the row's `detail` by the admin
// routes when the action happens (see setLog in lib/eventLog.ts). A row for an event this file doesn't know
// returns null and simply isn't shown.

type Facts = Record<string, unknown>;

const plural = (n: unknown, one: string, many = `${one}s`) => `${Number(n)} ${Number(n) === 1 ? one : many}`;
const money = (n: unknown) => `₹${Number(n).toLocaleString("en-IN")}`;
const has = (n: unknown) => n !== undefined && n !== null && Number(n) > 0;
const person = (d: Facts) => (d.name ? `${d.name} (wallet ${d.employeeCode})` : `wallet ${d.employeeCode}`);
const which = (d: Facts) => (d.category ? ` - ${d.category}` : "");

// For each kind of admin action: [the sentence when it worked, the sentence when it was tried and didn't].
const EVENTS: Record<string, (d: Facts) => [string, string]> = {
  "POST /api/admin/login": () => ["Signed in to the admin portal with the password", "Tried to sign in to the admin portal with a password"],
  "POST /api/admin/google": (d) =>
    d.role === "tech"
      ? ["The tech person signed in to the Tickets page with Google", "The tech person tried to sign in with Google"]
      : ["Signed in to the admin portal with Google", "Tried to sign in to the admin portal with Google"],

  "POST /api/admin/tickets/:id/messages": (d) => [`Replied to ticket #${d.number} from ${person(d)}`, `Tried to reply to a ticket${d.number ? ` (#${d.number})` : ""}`],
  "POST /api/admin/tickets/:id/resolve": (d) => [`Marked ticket #${d.number} from ${person(d)} as resolved`, `Tried to resolve a ticket${d.number ? ` (#${d.number})` : ""}`],
  "POST /api/admin/tickets/:id/move": (d) => [`Sent ticket #${d.number} from ${person(d)} to ${d.to}`, `Tried to send a ticket to the other team${d.number ? ` (#${d.number})` : ""}`],
  "POST /api/admin/password": () => ["Set a new admin password", "Tried to set a new admin password"],

  "POST /api/admin/test/update-balance": (d) => [
    `Changed balances from an uploaded file (testing tool)${has(d.updated) ? `: ${plural(d.updated, "employee")}` : ""}`,
    "Tried to change balances from an uploaded file (testing tool)",
  ],

  "POST /api/admin/employees/:employeeCode/revoke-balance": (d) => {
    const extras = [
      has(d.signedOut) ? `signed them out of the app on ${plural(d.signedOut, "device")}` : "",
      has(d.vouchersCancelled) ? `cancelled ${plural(d.vouchersCancelled, "voucher")}` : "",
    ].filter(Boolean);
    return [
      `Revoked ${d.revoked !== undefined ? money(d.revoked) : "the remaining balance"} from ${person(d)} for this month${extras.length ? ` and ${extras.join(" and ")}` : ""}`,
      `Tried to revoke the balance of ${person(d)}`,
    ];
  },
  "POST /api/admin/employees/:employeeCode/undo-revoke": (d) => [
    `Gave back the revoked balance of ${person(d)}${d.remaining !== undefined ? ` - ${money(d.remaining)} is available again` : ""}${has(d.vouchersRestored) ? ` and ${plural(d.vouchersRestored, "voucher")} work again` : ""}`,
    `Tried to give back the revoked balance of ${person(d)}`,
  ],

  "GET /api/admin/employees/export": (d) => [
    `Downloaded the employee list${which(d)}${has(d.count) ? ` (${plural(d.count, "employee")})` : ""}`,
    `Tried to download the employee list${which(d)}`,
  ],
  "POST /api/admin/employees/import": (d) => {
    const parts = [
      plural(d.total, "row"),
      has(d.created) ? `${Number(d.created)} new` : "",
      has(d.updated) ? `${Number(d.updated)} updated` : "",
      has(d.errors) ? `${Number(d.errors)} could not be saved` : "",
      has(d.leavers) ? `${plural(d.leavers, "person", "people")} marked as left` : "",
      has(d.revokedCount) ? `${plural(d.revokedCount, "balance")} revoked` : "",
    ].filter(Boolean);
    return [`Imported the employee list${which(d)}: ${parts[0]}${parts.length > 1 ? " - " + parts.slice(1).join(", ") : ""}`, `Tried to import the employee list${which(d)}`];
  },

  "POST /api/admin/recon-runs/fetch": (d) => [
    `Fetched Digitory's discount report for ${d.day} and checked it against Treat: ${Number(d.matched ?? 0)} matched, ${Number(d.needsLook ?? 0)} need a look, ${Number(d.noOtp ?? 0)} without an OTP, ${Number(d.missing ?? 0)} missing from Digitory`,
    `Tried to fetch Digitory's discount report for ${d.day ?? "a day"}`,
  ],

  "POST /api/admin/reconcile": (d) =>
    d.matched !== undefined
      ? [
          `Checked a Digitory discount report${d.from && d.to ? ` (${d.from} to ${d.to})` : ""} against Treat: ${Number(d.matched)} matched, ${Number(d.needsLook ?? 0)} need a look, ${Number(d.noOtp ?? 0)} without an OTP, ${Number(d.missing ?? 0)} missing from Digitory`,
          "Tried to check a Digitory discount report against Treat",
        ]
      : [
          // runs from before the discount report (the old ledger upload)
          `Checked a Digitory ledger against the payments${d.reconciled !== undefined ? `: ${Number(d.reconciled)} matched, ${Number(d.unreconciled ?? 0)} did not` : ""}`,
          "Tried to check a Digitory ledger against the payments",
        ],
};

// Why something didn't work, in plain words. Anything unlisted gets a generic line, never a code.
const PROBLEMS: Record<string, string> = {
  invalid_password: "The password was wrong.",
  too_many_attempts: "Too many wrong passwords in a row, so password sign-in is locked for a while.",
  password_not_set: "No admin password has been set yet.",
  invalid_google_token: "Google couldn't confirm who was signing in.",
  not_an_admin: "That Google account isn't the admin's.",
  password_too_short: "The new password was too short (it needs at least 10 characters).",
  employee_not_found: "No employee has that wallet number.",
  not_revoked: "That balance had not been revoked this month.",
  import_rejected: "Some rows in the file had missing or wrong details, so nothing was imported.",
  invalid_rows: "The file wasn't filled in correctly, so nothing was changed.",
  invalid_body: "The request wasn't filled in correctly, so nothing was changed.",
  invalid_query: "The request wasn't filled in correctly, so nothing was downloaded.",
  unknown_wallets: "Some wallet numbers in the file don't exist, so nothing was changed.",
  not_found: "That tool isn't switched on.",
};

export function describeActivity(event: string, detail: unknown, status: number, error: string | null) {
  const make = EVENTS[event];
  if (!make) return null;
  const ok = status < 400;
  const [did, tried] = make((detail && typeof detail === "object" ? detail : {}) as Facts);
  return { what: ok ? did : tried, ok, problem: ok ? null : (error && PROBLEMS[error]) || "Something went wrong." };
}
