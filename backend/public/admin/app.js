const TOKEN_KEY = "toit_admin_token";

function getToken() { return localStorage.getItem(TOKEN_KEY); }
function setToken(t) { localStorage.setItem(TOKEN_KEY, t); }
function clearToken() { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(ROLE_KEY); }
// "admin" (HR, the whole dashboard) or "tech" (the tech person: the Tickets page only).
const ROLE_KEY = "toit_admin_role";
const isTech = () => localStorage.getItem(ROLE_KEY) === "tech";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// Display only: "₹5,000" (no .00 for whole rupees), "₹1,234.50" otherwise.
function money(n) {
  const v = Number(n);
  return `₹${v.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`;
}
// Display only: "2026-12-01..." -> "01 Dec 2026".
function dateOnly(iso) {
  if (!iso) return "—";
  const [y, m, d] = String(iso).slice(0, 10).split("-");
  return MONTHS[m - 1] && d ? `${d} ${MONTHS[m - 1]} ${y}` : String(iso);
}

async function api(path, options = {}) {
  const res = await fetch(`/api/admin${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${getToken()}`,
      ...(options.headers || {}),
    },
  });
  if (res.status === 401) {
    clearToken();
    showLogin();
    throw new Error("unauthorized");
  }
  if (!res.ok) {
    let body = null;
    try {
      body = await res.json();
    } catch {
      // response wasn't JSON - body stays null, caller falls back to a generic message
    }
    const err = new Error(body?.message || `request failed: ${res.status}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return res.json();
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}

// ---------------- Table cells (look only) ----------------
const xlDate = (s) => (s ? String(s).replace(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/, "$1 $2 $3") : "—"); // Excel "01-Dec-2026"
const istDay = (iso) => dateOnly(new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }));
const istClock = (iso) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true });
const attr = (s) => escapeHtml(s).replace(/"/g, "&quot;"); // escapeHtml leaves quotes alone
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Two lines: main text over a secondary line (both plain text, full text on hover when cut short).
const stack = (main, sub, cls = "") =>
  `<div class="stack ${cls}"><span class="main" title="${attr(main)}">${escapeHtml(main)}</span><span class="sub" title="${attr(sub)}">${escapeHtml(sub)}</span></div>`;

// Initials avatar (soft warm tint picked from the name) + name + "#2104" (+ extra, already-escaped html) under it.
function person(name, code, extraHtml = "") {
  const n = String(name ?? "—");
  const words = n.trim().split(/\s+/).filter(Boolean);
  const ini = ((words[0]?.[0] ?? "?") + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase();
  let h = 0;
  for (const ch of n) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const sub = [code ? `#${escapeHtml(code)}` : "", extraHtml].filter(Boolean).join(" · ");
  return `<div class="person"><span class="avatar av-${h % 8}" aria-hidden="true">${escapeHtml(ini)}</span>` +
    `<div class="stack"><span class="main" title="${attr(n)}">${escapeHtml(n)}</span>${sub ? `<span class="sub">${sub}</span>` : ""}</div></div>`;
}

const chipWithReason = (cls, label, reason) =>
  `<div class="stack"><span class="pill ${cls}">${escapeHtml(label)}</span>${reason ? `<span class="sub reason">${escapeHtml(reason)}</span>` : ""}</div>`;

// The first column stays put when a wide table scrolls sideways; this adds its soft edge shadow once it has.
document.addEventListener("scroll", (ev) => {
  const w = ev.target;
  if (w.classList?.contains("table-wrap")) w.classList.toggle("is-scrolled", w.scrollLeft > 0);
}, true);

// A table that fits needs no sideways scroll box, so it gets .fits (overflow visible) and its header can stick
// under the top bar while the page scrolls. Measured, so a table that doesn't fit scrolls instead of being cut.
function markFits() {
  for (const w of document.querySelectorAll(".table-wrap")) {
    w.classList.remove("fits");
    if (w.offsetParent) w.classList.toggle("fits", w.scrollWidth <= w.clientWidth);
  }
}
new ResizeObserver(() => requestAnimationFrame(markFits)).observe(document.body); // rows, page switches, window size

const loginScreen = document.getElementById("login-screen");
const dashboardScreen = document.getElementById("dashboard-screen");

function showLogin() {
  if (typeof showSignInForm === "function") showSignInForm();
  loginScreen.classList.remove("hidden");
  dashboardScreen.classList.add("hidden");
}

function showDashboard() {
  loginScreen.classList.add("hidden");
  dashboardScreen.classList.remove("hidden");
  document.body.classList.toggle("tech-mode", isTech());
  document.querySelector(".brand-title").textContent = isTech() ? "Tech support" : "Admin";
  if (isTech()) {
    openPage("tickets");
    return;
  }
  openPage("employees"); // not whatever page a tech sign-in left open in this tab
  loadEmployees();
  loadRosterChanges();
  loadTicketCount();
}

// ---------------- Login ----------------

const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");
const loginButton = document.getElementById("login-button");

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.classList.add("hidden");
  loginButton.disabled = true;
  loginButton.textContent = "Signing in...";
  try {
    const password = document.getElementById("login-password").value;
    const res = await fetch("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const body = await res.json();
    if (!res.ok) {
      if (body.error === "password_not_set") {
        loginError.textContent = "No password yet. Use \"Sign in with Google\" below to set one.";
      } else if (res.status === 429) {
        const hours = Math.max(1, Math.ceil((body.retryAfterSeconds || 28800) / 3600));
        loginError.textContent = `Too many wrong attempts. Try again in about ${hours} hour${hours === 1 ? "" : "s"}, or sign in with Google.`;
      } else if (body.attemptsLeft === 0) {
        loginError.textContent = "Incorrect password. Too many attempts: sign-in is locked for 8 hours.";
      } else {
        loginError.textContent = `Incorrect password.${typeof body.attemptsLeft === "number" ? ` ${body.attemptsLeft} attempt${body.attemptsLeft === 1 ? "" : "s"} left.` : ""}`;
      }
      loginError.classList.remove("hidden");
      return;
    }
    setToken(body.token);
    localStorage.setItem(ROLE_KEY, "admin");
    showDashboard();
  } catch {
    loginError.textContent = "Couldn't reach the server. Check your connection.";
    loginError.classList.remove("hidden");
  } finally {
    loginButton.disabled = false;
    loginButton.textContent = "Sign in";
  }
});

// ---------------- Google sign-in (the admin's own email only) + her password ----------------

const passwordForm = document.getElementById("password-form");
const passwordError = document.getElementById("password-error");
const passwordCancel = document.getElementById("password-cancel");

// Swaps the login card between "sign in" and "choose a password".
function showPasswordForm(cancellable) {
  loginScreen.classList.remove("hidden");
  dashboardScreen.classList.add("hidden");
  for (const el of [loginForm, document.querySelector(".or"), document.getElementById("google-button")]) el.classList.add("hidden");
  document.getElementById("login-subtitle").classList.add("hidden");
  passwordForm.classList.remove("hidden");
  passwordCancel.classList.toggle("hidden", !cancellable);
  passwordForm.reset();
  passwordError.classList.add("hidden");
}

function showSignInForm() {
  passwordForm.classList.add("hidden");
  document.getElementById("login-subtitle").classList.remove("hidden");
  for (const el of [loginForm, document.querySelector(".or"), document.getElementById("google-button")]) el.classList.remove("hidden");
}

// "Forgot your password?" was clicked: the Google sign-in that follows goes
// straight to choosing a new password instead of into the dashboard.
let resetMode = false;
document.getElementById("forgot-link").addEventListener("click", (e) => {
  e.preventDefault();
  resetMode = true;
  loginError.textContent = "Sign in with Google below to choose a new password.";
  loginError.classList.remove("hidden");
});

