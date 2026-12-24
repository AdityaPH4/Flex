import { api, mailSink, makeEmployee, resetDb, startServer, stopServer, staffTokens } from "./db";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

const sink = mailSink();
before(startServer);
before(sink.start);
after(stopServer);
after(sink.stop);
beforeEach(resetDb);

const raise = (token: string, body: object) => api("/api/me/tickets", { token, body });
const hrTicket = { category: "HR_BENEFITS", subject: "Balance looks wrong", message: "My balance shows 0 after the upload." };
const techTicket = { category: "TECHNICAL", subject: "App won't open", message: "It shows a blank screen." };

// ---------- employee side ----------

test("an employee raises a ticket and sees it, open, in their list", async () => {
  const { token } = await makeEmployee("2001", 3000);
  const r = await raise(token, hrTicket);
  assert.equal(r.status, 201);
  assert.equal(r.body.ticket.status, "OPEN");
  assert.equal(r.body.ticket.category, "HR_BENEFITS");
  assert.equal(typeof r.body.ticket.number, "number");
  const list = await api("/api/me/tickets", { token });
  assert.equal(list.body.tickets.length, 1);
  assert.equal(list.body.tickets[0].subject, "Balance looks wrong");
  const one = await api(`/api/me/tickets/${r.body.ticket.id}`, { token });
  assert.equal(one.body.ticket.messages.length, 1);
  assert.equal(one.body.ticket.messages[0].from, "you");
});

