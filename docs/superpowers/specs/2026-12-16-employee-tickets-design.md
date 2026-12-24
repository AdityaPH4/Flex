# Employee support tickets inside Treat - design (2026-12-16)

## Why
BRD BR-33: employees need a way to raise a concern about Treat and get an answer. The owner decided (2026-12-16) that
**employee tickets live inside Treat** (not Zoho). HR and department tickets (top-up requests, BR-32) go to Zoho Desk
and are a separate, later piece of work (needs a Zoho Desk account with API access, and department accounts, BR-31,
which don't exist yet).

## Goals
- The 5th spot of the app's tab bar becomes **Help**: raise a ticket, see your tickets and their answers.
- Two categories, formal names: **HR & Benefits Query** (balance, allowance, vouchers, payments) goes to HR;
  **Technical Issue** (the app not working) goes to the tech person (the owner).
- HR answers on a **Tickets** page in the admin dashboard. The tech person signs in to the same dashboard with Google
  and sees **only** the Tickets page, and only Technical Issue tickets (owner chose option A).

## Non-goals
- Zoho, HR tickets, department tickets, top-up requests (later, separate).
- Email/WhatsApp alerts (owner accepted "no alerts in the first version"; staff see a count of open tickets).
- Attachments/screenshots, ticket priority, assigning to named people, employee closing their own ticket.

## Approaches
1. **Picked: tickets in Treat's own database**, answered on the admin dashboard. Free, quick, no new service.
2. Zoho Desk for employee tickets - rejected by the owner for employee tickets (kept for HR/department ones).
3. Tech person reads tickets via a shared-password page (like the cashier) - rejected: anyone with the password
   would read every employee's tickets.

## How it behaves
- **Ticket:** number (#1, #2...), employee, category, subject (1-80 chars), status, conversation of messages
  (1-2000 chars each). Status: **Open** (waiting for the team) -> **Answered** (team replied) -> **Resolved**.
  An employee reply sets it back to Open; a team reply sets Answered (even on a Resolved ticket, which reopens it);
  "Mark resolved" sets Resolved. An employee can't reply to a Resolved ticket - they raise a new one.
- **Who sees what:** an employee sees only their own tickets. HR (the `ADMIN_EMAIL` admin token) sees HR & Benefits
  tickets; the tech person (new env `TECH_EMAIL`, Google sign-in only, own token kind) sees Technical Issue tickets.
  If `TECH_EMAIL` is not set (or equals `ADMIN_EMAIL`), HR sees both kinds, so no ticket is ever unread by everyone.
- **Wrong category:** staff can send a ticket to the other team ("Send to Tech support" / "Send to HR"); it becomes
  Open again so it shows in that team's Open list.
- **Replies are signed by the team**, never by a person: the employee sees "HR team" or "Tech support".
- **Activity log** (CLAUDE.md #12): HR's reply / resolve / send-to-other-team are logged as plain sentences; the
  tech person's sign-in is logged as such (it is the admin portal). Tech's ticket actions are not logged.
- A revoked employee cannot sign in, so cannot raise tickets (they contact HR directly).

## Screens
- **App, Help tab** (icon LifeBuoy): "Raise a ticket" button, then the employee's tickets (newest activity first):
  "#12 · HR & Benefits Query", subject, status pill, last update. History leaves the bar; Home already links to it.
- **App, Raise a ticket** (modal screen): pick one of two category cards, subject, details, Submit.
- **App, ticket screen** (modal): the conversation, a reply box while not Resolved; refreshes every 5 s while open.
- **Admin dashboard, Tickets page:** nav item with a count of Open tickets; filter Open / Answered / Resolved / All;
  table (#, employee + wallet, category, subject, status, last update); clicking a row shows the conversation with
  "Send reply", "Mark resolved", "Send to ... team". The tech person sees only this page.

## Also to update
schema.prisma + migration (`SupportTicket`, `TicketMessage`), the scope doc's Database Schema section, README,
CLAUDE.md, BRD (BR-33 and a Change Log row), server `.env` gets `TECH_EMAIL` at deploy.
