# Employee Tickets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Employees raise HR & Benefits / Technical Issue tickets from a Help tab; HR and the tech person answer them on the admin dashboard.

**Architecture:** Two new tables (`SupportTicket`, `TicketMessage`). Employee routes in `routes/me.ts`-style new file `routes/tickets.ts` (`meTicketsRouter` on `/api/me/tickets`, `staffTicketsRouter` on `/api/admin/tickets`, mounted before `adminRouter`). A new "tech" token kind in `lib/jwt.ts` issued by `POST /api/admin/google` for `TECH_EMAIL`.

**Spec:** `docs/superpowers/specs/2026-12-16-employee-tickets-design.md`

## Global Constraints
- Categories: `HR_BENEFITS` ("HR & Benefits Query"), `TECHNICAL` ("Technical Issue"). Status: `OPEN`, `ANSWERED`, `RESOLVED`.
- Subject 1-80 chars trimmed, message 1-2000 chars trimmed.
- Tests only on the scratch Postgres at localhost:5440 (`backend/test/db.ts` guard). No commits/deploys unless asked.
- No design-language change (mobile tokens; admin keeps its own look).

## Review Focus
- Employee reading another employee's ticket by id -> 404.
- HR token reading/replying to a Technical ticket (TECH_EMAIL set) -> 404; tech token on any other admin route -> 401.
- Tech token accepted as an employee/cashier/admin token anywhere -> must not.
- Employee reply on a Resolved ticket -> 409 `ticket_resolved`.
- TECH_EMAIL unset -> HR sees Technical tickets too.

### Task 1: Schema, tokens, API (TDD)
Files: `prisma/schema.prisma`, migration `20261216120000_support_tickets`, `src/env.ts` (`techEmail`), `src/lib/jwt.ts` (`signTechToken`, `verifyTechToken`), `src/routes/auth`-side change in `src/routes/admin.ts` (`/google` returns `{ token, role: "tech" }` for TECH_EMAIL), `src/routes/tickets.ts`, `src/server.ts`, `src/lib/activityText.ts`, test `test/tickets.test.ts`.
Employee API: `GET /api/me/tickets`, `POST /api/me/tickets {category, subject, message}`, `GET /api/me/tickets/:id`, `POST /api/me/tickets/:id/messages {message}`.
Staff API: `GET /api/admin/tickets?status=open|answered|resolved|all` (+ `openCount`), `GET /:id`, `POST /:id/messages {message}`, `POST /:id/resolve`, `POST /:id/move`.
Tests: create -> OPEN, listed for employee; other employee 404; HR sees HR ticket, not tech one; tech sees tech one; HR reply -> ANSWERED and employee sees "HR team"; employee reply -> OPEN; resolve -> RESOLVED, employee reply 409; move to other team; tech token on `/api/admin/employees` -> 401; tech token on `/api/me` -> 401; validation 400s.

### Task 2: App Help tab
Files: `mobile/app/(tabs)/help.tsx`, `mobile/app/new-ticket.tsx`, `mobile/app/ticket.tsx`, `mobile/app/_layout.tsx` (modal screens), `mobile/app/(tabs)/_layout.tsx` (Help tab, History `href: null`), `mobile/src/api/client.ts`, `mobile/src/api/types.ts`.
Verify: `tsc`, web export, Playwright screenshots against the scratch backend.

### Task 3: Admin Tickets page
Files: `backend/public/admin/index.html`, `app.js`, `styles.css`. Tech sign-in shows only Tickets. Verify with Playwright (HR and tech tokens).

### Task 4: Docs, final review
README, CLAUDE.md, scope doc schema, BRD BR-33 + Change Log, memory. Fresh reviewer on the whole change.
