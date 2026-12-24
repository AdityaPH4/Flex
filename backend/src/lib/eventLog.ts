import type { Request, Response, NextFunction } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db";

// How long the activity log is kept (and shown): older rows are deleted.
export const EVENT_LOG_DAYS = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

// The activity log is for HR and the admin: only what is done in the admin portal is kept (signing in,
// importing or downloading the employee list, revoking balances...). Nothing the employees do in the app
// and nothing the cashier does at the till is ever written. lib/activityText.ts turns a row into a sentence.
const MOUNTS = /^\/api\/admin(?=[/?]|$)/;

// Looking at a page or a list isn't logged; downloading everyone's data is.
const LOGGED_READS = new Set(["GET /api/admin/employees/export"]);

type LogInfo = {
  actor?: "admin";
  detail?: Record<string, unknown>;
};

// Admin routes call this to say "this is an admin action" and to add facts worth keeping, in plain values
// (a name, a count, a label like "New joiners") - never passwords, tokens or whole request bodies.
// The row is written by eventLogger once the response has been sent.
export function setLog(res: Response, info: LogInfo) {
  const cur: LogInfo = res.locals.log ?? {};
  res.locals.log = { ...cur, ...info, detail: { ...cur.detail, ...info.detail } };
}

// One row per logged admin action. Never slows or breaks a request: the write isn't
// awaited and a failure is only logged to the console.
export function eventLogger(req: Request, res: Response, next: NextFunction) {
  const base = MOUNTS.exec(req.originalUrl)?.[0];
  if (!base) return next();

  // The API answers every refusal with { error: "<code>" } - keep that code.
  let error: string | undefined;
  const json = res.json.bind(res);
  res.json = ((body?: any) => {
    if (typeof body?.error === "string") error = body.error;
    return json(body);
  }) as typeof res.json;

  res.on("finish", () => {
    const { actor, detail } = (res.locals.log ?? {}) as LogInfo;
    if (actor !== "admin") return; // not an admin-portal action (or not signed in as one): never logged
    // The route pattern ("/employees/:employeeCode/revoke-balance"), so wallet numbers
    // don't split one kind of event into hundreds; they go in detail.
    const event = `${req.method} ${req.route ? base + req.route.path : req.originalUrl.split("?")[0]}`.slice(0, 200).replace(/\/$/, "");
    if (req.method === "GET" && !LOGGED_READS.has(event)) return;
    const full = { ...req.params, ...detail };
    prisma.eventLog
      .create({
        data: {
          actor,
          event,
          status: res.statusCode,
          error,
          ip: req.ip,
          detail: Object.keys(full).length ? (full as Prisma.InputJsonObject) : undefined,
        },
      })
      .catch((err) => console.error("event log write failed:", err));
  });
  next();
}

// Deletes entries past EVENT_LOG_DAYS - and anything not from the admin portal, which this log no
// longer keeps (older versions also recorded the employee app and the cashier): once at start-up, then every 6 hours.
// (The admin page also filters by age, so what it shows is exact in between.)
export function startEventLogPruning() {
  const run = () =>
    prisma.eventLog
      .deleteMany({ where: { OR: [{ at: { lt: new Date(Date.now() - EVENT_LOG_DAYS * DAY_MS) } }, { actor: { not: "admin" } }] } })
      .then(({ count }) => count && console.log(`[eventlog] deleted ${count} old or non-admin entries`))
      .catch((err) => console.error("event log prune failed:", err));
  run();
  setInterval(run, 6 * 60 * 60 * 1000);
}
