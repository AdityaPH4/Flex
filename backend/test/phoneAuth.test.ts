import { api, makeEmployee, resetDb, staffTokens, startServer, stopServer, whatsappSink } from "./db";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

const wa = whatsappSink();
before(startServer);
before(wa.start);
after(stopServer);
after(wa.stop);
beforeEach(async () => {
  await resetDb();
  wa.messages.length = 0;
  wa.failing = false;
});

const request = (phone: string) => api("/auth/phone/request", { body: { phone } });
const verify = (phone: string, code: string) => api("/auth/phone/verify", { body: { phone, code, deviceId: "phone-device-1" } });

async function employeeWithPhone(code: string, phone: string) {
  const { prisma } = await import("../src/db");
  const { employee } = await makeEmployee(code, 3000);
  await prisma.employee.update({ where: { id: employee.id }, data: { phone } });
  return employee;
}

/** Moves every code's creation time back, as if `minutes` had passed. */
async function timePasses(minutes: number) {
  const { prisma } = await import("../src/db");
  const codes = await prisma.phoneLoginCode.findMany();
  for (const c of codes) {
    await prisma.phoneLoginCode.update({ where: { id: c.id }, data: { createdAt: new Date(c.createdAt.getTime() - minutes * 60_000) } });
  }
}

test("the code goes out on WhatsApp with the treat template and signs the employee in, once", async () => {
  await employeeWithPhone("4001", "+91 98765 43210");
  const r = await request("98765 43210");
  assert.equal(r.status, 200);
  assert.equal(wa.messages.length, 1);
  const m = wa.messages[0];
  assert.equal(m.path, "/test-number/messages");
  assert.equal(m.auth, "Bearer test");
  assert.equal(m.to, "919876543210");
  assert.equal(m.template.name, "treat");
  assert.equal(m.template.language.code, "en");
  const code = wa.lastCode("919876543210")!;
  assert.match(code, /^\d{6}$/);

  const v = await verify("09876543210", code); // a leading 0 is the same number
  assert.equal(v.status, 200);
  assert.equal(typeof v.body.token, "string");
  assert.equal((await api("/api/me", { token: v.body.token })).status, 200);

  assert.equal((await verify("9876543210", code)).body.error, "code_expired", "a code works only once");
});

test("unknown, switched-off and shared numbers get no code; nonsense is refused", async () => {
  const { prisma } = await import("../src/db");
  assert.equal((await request("9000000001")).body.error, "phone_not_registered");

  const off = await employeeWithPhone("4002", "9000000002");
  await prisma.employee.update({ where: { id: off.id }, data: { active: false } });
  assert.equal((await request("9000000002")).body.error, "phone_not_registered");

  await employeeWithPhone("4003", "9000000003");
  await employeeWithPhone("4004", "+91-9000000003");
  const shared = await request("9000000003");
  assert.equal(shared.status, 409);
  assert.equal(shared.body.error, "phone_shared");

  assert.equal((await request("12345")).body.error, "invalid_phone");
  assert.equal(wa.messages.length, 0, "nothing was sent");
});

test("five wrong codes use the code up, even the right one after that", async () => {
  await employeeWithPhone("4005", "9000000005");
  await request("9000000005");
  const code = wa.lastCode("919000000005")!;
  const wrong = code === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) assert.equal((await verify("9000000005", wrong)).body.error, "wrong_code");
  assert.equal((await verify("9000000005", code)).body.error, "code_expired");
});

test("a code is good for 10 minutes", async () => {
  await employeeWithPhone("4006", "9000000006");
  await request("9000000006");
  const code = wa.lastCode("919000000006")!;
  const { prisma } = await import("../src/db");
  await prisma.phoneLoginCode.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await verify("9000000006", code)).body.error, "code_expired");
});

test("one code per 30 seconds and at most 3 in 15 minutes; only the newest code works", async () => {
  await employeeWithPhone("4007", "9000000007");
  assert.equal((await request("9000000007")).status, 200);
  const first = wa.lastCode("919000000007")!;
  assert.equal((await request("9000000007")).body.error, "too_many_codes", "again within 30 s");
  await timePasses(1);
  assert.equal((await request("9000000007")).status, 200);
  await timePasses(1);
  assert.equal((await request("9000000007")).status, 200);
  await timePasses(1);
  assert.equal((await request("9000000007")).body.error, "too_many_codes", "a 4th within 15 minutes");
  assert.equal(wa.messages.length, 3);

  const newest = wa.lastCode("919000000007")!;
  if (first !== newest) assert.equal((await verify("9000000007", first)).body.error, "wrong_code");
  assert.equal((await verify("9000000007", newest)).status, 200);

  await timePasses(15);
  assert.equal((await request("9000000007")).status, 200, "allowed again after 15 minutes");
});

test("if WhatsApp refuses, the app is told and that code doesn't count", async () => {
  await employeeWithPhone("4008", "9000000008");
  wa.failing = true;
  const r = await request("9000000008");
  assert.equal(r.status, 502);
  assert.equal(r.body.error, "whatsapp_failed");
  wa.failing = false;
  assert.equal((await request("9000000008")).status, 200, "no 30 s wait after a failed send");
});

test("the employee upload's phone_number is what phone sign-in finds; the column is optional", async () => {
  const { hr } = await staffTokens();
  const row = (wallet: string, phone?: string) => ({
    wallet_no: wallet, ref_no: "Crew", amount: "3000", limit: "3000", customer_name: `Employee ${wallet}`, email_id: `${wallet}@test.local`,
    valid_from: "01-Dec-2026", valid_to: "31-Dec-2027", Grade: "G1", DOJ: "01-Jan-2024", "Cost Center": "Toit - Bengaluru",
    ...(phone === undefined ? {} : { phone_number: phone }),
  });
  const upload = (rows: object[]) => api("/api/admin/employees/import", { token: hr, body: { rows } });

  // A blank phone cell is fine: that person just signs in with Google.
  const first = await upload([row("5001", "+91 98765 43210"), row("5002", "9123456780"), row("5003", "")]);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.summary.created, 3);

  assert.equal((await request("9876543210")).status, 200, "the number as typed in the file, +91 and spaces included");
  const v = await verify("9876543210", wa.lastCode("919876543210")!);
  assert.equal(v.status, 200);
  assert.equal((await api("/api/me", { token: v.body.token })).body.employeeCode, "5001", "signed in as the uploaded employee");

  // A later file without the phone_number column keeps the numbers already saved.
  assert.equal((await upload([row("5001"), row("5002"), row("5003")])).status, 200);
  assert.equal((await request("9123456780")).status, 200);
  assert.equal(wa.messages.at(-1).to, "919123456780");
});

test("phone10 reads the usual ways a number is written", async () => {
  const { phone10 } = await import("../src/lib/otp");
  for (const raw of ["9876543210", "+91 98765 43210", "919876543210", "09876543210", "+91-98765-43210", " 98765 43210 "]) {
    assert.equal(phone10(raw), "9876543210", raw);
  }
  for (const raw of ["", null, "12345", "1234567890", "98765432101", "abc"]) assert.equal(phone10(raw), null, String(raw));
});
