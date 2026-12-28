import { api, makeEmployee, periodOf, resetDb, startServer, stopServer, cashierToken } from "./db";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

before(startServer);
after(stopServer);
beforeEach(resetDb);

const create = (token: string, body: object) => api("/api/me/benefits/vouchers", { token, body });

// ---------- creating (employee) ----------

test("a discount voucher holds its ceiling and reports its percent", async () => {
  const { employee, token } = await makeEmployee("1001", 3000);
  const r = await create(token, { amount: 500, percent: 20 });
  assert.equal(r.status, 201);
  assert.equal(r.body.voucher.percent, 20);
  assert.equal(r.body.voucher.amount, 500);
  assert.deepEqual(await periodOf(employee.id), { held: 500, used: 0 });
});

test("a discount ceiling moves in Rs 50 steps and the percent is 1 to 100", async () => {
  const { token } = await makeEmployee("1002", 3000);
  assert.equal((await create(token, { amount: 150, percent: 15 })).status, 201);
  assert.equal((await create(token, { amount: 520, percent: 20 })).status, 400);
  assert.equal((await create(token, { amount: 0, percent: 20 })).status, 400);
  assert.equal((await create(token, { amount: 500, percent: 0 })).status, 400);
  assert.equal((await create(token, { amount: 500, percent: 101 })).status, 400);
  assert.equal((await create(token, { amount: 500, percent: 12.5 })).status, 400);
});

test("fixed vouchers are unchanged and list with percent null", async () => {
  const { token } = await makeEmployee("1003", 3000);
  assert.equal((await create(token, { amount: 150 })).status, 400); // still multiples of 500
  assert.equal((await create(token, { amount: 500 })).status, 201);
  await create(token, { amount: 100, percent: 10 });
  const list = (await api("/api/me/benefits/vouchers", { token })).body.vouchers;
  assert.deepEqual(list.map((v: any) => v.percent).sort(), [10, null]);
});

test("a ceiling above the redeemable balance is refused", async () => {
  const { token } = await makeEmployee("1004", 300);
  assert.equal((await create(token, { amount: 350, percent: 10 })).status, 409);
});

// ---------- at the till (cashier) ----------

const OUTLET = "TOIT Indiranagar";
const BILL = "12345678";

async function discountVoucher(token: string, percent: number, amount: number) {
  return (await create(token, { amount, percent })).body.voucher as { id: string; code: string };
}
const applyDiscount = (cashier: string, code: string, billAmount: number, billNo = BILL) =>
  api("/api/cashier/vouchers/apply-discount", { token: cashier, body: { code, billNo, billAmount, outlet: OUTLET } });
const statusOf = async (token: string, id: string) =>
  (await api("/api/me/benefits/vouchers", { token })).body.vouchers.find((v: any) => v.id === id).status;

test("the cashier's preview works out the discount without changing anything", async () => {
  const { token } = await makeEmployee("2001", 3000);
  const v = await discountVoucher(token, 20, 500);
  const r = await api(`/api/cashier/vouchers/${v.code}/discount?billAmount=1240`, { token: await cashierToken() });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { percent: 20, ceiling: 500, discount: 248 });
  assert.equal(await statusOf(token, v.id), "active");
});

test("applying adds the discount to the bill; nothing is spent until Accept, which frees the rest of the ceiling", async () => {
  const { employee, token } = await makeEmployee("2002", 3000);
  const v = await discountVoucher(token, 20, 500);
  const cashier = await cashierToken();
  const r = await applyDiscount(cashier, v.code, 1240);
  assert.equal(r.status, 200);
  assert.equal(r.body.payment.amount, 248);
  assert.equal(r.body.payment.percent, 20);
  assert.equal(r.body.payment.billAmount, 1240);
  assert.equal(await statusOf(token, v.id), "pending");
  assert.deepEqual(await periodOf(employee.id), { held: 500, used: 0 });

  assert.equal((await api("/api/cashier/payments/accept", { token: cashier, body: { ids: [r.body.payment.id] } })).status, 200);
  assert.deepEqual(await periodOf(employee.id), { held: 0, used: 248 });
  assert.equal(await statusOf(token, v.id), "used");
});

test("Reject gives the discount voucher back, ceiling still held", async () => {
  const { employee, token } = await makeEmployee("2003", 3000);
  const v = await discountVoucher(token, 10, 300);
  const cashier = await cashierToken();
  const r = await applyDiscount(cashier, v.code, 1000);
  assert.equal((await api(`/api/cashier/payments/${r.body.payment.id}/reject`, { token: cashier, body: {} })).status, 200);
  assert.equal(await statusOf(token, v.id), "active");
  assert.deepEqual(await periodOf(employee.id), { held: 300, used: 0 });
});

test("only one discount voucher per bill; the refused one stays usable", async () => {
  const a = await makeEmployee("2004", 3000);
  const b = await makeEmployee("2005", 3000);
  const va = await discountVoucher(a.token, 10, 200);
  const vb = await discountVoucher(b.token, 10, 200);
  const cashier = await cashierToken();
  assert.equal((await applyDiscount(cashier, va.code, 2000)).status, 200);
  const r = await applyDiscount(cashier, vb.code, 2000);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "bill_has_discount");
  assert.equal(await statusOf(b.token, vb.id), "active");
});