async function onGoogleCredential(response) {
  loginError.classList.add("hidden");
  try {
    const res = await fetch("/api/admin/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: response.credential }),
    });
    const body = await res.json();
    if (!res.ok) {
      loginError.textContent = res.status === 403 ? "This Google account is not allowed to use the admin dashboard." : "Google sign-in failed. Try again.";
      loginError.classList.remove("hidden");
      return;
    }
    setToken(body.token);
    localStorage.setItem(ROLE_KEY, body.role === "tech" ? "tech" : "admin");
    if (body.role === "tech" || body.googleOnly) { resetMode = false; return showDashboard(); } // Google every time, no password
    if (body.passwordSet && !resetMode) showDashboard();
    else showPasswordForm(false);
    resetMode = false;
  } catch {
    loginError.textContent = "Couldn't reach the server. Check your connection.";
    loginError.classList.remove("hidden");
  }
}

async function initGoogleButton() {
  try {
    const { googleClientId, testTools } = await (await fetch("/api/admin/config")).json();
    // HIDDEN on request (2026-12-03) until the admin asks to unhide: uncomment the next line to show "Update balance" again.
    // if (testTools) document.getElementById("nav-update-balance").classList.remove("hidden");
    // The Google script loads async; wait for it.
    for (let i = 0; i < 50 && !window.google?.accounts?.id; i++) await new Promise((r) => setTimeout(r, 100));
    if (!window.google?.accounts?.id) return;
    google.accounts.id.initialize({ client_id: googleClientId, callback: onGoogleCredential });
    google.accounts.id.renderButton(document.getElementById("google-button"), { theme: "outline", size: "large", text: "signin_with", width: 336 });
  } catch {
    // no Google button: password sign-in still works
  }
}
initGoogleButton();

passwordForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const pw = document.getElementById("new-password").value;
  const show = (msg) => { passwordError.textContent = msg; passwordError.classList.remove("hidden"); };
  if (pw.length < 10) return show("Use at least 10 characters.");
  if (pw !== document.getElementById("new-password2").value) return show("The two passwords don't match.");
  try {
    await api("/password", { method: "POST", body: JSON.stringify({ password: pw }) });
    showSignInForm();
    showDashboard();
  } catch {
    show("Couldn't save the password. Try again.");
  }
});

passwordCancel.addEventListener("click", () => { showSignInForm(); showDashboard(); });
document.getElementById("password-open").addEventListener("click", () => showPasswordForm(true));

document.getElementById("logout-button").addEventListener("click", () => {
  clearToken();
  showLogin();
});

// ---------------- Sidebar navigation ----------------

const sidebar = document.getElementById("sidebar");

function openPage(name) {
  document.querySelectorAll(".nav-item[data-page]").forEach((b) => b.classList.toggle("active", b.dataset.page === name));
  document.querySelectorAll(".page").forEach((p) => p.classList.toggle("hidden", p.id !== `page-${name}`));
  sidebar.classList.remove("open");
  if (name === "tickets") showTicketList();
  requestAnimationFrame(markFits);
}

document.querySelectorAll(".nav-item[data-page]").forEach((btn) => {
  btn.addEventListener("click", () => openPage(btn.dataset.page));
});

document.getElementById("sidebar-toggle").addEventListener("click", () => {
  sidebar.classList.toggle("open");
});

// ---------------- Tickets ----------------
// Employees raise them from the app's Help tab. HR sees HR & Benefits Queries, the tech person Technical Issues
// (backend/src/routes/tickets.ts decides). Replies are shown to the employee as "HR team" / "Tech support".

const TICKET_TYPES = { HR_BENEFITS: "HR & Benefits Query", TECHNICAL: "Technical Issue" };
const TICKET_STATUS = {
  OPEN: '<span class="pill pill-warning">Open</span>',
  ANSWERED: '<span class="pill pill-success">Answered</span>',
  RESOLVED: '<span class="pill">Resolved</span>',
};
let ticketStatus = "open";
let currentTicket = null;
let ticketsGen = 0;

function istTime(iso) {
  return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
}

function showTicketCount(n) {
  const badge = document.getElementById("tickets-count");
  badge.textContent = n;
  badge.classList.toggle("hidden", !n);
}

async function loadTicketCount() {
  try {
    showTicketCount((await api("/tickets?status=open")).openCount);
  } catch {
    // the count is a nicety: leave it as it is
  }
}

async function loadTickets() {
  const gen = ++ticketsGen;
  const data = await api(`/tickets?status=${ticketStatus}`);
  if (gen !== ticketsGen) return;
  showTicketCount(data.openCount);
  document.getElementById("tickets-body").innerHTML = data.tickets
    .map(
      (t) => `<tr data-id="${attr(t.id)}"><td class="num soft">${t.number}</td><td>${person(t.employee.name, t.employee.employeeCode)}</td>` +
        `<td class="subject">${escapeHtml(t.subject)}</td><td><span class="tag">${escapeHtml(TICKET_TYPES[t.category])}</span></td>` +
        `<td>${TICKET_STATUS[t.status]}</td><td class="soft">${escapeHtml(istTime(t.updatedAt))}</td></tr>`
    )
    .join("");
  document.getElementById("tickets-total").textContent = plural(data.tickets.length, "ticket");
  document.getElementById("tickets-empty").classList.toggle("hidden", data.tickets.length > 0);
}

function showTicketList() {
  currentTicket = null;
  document.getElementById("ticket-reply").value = ""; // a draft must never follow HR to another employee's ticket
  document.getElementById("ticket-panel").classList.add("hidden");
  document.getElementById("tickets-list-panel").classList.remove("hidden");
  loadTickets().catch(() => {});
}

async function openTicket(id) {
  const { ticket } = await api(`/tickets/${encodeURIComponent(id)}`);
  if (currentTicket?.id !== ticket.id) document.getElementById("ticket-reply").value = "";
  currentTicket = ticket;
  document.getElementById("tickets-list-panel").classList.add("hidden");
  document.getElementById("ticket-panel").classList.remove("hidden");
  document.getElementById("ticket-title").textContent = `#${ticket.number} · ${ticket.subject}`;
  document.getElementById("ticket-meta").innerHTML =
    `${escapeHtml(ticket.employee.name)} (wallet ${escapeHtml(ticket.employee.employeeCode)}) · ${TICKET_TYPES[ticket.category]} · ${TICKET_STATUS[ticket.status]}`;
  document.getElementById("ticket-thread").innerHTML = ticket.messages
    .map((m) => {
      const team = m.from !== "employee";
      return `<div class="ticket-msg${team ? " from-team" : ""}"><div class="ticket-msg-head"><b>${escapeHtml(team ? m.from : ticket.employee.name)}</b><span>${escapeHtml(istTime(m.createdAt))}</span></div>` +
        `<div class="ticket-msg-body">${escapeHtml(m.body)}</div></div>`;
    })
    .join("");
  document.getElementById("ticket-resolve").classList.toggle("hidden", ticket.status === "RESOLVED");
  document.querySelector("#ticket-move span").textContent = ticket.category === "HR_BENEFITS" ? "Send to Tech support" : "Send to HR";
  document.getElementById("ticket-error").classList.add("hidden");
}

function ticketError(msg) {
  const el = document.getElementById("ticket-error");
  el.textContent = msg;
  el.classList.remove("hidden");
}

