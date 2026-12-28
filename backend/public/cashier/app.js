/*
 * Cashier screen. Meant to stay open on a tablet at the till.
 *
 * When an employee pays (part of) a bill from their phone, the payment is
 * recorded against the bill number they entered and the app generates a
 * 6-digit OTP for it. This screen asks the backend for bills about once a
 * second and shows each bill as ONE card - when several employees split one
 * bill, they all appear on the same card with the total redeemed and each
 * payer's OTP - so the cashier can type the OTPs into Digitory. Each employee
 * chooses how much of their allowance to redeem; what is left of the bill is
 * collected by the cashier outside this system, so no cash figure is shown.
 *
 * Two tabs:
 *   - Live payments: a board of the bills not yet accepted, 2x2 and growing to
 *     3x2, 3x3, 4x3 as more arrive so everything stays in view. A card stays
 *     until "Accept" (or every payer is rejected); there is no timeout. It comes
 *     back if someone else then pays the same bill.
 *   - All Transactions: every payment recorded today (the IST calendar day),
 *     one row per employee payment with its OTP, searchable by name, employee code or bill number.
 *
 * Three actions change a bill: "Reject" voids one payer, "Apply voucher" (on a
 * card, or "Voucher" in the top bar with a bill number, for a bill nobody has
 * paid yet) adds a voucher's full value to the bill as one more line (the card's
 * total goes up by it; Reject on that line gives the voucher back), and "Accept" (after a
 * confirmation) marks the whole bill accepted so each payer's phone shows the
 * success tick. The card is then hidden on this device (remembered in
 * localStorage). Nothing here verifies an OTP.
 */
