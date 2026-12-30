// Test harness: a real server and a scratch database. Import this FIRST in a test file.
// backend/.env points at production RDS, so this refuses any database but the scratch one on port 5440.
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import net from "node:net";
import path from "node:path";

const SCRATCH = "postgresql://postgres@localhost:5440/treat_test?schema=toit_benefits";
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? SCRATCH;
if (!process.env.DATABASE_URL.includes("localhost:5440")) throw new Error("tests only run against the scratch database on localhost:5440");
Object.assign(process.env, { JWT_SECRET: "test", GOOGLE_CLIENT_ID: "test", CASHIER_PASSWORD_TOIT_INDIRANAGAR: "test", CASHIER_PASSWORD_TOIT_MAHADEVAPURA: "test-mahadevapura", PORT: "4199", ADMIN_EMAIL: "hr@test.local", TECH_EMAIL: "tech@test.local" });
// More admins (Google only): boss is admin only; tech@ is also the tech person, to test someone who is both.
process.env.MORE_ADMIN_EMAILS = " Boss@test.local , tech@test.local";
// Ticket emails go to the fake mail server below, never through the real mailbox in backend/.env.
Object.assign(process.env, { SMTP_HOST: "localhost", SMTP_PORT: "4198", SMTP_USER: "tickets@test.local", SMTP_PASS: "test", TICKET_EMAIL_TECH: "tech-inbox@test.local", TICKET_EMAIL_HR: "hr-inbox@test.local", TICKET_EMAIL_CC: "cc@test.local" });
// Phone sign-in codes go to the fake WhatsApp API below, never to Meta.
Object.assign(process.env, { WHATSAPP_API_URL: "http://localhost:4197", WHATSAPP_PHONE_NUMBER_ID: "test-number", WHATSAPP_ACCESS_TOKEN: "test", WHATSAPP_TEMPLATE_NAME: "treat", WHATSAPP_TEMPLATE_LANGUAGE: "en" });

// Digitory (the nightly reconcile download) goes to the fake below, never to the real back office: backend/.env holds
// the owner's real login, and these override it. RECON_NIGHTLY=off keeps the 4 AM job out of the test server.
Object.assign(process.env, { DIGITORY_API_URL: "http://localhost:4186", DIGITORY_EMAIL: "owner@test.local", DIGITORY_PASSWORD: "test-pass", DIGITORY_ACCOUNT_ID: "18", RECON_NIGHTLY: "off", RECON_ALERT_EMAIL: "alerts@test.local", RECON_GCHAT_WEBHOOK: "http://localhost:4185/chat" });

/** A fake Google Chat webhook on RECON_GCHAT_WEBHOOK: keeps the text of every message posted to the space. */
export function chatSink() {
  const sink = {
    messages: [] as string[],
    start: () => new Promise<void>((resolve, reject) => void server.once("error", reject).listen(4185, resolve)),
    stop: () => void server.close(),
  };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try { sink.messages.push(JSON.parse(body).text); } catch { sink.messages.push(body); }
      res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
    });
  });
  return sink;
}

/** A fake Digitory back office on DIGITORY_API_URL: sign-in gives a token, the export needs it and answers `csv`. */
export function digitorySink() {
  const sink = {
    csv: "",
    mode: "ok" as "ok" | "badLogin" | "unverified" | "otp" | "noStores" | "wrongDay" | "html" | "down",
    exports: [] as { auth?: string; appId: string; form: URLSearchParams }[],
    logins: 0,
    logouts: 0,
    start: () => new Promise<void>((resolve, reject) => void server.once("error", reject).listen(4186, resolve)),
    stop: () => void server.close(),
  };
  const json = (res: http.ServerResponse, status: number, body: unknown) =>
    void res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (sink.mode === "down") return void res.writeHead(503).end("down for maintenance");
      if (req.url === "/login") {
        sink.logins++;
        const b = JSON.parse(body || "{}");
        if (sink.mode === "badLogin" || b.emailID !== "owner@test.local" || b.password !== "test-pass") return json(res, 400, { errCode: 400, message: "Invalid credentials" });
        if (sink.mode === "unverified") return json(res, 403, { errCode: 403, message: "Please verify your email to continue" });
        if (sink.mode === "otp") return json(res, 206, { loggedInEmployee: { id: 7, deviceID: "d" } });
        const stores = sink.mode === "noStores" ? [] : [{ id: 29 }, { id: 33 }, { id: 340 }];
        return json(res, 200, { message: "ok", loggedInEmployee: { accountID: 18, token: "tok-123", stores } });
      }
      if (req.url === "/api/v1/accounts/18/exportDiscountReport") {
        sink.exports.push({ auth: req.headers.authorization, appId: String(req.headers["app-id"] ?? ""), form: new URLSearchParams(body) });
        if (req.headers.authorization !== "Bearer tok-123") return json(res, 401, { errCode: 401, message: "Un-authorized access" });
        if (sink.mode === "html") return void res.writeHead(200, { "Content-Type": "text/html" }).end("<html>maintenance</html>");
        // Like the real export, the title line says the period that was asked for ("wrongDay": some other day).
        const f = new URLSearchParams(body);
        const [from, to] = sink.mode === "wrongDay" ? ["01-Dec-2026", "01-Dec-2026"] : [f.get("fromDate"), f.get("toDate")];
        return void res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8" }).end(sink.csv.replace(/From : [^\s,]+\s+To : [^\s,]+/, `From : ${from}  To : ${to}`));
      }
      if (req.url === "/logout") { sink.logouts++; return json(res, 200, {}); }
      res.writeHead(404).end();
    });
  });
  return sink;
}