// One ticket action at a time; the buttons stay disabled until it is done.
async function ticketAction(fn) {
  const buttons = document.querySelectorAll(".ticket-actions button");
  buttons.forEach((b) => (b.disabled = true));
  try {
    await fn();
    loadTicketCount();
  } catch (err) {
    if (err.message !== "unauthorized") ticketError(err.status === 404 ? "This ticket is no longer with your team." : "That didn't work. Try again.");
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
}

document.getElementById("tickets-body").addEventListener("click", (e) => {
  const row = e.target.closest("tr[data-id]");
  if (row) openTicket(row.dataset.id).catch(() => {});
});
document.querySelectorAll("#tickets-filter .subtab").forEach((btn) =>
  btn.addEventListener("click", () => {
    ticketStatus = btn.dataset.status;
    document.querySelectorAll("#tickets-filter .subtab").forEach((b) => b.classList.toggle("active", b === btn));
    loadTickets().catch(() => {});
  })
);
document.getElementById("ticket-back").addEventListener("click", showTicketList);
document.getElementById("ticket-send").addEventListener("click", () =>
  ticketAction(async () => {
    const box = document.getElementById("ticket-reply");
    const message = box.value.trim();
    if (!message) return ticketError("Write a reply first.");
    await api(`/tickets/${encodeURIComponent(currentTicket.id)}/messages`, { method: "POST", body: JSON.stringify({ message }) });
    box.value = "";
    await openTicket(currentTicket.id);
  })
);
document.getElementById("ticket-resolve").addEventListener("click", () =>
  ticketAction(async () => {
    await api(`/tickets/${encodeURIComponent(currentTicket.id)}/resolve`, { method: "POST" });
    await openTicket(currentTicket.id);
  })
);
document.getElementById("ticket-move").addEventListener("click", () =>
  ticketAction(async () => {
    await api(`/tickets/${encodeURIComponent(currentTicket.id)}/move`, { method: "POST" });
    showTicketList();
  })
);
// The count next to "Tickets" keeps up while the dashboard is open.
setInterval(() => {
  if (getToken() && !dashboardScreen.classList.contains("hidden")) loadTicketCount();
}, 60 * 1000);

// ---------------- Activity log ----------------
// One plain sentence per admin action, written by the server (backend/src/lib/activityText.ts).

const eventsBody = document.getElementById("events-body");
let eventsGen = 0; // a slower, older request must not overwrite a newer one

function eventRow(e) {
  const result = e.ok ? '<span class="pill pill-success">Done</span>' : chipWithReason("pill-warning", "Didn't work", e.problem);
  return `<tr><td class="when">${stack(istDay(e.at), istClock(e.at))}</td><td class="what">${escapeHtml(e.what)}</td><td class="log-result">${result}</td></tr>`;
}

async function loadEvents() {
  const gen = ++eventsGen;
  const params = new URLSearchParams({ days: document.getElementById("events-days").value });
  const search = document.getElementById("events-search").value.trim();
  if (search) params.set("search", search);
  const data = await api(`/events?${params}`);
  if (gen !== eventsGen) return;
  eventsBody.innerHTML = data.events.map(eventRow).join("");
  document.getElementById("events-count").textContent = `${data.events.length} ${data.events.length === 1 ? "entry" : "entries"}`;
  document.getElementById("events-empty").classList.toggle("hidden", data.events.length > 0);
}

let eventsTimer;
const reloadEventsSoon = () => { clearTimeout(eventsTimer); eventsTimer = setTimeout(() => loadEvents(), 300); };
document.querySelector('.nav-item[data-page="events"]').addEventListener("click", () => loadEvents());
document.getElementById("events-search").addEventListener("input", reloadEventsSoon);
document.getElementById("events-days").addEventListener("change", () => loadEvents());

// ---------------- Update balance (testing only) ----------------

let balanceRows = null;
const balanceFileInput = document.getElementById("balance-file-input");
const balanceRunButton = document.getElementById("balance-run-button");
const balanceError = document.getElementById("balance-error");

function showBalanceError(msg) { balanceError.textContent = msg; balanceError.classList.remove("hidden"); }

balanceFileInput.addEventListener("change", () => {
  const file = balanceFileInput.files?.[0];
  balanceError.classList.add("hidden");
  balanceRunButton.disabled = true;
  balanceRows = null;
  if (!file) return;
  document.getElementById("balance-filename").textContent = file.name;
  readExcelRows(file).then(
    (rows) => {
      // Headers matched case-insensitively: wallet, new_balance
      const pick = (row, name) => Object.entries(row).find(([k]) => k.toLowerCase().replace(/\s+/g, "_") === name)?.[1] ?? "";
      balanceRows = rows.map((r) => ({ wallet: pick(r, "wallet"), new_balance: String(pick(r, "new_balance")).replace(/,/g, "") }));
      if (balanceRows.length === 0) return showBalanceError("No rows found in this file.");
      const bad = balanceRows.map((r, i) => (r.wallet && r.new_balance !== "" ? null : i + 2)).filter(Boolean);
      if (bad.length) { balanceRows = null; return showBalanceError(`Both wallet and new_balance are needed. Check row${bad.length === 1 ? "" : "s"}: ${bad.slice(0, 20).join(", ")}`); }
      balanceRunButton.disabled = false;
    },
    () => showBalanceError("Couldn't read that file - make sure it's a valid Excel file (.xlsx).")
  );
});

balanceRunButton.addEventListener("click", async () => {
  if (!balanceRows) return;
  balanceError.classList.add("hidden");
  balanceRunButton.disabled = true;
  try {
    const data = await api("/test/update-balance", { method: "POST", body: JSON.stringify({ rows: balanceRows }) });
    document.getElementById("balance-empty").classList.add("hidden");
    document.getElementById("balance-body").innerHTML = data.results
      .map((r) => `<tr><td>${escapeHtml(r.wallet)}</td><td>${escapeHtml(r.name)}</td><td>${money(r.used)}</td><td>${money(r.newBalance)}</td></tr>`)
      .join("");
    loadEmployees();
  } catch (err) {
    const b = err.body;
    if (b?.error === "unknown_wallets") showBalanceError(`Nothing updated. These wallets don't exist: ${b.wallets.slice(0, 20).join(", ")}`);
    else if (b?.error === "invalid_rows") showBalanceError("Nothing updated. Check these rows:\n" + b.issues.slice(0, 20).map((i) => `Row ${i.row}: ${i.field} ${i.message}`).join("\n"));
    else showBalanceError("Update failed - check your connection and try again.");
  } finally {
    balanceRunButton.disabled = false;
  }
});

// ---------------- Employees ----------------

let allEmployees = [];

async function loadEmployees() {
  const data = await api("/employees");
  allEmployees = data.employees;
  renderEmployees(allEmployees);
  if (typeof renderRevoke === "function") renderRevoke();
}

// Active / Leaving 31 Dec / Revoked (same "revoked" test as the Revoke page).
function statusCell(e) {
  const lwd = e.lastWorkingDay ? dateOnly(e.lastWorkingDay).slice(0, 6) : "";
  if (e.revokedAt && e.remaining === 0) return chipWithReason("pill-danger", "Revoked", lwd && `Last day ${lwd}`);
  if (lwd) {
    const gone = String(e.lastWorkingDay).slice(0, 10) < new Date().toISOString().slice(0, 10);
    return `<span class="pill pill-warning">${gone ? "Left" : "Leaving"} ${lwd}</span>`;
  }
  return '<span class="pill pill-active">Active</span>';
}

// Remaining money with a slim bar under it: how much of the allowance is used.
function remainingCell(e) {
  const pct = e.allowance > 0 ? Math.min(100, Math.max(0, Math.round((e.used / e.allowance) * 100))) : 0;
  return `<div class="remain"><span class="strong">${money(e.remaining)}</span>` +
    `<span class="meter${pct > 90 ? " hot" : ""}" title="${pct}% of the allowance used"><i style="width:${pct}%"></i></span></div>`;
}

function renderEmployees(list) {
  const body = document.getElementById("employees-body");
  const empty = document.getElementById("employees-empty");
  const total = allEmployees.length;
  document.getElementById("employees-count").textContent =
    list.length === total ? plural(total, "employee") : `${list.length} of ${plural(total, "employee")}`;
  body.innerHTML = "";
  if (list.length === 0) {
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");
  for (const e of list) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="sticky-col">${person(e.name, e.employeeCode)}</td>
      <td>${statusCell(e)}</td>
      <td>${stack(e.email ?? "—", e.phone || "No phone")}</td>
      <td>${stack(e.roleName ?? "—", e.homeOutlet ?? "—")}</td>
      <td>${stack(dateOnly(e.dateOfJoining), e.grade ? `Grade ${e.grade}` : "No grade")}</td>
      <td class="num">${stack(e.walletLimit != null ? money(e.walletLimit) : "—", e.otpEnabled ? "OTP on" : "OTP off")}</td>
      <td>${stack(dateOnly(e.walletValidFrom), dateOnly(e.walletValidTo))}</td>
      <td class="num">${money(e.allowance)}</td>
      <td class="num">${money(e.used)}</td>
      <td class="num">${remainingCell(e)}</td>
    `;
    body.appendChild(tr);
  }
}

const employeesSearch = document.getElementById("employees-search");

// Digits search wallet numbers, anything else searches names.
function applyEmployeeSearch() {
  const q = employeesSearch.value.trim().toLowerCase();
  const field = /^\d+$/.test(q) ? "employeeCode" : "name";
  renderEmployees(q ? allEmployees.filter((emp) => emp[field].toLowerCase().includes(q)) : allEmployees);
}

employeesSearch.addEventListener("input", applyEmployeeSearch);

// ---------------- Dialog ----------------

// Our own confirm box (the browser's looks out of place). Resolves true on the
// confirm button, false on Cancel, Escape or a click outside. `facts` is a list
// of [label, value] pairs shown as a small summary. cancelLabel: null = no Cancel.
function showDialog({ title, message, facts = [], confirmLabel = "OK", cancelLabel = "Cancel", danger = false }) {
  const root = document.getElementById("dialog");
  document.getElementById("dialog-title").textContent = title;
  document.getElementById("dialog-message").textContent = message;
  const factsEl = document.getElementById("dialog-facts");
  factsEl.innerHTML = "";
  for (const [label, value] of facts) {
    const row = document.createElement("div");
    const dt = document.createElement("dt"); dt.textContent = label;
    const dd = document.createElement("dd"); dd.textContent = value;
    row.append(dt, dd);
    factsEl.append(row);
  }
  factsEl.classList.toggle("hidden", facts.length === 0);
  root.classList.toggle("danger", danger);
  const ok = document.getElementById("dialog-ok");
  const cancel = document.getElementById("dialog-cancel");
  ok.textContent = confirmLabel;
  cancel.textContent = cancelLabel ?? "";
  cancel.classList.toggle("hidden", cancelLabel === null);
  root.classList.remove("hidden");
  ok.focus();

  return new Promise((resolve) => {
    const done = (value) => {
      root.classList.add("hidden");
      ok.removeEventListener("click", onOk);
      cancel.removeEventListener("click", onCancel);
      root.removeEventListener("mousedown", onBackdrop);
      document.removeEventListener("keydown", onKey);
      resolve(value);
    };
    const onOk = () => done(true);
    const onCancel = () => done(false);
    const onBackdrop = (ev) => { if (ev.target === root) done(false); };
    const onKey = (ev) => { if (ev.key === "Escape") done(false); };
    ok.addEventListener("click", onOk);
    cancel.addEventListener("click", onCancel);
    root.addEventListener("mousedown", onBackdrop);
    document.addEventListener("keydown", onKey);
  });
}

// ---------------- Revoke balance ----------------

const revokeSearch = document.getElementById("revoke-search");

function renderRevoke() {
  const q = revokeSearch.value.trim().toLowerCase();
  const body = document.getElementById("revoke-body");
  const empty = document.getElementById("revoke-empty");
  body.innerHTML = "";
  if (!q) {
    empty.textContent = "Type a name or wallet number to find someone.";
    empty.classList.remove("hidden");
    return;
  }
  const matches = allEmployees
    .filter((e) => e.name.toLowerCase().includes(q) || e.employeeCode.toLowerCase().includes(q))
    .slice(0, 25);
  empty.textContent = "Nobody matches that.";
  empty.classList.toggle("hidden", matches.length > 0);
  for (const e of matches) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${person(e.name, e.employeeCode)}</td>
      <td>${e.lastWorkingDay ? dateOnly(e.lastWorkingDay) : '<span class="soft">—</span>'}</td>
      <td class="num">${money(e.used)}</td>
      <td class="num strong">${money(e.remaining)}</td>
      <td class="actions"></td>
    `;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "danger-button";
    btn.textContent = "Revoke balance";
    // Revoked this month and nothing given back since (a re-import can restore it).
    if (e.revokedAt && e.remaining === 0) {
      tr.className = "revoked-row";
      btn.className = "danger-button revoked";
      btn.textContent = "Balance revoked";
      btn.disabled = true;
      tr.lastElementChild.append(btn);
      body.appendChild(tr);
      continue;
    }
    btn.addEventListener("click", async () => {
      const facts = [["Employee", `${e.name} (${e.employeeCode})`]];
      if (e.lastWorkingDay) facts.push(["Last working day", dateOnly(e.lastWorkingDay)]);
      facts.push(["Amount revoked", money(e.remaining)]);
      const go = await showDialog({
        title: "Revoke balance?",
        message: "Their remaining balance for this month becomes ₹0.00 and they are signed out of the app and can't sign in until the balance is unrevoked.",
        facts,
        confirmLabel: "Revoke balance",
        danger: true,
      });
      if (!go) return;
      btn.disabled = true;
      try {
        await api(`/employees/${encodeURIComponent(e.employeeCode)}/revoke-balance`, { method: "POST" });
        await loadEmployees();
        loadRosterChanges();
      } catch (err) {
        if (err.message !== "unauthorized") await showDialog({ title: "Couldn't revoke the balance", message: "Something went wrong. Nothing was changed. Try again.", confirmLabel: "OK", cancelLabel: null });
      }
      renderRevoke();
    });
    tr.lastElementChild.append(btn);
    body.appendChild(tr);
  }
}

revokeSearch.addEventListener("input", renderRevoke);

// ---------------- Import / Export ----------------

// The four lists HR can download (the same sets as the roster-changes panels on the dashboard).
const EXPORT_CATEGORIES = {
  all: { file: "all-employees", hint: "Every active employee with this month's allowance - the template to edit and re-upload." },
  joiners: { file: "new-joiners", hint: "Employees added to the system this month." },
  leavers: { file: "left-this-month", hint: "Employees who were marked as left this month." },
  revoked: { file: "revoked", hint: "Employees whose balance was revoked this month, with the date." },
};
const exportCategory = document.getElementById("export-category");
const exportHint = document.getElementById("export-hint");
const exportMessage = document.getElementById("export-message");
const showExportHint = () => { exportHint.textContent = EXPORT_CATEGORIES[exportCategory.value].hint; exportMessage.classList.add("hidden"); };
exportCategory.addEventListener("change", showExportHint);
showExportHint();

document.getElementById("export-button").addEventListener("click", async () => {
  const category = exportCategory.value;
  const data = await api(`/employees/export?category=${encodeURIComponent(category)}`);
  if (data.employees.length === 0) {
    exportMessage.textContent = "Nobody is in this list right now, so there is nothing to download.";
    exportMessage.classList.remove("hidden");
    return;
  }
  exportMessage.classList.add("hidden");
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.employees), "Employees");
  XLSX.writeFile(wb, `toit-${EXPORT_CATEGORIES[category].file}-${new Date().toISOString().slice(0, 10)}.xlsx`);
});

