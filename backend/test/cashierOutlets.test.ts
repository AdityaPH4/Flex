import { api, makeEmployee, resetDb, startServer, stopServer } from "./db";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

// One server screen per outlet: each outlet has its own password (test/db.ts: "test" for Indiranagar,
// "test-mahadevapura" for Mahadevapura), and a screen signed in with it sees and changes only that outlet's bills.

before(startServer);
after(stopServer);
beforeEach(resetDb);

const IND = "TOIT Indiranagar";
const MAH = "TOIT Mahadevapura";
const login = (password: string) => api("/api/cashier/login", { body: { password } });
const screen = async (password: string) => (await login(password)).body.token as string;
const pay = (token: string, outletName: string, billNo: string, amount: number) =>
  api("/api/me/benefits/transactions", { token, body: { amount, outletName, billNo, idempotencyKey: `pay-${outletName}-${billNo}` } });
const liveBills = async (token: string, query = "") =>
  (await api("/api/cashier/payments" + query, { token })).body.payments.map((b: any) => b.billNo).sort();
const todaysBills = async (token: string, query = "") =>
  (await api("/api/cashier/transactions" + query, { token })).body.transactions.map((t: any) => t.billNo).sort();

test("each outlet's password opens that outlet's screen, and only that outlet", async () => {
  const ind = await login("test");
  const mah = await login("test-mahadevapura");
  assert.equal(ind.status, 200);
  assert.equal(ind.body.outlet, IND);
  assert.equal(mah.status, 200);
  assert.equal(mah.body.outlet, MAH);
  // A single outlet means the screen skips its "which till" step and just shows this one.
  assert.deepEqual((await api("/api/cashier/outlets", { token: ind.body.token })).body.outlets, [IND]);
  assert.deepEqual((await api("/api/cashier/outlets", { token: mah.body.token })).body.outlets, [MAH]);
  assert.equal((await login("not-a-password")).status, 401);
});

test("a screen lists only its own outlet's bills, whatever outlet it asks for", async () => {
  const a = await makeEmployee("3001", 5000);
  const b = await makeEmployee("3002", 5000);
  assert.equal((await pay(a.token, IND, "11111111", 400)).status, 201);
  assert.equal((await pay(b.token, MAH, "22222222", 600)).status, 201);
  const ind = await screen("test");
  const mah = await screen("test-mahadevapura");

  assert.deepEqual(await liveBills(ind), ["11111111"]);
  assert.deepEqual(await liveBills(mah), ["22222222"]);
  assert.deepEqual(await liveBills(ind, "?outlet=" + encodeURIComponent(MAH)), ["11111111"]);
  assert.deepEqual(await todaysBills(ind), ["11111111"]);
  assert.deepEqual(await todaysBills(mah, "?outlet=" + encodeURIComponent(IND)), ["22222222"]);
});

test("a screen can't accept or reject another outlet's payment", async () => {
  const a = await makeEmployee("3101", 5000);
  const paid = await pay(a.token, IND, "33333333", 400);
  const id = paid.body.transaction.id as string;
  const ind = await screen("test");
  const mah = await screen("test-mahadevapura");

  assert.equal((await api(`/api/cashier/payments/${id}/reject`, { token: mah, method: "POST" })).status, 404);
  assert.equal((await api("/api/cashier/payments/accept", { token: mah, body: { ids: [id] } })).body.accepted, 0);
  assert.deepEqual(await liveBills(ind), ["33333333"]); // untouched: still waiting on its own outlet's screen
  assert.equal((await api("/api/cashier/payments/accept", { token: ind, body: { ids: [id] } })).body.accepted, 1);
});

test("a voucher goes on the bill at the screen's own outlet, whatever outlet the request names", async () => {
  const owner = await makeEmployee("3201", 5000);
  const voucher = (await api("/api/me/benefits/vouchers", { token: owner.token, body: { amount: 500 } })).body.voucher;
  const ind = await screen("test");
  const mah = await screen("test-mahadevapura");

  const r = await api("/api/cashier/vouchers/apply", { token: mah, body: { code: voucher.code, billNo: "44444444", outlet: IND } });
  assert.equal(r.status, 200);
  assert.deepEqual(await liveBills(mah), ["44444444"]);
  assert.deepEqual(await liveBills(ind), []);
});

test("changing one outlet's password signs out only that outlet's screens; old one-password tokens stop working", async () => {
  const { env } = await import("../src/env");
  const { signCashierToken, verifyCashierToken } = await import("../src/lib/jwt");
  const ind = signCashierToken(IND);
  const mah = signCashierToken(MAH);
  assert.equal(verifyCashierToken(ind).outlet, IND);

  const saved = { ...env.cashierPasswords };
  try {
    env.cashierPasswords[IND] = "a-new-password";
    assert.throws(() => verifyCashierToken(ind));
    assert.equal(verifyCashierToken(mah).outlet, MAH);
    delete env.cashierPasswords[MAH]; // an outlet whose password is taken away: its screens are signed out too
    assert.throws(() => verifyCashierToken(mah));
  } finally {
    Object.assign(env.cashierPasswords, saved);
  }
  // A token from before outlets had their own passwords (no outlet in it) is refused.
  assert.throws(() => verifyCashierToken(jwt.sign({ role: "cashier", pwv: "0123456789abcdef" }, env.jwtSecret)));
});

test("passwords are read per outlet, and a password two outlets share opens neither", async () => {
  const { cashierPasswordVar, readCashierPasswords, outletsForPassword } = await import("../src/lib/cashierPasswords");
  assert.equal(cashierPasswordVar(IND), "CASHIER_PASSWORD_TOIT_INDIRANAGAR");
  assert.equal(cashierPasswordVar(MAH), "CASHIER_PASSWORD_TOIT_MAHADEVAPURA");
  assert.equal(cashierPasswordVar("TOIT Pune"), "CASHIER_PASSWORD_TOIT_PUNE");
  assert.deepEqual(readCashierPasswords([IND, MAH], { CASHIER_PASSWORD_TOIT_MAHADEVAPURA: "m", CASHIER_PASSWORD: "old" }), { [MAH]: "m" });
  assert.deepEqual(outletsForPassword("m", { [IND]: "i", [MAH]: "m" }), [MAH]);
  assert.deepEqual(outletsForPassword("x", { [IND]: "i", [MAH]: "m" }), []);
  assert.deepEqual(outletsForPassword("same", { [IND]: "same", [MAH]: "same" }), [IND, MAH]); // the login refuses this (503)
});

test("wrong passwords never lock a till out: there is no limit on tries (the owner's call, 2026-12-30)", async () => {
  // Its own client address (the server trusts X-Forwarded-For from localhost), so nothing here touches other tests.
  const tryLogin = (password: string) =>
    fetch("http://localhost:4199/api/cashier/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.7" },
      body: JSON.stringify({ password }),
    }).then((r) => r.status);
  for (let i = 0; i < 15; i++) assert.equal(await tryLogin("a-wrong-password"), 401);
  assert.equal(await tryLogin("test-mahadevapura"), 200);
});

test("capitals and spaces around the password don't matter (tablet keyboards capitalise the first letter)", async () => {
  for (const typed of ["TEST", "Test", " test ", "TEST-MAHADEVAPURA "]) {
    const r = await login(typed);
    assert.equal(r.status, 200, typed);
  }
  assert.equal((await login("TEST")).body.outlet, IND);
  assert.equal((await login(" Test-Mahadevapura")).body.outlet, MAH);
  assert.equal((await login("tes")).status, 401);
});
