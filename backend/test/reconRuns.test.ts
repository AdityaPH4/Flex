import { api, chatSink, digitorySink, mailSink, resetDb, startServer, stopServer, staffTokens } from "./db";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

const dig = digitorySink();
const mail = mailSink();
const chat = chatSink();
before(chat.start);
after(chat.stop);
before(startServer);
before(dig.start);
before(mail.start);
after(stopServer);
after(dig.stop);
after(mail.stop);

// The shape of Digitory's real export (title line, header, "Open Discount" summary, order lines with their item lines,
// totals), with made-up orders: one carries an OTP Treat never issued, one has no OTP.
const HEADER = "Order Number,Date,Time,Employee Name,Discount Name,Discount %,Modifiers,Qty,Total Sales,Discount Amount,Discount Reason,Discount Comment,Department,Course,Cuisine,Category";
const DAY_CSV = [
  "Discount Report,Toit,,From : 28-Dec-2026  To : 28-Dec-2026,,Generated On : 29-Dec-2026 04:00 AM",
  "",
  HEADER,
  "",
  'Open Discount,,,,,,,,221.00,"1,500.00",,',
  '46900101,28-Dec-2026,20:15:00,RAVI K,"Open Discount (500.00)",,,,1200.00,500.00,ESA,TREAT 123456',
  ",,,,Chicken 62 Each,,,1,400.00,377.95,,,FOOD,,,",
  '46900102,28-Dec-2026,21:00:00,RAVI K,"Open Discount (1,000.00)",,,,"2,400.00","1,000.00",ESA,"Manager comp, table 4"',
  "Total Tax,,,,,,,,,,,",
  'Total,,,,,,,,"3,600.00","1,500.00",,',
].join("\r\n");
const EMPTY_CSV = ["Discount Report,Toit,,From : 28-Dec-2026  To : 28-Dec-2026,,Generated On : 29-Dec-2026 04:00 AM", "", HEADER, "", "Open Discount,,,,,,,,0.00,0.00,,"].join("\n");

beforeEach(async () => {
  await resetDb();
  Object.assign(dig, { mode: "ok", csv: DAY_CSV, logins: 0, logouts: 0 });
  dig.exports.length = 0;
  chat.messages.length = 0;
});

test("the Digitory CSV reads the way the admin page reads it; a day with no orders is fine", async () => {
  const { parseDiscountReportCsv } = await import("../src/lib/discountReportCsv");
  const r = parseDiscountReportCsv(DAY_CSV);
  assert.equal(r.from, "28-Dec-2026");
  assert.equal(r.to, "28-Dec-2026");
  assert.equal(r.outlet, "Toit");
  assert.equal(r.orders.length, 2, "item, summary, tax and total lines are skipped");
  assert.deepEqual(r.orders[1], {
    orderNo: "46900102", date: "28-Dec-2026", time: "21:00:00", cashier: "RAVI K", discountName: "Open Discount (1,000.00)",
    discountAmount: 1000, totalSales: 2400, discountReason: "ESA", comment: "Manager comp, table 4",
  });
  assert.equal(parseDiscountReportCsv(EMPTY_CSV).orders.length, 0);
  const inch = DAY_CSV.replace("Chicken 62 Each", 'Margherita 12" Pizza Each');
  assert.equal(parseDiscountReportCsv(inch).orders.length, 2, "an inch mark in an item name is just a character");
  assert.throws(() => parseDiscountReportCsv("<html>maintenance</html>"), /Order Number/);
});

test("fetching a day signs in, asks for that day's Open Discount CSV for every store, and signs out", async () => {
  const { fetchDiscountReportCsv } = await import("../src/lib/digitory");
  const r = await fetchDiscountReportCsv({ y: 2026, m: 12, d: 28 });
  assert.equal(r.csv, DAY_CSV);
  assert.deepEqual(r.storeIds, [29, 33, 340]);
  const e = dig.exports[0];
  assert.equal(e.auth, "Bearer tok-123");
  assert.equal(e.appId, "backOffice-ui");
  assert.equal(e.form.get("fromDate"), "28-Dec-2026");
  assert.equal(e.form.get("toDate"), "28-Dec-2026");
  assert.deepEqual(e.form.getAll("storeIDs[]"), ["29", "33", "340"]);
  assert.equal(e.form.get("discountType"), "3", "Open Discount");
  assert.equal(e.form.get("reportType"), "Csv");
  assert.equal(dig.logouts, 1);
});