// One Excel cell as the text the import expects: dates as 08-Oct-2026, numbers
// without a trailing .0, everything trimmed. (The server wants strings.)
// A date cell comes from SheetJS 0.18.5 as local midnight worked out with 1899's time-zone offset: in India
// (+5:21 then, +5:30 now) that is 23:51 the day BEFORE, so getDate() was a day early. Rounding to the nearest
// UTC midnight gives the day Excel shows in any time zone within 12 h of UTC.
// shortcut: assumes date-only cells (a time after about 6 PM would round to the next day); fine for these columns.
function cellToText(v) {
  if (v instanceof Date) {
    const day = new Date(Math.round(v.getTime() / 86400000) * 86400000);
    return `${String(day.getUTCDate()).padStart(2, "0")}-${MONTHS[day.getUTCMonth()]}-${day.getUTCFullYear()}`;
  }
  return v == null ? "" : String(v).trim();
}

// Blank upload templates: just the header row. Uploads match columns by these
// exact names (any order, extra columns ignored), so starting from here avoids typos.
function downloadTemplate(headers, filename) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([headers]), "Sheet1");
  XLSX.writeFile(wb, filename);
}
// Same columns and order as the export (GET /employees/export) and importRowSchema in admin.ts.
const IMPORT_COLUMNS = ["wallet_no", "ref_no", "amount", "limit", "customer_name", "phone_number", "email_id", "enable_otp", "valid_from", "valid_to", "Grade", "DOJ", "Cost Center", "LWD"];
document.getElementById("import-template-button").addEventListener("click", () => downloadTemplate(IMPORT_COLUMNS, "employee-import-template.xlsx"));
document.getElementById("balance-template-button").addEventListener("click", () => downloadTemplate(["wallet", "new_balance"], "update-balance-template.xlsx"));