(() => {
  "use strict";

  const API = "/api/cashier";
  const KEYS = {
    token: "toit.cashier.token",
    outlet: "toit.cashier.outlet",
    sound: "toit.cashier.sound",
  };
  const ALL = "__all__"; // outlet value meaning "every outlet"
  const TZ = "Asia/Kolkata"; // every outlet is in India; "today" means the IST day

  const POLL_MS = 1000;
  // Each poll asks for "everything since the last answer, minus a minute" and
  // de-duplicates by id below. The overlap means a payment that commits a
  // moment late (or during a slow poll) is still picked up.
  const OVERLAP_MS = 60 * 1000;
  // How long a payment counts as "just arrived": it gets the gold ring and
  // "New" badge, and a freshly opened screen only beeps for payments this young.
  const FRESH_MS = 2 * 60 * 1000;
  // An accepted bill is remembered this long after its last payer, so a
  // straggling poll can't bring it back (and beep for it).
  const REMEMBER_ACCEPTED_MS = 12 * 60 * 1000;
  const TICK_MS = 1000;
  const TIME_REFRESH_MS = 20 * 1000;
  const TX_REFRESH_MS = 15 * 1000;
  const SEARCH_DEBOUNCE_MS = 100;

  const $ = (id) => document.getElementById(id);

  // localStorage can throw (private mode, blocked storage) - never let that
  // take the screen down.
  const store = {
    get(key) {
      try { return localStorage.getItem(key); } catch { return null; }
    },
    set(key, value) {
      try { localStorage.setItem(key, value); } catch { /* ignore */ }
    },
    del(key) {
      try { localStorage.removeItem(key); } catch { /* ignore */ }
    },
  };

  const state = {
    token: store.get(KEYS.token),
    outlet: store.get(KEYS.outlet), // null until picked, else a name or ALL
    singleOutlet: false, // the server offers exactly one outlet: no picker, no "Change"
    soundOn: store.get(KEYS.sound) !== "0",
    tab: "live", // "live" | "all"

    // live board
    payments: new Map(), // id -> payment
    cursorMs: 0, // server time of the last successful poll
    skewMs: 0, // server clock minus this device's clock
    firstLoadDone: false,
    failures: 0,
    pollTimer: null,
    generation: 0, // bumped to cancel an in-flight polling loop

    // all transactions
    tx: null, // last answer from /transactions
    txGen: 0, // bumped to discard an in-flight /transactions answer
    txTimer: null,
    txLoading: false,
    txQueued: false, // a refresh was asked for while one was running
    txFailed: false,
    query: "",

    audio: null,
    wakeLock: null,
  };

  const alertEls = new Map(); // id -> card element currently on the board

  // ---------- small helpers ----------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  const formatCode = (code) =>
    typeof code === "string" && code.length === 6 ? code.slice(0, 3) + " " + code.slice(3) : code;

  const rupees = (n) =>
    "₹" + Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // A voucher line is named after the voucher's owner, whose wallet it is spent from.
  // A discount voucher line says its percent (its amount is that percent of the bill total the cashier typed).
  const payerName = (p) => (p.percent != null ? "Discount " + p.percent + "% · " : p.voucher ? "Voucher · " : "") + p.employeeName;

  const nowMs = () => Date.now() + state.skewMs;

  const clock = (ms) =>
    new Date(ms).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: TZ });

  const dayLabel = (ms) =>
    new Date(ms).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: TZ });

  function ago(ms) {
    const s = Math.max(0, Math.round((nowMs() - ms) / 1000));
    if (s < 10) return "just now";
    if (s < 60) return s + "s ago";
    const m = Math.floor(s / 60);
    if (m < 60) return m + " min ago";
    return Math.floor(m / 60) + "h " + (m % 60) + "m ago";
  }

  const outletLabel = () => (state.outlet === ALL ? "All outlets" : state.outlet || "");
  const mainVisible = () => !$("main-screen").classList.contains("hidden");

  function show(which) {
    $("login-screen").classList.toggle("hidden", which !== "login");
    $("outlet-screen").classList.toggle("hidden", which !== "outlet");
    $("main-screen").classList.toggle("hidden", which !== "main");
    document.body.classList.toggle("on-main", which === "main");
    updateSoundBanner();
  }

  async function api(path, { method = "GET", body, auth = true } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (auth && state.token) headers.Authorization = "Bearer " + state.token;
    const res = await fetch(API + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || "request_failed");
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // ---------- sound + keeping the screen on ----------

  function ensureAudio() {
    try {
      if (!state.audio) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        state.audio = new Ctx();
        state.audio.onstatechange = updateSoundBanner;
      }
      if (state.audio.state === "suspended") state.audio.resume().catch(() => {});
    } catch { /* no audio available */ }
  }

  function beep() {
    const ctx = state.audio;
    if (!state.soundOn || !ctx || ctx.state !== "running") return;
    try {
      const start = ctx.currentTime;
      [[880, 0], [660, 0.2], [880, 0.4]].forEach(([freq, offset]) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, start + offset);
        gain.gain.exponentialRampToValueAtTime(0.35, start + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.17);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start + offset);
        osc.stop(start + offset + 0.18);
      });
    } catch { /* ignore */ }
  }

  // Beep and buzz for payments that just arrived.
  function announce() {
    beep();
    // Browsers refuse to vibrate before the first tap and log a warning;
    // only try once there has been one.
    try {
      const tapped = !navigator.userActivation || navigator.userActivation.hasBeenActive;
      if (navigator.vibrate && tapped) navigator.vibrate([150, 80, 150]);
    } catch { /* ignore */ }
  }

  function renderSoundButton() {
    $("sound-button").textContent = state.soundOn ? "Sound on" : "Sound off";
  }

  // Browsers only allow audio after a tap. A freshly reloaded screen has had
  // none yet, so say so instead of silently never beeping.
  //
  // The banner takes up room, so hiding it moves everything below it. The tap
  // that unlocks the audio is also the tap that hides the banner - if that
  // happened while the finger was still down, the card would slide away from
  // under it and the tap (say, on "Accept") would be lost. So while a pointer
  // is down the banner is left as it is, and settled once the pointer is up.
  let pointerDown = false;
  function updateSoundBanner() {
    if (pointerDown) return;
    const needsTap = state.soundOn && (!state.audio || state.audio.state !== "running");
    $("sound-banner").classList.toggle("hidden", !(mainVisible() && needsTap));
  }

  async function keepAwake() {
    try {
      if ("wakeLock" in navigator && !state.wakeLock) {
        state.wakeLock = await navigator.wakeLock.request("screen");
        state.wakeLock.addEventListener("release", () => { state.wakeLock = null; });
      }
    } catch { /* not supported, or the tab is hidden - fine */ }
  }

  // ---------- live payments ----------

  // A bill's card is rebuilt when this changes: another payer, a new total, or an
  // OTP arriving (it exists a moment after the payment itself).
  const billSig = (b) =>
    b.payments.length + "|" + b.amount + "|" + b.payments.filter((p) => p.code).length + "|" + b.payments.filter((p) => p.accepted).length + "|" + (b.code || "");
  const isFresh = (b) => nowMs() - b.lastMs < FRESH_MS;
  // Accepted on ANY cashier screen (the server says so). If another person pays
  // the same bill afterwards, that new payer isn't accepted and the bill comes back.
  const accepted = (b) => b.payments.every((p) => p.accepted);
  // On the board = not accepted yet, however long ago it was paid.
  const onBoard = (b) => !accepted(b);

  function buildAlert(b) {
    const card = el("article", "alert" + (isFresh(b) ? " fresh" : ""));
    card.dataset.id = b.id;
    card.dataset.sig = billSig(b);
    // The card is a size container (see styles.css); the padded column inside
    // it holds the content so its text can be sized from the card's own box.
    const inner = el("div", "alert-in");

    const head = el("div", "alert-head");
    head.append(el("span", "badge", "New"));
    const when = el("span", "when", clock(b.lastMs) + " · " + ago(b.lastMs));
    when.dataset.created = String(b.lastMs);
    head.append(when);
    inner.append(head);

    // The amount and the bill on the left; the bill's one OTP (everyone paying the bill shares it) big on the right.
    const topRow = el("div", "top-row");
    const main = el("div", "top-main");
    main.append(el("div", "amount", rupees(b.amount)));
    const billLine = el("div", "bill-line");
    billLine.append(el("strong", null, "Bill " + b.billNo), el("span", null, b.outlet || ""));
    main.append(billLine);
    topRow.append(main);
    if (b.code) {
      const otp = el("div", "bill-otp");
      otp.append(el("span", "bill-otp-label", "OTP"), el("span", "bill-otp-code", formatCode(b.code)));
      topRow.append(otp);
    }
    inner.append(topRow);

    // Everyone who paid is listed (a voucher line is on the bill too and shares its OTP); a payment from
    // before bills shared one still shows its own. A long list scrolls inside the card.
    const people = b.payments;
    const payers = el("div", "payers");
    for (const p of people) {
      const row = el("div", "payer");
      const amount = el("span", "payer-amt", rupees(p.amount));
      row.append(el("span", "payer-name", payerName(p)), el("span", "payer-id", "ID " + p.employeeCode));
      if (p.code && p.code !== b.code) row.append(el("span", "payer-code", formatCode(p.code)));
      row.append(amount);
      payers.append(row);
      // A discount line: the bill total the cashier typed, so the discount can be checked against the bill later.
      if (p.percent != null && p.billAmount != null) payers.append(el("div", "payer-sub", p.percent + "% of " + rupees(p.billAmount)));
    }
    inner.append(payers);

    const foot = el("div", "foot");
    const reject = el("button", "btn danger", "Reject");
    reject.type = "button";
    reject.addEventListener("click", () => askReject(b));
    foot.append(reject);
    const apply = el("button", "btn ghost", "Apply voucher");
    apply.type = "button";
    apply.addEventListener("click", () => askVoucher(b));
    foot.append(apply);
    const discount = el("button", "btn ghost", "Apply discount");
    discount.type = "button";
    discount.addEventListener("click", () => askVoucher(b, true));
    foot.append(discount);
    const button = el("button", "btn primary", "Accept");
    button.type = "button";
    button.addEventListener("click", () => askAccept(b));
    foot.append(button);
    inner.append(foot);

    card.append(inner);
    return card;
  }

  function renderLive() {
    const board = [...state.payments.values()].filter(onBoard).sort((a, b) => b.lastMs - a.lastMs);
    const current = new Map(board.map((b) => [b.id, billSig(b)]));

    // Drop cards that left the board, and cards whose bill changed (another
    // person paid it): those are rebuilt below so the new payer shows up.
    for (const [id, node] of alertEls) {
      if (current.get(id) !== node.dataset.sig) {
        node.remove();
        alertEls.delete(id);
      }
    }

    // Newest first, left to right then down. Existing cards stay put (so
    // their entrance animation doesn't replay); new ones are slotted in.
    const container = $("alerts");
    let next = container.firstElementChild;
    for (const b of board) {
      let node = alertEls.get(b.id);
      if (!node) {
        node = buildAlert(b);
        alertEls.set(b.id, node);
      }
      if (node === next) next = next.nextElementSibling;
      else container.insertBefore(node, next);
    }

    const count = board.length;
    // Grow the grid with the number of bills so they all stay in view: 2x2 for
    // up to 4, 3x2 up to 6, 3x3 up to 9, 4x3 up to 12; beyond that it scrolls.
    const [cols, rows] = count <= 4 ? [2, 2] : count <= 6 ? [3, 2] : count <= 9 ? [3, 3] : [4, 3];
    container.style.setProperty("--cols", String(cols));
    container.style.setProperty("--rows", String(rows));
    container.classList.toggle("hidden", count === 0);
    const empty = $("empty");
    empty.classList.toggle("hidden", count > 0);
    empty.textContent = "Waiting for payments.";

    const badge = $("live-count");
    badge.textContent = String(count);
    badge.classList.toggle("hidden", count === 0);
    document.title = count ? "(" + count + ") TREAT — Cashier" : "TREAT — Cashier";
    updateAllBanner(count);
  }

  // Once a second: forget old accepted bills, and settle the gold "new" look.
  function tick() {
    for (const [id, b] of state.payments) {
      if (accepted(b) && nowMs() - b.lastMs >= REMEMBER_ACCEPTED_MS) state.payments.delete(id);
    }
    let rerender = false;
    for (const [id, node] of alertEls) {
      const b = state.payments.get(id);
      if (!b || !onBoard(b)) {
        rerender = true;
        break;
      }
      if (node.classList.contains("fresh") && !isFresh(b)) node.classList.remove("fresh");
    }
    if (rerender) renderLive();
  }

  function refreshTimes() {
    document.querySelectorAll(".when[data-created]").forEach((node) => {
      const ms = Number(node.dataset.created);
      node.textContent = clock(ms) + " · " + ago(ms);
    });
  }

  function setStatus(kind) {
    $("status").dataset.state = kind;
    $("status-text").textContent = kind === "live" ? "Live" : "Reconnecting…";
  }

  // ---------- rejecting a payment ----------
  // (The same dialog also asks before accepting - see askAccept.)

  const rejectDialog = () => $("reject-dialog");
  const closeReject = () => {
    rejectDialog().classList.add("hidden");
    $("reject-extra").textContent = ""; // the voucher code box, if that is what was open
  };

  // Deliberate friction: accepting takes the bill off the board, so the cashier confirms first.
  function askAccept(b) {
    $("reject-title").textContent = "Accept this payment?";
    $("reject-text").textContent =
      "Bill " + b.billNo + " · " + rupees(b.amount) + " redeemed.";
    const box = $("reject-actions");
    box.textContent = "";
    const back = el("button", "btn ghost", "Cancel");
    back.type = "button";
    back.addEventListener("click", closeReject);
    const go = el("button", "btn primary", "Yes, accept");
    go.type = "button";
    go.addEventListener("click", () => doAccept(b, go));
    box.append(back, go);
    $("reject-error").classList.add("hidden");
    rejectDialog().classList.remove("hidden");
  }

  // One payer: straight to the confirmation. Several people paid this bill:
  // pick whose payment first.
  function askReject(b) {
    if (b.payments.length === 1) return confirmReject(b, b.payments[0]);
    $("reject-title").textContent = "Reject which payment?";
    $("reject-text").textContent = "Bill " + b.billNo + " was paid by " + b.payments.length + " people.";
    const box = $("reject-actions");
    box.textContent = "";
    for (const p of b.payments) {
      const pick = el("button", "btn ghost", payerName(p) + " · " + rupees(p.amount));
      pick.type = "button";
      pick.addEventListener("click", () => confirmReject(b, p));
      box.append(pick);
    }
    const cancel = el("button", "btn ghost", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", closeReject);
    box.append(cancel);
    $("reject-error").classList.add("hidden");
    rejectDialog().classList.remove("hidden");
  }

  function confirmReject(b, p) {
    $("reject-title").textContent = "Reject this payment?";
    $("reject-text").textContent =
      payerName(p) + " (ID " + p.employeeCode + ") · " + rupees(p.amount) + " · Bill " + b.billNo + "." +
      (p.voucher ? " The voucher goes back to its owner, unused." : "");
    const box = $("reject-actions");
    box.textContent = "";
    const keep = el("button", "btn ghost", "Keep it");
    keep.type = "button";
    keep.addEventListener("click", closeReject);
    const go = el("button", "btn danger", "Yes, reject");
    go.type = "button";
    go.addEventListener("click", () => doReject(b, p, go));
    box.append(keep, go);
    $("reject-error").classList.add("hidden");
    rejectDialog().classList.remove("hidden");
  }

  // Tells the server (each payer's phone then shows the success tick), then clears the card.
  async function doAccept(b, button) {
    button.disabled = true;
    try {
      await api("/payments/accept", { method: "POST", body: { ids: b.payments.map((p) => p.id) } });
    } catch (err) {
      button.disabled = false;
      if (err.status === 401) return signOut("Your session ended. Please sign in again.");
      $("reject-error").textContent = "Couldn't accept it. Check the connection and try again.";
      $("reject-error").classList.remove("hidden");
      return;
    }
    closeReject();
    // Hide it now; the next poll brings the same news from the server.
    b.payments.forEach((p) => (p.accepted = true));
    renderLive();
  }

  // The bill with a different set of payers: the totals and "last payer" follow from the list.
  function withPayers(b, list) {
    const sum = (f) => Math.round(list.reduce((n, x) => n + f(x), 0) * 100) / 100;
    return {
      ...b,
      payments: list,
      amount: sum((x) => x.amount),
      lastMs: Math.max(...list.map((x) => Date.parse(x.createdAt))),
    };
  }

  // ---------- applying a voucher ----------

  const VOUCHER_ERRORS = {
    voucher_not_found: "Invalid voucher code.",
    voucher_used: "This voucher has already been redeemed.",
    voucher_revoked: "This voucher has been cancelled by its owner.",
    voucher_expired: "This voucher has expired.",
    voucher_not_valid: "This voucher can no longer be redeemed.",
    voucher_in_use: "This voucher is already applied to a bill.",
    is_discount_voucher: "This is a discount voucher. Use Discount voucher.",
    not_discount_voucher: "This is a fixed voucher. Use Apply voucher.",
    discount_too_small: "The discount comes to less than ₹1.",
    bill_has_discount: "This bill already has a discount voucher. It can't be used with any other voucher.",
    bill_has_voucher: "This bill already has a voucher. A discount voucher can't be used with other vouchers.",
    over_bill_amount: "This would be more than the bill amount.",
  };
  // A bill total as typed: rupees with up to 2 decimals.
  const BILL_AMOUNT = /^\d{1,7}(\.\d{1,2})?$/;

  const BILL_DIGITS = 8; // same rule as the employee app and the server

  // A discount voucher never shares a bill with another voucher (fixed vouchers stack). The server refuses it
  // on Apply; a bill already on the board says so the moment it is picked, before anything is typed.
  const voucherClash = (bill, discount) => {
    const lines = bill ? bill.payments : [];
    if (lines.some((p) => p.voucher && p.percent != null)) return "bill_has_discount";
    if (discount && lines.some((p) => p.voucher)) return "bill_has_voucher";
    return null;
  };

  // b = the bill's card (just the code is asked), or null from the top bar (the bill number too).
  // discount = a discount voucher (percent% off, up to a ceiling): the bill total is asked too, and the
  // discount Treat works out from it is shown before Apply.
  function askVoucher(b, discount = false) {
    $("reject-title").textContent = discount ? "Apply a discount voucher" : "Apply a voucher";
    const clash = voucherClash(b, discount);
    if (clash) {
      $("reject-text").textContent = "Bill " + b.billNo + ".";
      $("reject-extra").textContent = "";
      const ok = el("button", "btn primary", "OK");
      ok.type = "button";
      ok.addEventListener("click", closeReject);
      $("reject-actions").replaceChildren(ok);
      $("reject-error").textContent = VOUCHER_ERRORS[clash];
      $("reject-error").classList.remove("hidden");
      rejectDialog().classList.remove("hidden");
      ok.focus();
      return;
    }
    $("reject-text").textContent = discount
      ? b
        ? "Bill " + b.billNo + ". Type the bill total and the discount voucher's 6-digit code. Treat works out the discount."
        : "Type the bill number, the bill total and the discount voucher's 6-digit code. Treat works out the discount."
      : b
      ? "Bill " + b.billNo + " · " + rupees(b.amount) + " so far. Type the voucher's 6-digit code; its full value is added to the bill."
      : "Type the bill number and the voucher's 6-digit code. The voucher's full value is added to that bill.";
    const digits = (placeholder, label) => {
      const input = el("input");
      input.type = "text";
      input.inputMode = "numeric";
      input.autocomplete = "off";
      input.placeholder = placeholder;
      input.setAttribute("aria-label", label);
      return input;
    };
    const code = digits(discount ? "Discount code" : "000000", "Voucher code");
    const bill = b ? null : digits(BILL_DIGITS + "-digit bill number", "Bill number");
    if (bill) bill.className = "bill";
    const total = discount ? digits("Total Bill Amount", "Bill total") : null;
    if (total) total.inputMode = "decimal";
    if (discount) [code, total].forEach((input) => input.classList.add("words")); // word hints: styles.css shrinks them to fit
    const preview = discount ? el("p", "discount-preview") : null;
    $("reject-extra").replaceChildren(...[bill, total, code, preview].filter(Boolean));

    const box = $("reject-actions");
    box.textContent = "";
    const back = el("button", "btn ghost", "Cancel");
    back.type = "button";
    back.addEventListener("click", closeReject);
    const go = el("button", "btn primary", discount ? "Apply discount" : "Apply voucher");
    go.type = "button";
    go.disabled = true;
    go.addEventListener("click", () => doApplyVoucher(b, bill ? bill.value : b.billNo, code.value, go, total ? Number(total.value) : undefined));
    box.append(back, go);

    // Codes are read out as "954 018": keep the digits only (6 for the code, 8 for the bill).
    const filled = () =>
      code.value.length === 6 && (bill ? bill.value.length === BILL_DIGITS : true) && (total ? BILL_AMOUNT.test(total.value) && Number(total.value) > 0 : true);
    const ready = () => {
      // From the top bar: once the bill number is complete, that bill may already be on the board.
      const clash = bill && bill.value.length === BILL_DIGITS && voucherClash(state.payments.get((state.outlet || "") + "|" + bill.value), discount);
      if (clash) {
        go.disabled = true;
        if (preview) {
          preview.replaceChildren();
          asked = ""; // so the preview comes back if the bill number is changed
        }
        $("reject-error").textContent = VOUCHER_ERRORS[clash];
        $("reject-error").classList.remove("hidden");
        return;
      }
      go.disabled = !filled();
      if (discount) showDiscount();
    };
    // The discount for the typed code and total, from the server (the voucher's own percent and ceiling).
    let asked = "";
    async function showDiscount() {
      if (!filled()) return preview.replaceChildren();
      const key = code.value + "|" + total.value;
      if (key === asked) return;
      asked = key;
      try {
        const d = await api("/vouchers/" + code.value + "/discount?billAmount=" + encodeURIComponent(total.value));
        if (asked !== key) return; // typed on meanwhile
        preview.replaceChildren(
          el("span", "", d.percent + "% of " + rupees(Number(total.value)) + " = "),
          el("b", "", rupees(d.discount)),
          el("span", "", d.discount === d.ceiling ? " (the most this voucher gives)" : " (up to " + rupees(d.ceiling) + ")")
        );
      } catch (err) {
        if (asked !== key) return;
        if (err.status === 401) return signOut("Your session ended. Please sign in again.");
        preview.replaceChildren();
        $("reject-error").textContent = VOUCHER_ERRORS[err.message] || "Unable to check the voucher. Please check the connection and retry.";
        $("reject-error").classList.remove("hidden");
      }
    }
    const order = [bill, total, code].filter(Boolean);
    for (const [input, max] of [[code, 6], [bill, BILL_DIGITS], [total, 0]]) {
      if (!input) continue;
      input.addEventListener("input", () => {
        input.value = max ? input.value.replace(/\D/g, "").slice(0, max) : input.value.replace(/[^\d.]/g, "").slice(0, 10);
        $("reject-error").classList.add("hidden");
        ready();
      });
      input.addEventListener("keydown", (event) => {
        if (event.key !== "Enter") return;
        const next = order[order.indexOf(input) + 1];
        if (!go.disabled) go.click();
        else if (next) next.focus();
      });
    }

    $("reject-error").classList.add("hidden");
    rejectDialog().classList.remove("hidden");
    (bill || total || code).focus();
  }

  // The server answers with the new line; show it (and the new total) straight away.
  async function doApplyVoucher(b, billNo, code, button, billAmount) {
    const outlet = b ? b.outlet || null : state.outlet;
    button.disabled = true;
    let payment;
    try {
      ({ payment } =
        billAmount === undefined
          ? await api("/vouchers/apply", { method: "POST", body: { code, billNo, outlet } })
          : await api("/vouchers/apply-discount", { method: "POST", body: { code, billNo, billAmount, outlet } }));
    } catch (err) {
      button.disabled = false;
      if (err.status === 401) return signOut("Your session ended. Please sign in again.");
      $("reject-error").textContent = VOUCHER_ERRORS[err.message] || "Unable to apply the voucher. Please check the connection and retry.";
      $("reject-error").classList.remove("hidden");
      return;
    }
    closeReject();
    // The bill's card (a new one if nobody had paid it): same id the server gives it.
    const id = (outlet || "") + "|" + billNo;
    const current = state.payments.get(id) || b || { id, billNo, outlet, payments: [] };
    // (A poll can have brought the new line in already.)
    if (!current.payments.some((x) => x.id === payment.id)) {
      state.payments.set(id, withPayers(current, [...current.payments, payment]));
    }
    renderLive();
    if (state.tab === "all") loadTransactions();
  }

  async function doReject(b, p, button) {
    button.disabled = true;
    try {
      await api("/payments/" + encodeURIComponent(p.id) + "/reject", { method: "POST" });
    } catch (err) {
      button.disabled = false;
      if (err.status === 401) return signOut("Your session ended. Please sign in again.");
      $("reject-error").textContent = err.message === "already_accepted"
        ? "This bill was already accepted, so it can't be rejected now."
        : "Couldn't reject it. Check the connection and try again.";
      $("reject-error").classList.remove("hidden");
      return;
    }
    closeReject();
    // Take the payer off the card now; the next poll confirms it (and updates other screens).
    const left = b.payments.filter((x) => x.id !== p.id);
    if (left.length === 0) state.payments.delete(b.id);
    else state.payments.set(b.id, withPayers(b, left));
    renderLive();
    if (state.tab === "all") loadTransactions();
  }

  // ---------- the live feed ----------

  function mergePayments(list, serverMs) {
    const fresh = [];
    let changed = false;

    // The server sends newest first; walk oldest first so cards arrive in order.
    for (const b of [...list].reverse()) {
      b.lastMs = Date.parse(b.lastAt);
      // A bill comes back on every poll that covers one of its payments;
      // only a different set of payers is news.
      const prev = state.payments.get(b.id);
      if (prev && billSig(prev) === billSig(b)) continue;
      state.payments.set(b.id, b);
      changed = true;
      if (prev && b.payments.length < prev.payments.length) continue; // a payer was rejected: update, don't announce
      // Only a new payer or amount is news; an OTP arriving just fills in the card.
      if (prev && prev.payments.length === b.payments.length && prev.amount === b.amount) continue;

      if (accepted(b)) continue; // accepted already (here or on another screen)
      // A freshly opened screen shows what is still on the board but only
      // announces what is genuinely new.
      if (state.firstLoadDone || serverMs - b.lastMs < FRESH_MS) fresh.push(b);
    }
    state.firstLoadDone = true;

    if (changed) renderLive();
    if (fresh.length) {
      announce();
      // The cashier may be searching All Transactions; keep that list current too.
      if (state.tab === "all") loadTransactions();
    }
  }

  async function pollOnce(gen) {
    const query = new URLSearchParams();
    if (state.outlet && state.outlet !== ALL) query.set("outlet", state.outlet);
    if (state.cursorMs) query.set("since", new Date(state.cursorMs - OVERLAP_MS).toISOString());
    query.set("limit", state.cursorMs ? "50" : "100");

    const data = await api("/payments?" + query.toString());
    if (gen !== state.generation) return; // outlet changed / signed out mid-request

    const serverMs = Date.parse(data.serverTime);
    state.skewMs = serverMs - Date.now();
    state.cursorMs = serverMs;
    // Bills whose every payment was rejected (on this or another screen).
    for (const id of data.gone || []) if (state.payments.delete(id)) renderLive();
    mergePayments(data.payments, serverMs);
  }

  function stopPolling() {
    state.generation += 1;
    if (state.pollTimer) clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }

  function startPolling() {
    stopPolling();
    const gen = state.generation;

    const loop = async () => {
      if (gen !== state.generation) return;
      try {
        await pollOnce(gen);
        state.failures = 0;
        if (gen === state.generation) setStatus("live");
      } catch (err) {
        if (gen !== state.generation) return;
        if (err.status === 401) {
          signOut("Your session ended. Please sign in again.");
          return;
        }
        state.failures += 1;
        setStatus("offline");
      }
      if (gen !== state.generation) return;
      const delay = state.failures ? Math.min(5000, POLL_MS * 2 ** Math.min(state.failures, 3)) : POLL_MS;
      state.pollTimer = setTimeout(loop, delay);
    };

    loop();
  }

  // ---------- all transactions ----------

  function buildTxRow(t) {
    const row = el("div", "tx-row");
    row.append(el("div", "c-time", clock(t.createdMs)));

    const who = el("div", "c-who");
    const detail = "ID " + t.employeeCode + (state.outlet === ALL && t.outlet ? " · " + t.outlet : "");
    who.append(el("strong", null, payerName(t)), el("span", null, detail));
    row.append(who);

    row.append(el("div", "c-bill", t.billNo ? "Bill " + t.billNo : "—"));
    row.append(el("div", "c-total num", rupees(t.amount)));
    row.append(el("div", "c-code" + (t.code ? "" : " none"), t.code ? formatCode(t.code) : "No code"));
    return row;
  }

  function renderAll() {
    const tx = state.tx;
    const list = $("tx-list");
    const empty = $("all-empty");
    list.textContent = "";

    if (!tx) {
      $("all-title").textContent = "Today";
      $("all-sub").textContent = outletLabel();
      empty.textContent = state.txFailed
        ? "Couldn't load today's transactions. Check the connection."
        : "Loading today's transactions…";
      empty.classList.remove("hidden");
      $("tx-head").classList.add("hidden");
      $("all-note").textContent = "";
      return;
    }

    const tokens = state.query.toLowerCase().split(/\s+/).filter(Boolean);
    const rows = tokens.length ? tx.list.filter((t) => tokens.every((tok) => t.haystack.includes(tok))) : tx.list;
    const frag = document.createDocumentFragment();
    // People who paid the same bill share one white card (newest bill first).
    const bills = new Map();
    for (const t of rows) {
      const key = t.billNo ? (t.outlet || "") + "|" + t.billNo : t.id;
      if (!bills.has(key)) bills.set(key, []);
      bills.get(key).push(t);
    }
    for (const group of bills.values()) {
      const card = el("div", "tx-card");
      for (const t of group) card.append(buildTxRow(t));
      frag.append(card);
    }
    list.append(frag);

    $("all-title").textContent = "Today · " + dayLabel(tx.dayStartMs);
    const count = tokens.length
      ? rows.length + " of " + tx.list.length + " match"
      : tx.list.length + (tx.list.length === 1 ? " payment" : " payments");
    $("all-sub").textContent = [outletLabel(), count].filter(Boolean).join(" · ");

    if (tx.list.length === 0) empty.textContent = "No payments recorded today yet.";
    else if (rows.length === 0) empty.textContent = "No payment matches “" + state.query.trim() + "”.";
    empty.classList.toggle("hidden", rows.length > 0);
    $("tx-head").classList.toggle("hidden", rows.length === 0);

    const notes = [
      state.txFailed
        ? "Couldn't refresh - showing the list from " + clock(tx.loadedMs) + "."
        : "Updated " + clock(tx.loadedMs) + ".",
    ];
    if (tx.truncated) notes.push("Showing the latest " + tx.list.length + " payments of today.");
    $("all-note").textContent = notes.join(" ");
  }

  async function loadTransactions() {
    if (state.txLoading) {
      state.txQueued = true;
      return;
    }
    const gen = state.txGen;
    state.txLoading = true;
    let again = false;

    try {
      const query = new URLSearchParams();
      if (state.outlet && state.outlet !== ALL) query.set("outlet", state.outlet);
      const data = await api("/transactions" + (query.toString() ? "?" + query.toString() : ""));
      if (gen === state.txGen) {
        state.tx = {
          list: data.transactions.map((t) => ({
            ...t,
            createdMs: Date.parse(t.createdAt),
            haystack: (payerName(t) + " " + t.employeeCode + " " + (t.billNo || "")).toLowerCase(),
          })),
          truncated: !!data.truncated,
          dayStartMs: Date.parse(data.dayStart),
          loadedMs: Date.parse(data.serverTime),
        };
        state.txFailed = false;
      }
    } catch (err) {
      if (gen === state.txGen) {
        if (err.status === 401) {
          signOut("Your session ended. Please sign in again.");
          return;
        }
        state.txFailed = true;
      }
    } finally {
      // A newer generation (outlet changed, signed out) owns these flags now.
      if (gen === state.txGen) {
        state.txLoading = false;
        again = state.txQueued;
        state.txQueued = false;
      }
    }

    if (gen !== state.txGen) return;
    if (state.tab === "all") renderAll();
    if (again) loadTransactions();
  }

  function startTxTimer() {
    stopTxTimer();
    state.txTimer = setInterval(() => {
      if (document.visibilityState === "visible") loadTransactions();
    }, TX_REFRESH_MS);
  }

  function stopTxTimer() {
    if (state.txTimer) clearInterval(state.txTimer);
    state.txTimer = null;
  }

  // While browsing All Transactions, say so if payments are waiting on the
  // live board - the cashier must never miss one because of the other tab.
  function updateAllBanner(count) {
    const banner = $("all-banner");
    const showIt = state.tab === "all" && count > 0;
    banner.classList.toggle("hidden", !showIt);
    if (!showIt) return;
    banner.textContent = "";
    banner.append(
      el("span", null, count + (count === 1 ? " payment is" : " payments are") + " waiting on Live payments.")
    );
    const go = el("button", "btn small", "Show");
    go.type = "button";
    go.addEventListener("click", () => setTab("live"));
    banner.append(go);
  }

  // ---------- tabs ----------

  function setTab(name) {
    state.tab = name;
    const live = name === "live";
    $("view-live").classList.toggle("hidden", !live);
    $("view-all").classList.toggle("hidden", live);
    for (const [id, active] of [["tab-live", live], ["tab-all", !live]]) {
      $(id).classList.toggle("active", active);
      $(id).setAttribute("aria-selected", String(active));
    }
    if (live) {
      stopTxTimer();
      renderLive();
    } else {
      renderAll();
      loadTransactions();
      startTxTimer();
      updateAllBanner([...state.payments.values()].filter(onBoard).length);
    }
  }

  // ---------- screens ----------

  function resetFeed() {
    state.payments = new Map();
    state.cursorMs = 0;
    state.firstLoadDone = false;
    state.failures = 0;
    alertEls.clear();
    $("alerts").textContent = "";

    // The day's list belongs to one outlet too.
    state.txGen += 1;
    stopTxTimer();
    state.tx = null;
    state.txLoading = false;
    state.txQueued = false;
    state.txFailed = false;
    state.query = "";
    $("search").value = "";
    $("tx-list").textContent = "";
  }

  function enterMain() {
    show("main");
    $("outlet-button").textContent = outletLabel() + (state.singleOutlet ? "" : " · Change");
    $("outlet-button").disabled = state.singleOutlet; // one outlet: just a label
    // shortcut: a bill started from a voucher needs one outlet; with "All outlets" use the card's button, change when a multi-outlet till needs it.
    $("voucher-button").classList.toggle("hidden", state.outlet === ALL);
    $("discount-button").classList.toggle("hidden", state.outlet === ALL);
    renderSoundButton();
    setStatus("live");
    keepAwake();
    setTab("live");
    startPolling();
  }

  function chooseOutlet(value) {
    if (value !== state.outlet) resetFeed();
    state.outlet = value;
    store.set(KEYS.outlet, value);
    enterMain();
  }

  function outletButton(value, label, isAll) {
    const button = el("button", "btn" + (isAll ? " all" : ""), label);
    button.type = "button";
    button.addEventListener("click", () => chooseOutlet(value));
    return button;
  }

  // Entry point after sign-in / page load. With exactly one outlet there is
  // nothing to pick: use it (also replacing a saved "All outlets" or an outlet
  // that is no longer offered). Otherwise a saved choice skips the picker.
  async function begin() {
    try {
      const { outlets } = await api("/outlets");
      state.singleOutlet = outlets.length === 1;
      if (state.singleOutlet) return chooseOutlet(outlets[0]);
    } catch (err) {
      if (err.status === 401) return signOut("Your session ended. Please sign in again.");
    }
    if (state.outlet) enterMain();
    else openOutletPicker();
  }

  async function openOutletPicker() {
    stopPolling();
    stopTxTimer();
    show("outlet");
    $("outlet-back").classList.toggle("hidden", !state.outlet);
    $("outlet-error").classList.add("hidden");
    const list = $("outlet-list");
    list.textContent = "";
    try {
      const data = await api("/outlets");
      for (const name of data.outlets) list.append(outletButton(name, name, false));
      list.append(outletButton(ALL, "All outlets", true));
    } catch (err) {
      if (err.status === 401) {
        signOut("Your session ended. Please sign in again.");
        return;
      }
      $("outlet-error").textContent = "Couldn't load the outlets. Check the connection.";
      $("outlet-error").classList.remove("hidden");
      const retry = el("button", "btn ghost", "Try again");
      retry.type = "button";
      retry.addEventListener("click", openOutletPicker);
      list.append(retry);
    }
  }

  function signOut(message) {
    stopPolling();
    state.token = null;
    store.del(KEYS.token);
    resetFeed();
    state.tab = "live";
    show("login");
    const error = $("login-error");
    error.textContent = message || "";
    error.classList.toggle("hidden", !message);
    $("login-password").focus();
    document.title = "TREAT — Cashier";
  }

  function loginErrorText(err) {
    if (err.status === 401) return "That password isn't right.";
    if (err.status === 429) {
      const mins = Math.max(1, Math.ceil(((err.data && err.data.retryAfterSeconds) || 300) / 60));
      return "Too many wrong attempts. Try again in " + mins + " minute" + (mins === 1 ? "" : "s") + ".";
    }
    if (err.status === 503) return "The cashier screen isn't set up on the server yet.";
    return "Couldn't reach the server. Check the connection and try again.";
  }

  // ---------- wiring ----------

  $("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    ensureAudio(); // this tap is the gesture browsers need before they allow sound
    const password = $("login-password").value;
    if (!password) return;

    const button = $("login-button");
    const error = $("login-error");
    button.disabled = true;
    error.classList.add("hidden");
    try {
      const data = await api("/login", { method: "POST", body: { password }, auth: false });
      state.token = data.token;
      store.set(KEYS.token, data.token);
      $("login-password").value = "";
      begin();
    } catch (err) {
      error.textContent = loginErrorText(err);
      error.classList.remove("hidden");
      $("login-password").select();
    } finally {
      button.disabled = false;
    }
  });

  $("voucher-button").addEventListener("click", () => askVoucher(null));
  $("discount-button").addEventListener("click", () => askVoucher(null, true));
  $("outlet-button").addEventListener("click", openOutletPicker);
  $("outlet-back").addEventListener("click", enterMain);
  $("logout-button").addEventListener("click", () => signOut(""));
  $("tab-live").addEventListener("click", () => setTab("live"));
  $("tab-all").addEventListener("click", () => setTab("all"));
  $("all-refresh").addEventListener("click", () => loadTransactions());

  let searchTimer = null;
  $("search").addEventListener("input", (event) => {
    state.query = event.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderAll, SEARCH_DEBOUNCE_MS);
  });

  $("sound-button").addEventListener("click", () => {
    state.soundOn = !state.soundOn;
    store.set(KEYS.sound, state.soundOn ? "1" : "0");
    if (state.soundOn) {
      ensureAudio();
      beep(); // so the tap also proves it works
    }
    renderSoundButton();
    updateSoundBanner();
  });

  const unlockAudio = () => {
    ensureAudio();
    updateSoundBanner();
  };
  let pointerFailsafe = null;
  const pointerReleased = () => {
    clearTimeout(pointerFailsafe);
    pointerDown = false;
    // After the click that goes with this release has been delivered.
    setTimeout(updateSoundBanner, 0);
  };
  document.addEventListener(
    "pointerdown",
    () => {
      pointerDown = true;
      // If a release is ever missed, don't leave the banner stuck.
      clearTimeout(pointerFailsafe);
      pointerFailsafe = setTimeout(pointerReleased, 3000);
      unlockAudio();
    },
    { passive: true }
  );
  document.addEventListener("pointerup", pointerReleased, { passive: true });
  document.addEventListener("pointercancel", pointerReleased, { passive: true });
  document.addEventListener("keydown", unlockAudio);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && mainVisible()) {
      keepAwake();
      startPolling(); // catch up straight away rather than wait for the next tick
      if (state.tab === "all") loadTransactions();
    }
  });
  window.addEventListener("online", () => {
    if (mainVisible()) startPolling();
  });

  setInterval(tick, TICK_MS);
  setInterval(refreshTimes, TIME_REFRESH_MS);

  // A till screen stays open for days and would keep running the code it opened
  // with, missing every release. Once a minute: if this page's files changed on
  // the server, reload - but never in the middle of a Reject/Accept confirmation.
  const PAGE_FILES = ["/cashier/index.html", "/cashier/app.js", "/cashier/styles.css"];
  let pageVersion = null;
  async function reloadIfNewVersion() {
    try {
      const tags = await Promise.all(
        PAGE_FILES.map((f) =>
          fetch(f, { method: "HEAD", cache: "no-store" }).then((r) => (r.ok ? r.headers.get("etag") || r.headers.get("last-modified") : null))
        )
      );
      if (tags.some((t) => !t)) return; // odd answer: try again next time
      const version = tags.join("|");
      if (pageVersion === null) pageVersion = version;
      else if (version !== pageVersion && rejectDialog().classList.contains("hidden")) location.reload();
    } catch { /* offline: try again next time */ }
  }
  reloadIfNewVersion();
  setInterval(reloadIfNewVersion, 60 * 1000);

  // ---------- start ----------

  if (state.token) {
    begin();
  } else {
    show("login");
  }
})();