test("a new ticket is emailed to its team's inbox, who raised it and the issue in the subject", async () => {
  const { prisma } = await import("../src/db");
  const withPhone = await makeEmployee("2098", 3000);
  await prisma.employee.update({ where: { id: withPhone.employee.id }, data: { phone: "9876543210" } });
  const noPhone = await makeEmployee("2099", 3000);
  await raise(withPhone.token, techTicket);
  await raise(noPhone.token, hrTicket);

  const [tech] = await sink.arrived(1, "2098@test.local");
  assert.ok(tech, "the Technical ticket was emailed");
  assert.deepEqual(tech.to, ["tech-inbox@test.local", "cc@test.local"]);
  assert.match(tech.raw, /^Cc: cc@test\.local/m);
  assert.match(tech.raw, /^Subject: .*Employee 2098 \/ 9876543210 \/ 2098@test\.local: App won't open/m);
  assert.match(tech.raw, /^From: .*tickets@test\.local/m);
  assert.match(tech.raw, /^Reply-To: 2098@test\.local/m);
  assert.match(tech.raw, /It shows a blank screen\./);

  const [hr] = await sink.arrived(1, "2099@test.local");
  assert.ok(hr, "the HR & Benefits ticket was emailed");
  assert.deepEqual(hr.to, ["hr-inbox@test.local", "cc@test.local"]);
  assert.match(hr.raw, /^Subject: .*Employee 2099 \/ no phone \/ 2099@test\.local: Balance looks wrong/m);
});

test("a ticket is checked: category, subject 1-80, message 1-2000", async () => {
  const { token } = await makeEmployee("2002", 3000);
  assert.equal((await raise(token, { ...hrTicket, category: "OTHER" })).status, 400);
  assert.equal((await raise(token, { ...hrTicket, subject: "   " })).status, 400);
  assert.equal((await raise(token, { ...hrTicket, subject: "x".repeat(81) })).status, 400);
  assert.equal((await raise(token, { ...hrTicket, message: "" })).status, 400);
  assert.equal((await raise(token, { ...hrTicket, message: "x".repeat(2001) })).status, 400);
});

test("an employee can't see or reply to someone else's ticket", async () => {
  const a = await makeEmployee("2003", 3000);
  const b = await makeEmployee("2004", 3000);
  const t = (await raise(a.token, hrTicket)).body.ticket;
  assert.equal((await api(`/api/me/tickets/${t.id}`, { token: b.token })).status, 404);
  assert.equal((await api(`/api/me/tickets/${t.id}/messages`, { token: b.token, body: { message: "hi" } })).status, 404);
  assert.equal((await api("/api/me/tickets", { token: b.token })).body.tickets.length, 0);
});

// ---------- staff side ----------

test("HR sees only HR & Benefits tickets, the tech person only Technical ones", async () => {
  const { token } = await makeEmployee("2005", 3000);
  const h = (await raise(token, hrTicket)).body.ticket;
  const t = (await raise(token, techTicket)).body.ticket;
  const { hr, tech } = await staffTokens();
  const hrList = await api("/api/admin/tickets?status=all", { token: hr });
  assert.deepEqual(hrList.body.tickets.map((x: any) => x.id), [h.id]);
  assert.equal(hrList.body.openCount, 1);
  assert.equal(hrList.body.tickets[0].employee.employeeCode, "2005");
  const techList = await api("/api/admin/tickets?status=all", { token: tech });
  assert.deepEqual(techList.body.tickets.map((x: any) => x.id), [t.id]);
  assert.equal((await api(`/api/admin/tickets/${t.id}`, { token: hr })).status, 404);
  assert.equal((await api(`/api/admin/tickets/${h.id}`, { token: tech })).status, 404);
  assert.equal((await api(`/api/admin/tickets/${t.id}/messages`, { token: hr, body: { message: "x" } })).status, 404);
});

test("a team reply answers the ticket, an employee reply reopens it, resolve closes it", async () => {
  const { token } = await makeEmployee("2006", 3000);
  const t = (await raise(token, hrTicket)).body.ticket;
  const { hr } = await staffTokens();
  const reply = await api(`/api/admin/tickets/${t.id}/messages`, { token: hr, body: { message: "Fixed, please check." } });
  assert.equal(reply.status, 201);
  let mine = (await api(`/api/me/tickets/${t.id}`, { token })).body.ticket;
  assert.equal(mine.status, "ANSWERED");
  assert.equal(mine.messages[1].from, "HR team");
  assert.equal((await api(`/api/me/tickets/${t.id}/messages`, { token, body: { message: "Still 0." } })).status, 201);
  assert.equal((await api(`/api/me/tickets/${t.id}`, { token })).body.ticket.status, "OPEN");
  assert.equal((await api(`/api/admin/tickets/${t.id}/resolve`, { token: hr, method: "POST" })).status, 200);
  mine = (await api(`/api/me/tickets/${t.id}`, { token })).body.ticket;
  assert.equal(mine.status, "RESOLVED");
  const late = await api(`/api/me/tickets/${t.id}/messages`, { token, body: { message: "one more thing" } });
  assert.equal(late.status, 409);
  assert.equal(late.body.error, "ticket_resolved");
  // a team reply on a resolved ticket reopens it as answered
  await api(`/api/admin/tickets/${t.id}/messages`, { token: hr, body: { message: "Reopening: see above." } });
  assert.equal((await api(`/api/me/tickets/${t.id}`, { token })).body.ticket.status, "ANSWERED");
});

test("status filter: open, answered, resolved", async () => {
  const { token } = await makeEmployee("2007", 3000);
  const a = (await raise(token, hrTicket)).body.ticket;
  const b = (await raise(token, { ...hrTicket, subject: "second" })).body.ticket;
  const { hr } = await staffTokens();
  await api(`/api/admin/tickets/${b.id}/messages`, { token: hr, body: { message: "ok" } });
  const ids = async (s: string) => (await api(`/api/admin/tickets?status=${s}`, { token: hr })).body.tickets.map((x: any) => x.id);
  assert.deepEqual(await ids("open"), [a.id]);
  assert.deepEqual(await ids("answered"), [b.id]);
  assert.deepEqual(await ids("resolved"), []);
  assert.equal((await api("/api/admin/tickets?status=bogus", { token: hr })).status, 400);
});

test("a ticket in the wrong category can be sent to the other team", async () => {
  const { token } = await makeEmployee("2008", 3000);
  const t = (await raise(token, hrTicket)).body.ticket;
  const { hr, tech } = await staffTokens();
  const moved = await api(`/api/admin/tickets/${t.id}/move`, { token: hr, method: "POST" });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.ticket.category, "TECHNICAL");
  assert.equal((await api(`/api/admin/tickets/${t.id}`, { token: hr })).status, 404);
  const seen = await api(`/api/admin/tickets/${t.id}`, { token: tech });
  assert.equal(seen.status, 200);
  assert.equal(seen.body.ticket.messages[0].from, "employee");
});