// First sheet of the workbook -> one object per row, keyed by the header row.
// `sheetRow` is the row number Excel shows (for messages); not enumerable, so it is never uploaded.
async function readExcelRows(file) {
  const wb = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(ws, { defval: "", raw: true, blankrows: false }).map((row) =>
    Object.defineProperty(Object.fromEntries(Object.entries(row).map(([k, v]) => [k.trim(), cellToText(v)])), "sheetRow", { value: row.__rowNum__ + 1 })
  );
}

let importRows = null;

const importFileInput = document.getElementById("import-file-input");
const importFilenameLabel = document.getElementById("import-filename");
const importRunButton = document.getElementById("import-run-button");
const importError = document.getElementById("import-error");

importFileInput.addEventListener("change", () => {
  const file = importFileInput.files?.[0];
  importError.classList.add("hidden");
  importRunButton.disabled = true;
  importRows = null;
  if (!file) return;

  importFilenameLabel.textContent = file.name;

  readExcelRows(file).then(
    (rows) => {
      // A row whose cells were only cleared (Excel keeps it) carries nothing: skip it rather than reject the file.
      importRows = rows.filter((r) => Object.values(r).some((v) => v !== ""));
      if (importRows.length === 0) {
        importError.textContent = "No rows found in this file.";
        importError.classList.remove("hidden");
        return;
      }
      importRunButton.disabled = false;
    },
    () => {
      importError.textContent = "Couldn't read that file - make sure it's a valid Excel file (.xlsx).";
      importError.classList.remove("hidden");
    }
  );
});

importRunButton.addEventListener("click", async () => {
  if (!importRows) return;
  importError.classList.add("hidden");
  importRunButton.disabled = true;
  importRunButton.textContent = "Importing...";
  try {
    const data = await api("/employees/import", { method: "POST", body: JSON.stringify({ rows: importRows }) });
    renderImportResults(data);
    loadEmployees();
    loadRosterChanges();
  } catch (err) {
    if (err.body?.error === "import_rejected") {
      importError.textContent = formatImportProblems(err.body.problems);
    } else {
      importError.textContent = "Import failed - check your connection and try again.";
    }
    importError.classList.remove("hidden");
  } finally {
    importRunButton.disabled = false;
    importRunButton.innerHTML = '<i class="ti ti-upload"></i>Run Import';
  }
});

// One short line per row, numbered as in Excel: "Row 3 (Aditya Singh, wallet 2951): missing Grade, DOJ;
// valid_to, LWD not a date (write like 01-Dec-2026)". Capped: when every row has the same problem, the first 20 show it.
function formatImportProblems(problems) {
  const byRow = new Map();
  for (const p of problems) {
    const raw = p.row ? importRows[p.row - 1] : null;
    const who = [raw?.customer_name, p.wallet_no && `wallet ${p.wallet_no}`].filter(Boolean).join(", ");
    const label = raw ? `Row ${raw.sheetRow}${who ? ` (${who})` : ""}` : "The file";
    if (!byRow.has(label)) byRow.set(label, new Map()); // message -> the cells it applies to
    const entry = byRow.get(label);
    entry.set(p.message, [...(entry.get(p.message) || []), p.field].filter(Boolean));
  }
  const say = (message, fields) => (message === "missing" ? `missing ${fields.join(", ")}` : `${fields.join(", ")} ${message}`.trim());
  const lines = [...byRow].map(([label, e]) => `${label}: ${[...e].map(([m, f]) => say(m, f)).join("; ")}`);
  const more = lines.length > 20 ? `\n…and ${lines.length - 20} more rows.` : "";
  const n = byRow.size === 1 ? "this" : `these ${byRow.size} rows`;
  return `Nothing was imported. Fix ${n} in the file and upload it again:\n${lines.slice(0, 20).join("\n")}${more}`;
}

function renderImportResults(data) {
  const body = document.getElementById("import-body");
  const empty = document.getElementById("import-empty");
  const summary = document.getElementById("import-summary");

  body.innerHTML = "";
  empty.classList.add("hidden");
  summary.classList.remove("hidden");
  document.getElementById("import-created-count").textContent = data.summary.created;
  document.getElementById("import-updated-count").textContent = data.summary.updated;
  document.getElementById("import-error-count").textContent = data.summary.errors;

  for (const r of data.results) {
    const tr = document.createElement("tr");
    const result =
      r.status === "error"
        ? chipWithReason("pill-warning", "Error", r.error)
        : `<span class="pill pill-success">${r.status === "created" ? "Created" : "Updated"}</span>`;
    tr.innerHTML = `
      <td class="sticky-col">${person(r.customer_name ?? "—", r.wallet_no)}</td>
      <td class="log-result">${result}</td>
      <td>${stack(r.email_id ?? "—", r.phone_number || "No phone")}</td>
      <td>${stack(r.ref_no ?? "—", r["Cost Center"] || "—")}</td>
      <td>${stack(xlDate(r.DOJ), r.Grade ? `Grade ${r.Grade}` : "No grade")}</td>
      <td>${r.LWD ? escapeHtml(xlDate(r.LWD)) : '<span class="soft">—</span>'}</td>
      <td class="num">${stack(r.limit != null ? money(r.limit) : "—", r.enable_otp == null ? "OTP not set" : r.enable_otp ? "OTP on" : "OTP off")}</td>
      <td>${stack(xlDate(r.valid_from), xlDate(r.valid_to))}</td>
      <td class="num strong">${r.amount != null ? money(r.amount) : "—"}</td>
    `;
    body.appendChild(tr);
  }
}

// Fetched independently of any import run - this is what makes the panels
// show real data on a plain page load/reload, not just right after someone
// personally clicks "Run Import" in that browser tab.
async function loadRosterChanges() {
  try {
    const data = await api("/employees/roster-changes");
    renderRosterChanges(data);
  } catch {
    // Non-critical - the rest of the dashboard still works if this fails.
  }
}