test("a refused sign-in, a page that isn't the CSV and a server that is down are each reported plainly", async () => {
  const { fetchDiscountReportCsv } = await import("../src/lib/digitory");
  const day = { y: 2026, m: 12, d: 28 };
  dig.mode = "badLogin";
  await assert.rejects(fetchDiscountReportCsv(day), (e: any) => e.code === "login_refused");
  dig.mode = "html";
  await assert.rejects(fetchDiscountReportCsv(day), (e: any) => e.code === "bad_answer");
  assert.equal(dig.logouts, 1, "signed out even when the report was wrong");
  dig.mode = "down";
  await assert.rejects(fetchDiscountReportCsv(day), (e: any) => e.code === "unreachable");
  dig.mode = "unverified";
  await assert.rejects(fetchDiscountReportCsv(day), (e: any) => e.code === "login_refused" && /verif/i.test(e.message));
  dig.mode = "otp";
  await assert.rejects(fetchDiscountReportCsv(day), (e: any) => e.code === "login_refused" && /OTP/.test(e.message));
  dig.mode = "noStores";
  await assert.rejects(fetchDiscountReportCsv(day), (e: any) => e.code === "bad_answer" && /store/i.test(e.message));
});

test("Fetch now saves the day's run with its result, and the history lists it under that day", async () => {
  const { hr, tech } = await staffTokens();
  const r = await api("/api/admin/recon-runs/fetch", { token: hr, body: { day: "2026-12-28" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const run = r.body.run;
  assert.equal(run.status, "ok");
  assert.equal(run.source, "fetch");
  assert.equal(run.by, "hr@test.local");
  assert.equal(run.day, "2026-12-28");
  assert.equal(run.orders, 2);
  assert.equal(run.result.summary.byCategory.unknownOtp, 1, "TREAT 123456 was never issued");
  assert.equal(run.result.summary.noOtp, 1);

  const list = await api("/api/admin/recon-runs?day=2026-12-28", { token: hr });
  assert.equal(list.status, 200);
  assert.equal(list.body.runs.length, 1);
  assert.equal(list.body.runs[0].id, run.id);
  assert.equal(list.body.runs[0].result, undefined, "the list carries the summary, not the whole result");
  const one = await api(`/api/admin/recon-runs/${run.id}`, { token: hr });
  assert.equal(one.body.run.result.noOtp.length, 1);
  assert.equal((await api("/api/admin/recon-runs?day=2026-12-27", { token: hr })).body.runs.length, 0);
  assert.equal((await api("/api/admin/recon-runs?day=2026-12-28", { token: tech })).status, 401, "not the tech person's page");
  assert.equal(chat.messages.length, 0, "a fetch from the admin page says nothing in the Chat space");
});

test("an uploaded report is saved to the history too", async () => {
  const { hr } = await staffTokens();
  const { parseDiscountReportCsv } = await import("../src/lib/discountReportCsv");
  const up = await api("/api/admin/reconcile", { token: hr, body: parseDiscountReportCsv(DAY_CSV) });
  assert.equal(up.status, 200);
  assert.equal(typeof up.body.runId, "string");
  const list = await api("/api/admin/recon-runs?day=2026-12-28", { token: hr });
  assert.equal(list.body.runs.length, 1);
  assert.equal(list.body.runs[0].source, "upload");
  assert.equal(list.body.runs[0].status, "ok");
});

test("a failed fetch is kept as failed with the reason; no future days", async () => {
  const { hr } = await staffTokens();
  dig.mode = "badLogin";
  const r = await api("/api/admin/recon-runs/fetch", { token: hr, body: { day: "2026-12-28" } });
  assert.equal(r.status, 502);
  assert.equal(r.body.error, "login_refused");
  const list = await api("/api/admin/recon-runs?day=2026-12-28", { token: hr });
  assert.equal(list.body.runs[0].status, "failed");
  assert.match(list.body.runs[0].error, /sign/i);
  assert.equal((await api("/api/admin/recon-runs/fetch", { token: hr, body: { day: "2999-01-01" } })).status, 400);
  dig.mode = "wrongDay";
  const wrong = await api("/api/admin/recon-runs/fetch", { token: hr, body: { day: "2026-12-28" } });
  assert.equal(wrong.status, 502);
  assert.equal(wrong.body.error, "bad_answer");
  assert.match(wrong.body.message, /01-Dec-2026/);
  assert.equal((await api("/api/admin/recon-runs?day=not-a-day", { token: hr })).status, 400);
});

test("the nightly job: the day before, once, after 4 AM; a retry 10 minutes after a failure; an email after the third", async () => {
  const { nightlyTick } = await import("../src/lib/reconRuns");
  const { prisma } = await import("../src/db");
  const ist = (h: number, m: number) => new Date(Date.UTC(2026, 11, 29, h, m) - 5.5 * 3600e3); // 29 Dec 2026, India time
  const runs = () => prisma.reconRun.findMany({ where: { day: new Date(Date.UTC(2026, 11, 28)) }, orderBy: { startedAt: "asc" } });
  await prisma.reconRun.create({ data: { day: new Date(Date.UTC(2026, 11, 27)), source: "nightly", status: "ok", startedAt: new Date(ist(4, 2).getTime() - 86400e3) } }); // the 27th was checked at 4:02 AM on the 28th

  dig.mode = "down";
  await nightlyTick(ist(3, 59));
  assert.equal((await runs()).length, 0, "nothing before 4 AM");
  await nightlyTick(ist(4, 1));
  assert.equal((await runs()).length, 1);
  await nightlyTick(ist(4, 5));
  assert.equal((await runs()).length, 1, "waits 10 minutes before trying again");
  await nightlyTick(ist(4, 12));
  await nightlyTick(ist(4, 23));
  const failed = await runs();
  assert.equal(failed.length, 3);
  assert.ok(failed.every((r) => r.status === "failed" && r.source === "nightly"));
  assert.equal(failed[0].day.toISOString().slice(0, 10), "2026-12-28", "the day before");
  const [alert] = await mail.arrived(1, "alerts@test.local");
  assert.ok(alert, "an email after the third failure");
  assert.match(alert.raw, /28 Dec 2026/);
  assert.equal(chat.messages.length, 1, "one Chat message, after the third failure only");
  assert.match(chat.messages[0], /^Recon did not run due to an error for 28 Dec\. Report not fetched\. Error: .*503/);
  await nightlyTick(ist(4, 40));
  assert.equal((await runs()).length, 3, "no fourth try that night");
  assert.equal(chat.messages.length, 1);

  await prisma.reconRun.deleteMany({ where: { day: new Date(Date.UTC(2026, 11, 28)) } });
  dig.mode = "ok";
  await nightlyTick(ist(4, 2));
  const ok = await runs();
  assert.equal(ok.length, 1);
  assert.equal(ok[0].status, "ok");
  assert.equal(ok[0].orders, 2);
  assert.equal(chat.messages.at(-1), "Recon ran at 4:02 AM for 28 Dec. Report fetched.");
  await nightlyTick(ist(5, 0));
  assert.equal((await runs()).length, 1, "done for the night");
  assert.equal(chat.messages.length, 2, "no second message that night");
});

test("when the report arrives but can't be read, the night's message says it was fetched", async () => {
  const { nightlyTick } = await import("../src/lib/reconRuns");
  const ist = (h: number, m: number) => new Date(Date.UTC(2026, 11, 29, h, m) - 5.5 * 3600e3);
  const { prisma } = await import("../src/db");
  await prisma.reconRun.create({ data: { day: new Date(Date.UTC(2026, 11, 27)), source: "nightly", status: "ok", startedAt: new Date(ist(4, 2).getTime() - 86400e3) } });
  dig.csv = "not,a,report\n1,2,3";
  for (const t of [ist(4, 1), ist(4, 12), ist(4, 23)]) await nightlyTick(t);
  assert.equal(chat.messages.length, 1);
  assert.match(chat.messages[0], /^Recon did not run due to an error for 28 Dec\. Report fetched\. Error: .*Order Number/);
});

test("a fetch before the day closed doesn't stop the 4 AM run; a day missed past midnight is still fetched", async () => {
  const { nightlyTick } = await import("../src/lib/reconRuns");
  const { prisma } = await import("../src/db");
  const at = (d: number, h: number, m: number) => new Date(Date.UTC(2026, 11, d, h, m) - 5.5 * 3600e3);
  // Someone peeked at the 28th at 3 PM that day (half a day of orders); the 27th never ran at all.
  await prisma.reconRun.create({ data: { day: new Date(Date.UTC(2026, 11, 28)), source: "fetch", status: "ok", startedAt: at(28, 15, 0) } });
  await nightlyTick(at(29, 4, 1));
  await nightlyTick(at(29, 4, 7));
  const nightly = await prisma.reconRun.findMany({ where: { source: "nightly" }, orderBy: { startedAt: "asc" } });
  assert.deepEqual(nightly.map((r) => r.day.toISOString().slice(0, 10)), ["2026-12-27", "2026-12-28"], "the missed 27th first, then the 28th");
  assert.ok(nightly.every((r) => r.status === "ok"));
});