test("the tech token opens only the tickets: not the rest of the admin API, not the app", async () => {
  const { tech, hr } = await staffTokens();
  assert.equal((await api("/api/admin/employees", { token: tech })).status, 401);
  assert.equal((await api("/api/me", { token: tech })).status, 401);
  assert.equal((await api("/api/cashier/payments", { token: tech })).status, 401);
  assert.equal((await api("/api/me", { token: hr })).status, 401);
  assert.equal((await api("/api/admin/tickets")).status, 401);
  const { token } = await makeEmployee("2009", 3000);
  assert.equal((await api("/api/admin/tickets", { token })).status, 401);
});

test("with no tech person set (or the same email as the admin), HR sees both kinds", async () => {
  const { categoriesFor } = await import("../src/routes/tickets");
  assert.deepEqual(categoriesFor("hr", { techEmail: "", adminEmail: "hr@x" }), ["HR_BENEFITS", "TECHNICAL"]);
  assert.deepEqual(categoriesFor("hr", { techEmail: "hr@x", adminEmail: "hr@x" }), ["HR_BENEFITS", "TECHNICAL"]);
  assert.deepEqual(categoriesFor("hr", { techEmail: "tech@x", adminEmail: "hr@x" }), ["HR_BENEFITS"]);
  assert.deepEqual(categoriesFor("tech", { techEmail: "tech@x", adminEmail: "hr@x" }), ["TECHNICAL"]);
});

test("a ticket sent to the other team is open again for them", async () => {
  const { token } = await makeEmployee("2011", 3000);
  const t = (await raise(token, hrTicket)).body.ticket;
  const { hr, tech } = await staffTokens();
  await api(`/api/admin/tickets/${t.id}/messages`, { token: hr, body: { message: "Passing this to tech." } });
  const moved = await api(`/api/admin/tickets/${t.id}/move`, { token: hr, method: "POST" });
  assert.equal(moved.body.ticket.status, "OPEN");
  const open = await api("/api/admin/tickets?status=open", { token: tech });
  assert.deepEqual(open.body.tickets.map((x: any) => x.id), [t.id]);
  assert.equal(open.body.openCount, 1);
});

test("HR's ticket actions are in the activity log as plain sentences; the tech person's are not", async () => {
  const { prisma } = await import("../src/db");
  const { describeActivity } = await import("../src/lib/activityText");
  const { token } = await makeEmployee("2010", 3000);
  const h = (await raise(token, hrTicket)).body.ticket;
  const t = (await raise(token, techTicket)).body.ticket;
  const { hr, tech } = await staffTokens();
  await api(`/api/admin/tickets/${h.id}/messages`, { token: hr, body: { message: "On it." } });
  await api(`/api/admin/tickets/${t.id}/messages`, { token: tech, body: { message: "On it." } });
  await new Promise((r) => setTimeout(r, 300)); // the log row is written after the response
  const rows = await prisma.eventLog.findMany();
  assert.equal(rows.length, 1);
  const line = describeActivity(rows[0].event, rows[0].detail, rows[0].status, rows[0].error);
  assert.equal(line?.what, `Replied to ticket #${h.number} from Employee 2010 (wallet 2010)`);
});