// The count in a roster card's title ("New Joiners This Month 3").
function titleCount(bodyId, n) {
  const title = document.getElementById(bodyId).closest(".panel").querySelector(".panel-title");
  const badge = title.querySelector(".count-badge") || title.appendChild(document.createElement("span"));
  badge.className = "count-badge";
  badge.textContent = n;
}

function renderRosterChanges(data) {
  const joinersBody = document.getElementById("joiners-body");
  const joinersEmpty = document.getElementById("joiners-empty");
  joinersBody.innerHTML = "";
  joinersEmpty.classList.toggle("hidden", data.joiners.length > 0);
  titleCount("joiners-body", data.joiners.length);
  for (const j of data.joiners) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${person(j.name, j.employeeCode)}</td>`;
    joinersBody.appendChild(tr);
  }

  const leaversBody = document.getElementById("leavers-body");
  const leaversEmpty = document.getElementById("leavers-empty");
  leaversBody.innerHTML = "";
  leaversEmpty.classList.toggle("hidden", data.leavers.length > 0);
  titleCount("leavers-body", data.leavers.length);
  for (const l of data.leavers) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${person(l.name, l.employeeCode)}</td>`;
    leaversBody.appendChild(tr);
  }

  const revoked = data.revoked || [];
  const revokedBody = document.getElementById("revoked-body");
  document.getElementById("revoked-empty").classList.toggle("hidden", revoked.length > 0);
  titleCount("revoked-body", revoked.length);
  revokedBody.innerHTML = "";
  for (const r of revoked) {
    const tr = document.createElement("tr");
    const when = new Date(r.revokedAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    const day = new Date(r.revokedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
    tr.innerHTML = `<td>${person(r.name, r.employeeCode, `<span title="Revoked ${attr(when)}">revoked ${escapeHtml(day)}</span>`)}</td><td class="actions"></td>`;
    const undo = document.createElement("button");
    undo.type = "button";
    undo.className = "secondary-button";
    undo.textContent = "Undo revoke";
    undo.addEventListener("click", async () => {
      const go = await showDialog({
        title: "Undo revoke?",
        message: "Their balance for this month goes back to what it was before the revoke, the vouchers the revoke cancelled work again, and they can sign in to the app again.",
        facts: [["Employee", `${r.name} (${r.employeeCode})`], ["Revoked on", when]],
        confirmLabel: "Undo revoke",
      });
      if (!go) return;
      undo.disabled = true;
      try {
        await api(`/employees/${encodeURIComponent(r.employeeCode)}/undo-revoke`, { method: "POST" });
        await loadEmployees();
        await loadRosterChanges();
      } catch (err) {
        undo.disabled = false;
        if (err.message !== "unauthorized") await showDialog({ title: "Couldn't undo the revoke", message: "Something went wrong. Nothing was changed. Try again.", confirmLabel: "OK", cancelLabel: null });
      }
    });
    tr.lastElementChild.append(undo);
    revokedBody.appendChild(tr);
  }
}

// ---------------- Reconcile ----------------
//
// Digitory's "Discount Report" CSV: a title line ("Discount Report, Toit(Toit - Bengaluru), , From : 01-Nov-2026
// To : 07-Nov-2026, ..."), the header row (Order Number, Date, Time, Employee Name, Discount Name, Discount %,
// Modifiers, Qty, Total Sales, Discount Amount, Discount Reason, Discount Comment, ...), an "Open Discount"
// summary line, then one line per order (Order Number filled in) followed by that order's item lines and a
// "Total Tax" line (Order Number empty), and a closing "Total" line. Only the order lines are sent; the server
// (backend/src/lib/reconcile.ts) matches each one by the Treat OTP in its Discount Comment.

const reportNumber = (v) => {
  const s = String(v ?? "").replace(/,/g, "").trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

function readDiscountReport(rows) {
  const text = (v) => String(v ?? "").trim();
  const headerAt = rows.findIndex((r) => text(r[0]).toLowerCase() === "order number");
  if (headerAt < 0) return { error: "This doesn't look like Digitory's Discount Report: no row starts with \"Order Number\"." };
  const header = rows[headerAt].map((h) => text(h).toLowerCase());
  const col = (name) => header.indexOf(name);
  const missingColumns = ["order number", "date", "discount amount", "discount comment"].filter((n) => col(n) < 0);
  if (missingColumns.length) return { error: `The report is missing these columns: ${missingColumns.join(", ")}.` };
  const cell = (r, name) => (col(name) >= 0 ? text(r[col(name)]) : "");

  const titleCells = rows.slice(0, headerAt).flat().map(text).filter(Boolean);
  const period = titleCells.join(" ").match(/From\s*:\s*(\d{1,2}-[A-Za-z]{3}-\d{4})\s*To\s*:\s*(\d{1,2}-[A-Za-z]{3}-\d{4})/i);
  const outlet = titleCells.find((c) => !/discount report|from\s*:|generated on/i.test(c)) || null;

  const orders = [];
  for (const r of rows.slice(headerAt + 1)) {
    const orderNo = cell(r, "order number");
    if (!/^\d+$/.test(orderNo)) continue; // item lines, "Total Tax", the "Open Discount" summary and the "Total" line
    orders.push({
      orderNo,
      date: cell(r, "date") || undefined,
      time: cell(r, "time") || undefined,
      cashier: cell(r, "employee name") || undefined,
      discountName: cell(r, "discount name") || undefined,
      discountAmount: reportNumber(r[col("discount amount")]),
      totalSales: col("total sales") >= 0 ? reportNumber(r[col("total sales")]) : null,
      discountReason: cell(r, "discount reason") || undefined,
      comment: cell(r, "discount comment") || undefined,
    });
  }
  if (orders.length === 0) return { error: "No orders were found in this report." };
  return { from: period?.[1], to: period?.[2], outlet: outlet || undefined, orders };
}

let reconcileReport = null; // what readDiscountReport found in the chosen file
let reconcileData = null; // the server's answer for it
let reconcileSubtab = "matched";

// One tab per outcome, so each kind of problem can be followed up on its own. [key, tab name, what it means / what to do]
const RECON_TABS = [
  ["matched", "Matched", "The order is for the right bill, the bill was accepted in Treat, and the discount equals what Treat recorded. Nothing to do."],
  ["amountMismatch", "Amount mismatch", "The discount given in Digitory is not what Treat recorded for the bill. Check the bill and correct the discount in Digitory, or find out why the server gave a different amount."],
  ["wrongBill", "Wrong bill", "The OTP is real but belongs to a different bill number in Treat. The server probably typed it against the wrong order."],
  ["twoOutlets", "Bill at two outlets", "This bill number is in Treat at more than one outlet. The OTP points to one of them: check the order in Digitory is from that outlet."],
  ["notAccepted", "Not accepted in Treat", "Digitory gave the discount, but the server never pressed Accept on this bill in Treat."],
  ["rejected", "Rejected in Treat", "Every Treat payment on this bill was rejected, yet Digitory still gave a discount."],
  ["duplicateOtp", "OTP used twice", "The same OTP appears on more than one order. One bill's OTP should be used once."],
  ["unknownOtp", "Unknown OTP", "Treat never issued this OTP around that date. Usually a typo in the comment."],
  ["noOtp", "No OTP", "The comment has no Treat OTP, so this discount can't be traced to Treat. If it was a Treat payment, the server left the OTP out."],
  ["missing", "Missing from Digitory", "Treat accepted these bills during the report's dates, but their OTP is on no order in the report."],
];
const reconRows = (key) => [...reconcileData.matched, ...reconcileData.needsLook, ...reconcileData.noOtp].filter((r) => r.category === key);
const reconCount = (key) => (key === "missing" ? reconcileData.missing.length : reconRows(key).length);

function renderReconcileTabs() {
  const box = document.getElementById("reconcile-subtabs");
  box.innerHTML = "";
  for (const [key, label] of RECON_TABS) {
    const n = reconCount(key);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "subtab" + (key === reconcileSubtab ? " active" : "") + (n && key !== "matched" ? " has-issues" : "") + (n ? "" : " empty");
    btn.innerHTML = `${escapeHtml(label)} <span class="tab-count">${n}</span>`;
    btn.addEventListener("click", () => {
      reconcileSubtab = key;
      renderReconcileResults();
    });
    box.appendChild(btn);
  }
}

const fileInput = document.getElementById("reconcile-file-input");
const filenameLabel = document.getElementById("reconcile-filename");
const runButton = document.getElementById("reconcile-run-button");
const reconcileError = document.getElementById("reconcile-error");

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  reconcileError.classList.add("hidden");
  runButton.disabled = true;
  reconcileReport = null;
  if (!file) return;
  filenameLabel.textContent = file.name;

  Papa.parse(file, {
    header: false,
    skipEmptyLines: true,
    complete: (result) => {
      const report = readDiscountReport(result.data);
      if (report.error) {
        reconcileError.textContent = report.error;
        reconcileError.classList.remove("hidden");
        return;
      }
      reconcileReport = report;
      filenameLabel.textContent =
        `${file.name}: ${report.outlet ? report.outlet + ", " : ""}${report.from && report.to ? report.from + " to " + report.to + ", " : ""}${report.orders.length} order${report.orders.length === 1 ? "" : "s"}`;
      runButton.disabled = false;
    },
    error: () => {
      reconcileError.textContent = "Couldn't read that file. Make sure it is the Discount Report saved as CSV.";
      reconcileError.classList.remove("hidden");
    },
  });
});