/** A fake WhatsApp Cloud API on the test server's WHATSAPP_API_URL: keeps every message body; `failing` answers 500. */
export function whatsappSink() {
  const sink = {
    messages: [] as any[],
    failing: false,
    /** The 6-digit code in the last message sent to this number ("91" + 10 digits). */
    lastCode(to: string) {
      const m = sink.messages.filter((x) => x.to === to).at(-1);
      return m?.template?.components?.[0]?.parameters?.[0]?.text as string | undefined;
    },
    start: () => new Promise<void>((resolve, reject) => void server.once("error", reject).listen(4197, resolve)),
    stop: () => void server.close(),
  };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (sink.failing) return void res.writeHead(500).end('{"error":{"message":"test failure"}}');
      sink.messages.push({ path: req.url, auth: req.headers.authorization, ...JSON.parse(body) });
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"messages":[{"id":"wamid.test"}]}');
    });
  });
  return sink;
}

/** A fake mail server on the test server's SMTP_PORT: keeps every email it is sent (recipients + raw text). */
export function mailSink() {
  const mails: { to: string[]; raw: string }[] = [];
  const server = net.createServer((socket) => {
    let buf = "";
    let to: string[] = [];
    let inData = false;
    socket.write("220 sink\r\n");
    socket.on("data", (chunk) => {
      buf += chunk.toString();
      for (;;) {
        if (inData) {
          const end = buf.indexOf("\r\n.\r\n");
          if (end < 0) return;
          mails.push({ to, raw: buf.slice(0, end).replace(/\r\n(?=[ \t])/g, "") }); // unfold long headers
          buf = buf.slice(end + 5);
          to = [];
          inData = false;
          socket.write("250 ok\r\n");
          continue;
        }
        const eol = buf.indexOf("\r\n");
        if (eol < 0) return;
        const line = buf.slice(0, eol);
        buf = buf.slice(eol + 2);
        const rcpt = /^RCPT TO:<(.*)>/i.exec(line);
        if (rcpt) to.push(rcpt[1]);
        if (/^DATA/i.test(line)) {
          inData = true;
          socket.write("354 go on\r\n");
        } else if (/^QUIT/i.test(line)) socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  return {
    mails,
    start: () => new Promise<void>((resolve, reject) => void server.once("error", reject).listen(4198, resolve)),
    stop: () => void server.close(),
    /** Waits (up to 5 s) for `n` emails mentioning `about`: they go out after the API has answered. */
    async arrived(n: number, about: string) {
      const mine = () => mails.filter((m) => m.raw.includes(about));
      for (let i = 0; i < 50 && mine().length < n; i++) await new Promise((r) => setTimeout(r, 100));
      return mine();
    },
  };
}

const BASE = "http://localhost:4199";
let server: ChildProcess | null = null;

export async function startServer() {
  // Something already on the port would answer instead of the server spawned here (which then dies on
  // EADDRINUSE), so the tests would check old code against whatever database it uses. Refuse.
  const already = await fetch(`${BASE}/health`).then(() => true, () => false);
  if (already) throw new Error("port 4199 is already in use: stop that server before running the tests");
  const root = path.join(__dirname, "..");
  server = spawn(path.join(root, "node_modules/.bin/tsx"), ["src/server.ts"], { cwd: root, env: process.env, stdio: "ignore" });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${BASE}/health`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("test server did not start");
}

export async function stopServer() {
  server?.kill();
  const { prisma } = await import("../src/db");
  await prisma.$disconnect();
}

/** Empties every table in the scratch schema. */
export async function resetDb() {
  const { prisma } = await import("../src/db");
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'toit_benefits' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `toit_benefits."${t.tablename}"`).join(", ")} CASCADE`);
}

/** An active employee with this month's period at `allowance`, and a signed-in session token. */
export async function makeEmployee(code: string, allowance: number) {
  const { prisma } = await import("../src/db");
  const { signSessionToken } = await import("../src/lib/jwt");
  const role = await prisma.role.upsert({ where: { name: `Test ${allowance}` }, update: {}, create: { name: `Test ${allowance}`, monthlyAllowance: allowance } });
  const employee = await prisma.employee.create({ data: { employeeCode: code, name: `Employee ${code}`, email: `${code}@test.local`, roleId: role.id } });
  const now = new Date();
  const period = await prisma.benefitPeriod.create({ data: { employeeId: employee.id, year: now.getFullYear(), month: now.getMonth() + 1, allowance } });
  const session = await prisma.session.create({ data: { employeeId: employee.id, deviceId: `dev-${code}` } });
  const token = signSessionToken({ sessionId: session.id, employeeId: employee.id, deviceId: session.deviceId });
  return { employee, period, token };
}

export async function api(urlPath: string, opts: { token?: string; method?: string; body?: unknown } = {}) {
  const res = await fetch(BASE + urlPath, {
    method: opts.method ?? (opts.body ? "POST" : "GET"),
    headers: { "Content-Type": "application/json", ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

export async function cashierToken() {
  const { body } = await api("/api/cashier/login", { body: { password: "test" } });
  return body.token as string;
}

export async function periodOf(employeeId: string) {
  const { prisma } = await import("../src/db");
  const p = await prisma.benefitPeriod.findFirstOrThrow({ where: { employeeId } });
  return { held: Number(p.held), used: Number(p.used) };
}

/** Admin dashboard tokens: HR (the ADMIN_EMAIL admin) and the tech person (TECH_EMAIL). */
export async function staffTokens() {
  const { signAdminToken, signTechToken } = await import("../src/lib/jwt");
  return { hr: signAdminToken(), tech: signTechToken() };
}
