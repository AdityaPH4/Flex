# Employee How-To Video Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A ~90 s vertical MP4 that teaches employees the TREAT app, built from the real app's screens.

**Architecture:** Run the real backend + web app locally against a throwaway Postgres with demo data; Playwright drives a
phone-sized browser and screenshots each state (cashier Accept/Reject through the local cashier API); each scene is laid
out as a 1080x1920 HTML card (phone frame + screenshot + caption), screenshotted, and ffmpeg joins the cards with a
macOS `say` voiceover per scene.

**Tech Stack:** Postgres (Homebrew `initdb`/`pg_ctl`), Prisma migrate, tsx, Playwright (installed), ffmpeg, macOS `say`.

**Spec:** `docs/superpowers/specs/2026-12-04-employee-how-to-video-design.md`

## Global Constraints

- Never touch RDS, the user's Postgres on port 5432, or the live server. Scratch Postgres on port **5440**, data under the session scratchpad `video/` folder.
- No app code changes; all video tooling lives in the scratchpad `video/` folder. No commits unless the user asks.
- Vertical 1080x1920, 80-100 s total, captions on every scene, voice `Rishi` (fallback `Aman`).
- Caption wording follows the app's real labels (e.g. "Confirm Payment", "Payment in progress", "Share on WhatsApp", "No balance detected").
- Output: `~/Downloads/TREAT - how to use the app.mp4`.

## Review Focus

- Backend started with the scratch `DATABASE_URL`, not `backend/.env`'s RDS one -> check `SELECT current_database(), inet_server_port()` = scratch/5440 before migrating.
- Voice longer than its scene -> each scene's length = max(its audio + 0.6 s, minimum card time); never cut speech.
- Captions unreadable on a phone -> caption text >= 54 px on the 1080-wide card, max 2 lines.
- Screens showing stale/odd data (UTC dates, someone else's name) -> demo employee "Priya Nair", allowance ₹3,000 this month, checked on every frame.
- `mobile/dist` is overwritten by the local web export -> harmless (deploy.sh rebuilds it), but say so to the user.

---

### Task 1: Local demo environment

**Files:** Create `video/pg/` (cluster), `video/seed-demo.ts`, `video/run-backend.sh` (all under the scratchpad).

- [ ] Init cluster on port 5440, create db `treat_video`; run `prisma migrate deploy` with `DATABASE_URL=postgresql://localhost:5440/treat_video?schema=toit_benefits` (check DB/port first).
- [ ] `seed-demo.ts`: employees Priya Nair (9101, priya.demo@example.com) and Arjun Rao (9102), current-month periods with allowance 3000 / 2000.
- [ ] `run-backend.sh`: env `DATABASE_URL`, `JWT_SECRET=video-demo`, `GOOGLE_CLIENT_ID=video-demo`, `CASHIER_PASSWORD=video`, `PORT=4100`; `npx tsx src/server.ts` from `backend/`.
- [ ] Build web app: `EXPO_PUBLIC_API_URL="" npx expo export -p web --clear` in `mobile/`.
- [ ] Verify: `curl localhost:4100/` returns the app HTML; minted token (signSessionToken + a Session row) gives 200 on `/api/me`.

### Task 2: Capture the screens

**Files:** Create `video/capture.ts`, output `video/shots/*.png`.

- [ ] Playwright Chromium, viewport 390x844, deviceScaleFactor 3; set localStorage `toit.sessionToken` before load.
- [ ] Shots, in script order: login, home, record-benefit (empty, each field step, filled), waiting with OTP, success tick (cashier accept via `/api/cashier/payments/accept`), shared bill (Arjun pays same bill -> waiting screen lists both), rejected (cashier reject), in-progress bar (leave waiting screen), vouchers (create sheet with note, ready, card), history, offline banner (context offline), "No balance detected" (period valid-to in the past).
- [ ] Verify: open each PNG; every one shows the intended state and Priya's data.

### Task 3: Scene cards, voice and assembly

**Files:** Create `video/scenes.json` (id, shots, caption, voice line), `video/card.html`, `video/build.py`.

- [ ] Card: page background `#F7F4EF`, phone frame with the shot, caption in Space Grotesk/Inter at the bottom, gold step chip; install scenes use drawn mocks (Android install banner from the real app shot; desktop address-bar install icon mock for Chrome/Edge on Mac and Windows).
- [ ] `say -v Rishi -o scene.aiff` per line; scene length = max(audio + 0.6 s, 2.5 s).
- [ ] ffmpeg: each card as a still for its length with its audio, then concat; H.264 + AAC, 30 fps.
- [ ] Verify: `ffprobe` duration 80-100 s; pull frames at 5 points and look at them; listen check by playing the start.

### Task 4: Clean up and hand over

- [ ] Stop backend and `pg_ctl stop`; copy MP4 to `~/Downloads`; open it for the user.
