// The reconcile history (ReconRun) and the nightly job. At 4 AM India time the day before's Digitory Discount Report
// is fetched (lib/digitory.ts), read (lib/discountReportCsv.ts), checked against Treat (lib/reconcile.ts) and saved,
// so the Reconcile page can show any day's result. Treat's business day ends at 3 AM (lib/reconcile.ts), so at 4 AM
// the day is closed. A failed try is saved with its reason and tried again 10 minutes later, at most 3 times a night;
// the third failure emails RECON_ALERT_EMAIL. A server that was down at 4 AM catches up when it starts again.
// The night's outcome goes to a Google Chat space (RECON_GCHAT_WEBHOOK): ran, or did not run and why.
import type { Prisma, ReconRun } from "@prisma/client";
import { prisma } from "../db";
import { env } from "../env";
import { sendMail } from "./mail";
import { DigitoryError, digitoryDate, fetchDiscountReportCsv, type Day } from "./digitory";
import { parseDiscountReportCsv } from "./discountReportCsv";
import { reconcileDiscountReport, reportDay, type ReportInput } from "./reconcile";

const IST_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const NIGHTLY_HOUR = 4; // India time
const RETRY_MS = 10 * 60 * 1000;
const MAX_TRIES = 3;

/** A day as Prisma stores a @db.Date (UTC midnight), and back. */
export const dayDate = (d: Day) => new Date(Date.UTC(d.y, d.m - 1, d.d));
export const dayOf = (date: Date): Day => ({ y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() });
/** The India-time calendar day of an instant, and the day before a day. */
export const istDay = (now: Date): Day => dayOf(new Date(now.getTime() + IST_MS));
export const dayBefore = (d: Day): Day => dayOf(new Date(dayDate(d).getTime() - DAY_MS));
export const ymd = (d: Day) => dayDate(d).toISOString().slice(0, 10); // "2026-12-28"
const pretty = (d: Day) => dayDate(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }); // "28 Dec 2026"
const short = (d: Day) => dayDate(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }); // "28 Dec"
const clock = (t: Date) => t.toLocaleTimeString("en-US", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" }); // "4:02 AM"

const json = (v: unknown) => v as Prisma.InputJsonValue;
/** When a business day closes: 3 AM India time the next morning (lib/reconcile.ts). */
export const closedAt = (d: Day) => new Date(dayDate(d).getTime() + DAY_MS + 3 * 60 * 60 * 1000 - IST_MS);

/**
 * Fetches a day's report from Digitory, checks it against Treat and saves the run. Never throws: a failure is saved
 * as a failed run, and `errorCode` says why (DigitoryError codes, or "unreadable" when the file can't be read).
 */
export async function fetchAndReconcile(opts: { day: Day; source: "nightly" | "fetch"; by?: string; attempt?: number; now?: Date }): Promise<{ run: ReconRun; errorCode?: string; fetched: boolean }> {
  const base = { day: dayDate(opts.day), source: opts.source, by: opts.by ?? null, attempt: opts.attempt ?? 1, startedAt: opts.now ?? new Date() };
  let fetched = false; // Digitory sent the report's CSV (whatever happened after)
  try {
    const { csv, storeIds } = await fetchDiscountReportCsv(opts.day);
    fetched = true;
    let input: ReportInput;
    try {
      input = parseDiscountReportCsv(csv);
    } catch (err) {
      throw new DigitoryError("bad_answer", `Digitory's file couldn't be read: ${(err as Error).message}`);
    }
    const asked = digitoryDate(opts.day);
    const from = reportDay(input.from), to = reportDay(input.to);
    if ((from && ymd(from) !== ymd(opts.day)) || (to && ymd(to) !== ymd(opts.day)))
      throw new DigitoryError("bad_answer", `Digitory sent the report for ${input.from} to ${input.to}, not ${asked}.`);
    input = { ...input, from: asked, to: asked }; // the "missing from Digitory" check always covers the day asked for
    const result = await reconcileDiscountReport(prisma, input);
    const run = await prisma.reconRun.create({
      data: { ...base, status: "ok", orders: input.orders.length, stores: storeIds.join(","), summary: json(result.summary), result: json(result), finishedAt: new Date() },
    });
    return { run, fetched };
  } catch (err) {
    const raw = (err as Error).message ?? String(err);
    const message = env.digitory.password.length >= 4 ? raw.split(env.digitory.password).join("***") : raw;
    console.error(`[recon] ${opts.source} fetch for ${pretty(opts.day)} failed: ${message}`);
    const run = await prisma.reconRun.create({ data: { ...base, status: "failed", error: message.slice(0, 500), finishedAt: new Date() } });
    return { run, errorCode: err instanceof DigitoryError ? err.code : "failed", fetched };
  }
}

/** Saves a report an admin uploaded by hand (it was already checked by the Reconcile route). */
export async function saveUploadRun(input: ReportInput, result: Awaited<ReturnType<typeof reconcileDiscountReport>>, by?: string) {
  const from = reportDay(input.from);
  const to = reportDay(input.to);
  const day = from ?? istDay(new Date());
  const toDay = to && ymd(to) !== ymd(day) ? dayDate(to) : null;
  return prisma.reconRun.create({
    data: { day: dayDate(day), toDay, source: "upload", status: "ok", by: by ?? null, orders: input.orders.length, summary: json(result.summary), result: json(result), finishedAt: new Date() },
  });
}

/** Every run that covers a day (an uploaded report spanning several days included), newest first. */
export function runsForDay(day: Day) {
  const d = dayDate(day);
  return prisma.reconRun.findMany({ where: { OR: [{ day: d }, { day: { lte: d }, toDay: { gte: d } }] }, orderBy: { startedAt: "desc" } });
}

/** A run as the admin API sends it: the whole result only when asked (the day's list carries summaries). */
export function runView(r: ReconRun, withResult: boolean) {
  return {
    id: r.id,
    day: r.day.toISOString().slice(0, 10),
    toDay: r.toDay ? r.toDay.toISOString().slice(0, 10) : null,
    source: r.source,
    status: r.status,
    attempt: r.attempt,
    by: r.by,
    error: r.error,
    orders: r.orders,
    stores: r.stores,
    summary: r.summary,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    ...(withResult ? { result: r.result } : {}),
  };
}

/** One short line to the Google Chat space. Never fails the job; never logs the link (it is a secret). */
async function postToChat(text: string) {
  if (!env.reconChatWebhook) return;
  try {
    const res = await fetch(env.reconChatWebhook, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.error(`[recon] the Google Chat message failed (${res.status})`);
  } catch (err) {
    console.error(`[recon] the Google Chat message failed (${(err as Error).name})`);
  }
}

async function alertFailed(day: Day, reason: string) {
  if (!env.reconAlertEmail) return;
  await sendMail({
    to: env.reconAlertEmail,
    subject: `TREAT: the nightly reconciliation for ${pretty(day)} failed`,
    text:
      `Treat tried ${MAX_TRIES} times this morning to download Digitory's Discount Report for ${pretty(day)} and couldn't.\n\n` +
      `Last reason: ${reason}\n\n` +
      `To try again: admin portal -> Reconcile -> pick ${pretty(day)} -> Fetch from Digitory now. Or upload the report by hand.\n`,
  }).catch((err) => console.error("[recon] the alert email failed:", (err as Error).message));
}

/**
 * One check of the nightly job (every 5 minutes, and once soon after the server starts). From 4 AM India time it makes
 * sure the day before has a successful run: fetches it if not, waits 10 minutes after a failed try, stops after 3.
 * `now` is a parameter so the tests can set the clock.
 */
export async function nightlyTick(now: Date = new Date()) {
  if (new Date(now.getTime() + IST_MS).getUTCHours() < NIGHTLY_HOUR) return null;
  const yesterday = dayBefore(istDay(now));
  for (const day of [dayBefore(yesterday), yesterday]) {
    const attempt = await tryNumber(day, now);
    if (attempt) return runNight(day, attempt, now);
  }
  return null;
}

/** Which nightly try this would be for a day (1-3), or 0 when it needs none now: done, waiting, or out of tries. */
async function tryNumber(day: Day, now: Date) {
  const d = dayDate(day);
  // Done = a good nightly or fetched run that started after the day closed (a peek at a day still open doesn't count).
  if (await prisma.reconRun.count({ where: { day: d, status: "ok", source: { in: ["nightly", "fetch"] }, startedAt: { gte: closedAt(day) } } })) return 0;
  const tries = await prisma.reconRun.findMany({ where: { day: d, source: "nightly", status: "failed" }, orderBy: { startedAt: "desc" }, select: { startedAt: true } });
  if (tries.length >= MAX_TRIES) return 0;
  if (tries[0] && now.getTime() - tries[0].startedAt.getTime() < RETRY_MS) return 0;
  return tries.length + 1;
}

async function runNight(day: Day, attempt: number, now: Date) {
  const { run, fetched } = await fetchAndReconcile({ day, source: "nightly", attempt, now });
  if (run.status === "ok") {
    console.log(`[recon] nightly: ${pretty(day)} reconciled (${run.orders} orders)`);
    await postToChat(`Recon ran at ${clock(run.startedAt)} for ${short(day)}. Report fetched.`);
  } else if (run.attempt >= MAX_TRIES) {
    await alertFailed(day, run.error ?? "");
    await postToChat(`Recon did not run due to an error for ${short(day)}. Report ${fetched ? "fetched" : "not fetched"}. Error: ${run.error ?? "unknown"}`);
  }
  return run;
}

let busy = false;
/** Starts the nightly job inside this server: a check every 5 minutes, the first 30 s after start (catch-up). */
export function startNightlyRecon() {
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await nightlyTick();
    } catch (err) {
      console.error("[recon] nightly check failed:", (err as Error).message);
    } finally {
      busy = false;
    }
  };
  setTimeout(tick, 30_000).unref();
  setInterval(tick, 5 * 60_000).unref();
  console.log("[recon] nightly Digitory reconcile on: 4 AM India time, for the day before");
}