const applyFixed = (cashier: string, code: string, billNo = BILL) =>
  api("/api/cashier/vouchers/apply", { token: cashier, body: { code, billNo, outlet: OUTLET } });

test("a discount voucher is refused on a bill that already has a fixed voucher; it stays usable", async () => {
  const a = await makeEmployee("2011", 3000);
  const b = await makeEmployee("2012", 3000);
  const fixed = (await create(a.token, { amount: 500 })).body.voucher;
  const disc = await discountVoucher(b.token, 10, 200);
  const cashier = await cashierToken();
  assert.equal((await applyFixed(cashier, fixed.code)).status, 200);
  const r = await applyDiscount(cashier, disc.code, 2000);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "bill_has_voucher");
  assert.equal(await statusOf(b.token, disc.id), "active");
});

test("a fixed voucher is refused on a bill that has a discount voucher, until that line is rejected", async () => {
  const a = await makeEmployee("2013", 3000);
  const b = await makeEmployee("2014", 3000);
  const disc = await discountVoucher(a.token, 10, 200);
  const fixed = (await create(b.token, { amount: 500 })).body.voucher;
  const cashier = await cashierToken();
  const d = await applyDiscount(cashier, disc.code, 2000);
  assert.equal(d.status, 200);
  const r = await applyFixed(cashier, fixed.code);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "bill_has_discount");
  assert.equal(await statusOf(b.token, fixed.id), "active");

  assert.equal((await api(`/api/cashier/payments/${d.body.payment.id}/reject`, { token: cashier, body: {} })).status, 200);
  assert.equal((await applyFixed(cashier, fixed.code)).status, 200);
});

test("several fixed vouchers can still go on one bill", async () => {
  const a = await makeEmployee("2015", 3000);
  const b = await makeEmployee("2016", 3000);
  const cashier = await cashierToken();
  for (const { token } of [a, b]) {
    const fixed = (await create(token, { amount: 500 })).body.voucher;
    assert.equal((await applyFixed(cashier, fixed.code)).status, 200);
  }
});

test("an employee's own payment on the bill doesn't block a discount voucher (only other vouchers do)", async () => {
  const payer = await makeEmployee("2017", 3000);
  const owner = await makeEmployee("2018", 3000);
  const pay = await api("/api/me/benefits/transactions", { token: payer.token, body: { amount: 500, outletName: OUTLET, billNo: BILL, idempotencyKey: "pay-2017-0001" } });
  assert.equal(pay.status, 201);
  const v = await discountVoucher(owner.token, 10, 200);
  assert.equal((await applyDiscount(await cashierToken(), v.code, 2000)).status, 200);
});

test("refused if the bill's lines would add up to more than the bill amount", async () => {
  const payer = await makeEmployee("2006", 3000);
  const owner = await makeEmployee("2007", 3000);
  const pay = await api("/api/me/benefits/transactions", { token: payer.token, body: { amount: 1000, outletName: OUTLET, billNo: BILL, idempotencyKey: "pay-2006-0001" } });
  assert.equal(pay.status, 201);
  const v = await discountVoucher(owner.token, 20, 500);
  const r = await applyDiscount(await cashierToken(), v.code, 1000);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "over_bill_amount");
  assert.equal(await statusOf(owner.token, v.id), "active");
});

test("each kind of code is refused in the other's box", async () => {
  const { token } = await makeEmployee("2008", 3000);
  const fixed = (await create(token, { amount: 500 })).body.voucher;
  const disc = await discountVoucher(token, 10, 100);
  const cashier = await cashierToken();
  const a = await applyDiscount(cashier, fixed.code, 1000);
  assert.equal(a.body.error, "not_discount_voucher");
  const b = await api("/api/cashier/vouchers/apply", { token: cashier, body: { code: disc.code, billNo: BILL, outlet: OUTLET } });
  assert.equal(b.body.error, "is_discount_voucher");
  assert.equal(await statusOf(token, fixed.id), "active");
  assert.equal(await statusOf(token, disc.id), "active");
});

test("a discount under Rs 1 is refused", async () => {
  const { token } = await makeEmployee("2009", 3000);
  const v = await discountVoucher(token, 10, 100);
  const r = await applyDiscount(await cashierToken(), v.code, 3);
  assert.equal(r.body.error, "discount_too_small");
});

test("a fixed voucher still spends its full amount on Accept", async () => {
  const { employee, token } = await makeEmployee("2010", 3000);
  const fixed = (await create(token, { amount: 500 })).body.voucher;
  const cashier = await cashierToken();
  const r = await api("/api/cashier/vouchers/apply", { token: cashier, body: { code: fixed.code, billNo: BILL, outlet: OUTLET } });
  assert.equal(r.body.payment.amount, 500);
  assert.equal(r.body.payment.percent, null);
  await api("/api/cashier/payments/accept", { token: cashier, body: { ids: [r.body.payment.id] } });
  assert.deepEqual(await periodOf(employee.id), { held: 0, used: 500 });
});
