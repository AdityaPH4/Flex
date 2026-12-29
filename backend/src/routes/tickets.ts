// Employee support tickets (BRD BR-33), answered inside Treat. The employee raises one from the app's Help tab;
// HR & Benefits tickets go to HR (the admin), Technical Issue tickets to the tech person (TECH_EMAIL), who both
// answer on the admin dashboard's Tickets page. Replies are signed by the team, never by a person.
import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import type { TicketAuthor, TicketCategory, TicketStatus } from "@prisma/client";
import { prisma } from "../db";
import { env } from "../env";
import { requireAuth, type AuthedRequest } from "../middleware/auth";
import { verifyAdminToken, verifyTechToken } from "../lib/jwt";
import { setLog } from "../lib/eventLog";
import { sendMail } from "../lib/mail";

type Team = "hr" | "tech";
const TEAM_OF: Record<TicketCategory, TicketAuthor> = { HR_BENEFITS: "HR", TECHNICAL: "TECH" };
const OTHER: Record<TicketCategory, TicketCategory> = { HR_BENEFITS: "TECHNICAL", TECHNICAL: "HR_BENEFITS" };
const TEAM_NAME: Record<TicketAuthor, string> = { EMPLOYEE: "employee", HR: "HR team", TECH: "Tech support" };

/**
 * Which tickets a team answers. With no separate tech person (TECH_EMAIL empty, or the admin's own email, which
 * signs in as the admin), HR gets the technical ones too, so none go unread.
 */
export function categoriesFor(team: Team, emails: { techEmail: string; adminEmail: string }): TicketCategory[] {
  if (team === "tech") return ["TECHNICAL"];
  const techPerson = emails.techEmail && emails.techEmail !== emails.adminEmail;
  return techPerson ? ["HR_BENEFITS"] : ["HR_BENEFITS", "TECHNICAL"];
}

const message = z.string().trim().min(1).max(2000);
const raiseSchema = z.object({
  category: z.enum(["HR_BENEFITS", "TECHNICAL"]),
  subject: z.string().trim().min(1).max(80),
  message,
});
const replySchema = z.object({ message });
const STATUS_FILTER: Record<string, TicketStatus[]> = {
  open: ["OPEN"],
  answered: ["ANSWERED"],
  resolved: ["RESOLVED"],
  all: ["OPEN", "ANSWERED", "RESOLVED"],
};

const summary = { id: true, number: true, category: true, subject: true, status: true, createdAt: true, updatedAt: true } as const;
const thread = { orderBy: { createdAt: "asc" }, select: { id: true, author: true, body: true, createdAt: true } } as const;
type Msg = { id: string; author: TicketAuthor; body: string; createdAt: Date };
const view = (m: Msg, forEmployee: boolean) => ({
  id: m.id,
  from: m.author === "EMPLOYEE" && forEmployee ? "you" : TEAM_NAME[m.author],
  body: m.body,
  createdAt: m.createdAt,
});

// ---------------- the employee (app) ----------------

export const meTicketsRouter = Router();

meTicketsRouter.get("/tickets", requireAuth, async (req: AuthedRequest, res) => {
  const tickets = await prisma.supportTicket.findMany({
    where: { employeeId: req.auth!.employeeId },
    orderBy: { updatedAt: "desc" },
    select: summary,
  });
  res.json({ tickets });
});

meTicketsRouter.post("/tickets", requireAuth, async (req: AuthedRequest, res) => {
  const parsed = raiseSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  const { category, subject, message: body } = parsed.data;
  const { employee, ...ticket } = await prisma.supportTicket.create({
    data: { employeeId: req.auth!.employeeId, category, subject, messages: { create: { author: "EMPLOYEE", body } } },
    select: { ...summary, employee: { select: { name: true, employeeCode: true, email: true, phone: true } } },
  });
  emailTeam(ticket, body, employee);
  res.status(201).json({ ticket });
});

const TAG: Record<TicketCategory, string> = { HR_BENEFITS: "HR", TECHNICAL: "Tech" };

// Emails a new ticket to its team's inbox (TICKET_EMAIL_TECH / TICKET_EMAIL_HR), who raised it in the subject. Not
// awaited: the ticket is already saved, so a mail failure is only logged and never fails the employee's request.
function emailTeam(
  t: { number: number; category: TicketCategory; subject: string },
  body: string,
  e: { name: string; employeeCode: string; email: string; phone: string | null },
) {
  const to = env.ticketInbox[t.category];
  if (!to) return;
  const phone = e.phone || "no phone";
  sendMail({
    to,
    cc: env.ticketCc || undefined,
    replyTo: e.email, // "Reply" in the mail app writes straight to the employee
    subject: `[${TAG[t.category]} #${t.number}] ${e.name} / ${phone} / ${e.email}: ${t.subject}`.replace(/\s+/g, " "),
    text:
      `${e.name} (employee ${e.employeeCode})\nPhone: ${phone}\nEmail: ${e.email}\n\n${t.subject}\n\n${body}\n\n` +
      "Answer on the TREAT admin dashboard's Tickets page, or reply to this email to write to them directly.\n",
  }).catch((err) => console.error(`ticket #${t.number}: email to ${to} failed:`, err.message));
}

async function ownTicket(req: AuthedRequest) {
  return prisma.supportTicket.findFirst({
    where: { id: req.params.id, employeeId: req.auth!.employeeId },
    select: { ...summary, messages: thread },
  });
}