runButton.addEventListener("click", async () => {
  if (!reconcileReport) return;
  reconcileError.classList.add("hidden");
  runButton.disabled = true;
  runButton.textContent = "Reconciling...";
  try {
    reconcileData = await api("/reconcile", { method: "POST", body: JSON.stringify(reconcileReport) });
    openFirstProblemTab();
    renderReconcileResults();
    showUploadInHistory(reconcileReport, reconcileData.runId);
  } catch (err) {
    reconcileError.textContent =
      err.body?.error === "invalid_body"
        ? "Reconciliation failed: some orders in this file have a value that can't be read (check the Discount Amount column)."
        : "Reconciliation failed. Check your connection and try again.";
    reconcileError.classList.remove("hidden");
  } finally {
    runButton.disabled = false;
    runButton.innerHTML = '<i class="ti ti-refresh"></i>Run reconciliation';
  }
});

// ---------------- Reconcile history: what the 4 AM job, Fetch now and uploads checked, by day ----------------
// (backend/src/lib/reconRuns.ts). One chip per check of the picked day; the newest good one is shown.

const reconDayInput = document.getElementById("recon-day");
const reconFetchButton = document.getElementById("recon-fetch");
const reconRunsBox = document.getElementById("recon-runs");
const reconDayNote = document.getElementById("recon-day-note");
const RUN_SOURCE = { nightly: "Nightly", fetch: "Fetched", upload: "Uploaded" };
const istIsoToday = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const isoDayBefore = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) - 86400e3).toISOString().slice(0, 10);
reconDayInput.max = istIsoToday();
reconDayInput.value = isoDayBefore(istIsoToday());
let reconRuns = [];
let reconRunId = null;
let reconDayGen = 0; // a slower, older answer must not overwrite a newer one
let reconDayLoaded = false;

// Opens on the first kind of problem that has rows, else on Matched.
function openFirstProblemTab() {
  const order = [...RECON_TABS.slice(1).map((t) => t[0]), "matched"];
  reconcileSubtab = order.find((k) => reconCount(k)) || "matched";
}

function showReconError(message) {
  reconcileError.textContent = message;
  reconcileError.classList.remove("hidden");
}

function renderRunChips() {
  reconRunsBox.innerHTML = reconRuns
    .map((r) => {
      const who = r.source !== "nightly" && r.by ? ` by ${r.by.split("@")[0]}` : "";
      const state = r.status === "ok" ? `<span class="pill pill-success">${plural(r.orders ?? 0, "order")}</span>` : '<span class="pill pill-danger">Failed</span>';
      return `<button type="button" class="run-chip${r.id === reconRunId ? " active" : ""}" data-id="${attr(r.id)}" role="tab" aria-selected="${r.id === reconRunId}">` +
        `<span class="run-when">${escapeHtml(istTime(r.startedAt))}</span><span>${escapeHtml((RUN_SOURCE[r.source] ?? r.source) + who)}</span>${state}</button>`;
    })
    .join("");
}

function runNote(r) {
  const when = istTime(r.startedAt);
  const who = r.by ? ` by ${r.by}` : "";
  const what = r.source === "nightly" ? "Checked by the 4 AM job" : r.source === "fetch" ? `Fetched from Digitory${who}` : `Uploaded${who}`;
  if (r.status !== "ok") return `${what} on ${when}, but it didn't work: ${r.error ?? "unknown reason"}`;
  const span = r.toDay ? ` (a report for ${dateOnly(r.day)} to ${dateOnly(r.toDay)})` : "";
  // A business day closes at 3 AM India time the next morning; a fetch before that saw only part of the day.
  const early = r.source === "fetch" && Date.parse(r.startedAt) < Date.parse(`${r.day}T03:00:00+05:30`) + 86400e3;
  return `${what} on ${when}: ${plural(r.orders ?? 0, "order")} with an Open Discount${span}.` +
    (early ? " The day wasn't over yet, so the 4 AM check will still run." : "");
}

function showNoRun(message) {
  for (const id of ["reconcile-summary", "reconcile-subtabs", "reconcile-tab-hint", "reconcile-totals"]) document.getElementById(id).classList.add("hidden");
  document.getElementById("reconcile-head").innerHTML = "";
  document.getElementById("reconcile-body").innerHTML = "";
  const empty = document.getElementById("reconcile-empty");
  empty.textContent = message;
  empty.classList.remove("hidden");
}

async function showRun(id) {
  const gen = ++reconDayGen;
  try {
    const { run } = await api(`/recon-runs/${encodeURIComponent(id)}`);
    if (gen !== reconDayGen) return;
    reconRunId = run.id;
    renderRunChips();
    reconDayNote.textContent = runNote(run);
    if (run.status === "ok" && run.result) {
      reconcileData = run.result;
      openFirstProblemTab();
      renderReconcileResults();
    } else showNoRun("This check didn't work, so there is nothing to show. Click Fetch from Digitory now, or upload the report by hand.");
  } catch (err) {
    if (err.message !== "unauthorized") showReconError("Couldn't open that check. Try again.");
  }
}

// The picked day's checks; shows the newest good one unless `show` is false (the caller is showing a result itself).
async function loadReconDay(day, { show = true } = {}) {
  const gen = ++reconDayGen;
  reconDayLoaded = true;
  try {
    const data = await api(`/recon-runs?day=${encodeURIComponent(day)}`);
    if (gen !== reconDayGen) return;
    reconRuns = data.runs;
    if (!show) return renderRunChips();
    const pick = reconRuns.find((r) => r.status === "ok") || reconRuns[0];
    if (pick) return showRun(pick.id);
    reconRunId = null;
    renderRunChips();
    reconDayNote.textContent = "";
    showNoRun("No check for this day yet. Every morning at 4 AM Treat checks the day before. Click Fetch from Digitory now, or upload the report by hand.");
  } catch (err) {
    if (err.message !== "unauthorized") showReconError("Couldn't load this day's checks. Try again.");
  }
}

