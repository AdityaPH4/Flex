# TOIT Employee Benefits

A from-scratch employee benefits app: employees sign in with Google, see their
monthly benefit allowance and remaining balance (calculated by the backend,
never the client), and record a payment by entering the **bill number** (and
amount) from the bill they paid at an outlet. The app then shows a 6-digit OTP
to hand the cashier, who types it into Digitory (TOIT's POS). Digitory handles
the actual payment; the bill number is what later ties a Digitory transaction
back to the employees who paid it.

```
   iOS App (Expo)
        |
   Android App (Expo)
        |
        v
   Express API  (Node + TypeScript)
        |
        v
   PostgreSQL  (via Prisma)
```

## What's here

```
toit-benefits/
  backend/     Node + Express + TypeScript + Prisma + PostgreSQL
  mobile/      Expo (React Native) + TypeScript + Expo Router
```

---

## 1. Run the backend

**Requirements:** Node 20+, Docker (for Postgres - or point at any Postgres you already have).

```bash
cd backend
cp .env.example .env
# Open .env and set JWT_SECRET to a real random value:
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
# paste that into JWT_SECRET

docker compose up -d --wait    # starts Postgres on :5433, waits until healthy
npm install                    # also runs `prisma generate` via postinstall
npx prisma migrate dev --name init   # creates the tables
npm run seed                   # sample roles, outlets, and 2 employees
npm run dev                     # starts the API on :4000
```

You should see `TOIT benefits API listening on :4000`.

**Sanity check:** `curl http://localhost:4000/health` → `{"ok":true}`

**If `docker compose up` or the migrate step complains about access being
denied:** you likely already have a different Postgres running on your
machine (Homebrew, Postgres.app, a previous project). Run `lsof -i :5433` -
it should show only Docker's process. If something else shows up there too,
pick a different port in both `docker-compose.yml` and `.env`'s
`DATABASE_URL` and keep them in sync.

The seed script creates employee `9001` / Rahul Sharma. Before running
`npm run seed`, edit `backend/src/seed.ts` and replace the placeholder email
addresses with real Gmail addresses you (and anyone else testing) can
actually sign in with - Google Sign-In has no dev bypass, so whatever email
is seeded is what you log in with on the phone.

You'll also need a Google OAuth **Web application** client ID before login
will work - see "Google Sign-In setup" below - and set it as
`GOOGLE_CLIENT_ID` in `backend/.env`.

---

## 2. Run the mobile app

**Requirements:** Node 20+, an [EAS](https://expo.dev) account (free), and
your phone on the same Wi-Fi as your computer.

Login uses Google Sign-In, which needs a native module - plain Expo Go can't
load it, so you need a one-time **development build** instead. See "Google
Sign-In setup" below for the Google Cloud Console steps first, then:

```bash
cd mobile
cp .env.example .env
# Edit EXPO_PUBLIC_API_URL - see the comments in .env.example for which
# value to use (localhost, 10.0.2.2, or your laptop's LAN IP)
# Edit EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID - same value as the backend's
# GOOGLE_CLIENT_ID (see "Google Sign-In setup" below)

npm install
npm install -g eas-cli
eas login
eas build --profile development --platform android   # one-time, ~10-15 min
```

Once the build finishes, install the resulting `.apk` on your phone (EAS
gives you a QR code / link to download it directly - no Play Store needed).
From then on, run:

```bash
npx expo start --dev-client
```

and open the installed app - it hot-reloads on JS changes exactly like Expo
Go did. You only need to repeat the `eas build` step if you change native
dependencies (e.g. the Google Sign-In plugin config), not for everyday code
changes.

**To log in:** tap "Sign in with Google" and choose the Google account that
matches the email you seeded in `backend/src/seed.ts`.

### If it can't reach the backend
This is almost always the `EXPO_PUBLIC_API_URL` value - your phone is a
different device from your laptop, so `localhost` from your phone's
perspective means "the phone itself", not your laptop. Use your laptop's LAN
IP (e.g. `http://192.168.1.42:4000`), and make sure your phone and laptop are
on the same network with no client-isolation/guest-network restrictions.

## Google Sign-In setup

Both the backend and mobile app need a Google OAuth **Web application**
client ID (the same one, used server-side as the ID-token audience and
client-side as `webClientId`) plus an **Android** client ID registered
against this app so Google will actually issue tokens to it:

1. Go to [console.cloud.google.com](https://console.cloud.google.com) and
   create (or pick) a project.
2. **APIs & Services → OAuth consent screen**: choose **External**, fill in
   an app name (e.g. "TOIT Employee Benefits") and your support email. Leave
   publishing status as **Testing** and add every pilot employee's Gmail
   address under "Test users" - this avoids Google's app-verification review
   process, which is fine for a small pilot (same tradeoff as the shared
   admin password below).
3. **APIs & Services → Credentials → Create Credentials → OAuth client ID**,
   twice:
   - **Web application** - no redirect URI needed. Copy this Client ID into
     `GOOGLE_CLIENT_ID` (`backend/.env`) and
     `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` (`mobile/.env`) - same value in both.
   - **Android** - package name `com.toit.benefits`, and a SHA-1 certificate
     fingerprint. Get the fingerprint for your EAS-managed development build
     with `cd mobile && eas credentials` (choose Android → the development
     profile → View/manage credentials).

---

## 3. Getting to an actual installable app (App Store / Play Store)

Section 2 above already has you building and installing a **development**
build via EAS (needed for Google Sign-In's native module). Publishing to the
stores uses the same **EAS Build** service, just with the production profile
instead of `--profile development`:

```bash
npm install -g eas-cli
eas login                      # free Expo account
cd mobile
eas build:configure
eas build --platform android   # produces a real, installable .apk/.aab
eas build --platform ios       # produces a real .ipa
```

Requirements EAS Build will ask you for:
- **Android:** nothing extra to get a `.apk` you can sideload. A Google Play
  Console account (**$25 one-time**) is only needed if you want to publish to
  the Play Store.
- **iOS:** an **Apple Developer Program** membership (**$99/year**) - Apple
  requires this for any device installation, sideloaded or not. `eas build`
  will walk you through generating certificates; you don't need a Mac.

Once built, `eas submit` can push straight to TestFlight / the Play Store's
internal testing track, which is the easiest way to actually get this on
people's phones without physically connecting devices.

If you do have a Mac with Xcode / Android Studio installed, `npx expo run:ios`
or `npx expo run:android` builds and installs a dev client locally without
needing EAS at all.

---

## How the Digitory hand-off flow works

- **Login proves identity, not the employee code.** The app authenticates via
  Google Sign-In: the mobile app gets a Google ID token, the backend verifies
  it and looks up the employee by the verified email (`backend/src/lib/googleAuth.ts`).
  After that, every API request carries a session token; the backend derives
  *who's asking* from that token. There is no field anywhere in the API where
  the client sends an employee ID or code as proof of identity -
  `req.body.employeeId` is never trusted, only `req.auth.employeeId` from the
  verified token (see `backend/src/middleware/auth.ts`). This part has
  nothing to do with Digitory.
- **A payment is keyed by its bill number, and still gets an OTP.** An
  employee enters the outlet, the **amount they choose to redeem** (up to their
  redeemable balance - never the whole bill; the cashier collects the rest of the
  bill outside this system, so there is no cash amount in the flow any more) and a
  **mandatory bill number**, confirms, and the payment is recorded against the bill number. The app then generates
  a 6-digit OTP for it (`POST /api/me/benefits/reconciliation-code`, unique
  within the calendar month - see `periodKey` on `ReconciliationCode`) and
  shows it; the cashier types it into Digitory. Our backend never calls
  Digitory (nor Digitory us) and nothing verifies the code in real time -
  Digitory processes the payment itself. Several employees can pay the same
  bill, each from their own allowance (a table splitting one bill): each is a
  separate payment, with its own OTP, sharing one bill number.
- **The cashier screen shows one card per bill.** A screen at the till
  (`/cashier`, see "Cashier screen" below) shows each bill as soon as someone
  pays (part of) it: the bill number, the amount redeemed across everyone who
  paid, and each payer's amount and OTP (no cash figure: the cashier works out
  the rest of the bill themselves). When a second or
  third person pays the same bill, the same card updates (and an OTP that
  arrives a moment after its payment fills in on the same card). It keeps each
  bill on its live board until it is accepted and has an "All Transactions" tab for
  the whole day. It is read-only - it changes nothing and verifies
  nothing; Digitory is still updated by hand.
- **Reconciling later is automated, by bill number.** `POST
  /api/admin/reconcile` matches an admin-uploaded Digitory ledger export
  against our payments by bill number (within the month of each ledger row's
  own date). Ledger rows for one bill + wallet are added up and compared with
  what that employee paid on that bill (the allowance part - cash never
  reaches the wallet ledger); a row without a wallet number is compared with
  the whole bill. Bill not found, a wallet that didn't pay it, an amount
  mismatch, or a bill number used at two outlets (each outlet numbers its own
  bills; the wallet number normally tells them apart) is flagged into an
  "unreconciled" bucket with a specific reason. The real ledger sample on
  hand (`data/Ledgers-7.csv`) predates this and has no bill-number column -
  the column name is guessed from candidates (`BILL_CANDIDATES` in
  `backend/public/admin/app.js`) until a real sample confirms it.
- **Balance enforcement (for the separate "Record Benefit" self-entry flow)
  still happens in one atomic SQL statement.** See `backend/src/lib/spend.ts`
  - the update `used = used + amount WHERE used + amount <= allowance` either
  succeeds atomically or fails with zero rows changed. This is unrelated to
  the bill-number flow above; it's what runs when an employee records a spend
  in the app (a leaving employee's cap is prorated, see `lib/lastDay.ts`).
- **Offline identity cache is minimal on purpose.** The phone caches only
  `{ name, employeeCode }` in the OS Keychain/Keystore (via `expo-secure-store`),
  written only right after a successful authenticated `/api/me` call - never
  from anything the user can type. Balance and transactions are never cached;
  they're fetched fresh every time and the app shows an explicit "offline"
  state if it can't reach the server.

## Known MVP simplifications (worth revisiting before real production use)

- **Digitory's real ledger export hasn't been seen with a bill-number
  column.** `POST /api/admin/reconcile` does automated bill-number matching
  (see "How the Digitory hand-off flow works" above), but it's only been
  verified against hand-built test data - the actual column name and format
  should be confirmed against a real export.
- **Bill numbers are only as unique as the outlet's numbering.** Two outlets
  can both have a bill 1001 in a month; the wallet number in the ledger row
  disambiguates, otherwise the row is flagged, not guessed. Nothing stops two
  employees (or one, twice) from entering the same bill number - that is the
  split-bill case - so a typo'd bill number simply won't reconcile.
- **The OTP has no real expiry enforcement.** `expiresAt` on
  `ReconciliationCode` is informational only; nothing rejects a code after
  that time, since nothing verifies the code at all.
- **No self-serve account linking.** An employee's Google account must match
  the `email` HR/admin set on their record ahead of time - there's no flow
  for an employee to register their own email, by design (internal,
  admin-provisioned system, same model as the old phone-based login).
- **Employee provisioning is manual/seed-only.** There's no admin UI yet to
  add employees, set roles/allowances, or upload photos - that's a natural V2
  (even a simple internal script or a thin admin panel).
- **Monthly carry-forward is not implemented**, per the product spec's
  instruction not to assume it. If TOIT wants unused benefit to roll over,
  that's a single function to change: `backend/src/lib/period.ts`.
- **Record Benefit always uses "now" as the date/time** rather than letting
  the employee pick a past date/time - kept the dependency list smaller for
  v1; adding a date-time picker (`@react-native-community/datetimepicker`) is
  a small, contained addition to `mobile/app/record-benefit.tsx`.
- **No push notifications or analytics** - deliberately out of scope per
  the V1 spec. (There is now a basic admin dashboard - see below - but it's
  view-only: no employee/role management UI yet, still Prisma Studio for that.)
- **Admin dashboard is for ONE person**, the email in `ADMIN_EMAIL`
  (`.env`). She proves it is her with Google Sign-In once, sets her own
  password, and after that signs in with it. Not per-admin accounts: move to
  real accounts if more people need access or you want an audit trail.

## Admin dashboard

A small, view-only web dashboard for looking at benefit usage across *all*
employees - separate from the employee-facing mobile app, and reachable from
any browser (phone or desktop) since it's just a web page served by the same
backend, no extra deploy or app install needed.

**URL:** `http://<wherever-the-backend-is-reachable>:4000/admin`
(e.g. `http://localhost:4000/admin` if you're on the same machine as the
backend, or `http://<your-LAN-IP>:4000/admin` from another device on the
same network - same reachability rules as the mobile app's `EXPO_PUBLIC_API_URL`.)

**Login:** only the person whose email is `ADMIN_EMAIL` in `backend/.env`.
First time (or a forgotten password): "Sign in with Google" with that account,
then choose a password (10+ characters). After that: the password. 5 wrong
passwords lock password sign-in for 8 hours; Google sign-in lifts the lock.
"Change password" is in the sidebar. Sessions last `ADMIN_SESSION_TTL_HOURS` (default 12) before needing to sign in again.

**What it shows:**
- Overview cards: active employee count, and total allowance/used/remaining
  across everyone for the current month
- **Employees** tab: every active employee's current balance in one table
- **Transactions** tab: every self-recorded benefit spend, across all
  employees, newest first
- **Reconciliation Codes** tab: every Digitory reference code generated,
  with which employee it belongs to - this is the table you'd use to match
  a line in Digitory's own export back to a person

Source: `backend/src/routes/admin.ts` (API) and `backend/public/admin/`
(the actual page - plain HTML/CSS/JS, no build step, no framework).

## Vouchers

An employee can set part of their redeemable balance aside as a **voucher**
(multiples of ₹500) and share its 6-digit code on WhatsApp with anyone. The app's
**Vouchers** tab does this: create, list (active / used / revoked / expired),
share, copy, revoke.

- **Held money.** `BenefitPeriod.held` is the sum of the employee's active vouchers.
  Redeemable = allowance - used - held, and the till-payment check in
  `backend/src/lib/spend.ts` is still ONE atomic UPDATE (`used + held + amount <=
  LEAST(allowance, cap)`), so a voucher and a payment can't spend the same rupees.
  `GET /api/me/benefits/current` therefore returns `remaining` = redeemable plus a
  separate `held`. The admin dashboard's remaining is allowance - used, i.e. the total of the two.
- **Expiry.** Nothing is stored: an active voucher from an earlier month is shown as
  `expired` (balances never carry over, so the held amount disappears with its period).
- **Admin "Revoke balance"** cancels the employee's active vouchers and clears `held`,
  so a code already shared can't spend on someone who was cut off.
- **WhatsApp.** The app opens `https://wa.me/?text=...` with the message filled in; the
  employee picks the recipient. Nothing is sent by our backend.
- **At the till.** On a bill's card on the cashier screen, **Apply voucher** asks for
  the 6-digit code; the **Voucher** button in the top bar asks for an 8-digit bill number
  too, and starts a card of its own when nobody has paid that bill (a guest paying with a
  voucher; hidden while the screen is on "All outlets"). Both call
  `POST /api/cashier/vouchers/apply`, body `{ code, billNo, outlet }`.
  The voucher is used **in full**, whatever the bill is, and the use is recorded as a
  normal `BenefitTransaction` on that bill (`voucherId` set, owner's wallet, its own OTP),
  so it appears as one more line on the card and the card's amount goes up by the
  voucher's value (the cashier collects the rest of the bill outside the system).
  **Nothing is spent until the cashier presses Accept.** Applying only reserves the
  voucher (`status` `pending`): the owner's balance, `held` and voucher list look exactly
  as before (the app shows it as still Active, and it is left out of their History) and
  they can't revoke it. **Accept** makes it `used` and moves its amount from `held` to
  `used`; **Reject** sets it back to active, with no money to undo. The first of two tills
  to submit a code wins (the `active -> pending` flip; the second gets `voucher_in_use`);
  a pending voucher whose card nobody answered for 24 hours (the board's cap) is released to the
  next till and its dead line voided. Admin "Revoke balance" also revokes a pending
  voucher and voids its unaccepted line. Errors: `voucher_not_found` (404),
  `voucher_used`, `voucher_revoked`, `voucher_expired`, `voucher_not_valid` (the owner is
  deactivated or their wallet ended), `voucher_in_use` (409). Once accepted, the owner's
  History and Recent transactions show the line as "Voucher redeemed" (ticket icon, no OTP).
- **Not built yet:** the reconcile treatment of vouchers (the ledger amount can
  differ from the voucher's, the difference being lost) and an admin view.

Source: `backend/src/lib/voucher.ts`, the voucher routes in `backend/src/routes/me.ts`,
`mobile/app/(tabs)/vouchers.tsx`.

## Cashier screen

A screen meant to stay open on a tablet at the till. When an employee pays
(part of) a bill, the screen shows one card for that **bill number**: the
**amount redeemed** in total, each payer's **name, ID, amount and OTP**, and the
**outlet**. Each employee chooses how much to redeem; the cashier collects the rest
of the bill outside the system, so no cash figure is shown. When more employees pay
the same bill, the same card updates with the new total and payer. The cashier
types the OTPs into Digitory.

**URL:** `https://<server>/cashier/` (served by the backend, same as `/admin`).

**Login:** the shared password in `CASHIER_PASSWORD` (`backend/.env`). Leaving
it unset keeps the screen locked (login answers 503). Changing it signs every
till out - the token carries a fingerprint of the password. Sessions last
`CASHIER_SESSION_TTL_DAYS` (default 14). Ten wrong passwords from one address
lock that address out for five minutes.

**Which payments it shows:** after logging in the cashier picks the outlet
(the list lives in `backend/src/lib/outlets.ts` and must match `OUTLETS` in
`mobile/app/record-benefit.tsx`) or "All outlets"; only payments recorded for
that outlet appear, on both tabs below.

**Two tabs** (the control sits just before "Sign out"):

- **Live payments** - a board of **bills** that always fills the screen: 2x2
  for up to 4 bills, then 3x2 (5-6), 3x3 (7-9) and 4x3 (10-12), so nothing
  scrolls until there are more than 12. One bill number at one outlet is one card, however
  many employees paid it, each payer listed with their own OTP (a long list
  scrolls inside the card). A card **stays until someone presses Accept** (or every payer
  is rejected): there is no timeout. "Accept" (after a confirmation) clears it on every cashier screen (and it
  comes back if someone else then pays that bill). The only limit is a safety cap,
  `OPEN_BILL_MAX_AGE_MS` (24 hours, in `backend/src/lib/voucher.ts`): bills nobody answered for a day, and
  unaccepted rows from before Accept existed, stay out of the board (they are still under All Transactions).
  A freshly opened screen asks `GET /api/cashier/payments` with no `since` and gets every bill
  that still has an unaccepted payer; after that it asks once a second (each poll covers the last minute;
  a bill that gets a new payer, a rejection or an acceptance comes back whole, and the screen replaces its
  card). The gold ring and "New" badge fade after two minutes. The tab shows a count of what is on the board.
- **All Transactions** - every payment recorded today, newest first
  (`GET /api/cashier/transactions`). "Today" is the **IST calendar day**
  (midnight to midnight India time - the server runs on UTC, see
  `backend/src/lib/istDay.ts`). One row per employee payment, with its OTP
  (or "No code"). A search box filters by employee **name, employee code or
  bill number**; several words
  must all match (`rahul 9001`). Voided payments are left out. It refreshes by itself every 15 seconds and as
  soon as a new payment arrives, and a banner says so if payments are waiting
  on the live board while the cashier browses.

**On the device:** it beeps on a new payment (browsers only allow sound after
a tap - a banner says so after a reload), keeps the screen awake, shows
"Reconnecting..." and recovers by itself if the connection drops, and
remembers which cards were cleared (hiding the card is stored on that device
only). "Accept" asks for confirmation, then also tells the server
(`acceptedAt` on every payer of the bill): each payer's app switches from
"Payment in progress" to a success tick, and the payment can no longer be
rejected. A rejected payment sends the employee's app back to the payment form
with that bill's details filled in. After a reload the board still shows every bill that wasn't
accepted; it just doesn't beep again for payments older than two minutes.

**Apply voucher.** Each card has Reject / Apply voucher / Accept, and the top bar has a
Voucher button. Apply voucher opens a box for the 6-digit code (the top-bar one also asks
for the bill number); on success the card immediately shows the new amount and a
"Voucher · <owner>" line with its OTP (typed into Digitory like any payer's). See
"Vouchers" below for the rules.

Source: `backend/src/routes/cashier.ts` (API) and `backend/public/cashier/`
(plain HTML/CSS/JS, no build step).

## API reference

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/auth/google/verify` | - | Verify a Google ID token, get a session token (login) |
| POST | `/auth/logout` | employee | Revoke the current session |
| GET | `/api/me` | employee | Own profile |
| GET | `/api/me/benefits/current` | employee | Current month allowance/used/held/remaining (`remaining` = redeemable: allowance - used - held) |
| GET | `/api/me/benefits/transactions` | employee | Paginated transaction history |
| POST | `/api/me/benefits/transactions` | employee | Self-record a benefit spend (balance-enforced) |
| GET | `/api/me/benefits/vouchers` | employee | The employee's own vouchers, newest first, with state active / used / revoked / expired |
| POST | `/api/me/benefits/vouchers` | employee | Set `amount` (a multiple of ₹500, up to the redeemable balance) aside as a voucher with a 6-digit code (`409 insufficient_balance` otherwise) |
| POST | `/api/me/benefits/vouchers/:id/revoke` | employee | Revoke an unused voucher from this month; the amount returns to redeemable (`409 voucher_not_active` / `voucher_expired`) |
| POST | `/api/admin/login` | - | Admin login (shared password) |
| GET | `/api/admin/overview` | admin | Aggregate stats across all employees |
| GET | `/api/admin/employees` | admin | Every active employee's current balance (allowance already prorated for someone leaving this month) |
| POST | `/api/admin/employees/:employeeCode/revoke-balance` | admin | Take back any employee's remaining balance for this month and sign them out of the app on every device; Google sign-in is then refused like an unknown email for the rest of the month (stamps `BenefitPeriod.revokedAt`; listed under "Revoked Balance This Month" on the Employees tab, served with joiners/leavers by `GET /api/admin/employees/roster-changes`) |
| POST | `/api/admin/employees/:employeeCode/undo-revoke` | admin | "Undo revoke" on the Revoked Balance table: this month's allowance goes back to `BenefitPeriod.allowanceBeforeRevoke` (saved by the revoke; older revokes fall back to the role's allowance, never below used), `revokedAt` is cleared and Google sign-in works again. 409 `not_revoked` otherwise |
| GET | `/api/admin/transactions` | admin | Every benefit transaction, paginated |
| GET | `/api/admin/reconciliation-codes` | admin | Every OTP generated, paginated |
| POST | `/api/me/benefits/reconciliation-code` | employee | Generate the 6-digit OTP for a recorded payment |
| POST | `/api/admin/reconcile` | admin | Upload a Digitory ledger export, match by bill number, square off amounts |
| POST | `/api/cashier/login` | - | Cashier screen login (shared password) |
| GET | `/api/cashier/outlets` | cashier | The outlets a till can be set to |
| GET | `/api/cashier/payments` | cashier | Bills not yet accepted (no `since`: all of them, up to 24 hours back; with `since`: the ones that changed), one entry per bill with all its payers - the live board (`outlet`, `since`, `limit`) |
| GET | `/api/cashier/transactions` | cashier | Every confirmed payment since midnight IST, newest first (`outlet`) |
| POST | `/api/cashier/vouchers/apply` | cashier | Apply a voucher to a bill (8-digit `billNo`; a card of its own if nobody paid it): `{ code, billNo, outlet }`; reserves it (`pending`) and adds it as a line on the bill, spent only when the bill is accepted; returns `{ payment }` (the new line) |
| POST | `/api/cashier/payments/accept` | cashier | Accept a bill: `{ ids: [...] }` = every payer on the card; sets `acceptedAt` so their apps show the success tick |
| POST | `/api/cashier/payments/:id/reject` | cashier | Void one payer's payment and return the amount to their balance (a voucher line: the voucher just goes back to active, nothing was spent); 409 `already_accepted` once accepted |

"employee" auth = `Authorization: Bearer <employee session token>`.
"admin" auth = `Authorization: Bearer <admin token>` (from `/api/admin/login`) -
a completely separate token type; an employee's session token is never
accepted on admin routes and vice versa. "cashier" auth is a third, separate
token type (from `/api/cashier/login`): it works only on `/api/cashier/*`, and
neither an employee nor an admin token is accepted there.

Note: Digitory calls its own reconciliation field "OTP" too, but
`/api/me/benefits/reconciliation-code` is unrelated to login - it's only a
reference number for Digitory and proves nothing on its own. Login goes
through `/auth/google/verify`.
# Flex