meTicketsRouter.get("/tickets/:id", requireAuth, async (req: AuthedRequest, res) => {
  const t = await ownTicket(req);
  if (!t) return res.status(404).json({ error: "not_found" });
  res.json({ ticket: { ...t, messages: t.messages.map((m) => view(m, true)) } });
});

meTicketsRouter.post("/tickets/:id/messages", requireAuth, async (req: AuthedRequest, res) => {
  const parsed = replySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  const t = await ownTicket(req);
  if (!t) return res.status(404).json({ error: "not_found" });
  if (t.status === "RESOLVED") return res.status(409).json({ error: "ticket_resolved" });
  await prisma.supportTicket.update({
    where: { id: t.id },
    data: { status: "OPEN", messages: { create: { author: "EMPLOYEE", body: parsed.data.message } } },
  });
  res.status(201).json({ ok: true });
});

// ---------------- the teams (admin dashboard) ----------------

export const staffTicketsRouter = Router();

// HR's admin token or the tech person's token. Only HR's actions go in the activity log (it is HR's page).
function requireStaff(req: Request, res: Response, next: NextFunction) {
  const [scheme, token] = (req.headers.authorization ?? "").split(" ");
  if (scheme !== "Bearer" || !token) return res.status(401).json({ error: "missing_token" });
  let team: Team;
  try {
    // An admin who is also the tech person (MORE_ADMIN_EMAILS) answers the Technical tickets too.
    res.locals.alsoTech = !!env.techEmail && verifyAdminToken(token).email === env.techEmail;
    team = "hr";
    setLog(res, { actor: "admin" });
  } catch {
    try {
      verifyTechToken(token);
      team = "tech";
    } catch {
      return res.status(401).json({ error: "invalid_or_expired_token" });
    }
  }
  res.locals.team = team;
  next();
}

const teamOf = (res: Response) => res.locals.team as Team;
const visible = (res: Response): TicketCategory[] => {
  const mine = categoriesFor(teamOf(res), env);
  return res.locals.alsoTech && !mine.includes("TECHNICAL") ? [...mine, "TECHNICAL"] : mine;
};
// Replies are signed by the team: a Technical one from an admin who is also the tech person is Tech support's.
const author = (res: Response, category: TicketCategory): TicketAuthor =>
  teamOf(res) === "hr" && !(res.locals.alsoTech && category === "TECHNICAL") ? "HR" : "TECH";
const employeeSelect = { select: { name: true, employeeCode: true } } as const;

staffTicketsRouter.get("/tickets", requireStaff, async (req, res) => {
  const statuses = STATUS_FILTER[String(req.query.status ?? "open")];
  if (!statuses) return res.status(400).json({ error: "invalid_status" });
  const categories = visible(res);
  const [tickets, openCount] = await Promise.all([
    prisma.supportTicket.findMany({
      where: { category: { in: categories }, status: { in: statuses } },
      orderBy: { updatedAt: "desc" },
      take: 500, // shortcut: no paging; fine for a few hundred employees, add paging if Resolved grows past this
      select: { ...summary, employee: employeeSelect },
    }),
    prisma.supportTicket.count({ where: { category: { in: categories }, status: "OPEN" } }),
  ]);
  res.json({ tickets, openCount, team: teamOf(res) });
});

async function teamTicket(req: Request, res: Response) {
  return prisma.supportTicket.findFirst({
    where: { id: req.params.id, category: { in: visible(res) } },
    select: { ...summary, employee: employeeSelect, messages: thread },
  });
}

// The facts the activity log sentence needs (lib/activityText.ts).
const logTicket = (res: Response, t: { number: number; employee: { name: string; employeeCode: string } }, extra = {}) =>
  setLog(res, { detail: { number: t.number, name: t.employee.name, employeeCode: t.employee.employeeCode, ...extra } });

staffTicketsRouter.get("/tickets/:id", requireStaff, async (req, res) => {
  const t = await teamTicket(req, res);
  if (!t) return res.status(404).json({ error: "not_found" });
  res.json({ ticket: { ...t, messages: t.messages.map((m) => view(m, false)) } });
});

staffTicketsRouter.post("/tickets/:id/messages", requireStaff, async (req, res) => {
  const parsed = replySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  const t = await teamTicket(req, res);
  if (!t) return res.status(404).json({ error: "not_found" });
  logTicket(res, t);
  await prisma.supportTicket.update({
    where: { id: t.id },
    data: { status: "ANSWERED", messages: { create: { author: author(res, t.category), body: parsed.data.message } } },
  });
  res.status(201).json({ ok: true });
});

staffTicketsRouter.post("/tickets/:id/resolve", requireStaff, async (req, res) => {
  const t = await teamTicket(req, res);
  if (!t) return res.status(404).json({ error: "not_found" });
  logTicket(res, t);
  const ticket = await prisma.supportTicket.update({ where: { id: t.id }, data: { status: "RESOLVED" }, select: summary });
  res.json({ ticket });
});

// The employee picked the wrong category: hand the ticket to the other team.
staffTicketsRouter.post("/tickets/:id/move", requireStaff, async (req, res) => {
  const t = await teamTicket(req, res);
  if (!t) return res.status(404).json({ error: "not_found" });
  const category = OTHER[t.category];
  logTicket(res, t, { to: category === "TECHNICAL" ? "Tech support" : "HR" });
  // Open again: the new team hasn't answered it, so it must show in their Open list and count.
  const ticket = await prisma.supportTicket.update({ where: { id: t.id }, data: { category, status: "OPEN" }, select: summary });
  res.json({ ticket });
});