// "28-Dec-2026" (a report's From) -> "2026-12-28", or null.
function reportIsoDay(s) {
  const m = String(s ?? "").match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  const month = m ? MONTHS.findIndex((x) => x.toLowerCase() === m[2].toLowerCase()) : -1;
  return month < 0 ? null : `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

// After an upload: pick the report's day and mark the upload among that day's checks (its result is already shown).
async function showUploadInHistory(report, runId) {
  const day = reportIsoDay(report.from);
  if (!day || !runId) return;
  reconDayInput.value = day;
  reconRunId = runId;
  await loadReconDay(day, { show: false });
  const run = reconRuns.find((r) => r.id === runId);
  if (run) reconDayNote.textContent = runNote(run);
}

reconRunsBox.addEventListener("click", (e) => {
  const chip = e.target.closest(".run-chip");
  if (chip) showRun(chip.dataset.id);
});

reconDayInput.addEventListener("change", () => {
  reconcileError.classList.add("hidden");
  if (reconDayInput.value) loadReconDay(reconDayInput.value);
});

reconFetchButton.addEventListener("click", async () => {
  const day = reconDayInput.value;
  if (!day) return;
  reconcileError.classList.add("hidden");
  reconFetchButton.disabled = true;
  reconFetchButton.innerHTML = '<i class="ti ti-loader-2"></i>Fetching from Digitory...';
  try {
    const { run } = await api("/recon-runs/fetch", { method: "POST", body: JSON.stringify({ day }) });
    reconRunId = run.id;
    await loadReconDay(day, { show: false });
    reconDayNote.textContent = runNote(run);
    reconcileData = run.result;
    openFirstProblemTab();
    renderReconcileResults();
  } catch (err) {
    if (err.message === "unauthorized") return;
    showReconError(
      err.status === 502
        ? `Couldn't get the report from Digitory: ${err.body?.message ?? "try again in a few minutes."}`
        : err.status === 400
          ? "Pick a day that isn't in the future."
          : "Couldn't fetch the report. Check your connection and try again."
    );
    loadReconDay(day);
  } finally {
    reconFetchButton.disabled = false;
    reconFetchButton.innerHTML = '<i class="ti ti-cloud-download"></i>Fetch from Digitory now';
  }
});

document.querySelector('.nav-item[data-page="reconcile"]').addEventListener("click", () => {
  if (!reconDayLoaded) loadReconDay(reconDayInput.value);
});

const payersText = (payers) =>
  payers.length
    ? payers.map((p) => `${p.name}${p.voucher ? " (voucher)" : ""} ${money(p.amount)}${p.payments > 1 ? ` (${p.payments} payments)` : ""}`).join(", ")
    : "—";

function renderReconcileResults() {
  const data = reconcileData;
  const head = document.getElementById("reconcile-head");
  const body = document.getElementById("reconcile-body");
  const s = data.summary;

  document.getElementById("reconcile-empty").classList.add("hidden");
  document.getElementById("reconcile-summary").classList.remove("hidden");
  document.getElementById("reconcile-subtabs").classList.remove("hidden");
  document.getElementById("reconcile-matched-count").textContent = s.matched;
  document.getElementById("reconcile-look-count").textContent = s.needsLook;
  renderReconcileTabs();
  const hint = document.getElementById("reconcile-tab-hint");
  hint.textContent = RECON_TABS.find((t) => t[0] === reconcileSubtab)[2];
  hint.classList.remove("hidden");
  document.getElementById("reconcile-nootp-count").textContent = s.noOtp;
  document.getElementById("reconcile-missing-count").textContent = s.missing;
  const totals = document.getElementById("reconcile-totals");
  totals.textContent =
    `Orders with a Treat OTP: Digitory discounted ${money(s.digitoryTotal)}, Treat recorded ${money(s.treatTotal)}. ` +
    `Discounts without an OTP: ${money(s.noOtpTotal)}.`;
  totals.classList.remove("hidden");

  const payers = (list) => `<div class="wrap-text">${escapeHtml(payersText(list))}</div>`;
  if (reconcileSubtab === "missing") {
    head.innerHTML = '<tr><th>Bill no</th><th>Outlet</th><th>OTP</th><th class="num">Treat amount</th><th>Paid in Treat by</th><th>Accepted on</th></tr>';
    body.innerHTML = data.missing
      .map((m) =>
        `<tr><td class="strong">${escapeHtml(m.billNo ?? "—")}</td><td>${escapeHtml(m.outlet ?? "—")}</td><td class="code">${escapeHtml(m.otp ?? "—")}</td>` +
        `<td class="num strong">${money(m.treatAmount)}</td><td>${payers(m.payers)}</td><td>${stack(istDay(m.acceptedAt), istClock(m.acceptedAt))}</td></tr>`)
      .join("");
  } else {
    head.innerHTML =
      '<tr><th>Order</th><th>Server</th><th class="num">Discount</th><th>Discount comment</th><th>OTP</th>' +
      '<th>Treat bill</th><th class="num">Treat amount</th><th>Paid in Treat by</th><th>Result</th></tr>';
    const rows = reconRows(reconcileSubtab);
    const tabName = RECON_TABS.find((t) => t[0] === reconcileSubtab)[1];
    body.innerHTML = rows
      .map((r) => {
        const result = reconcileSubtab === "matched" ? '<span class="pill pill-success">Matches</span>' : chipWithReason("pill-warning", tabName, r.problem);
        const when = [r.date && xlDate(r.date), r.time].filter(Boolean).join(", ") || "—";
        return `<tr><td>${stack(r.orderNo, when, "strong")}</td><td>${escapeHtml(r.cashier ?? "—")}</td>` +
          `<td class="num strong">${r.discountAmount != null ? money(r.discountAmount) : "—"}</td>` +
          `<td><div class="wrap-text soft">${escapeHtml(r.comment ?? "—")}</div></td><td class="code">${escapeHtml(r.otp ?? "—")}</td>` +
          `<td>${escapeHtml(r.treatBillNo ?? "—")}</td><td class="num">${r.treatAmount != null ? money(r.treatAmount) : "—"}</td>` +
          `<td>${payers(r.payers)}</td><td class="log-result">${result}</td></tr>`;
      })
      .join("");
  }
  const count = reconCount(reconcileSubtab);
  if (count === 0) body.innerHTML = `<tr><td colspan="10" class="empty-state">Nothing here.</td></tr>`;
}

// ---------------- New version check ----------------
// A tab opened before a deploy keeps running the old page (it once showed the old Reconcile screen, with its
// "Couldn't find a Bill No column" error, after the new one was live). Every minute, and whenever the tab comes
// back into view, compare this page's files with the server's; when they changed, show a bar with a Reload
// button. Not an automatic reload: the admin may be in the middle of an upload or an import.
const PAGE_FILES = ["/admin/index.html", "/admin/app.js", "/admin/styles.css"];
let pageVersion = null;
async function checkForNewVersion() {
  try {
    const tags = await Promise.all(
      PAGE_FILES.map((f) => fetch(f, { method: "HEAD", cache: "no-store" }).then((r) => (r.ok ? r.headers.get("etag") || r.headers.get("last-modified") : null)))
    );
    if (tags.some((t) => !t)) return; // odd answer: try again next time
    const version = tags.join("|");
    if (pageVersion === null) pageVersion = version;
    else if (version !== pageVersion) document.getElementById("update-bar").classList.remove("hidden");
  } catch {
    // offline: try again next time
  }
}
checkForNewVersion();
setInterval(checkForNewVersion, 60 * 1000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) checkForNewVersion();
});
document.getElementById("update-reload").addEventListener("click", () => location.reload());

// ---------------- Boot ----------------

if (getToken()) {
  showDashboard();
} else {
  showLogin();
}
