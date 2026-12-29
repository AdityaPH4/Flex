import { api, makeEmployee, resetDb, startServer, stopServer, staffTokens } from "./db";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

before(startServer);
after(stopServer);
beforeEach(resetDb);

const adminToken = async (email?: string) => (await import("../src/lib/jwt")).signAdminToken(email);
const hrTicket = { category: "HR_BENEFITS", subject: "Balance looks wrong", message: "My balance shows 0." };
const techTicket = { category: "TECHNICAL", subject: "App won't open", message: "Blank screen." };

test("Google sign-in: the admin and MORE_ADMIN_EMAILS get the admin portal, the tech person the tickets, anyone else nothing", async () => {
  const { googleRole } = await import("../src/lib/jwt");
  const cfg = { adminEmail: "hr@x.in", moreAdminEmails: ["boss@x.in", "both@x.in"], techEmail: "both@x.in" };
  assert.equal(googleRole("hr@x.in", cfg), "admin");
  assert.equal(googleRole("boss@x.in", cfg), "admin");
  assert.equal(googleRole("both@x.in", cfg), "admin", "an admin who is also the tech person gets the admin portal");
  assert.equal(googleRole("tech@x.in", { ...cfg, techEmail: "tech@x.in" }), "tech");
  assert.equal(googleRole("someone@x.in", cfg), null);
  assert.equal(googleRole("", { adminEmail: "", moreAdminEmails: [], techEmail: "" }), null);
});

test("an extra admin's sign-in opens the admin pages; a token for anyone not on the list does not", async () => {
  assert.equal((await api("/api/admin/employees", { token: await adminToken("boss@test.local") })).status, 200);
  assert.equal((await api("/api/admin/employees", { token: await adminToken("stranger@test.local") })).status, 401);
  assert.equal((await api("/api/admin/tickets", { token: await adminToken("stranger@test.local") })).status, 401);
});

test("only ADMIN_EMAIL can set the admin password", async () => {
  const { prisma } = await import("../src/db");
  const boss = await api("/api/admin/password", { token: await adminToken("boss@test.local"), body: { password: "a-long-password-1" } });
  assert.equal(boss.status, 403);
  assert.equal(boss.body.error, "not_password_owner");
  assert.equal(await prisma.adminCredential.count(), 0, "nothing saved");
  assert.equal((await api("/api/admin/password", { token: (await staffTokens()).hr, body: { password: "a-long-password-1" } })).status, 200);
});

test("an admin who is also the tech person sees both kinds of tickets; Technical replies are signed Tech support", async () => {
  const { prisma } = await import("../src/db");
  const { token } = await makeEmployee("2001", 3000);
  const hrT = (await api("/api/me/tickets", { token, body: hrTicket })).body.ticket;
  const techT = (await api("/api/me/tickets", { token, body: techTicket })).body.ticket;

  const both = await adminToken("tech@test.local");
  const list = await api("/api/admin/tickets?status=all", { token: both });
  assert.deepEqual(list.body.tickets.map((t: any) => t.category).sort(), ["HR_BENEFITS", "TECHNICAL"]);
  assert.equal((await api(`/api/admin/tickets/${techT.id}/messages`, { token: both, body: { message: "Fixed it." } })).status, 201);
  assert.equal((await api(`/api/admin/tickets/${hrT.id}/messages`, { token: both, body: { message: "Topped up." } })).status, 201);
  const author = async (id: string) => (await prisma.ticketMessage.findFirst({ where: { ticketId: id, author: { not: "EMPLOYEE" } } }))?.author;
  assert.equal(await author(techT.id), "TECH");
  assert.equal(await author(hrT.id), "HR");

  // Unchanged for the others: HR (ADMIN_EMAIL) still sees only HR & Benefits, an admin-only extra admin likewise.
  for (const t of [(await staffTokens()).hr, await adminToken("boss@test.local")]) {
    const l = await api("/api/admin/tickets?status=all", { token: t });
    assert.deepEqual(l.body.tickets.map((x: any) => x.category), ["HR_BENEFITS"]);
  }
});
