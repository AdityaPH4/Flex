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
  separate payment, but **the whole bill shares ONE OTP** - whoever pays that bill
  number at that outlet, first or last, is shown the same code (`BillGroup`, see
  "One OTP per bill" below). While a payment waits for the cashier, its app screen
  lists everyone paying that bill and the bill's total (see "Bill details on the waiting screen").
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
- **Reconciling later is automated, by OTP (since 2026-12-02).** The admin uploads Digitory's
  **Discount Report** (CSV) on the Reconcile page. The cashier types the bill's Treat OTP into each
  order's **Discount Comment** when settling it under Open Discounts. The page reads the report (title
  line with From / To dates, the header row, one line per order with its Order Number, then that order's
  item lines and a "Total Tax" line, an "Open Discount" summary line and a closing "Total" line; only the
  order lines matter) and `POST /api/admin/reconcile` (`backend/src/lib/reconcile.ts`) matches each order:
  the 6-digit OTP in the comment (also written "488 855" or "488-855") leads to the Treat bill with that
  code, issued in the order's month (or the month either side). The order must be for that bill number, the
  bill must be accepted in Treat, and the order's **Discount Amount** must equal what Treat recorded for
  the bill (every payer plus any voucher the cashier applied). Each order gets a category and the page has
  one tab per category, with counts and a line saying what it means: **Matched**, **Amount mismatch**,
  **Wrong bill** (the OTP belongs to another bill number), **Not accepted in Treat**, **Rejected in Treat**,
  **OTP used twice**, **Unknown OTP** (never issued, usually a typo), **No OTP** (the comment has none, so
  the discount can't be traced to Treat) and **Missing from Digitory** (bills Treat accepted during the
  report's business days, 3am to 3am IST, whose OTP is on no order). The totals line compares
  what Digitory discounted on orders with an OTP with what Treat recorded. Someone who paid the same bill
  more than once (two Add Payments) counts as one payer: their amounts are added up and shown as one line,
  e.g. "Aditya Singh ₹40.00 (2 payments)" (`payersOf` in `reconcile.ts`).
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

- **Reconciliation depends on the cashier typing the OTP into Digitory's Discount Comment.** An order
  without it lands in "No OTP" and can't be traced. The Discount Report's outlet name ("Toit - Bengaluru")
  is not mapped to Treat's outlet names yet, so "Missing from Digitory" lists accepted bills from every
  outlet in the report's dates.
- **Bill numbers are only as unique as the outlet's numbering.** Two outlets can both have a bill 1001 in
  a month; the OTP decides which Treat bill an order is, and the order number must equal that bill's number.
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
  (Since 2026-12-16 one more person, `TECH_EMAIL`, can sign in, but only to the
  Tickets page - see "Support tickets". Since 2026-12-29 `MORE_ADMIN_EMAILS`
  (comma-separated) get the whole dashboard with Google every time; only
  `ADMIN_EMAIL` can set or change the password. One of them who is also
  `TECH_EMAIL` gets the Technical tickets too, signed "Tech support". The
  activity log still says "admin", not which one.)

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

## Admin: exports and the activity log

*(Since 2026-12-02.)* **Export** on the Import / Export page downloads one of four lists, all in the import's
column shape so they can be edited and uploaded again: **All employees** (active), **New joiners** (added this
month), **Left this month**, and **Revoked this month** (this one adds a "Revoked on" column).
`GET /api/admin/employees/export?category=all|joiners|leavers|revoked` (default all). The joiners / leavers /
revoked rule lives once in `rosterWhere` (`backend/src/routes/admin.ts`) and also feeds the dashboard's
roster-changes panels, so a panel and its download always agree. An empty list shows a message instead of a file.

The **Activity log** is for HR and the admin only: it records what is done in the admin portal - signing in
(including wrong passwords), setting the password, importing or downloading the employee list, revoking or
giving back a balance, the testing balance-update tool, and Digitory ledger checks - and nothing else. What
employees do in the app and what the cashier does at the till is never written (the server also deletes any such
rows left from older versions when it starts). Each row is shown as a plain sentence - "Revoked ₹4,900 from Lata
Iyer (wallet 1234) for this month and signed them out of the app on 1 device", "Tried to import the employee
list - Some rows in the file were missing required details, so nothing was imported." - with Done / Didn't work,
never a route or a status code. The wording lives in `backend/src/lib/activityText.ts`; the admin routes save the
names and counts it needs with `setLog` (`backend/src/lib/eventLog.ts`). Looking at a page is not logged, and
rows are kept 20 days. `GET /api/admin/events?search=&days=`.

## One OTP per bill

*(Since 2026-12-02.)* Every employee who pays the same bill number at the same outlet is put in one `BillGroup`
(`backend/src/lib/billGroup.ts`; the group found again for 24 hours, the cashier board's window). The group holds
the bill's **single OTP**, so the second, third... payer is shown exactly the code the first payer got, and the
cashier's card shows that one code once. It is created inside the first payment's own database transaction under a
per-bill lock, so two people paying a new bill at the same instant still share one code, and a payment that fails
(say, not enough balance) leaves no group behind. The code is also written once to `ReconciliationCode` (against
the first payer's payment), which keeps codes unique per month and feeds the admin's list of OTPs; later payers get
no row of their own - `GET /api/me/benefits/transactions` (and Home's in-progress card), the cashier's card and
`POST /api/me/benefits/reconciliation-code` all answer with the group's code. A rejected payer doesn't change the
code (the others keep it, and paying again gets it back). **A voucher the cashier applies to the bill joins it like any payer and shows the bill's OTP**
(shown as OTP). If nobody has paid that bill yet, the voucher opens the bill and creates the OTP, and whoever
pays the same bill afterwards is shown that same code. Payments from before groups existed keep their own codes.

## Bill details on the waiting screen

*(Since 2026-12-02.)* When several employees pay one bill, each one's "Payment in progress" screen shows the bill's
OTP and, under it, **who else is paying that bill, what each of them redeemed, and the bill's total** -
the same figures the cashier's card shows. It refreshes every 2.5 seconds, so someone who pays a minute later
appears on its own; a rejected payer disappears. The list is built by `billOf` in `backend/src/routes/me.ts`
(confirmed payments with the same outlet and bill number from the last 24 hours, the cashier board's window) and
comes back as `bill: { total, payers: [{ name, amount, you, voucher }] }` in `GET
/api/me/benefits/transactions/:id/status` (null once the cashier has answered). A voucher the cashier applied to
the bill is listed too, tagged "Voucher", so the total matches the card. A bill paid by one person shows no list.

*A bigger "Join Payment" idea (a 4th tab to start a join and scan a QR, Accept waiting for a head-count) was built and
rolled back the same day; only the shared OTP above and this list were kept.*

## Live updates in the app

*(Since 2026-12-02.)* The employee app has no push channel; its screens poll while they are open
(`LIVE_CHECK_MS`, 1 s, in `mobile/src/utils/live.ts`). **Home** asks for the balance and the pending payments
every second and reloads everything the moment either differs from what is shown, so a balance the admin
changes, a voucher spent or a payment accepted at the cashier shows within about a second, with no tab
switching. The **Vouchers** tab does the same for the voucher list (a voucher going In progress / Used /
Active again) and the balance. Both also check at once when the app returns from the background. The payment
waiting screen polls every 2.5 s. Each check is a couple of light queries (1-3 ms); if many phones are ever
open at once, the next step is a server-sent-events stream instead of polling. A phone that is locked or in
the background pauses its timers, so it catches up when the app is opened again.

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
- **Note.** The create sheet has an optional note (up to 60 characters, `Voucher.note`), e.g. who the
  voucher is for. Only the owner sees it, on the voucher card; not the cashier, not the WhatsApp message.
  It can't be edited after the voucher is made.
- **WhatsApp.** The app opens `https://wa.me/?text=...` with the message filled in; the
  employee picks the recipient. Nothing is sent by our backend.
- **At the till.** On a bill's card on the cashier screen, **Apply voucher** asks for
  the 6-digit code; the **Voucher** button in the top bar asks for an 8-digit bill number
  too, and starts a card of its own when nobody has paid that bill (a guest paying with a
  voucher). Both call `POST /api/cashier/vouchers/apply`, body `{ code, billNo }` (an `outlet` is ignored:
  the bill is at the screen's own outlet).
  The voucher is used **in full**, whatever the bill is, and the use is recorded as a
  normal `BenefitTransaction` on that bill (`voucherId` set, owner's wallet, in the bill's group so it shares the bill's OTP),
  so it appears as one more line on the card and the card's amount goes up by the
  voucher's value (the cashier collects the rest of the bill outside the system).
  **Nothing is spent until the cashier presses Accept.** Applying only reserves the
  voucher (`status` `pending`): the owner's balance and `held` look exactly as before (and it is
  left out of their History), but their Vouchers tab shows it as **In progress** - with the outlet
  and bill - within about a second, and they can't revoke it (`GET /api/me/benefits/vouchers`
  reports `status: "pending"` + `bill` only while the cashier's line is still open; a voucher
  left pending on a card nobody answered for 24 hours reads as active again). **Accept** makes it `used` and moves its amount from `held` to
  `used`; **Reject** sets it back to active, with no money to undo. The first of two tills
  to submit a code wins (the `active -> pending` flip; the second gets `voucher_in_use`);
  a pending voucher whose card nobody answered for 24 hours (the board's cap) is released to the
  next till and its dead line voided. Admin "Revoke balance" also revokes a pending
  voucher and voids its unaccepted line. Errors: `voucher_not_found` (404),
  `voucher_used`, `voucher_revoked`, `voucher_expired`, `voucher_not_valid` (the owner is
  deactivated or their wallet ended), `voucher_in_use`, `bill_has_discount` (409: the bill has a discount
  voucher, which never shares a bill with another voucher; fixed vouchers can stack). Once accepted, the owner's
  History and Recent transactions show the line as "Voucher redeemed" (ticket icon, no OTP).
- **Reconcile:** a voucher line is on the bill and shares its OTP, so its full value is part of what the
  Discount Report's amount is compared with. **Not built yet:** an admin view of vouchers.

Source: `backend/src/lib/voucher.ts`, the voucher routes in `backend/src/routes/me.ts`,
`mobile/app/(tabs)/vouchers.tsx`.

### Discount vouchers (2026-12-16)

A second kind of voucher: **percent% off one bill, up to an amount** ("20% off, up to ₹500"), on the app's
**Discounts** tab (`mobile/app/(tabs)/discounts.tsx`, the same screen as Vouchers with `kind="discount"`).
It is a `Voucher` with `percent` set (null = a fixed voucher); `amount` is the ceiling.

- **Creating.** The employee types the percent (whole number, 1-100) and sets "Up to" with a slider in ₹50
  steps (`DISCOUNT_STEP`, `backend/src/lib/discount.ts`). `POST /api/me/benefits/vouchers` with
  `{ amount, percent, note? }`; the whole ceiling is held, in the same atomic UPDATE as a voucher.
- **At the till.** "Discount Coupon" in the top bar (the server screen calls these discount coupons), or "Apply discount" on a bill's card, asks for the bill
  number, the **bill total (tax included)** and the code. `GET /api/cashier/vouchers/:code/discount?billAmount=`
  previews the discount; `POST /api/cashier/vouchers/apply-discount` `{ code, billNo, billAmount }` (the screen's own outlet)
  adds a line of `round(billAmount x percent / 100)`, capped at the ceiling, on the bill (shares its OTP;
  `BenefitTransaction.billAmount` keeps the total typed). The cashier enters that figure in Digitory as a
  **flat** discount, not as a percent, so reconcile matches. Refused: `is_discount_voucher` (a discount code in
  "Apply voucher"), `not_discount_voucher` (a fixed code here), `discount_too_small` (under ₹1),
  `bill_has_discount` (the bill already has one), `bill_has_voucher` (the bill already has a fixed voucher: a
  discount voucher never shares a bill with another voucher, while fixed vouchers can stack; an employee's own
  payment on the bill is fine), `over_bill_amount` (the bill's lines plus this would exceed the total).
- **Accept / Reject.** Nothing is spent until Accept, which releases the **whole ceiling** from `held` and
  adds only the discount to `used`, so the rest comes back to the owner. Reject sets it active again.
  Revoke, expiry, admin "Revoke balance" / "Undo revoke" work as for vouchers (they act on the ceiling).
- **Tests.** `cd backend && npm test` runs `backend/test/*.test.ts` against a scratch Postgres on
  `localhost:5440` only (`test/db.ts` refuses any other database; `backend/.env` points at production).
  The files run one after another (`--test-concurrency=1`): they share the test server on port 4199.

## Phone sign-in with a WhatsApp code (2026-12-28)

Design: `docs/superpowers/specs/2026-12-28-phone-sign-in-design.md`. The login screen offers Google (unchanged) or
"Sign in with phone number": the employee enters their 10-digit mobile, TOIT sends the `WHATSAPP_TEMPLATE_NAME`
template with the 6-digit code as `{{1}}`, they type it in and get the same session as a Google sign-in.

- **Who:** active employees whose roster `phone` matches on the last 10 digits (`phone10` in `lib/otp.ts`); unknown,
  switched off or balance revoked -> `phone_not_registered`; a number on two employees -> `phone_shared`.
- **Codes** (`PhoneLoginCode`, hash only): 10 minutes, single use, 5 wrong tries, only the newest counts. One request
  per 30 s and 3 per 15 minutes per number (`too_many_codes`); a send WhatsApp refuses is deleted (`whatsapp_failed`).
- **Routes:** `POST /auth/phone/request {phone}`, `POST /auth/phone/verify {phone, code, deviceId}`.
- **Tests** point `WHATSAPP_API_URL` at a fake API (`whatsappSink` in `test/db.ts`).
- The template must be APPROVED on the paid account that owns `WHATSAPP_PHONE_NUMBER_ID`. "treat" is a Marketing
  template; Authentication templates are blocked for the account for now (Meta error 2388185).

## Nightly reconciliation from Digitory (2026-12-29)

Every morning at **4 AM India time** the server downloads the **day before's** Discount Report from Digitory's back
office and reconciles it exactly like an uploaded file; each check is saved (`ReconRun`) and the Reconcile page shows
them by day (the day before by default), with **Fetch from Digitory now** for any day. Uploads are saved there too.

- **How it fetches** (`lib/digitory.ts`, recorded from the owner clicking through rms-pos.digitory.com): `POST
  {DIGITORY_API_URL}/login` with the owner's email + password -> a token (`loggedInEmployee.token`); `POST
  /api/v1/accounts/{DIGITORY_ACCOUNT_ID}/exportDiscountReport` (form: that day From = To, `reportType=Csv`,
  `discountType=3` = Open Discount, every store the login lists) with `Authorization: Bearer <token>` -> the same CSV
  as the Export button; then `POST /logout`. A report for any other period than the one asked for is refused. Not an official API: if Digitory changes its website the fetch fails
  with a plain reason and the alert email goes out; uploading by hand still works.
- **When** (`lib/reconRuns.ts`): a check every 5 minutes inside the server; from 4 AM it makes sure the day before has a
  good run (Treat's business day ends at 3 AM). A failed try is retried 10 minutes later, at most 3 a night; the third
  failure emails `RECON_ALERT_EMAIL` (default `TECH_EMAIL`). A server down at 4 AM catches up when it starts.
- **Settings** (`backend/.env`, never committed): `DIGITORY_EMAIL`, `DIGITORY_PASSWORD`, optional `DIGITORY_ACCOUNT_ID`
  (18), `DIGITORY_API_URL`, `RECON_ALERT_EMAIL`, `RECON_GCHAT_WEBHOOK` (the Chat space told each night: "Recon ran at
  4:02 AM for 28 Dec. Report fetched." or "Recon did not run due to an error ... Error: ..."). The job runs only with
  `RECON_NIGHTLY=on` (the live server alone), so a laptop holding the login never signs in by itself.
- **Done** = a good nightly or fetched run that started after the day closed (3 AM); a peek at a day still open
  doesn't count. Each check also looks at the day before yesterday, so a day missed past midnight is still fetched.
  Digitory files after-midnight orders under the previous day, like Treat's business day (checked 2026-12-29).
- **Routes:** `GET /api/admin/recon-runs?day=YYYY-MM-DD`, `GET /api/admin/recon-runs/:id`, `POST
  /api/admin/recon-runs/fetch {day}`. Tests use a fake Digitory (`digitorySink` in `test/db.ts`), never the real one.

## Support tickets (2026-12-16)

BRD BR-33. Employees raise tickets inside Treat; HR and department tickets (top-ups, BR-32) are meant for Zoho
Desk and are not built yet.

- **App:** the 5th tab is **Help** (`mobile/app/(tabs)/help.tsx`); History left the bar but still opens from
  Home's "History" / "See all". "Raise a ticket" (`app/new-ticket.tsx`) asks for a type, a subject (80 chars)
  and the details (2000 chars). Types: **HR & Benefits Query** (goes to HR) and **Technical Issue** (goes to the
  tech person). `app/ticket.tsx` shows the conversation, refreshes every 5 s while open, and has a reply box
  until the ticket is resolved.
- **Status:** Open (waiting for the team) -> Answered (the team replied) -> Resolved (the team closed it). An
  employee reply sets Open again; a team reply sets Answered, even on a resolved ticket. An employee can't
  reply to a resolved ticket: they raise a new one.
- **Admin dashboard, Tickets page:** the count next to "Tickets" is the Open tickets. Filter Open / Answered /
  Resolved / All, click a row for the conversation, then Send reply, Mark resolved, or Send to the other team
  (the employee picked the wrong type; it becomes Open again so it shows in that team's Open list). Replies show to the employee as "HR team" / "Tech support", never a name.
- **Who sees what:** HR (`ADMIN_EMAIL`) sees HR & Benefits Queries. The tech person is `TECH_EMAIL` in the
  server `.env`: they sign in on the same `/admin` page with Google (no password, every time) and see only the
  Tickets page and only Technical Issues. If `TECH_EMAIL` is empty, or the same as `ADMIN_EMAIL`, HR sees both types. Their token is its own
  kind (`signTechToken` in `lib/jwt.ts`) and opens nothing but `/api/admin/tickets*`.
- **Activity log:** HR's reply / resolve / send-to-other-team, and the tech person's sign-in. The tech person's
  ticket actions are not logged.
- **Email on a new ticket (2026-12-24):** each new ticket is emailed to its team's inbox, `TICKET_EMAIL_TECH`
  (Technical Issue) or `TICKET_EMAIL_HR` (HR & Benefits), from the `SMTP_USER` mailbox (tech@ph4.in, `lib/mail.ts`), CC `TICKET_EMAIL_CC` (both kinds).
  Subject: `[Tech #12] Name / phone / email: the ticket's subject`; the body has the details; "Reply" in the mail
  app writes to the employee directly (that reply is not in Treat). Sent after the ticket is saved; a failed send
  is only logged. Empty `SMTP_HOST` = no emails (tests point it at a fake mail server, `mailSink` in `test/db.ts`).
  Nothing is emailed for employee follow-ups, team replies or tickets sent to the other team.
- Code: `backend/src/routes/tickets.ts`, tables `SupportTicket` and `TicketMessage`, tests `backend/test/tickets.test.ts`.

## Cashier screen

A screen meant to stay open on a tablet at the till. When an employee pays
(part of) a bill, the screen shows one card for that **bill number**: the
**amount redeemed** in total, each payer's **name, ID, amount and OTP**, and the
**outlet**. Each employee chooses how much to redeem; the cashier collects the rest
of the bill outside the system, so no cash figure is shown. When more employees pay
the same bill, the same card updates with the new total and payer. The cashier
types the OTPs into Digitory.

**URL:** `https://<server>/cashier/` (served by the backend, same as `/admin`).

**Login: one password per outlet (since 2026-12-30).** Each outlet in `OUTLET_NAMES`
(`backend/src/lib/outlets.ts`: TOIT Indiranagar, TOIT Mahadevapura, TOIT Pune since 2026-12-31) has its own password in
`CASHIER_PASSWORD_<OUTLET>` (`CASHIER_PASSWORD_TOIT_INDIRANAGAR`, `CASHIER_PASSWORD_TOIT_MAHADEVAPURA`, `CASHIER_PASSWORD_TOIT_PUNE`, in
`backend/.env`; `backend/src/lib/cashierPasswords.ts`). The password a screen signs in with decides its
outlet: the token names that outlet, and every cashier route works on that outlet's bills only (live board,
All Transactions, accept, reject, vouchers); an `outlet` the screen sends is ignored. An outlet without a
password has no screen; with none set the login answers 503, and two outlets sharing a password answers 503
too. Changing an outlet's password signs out that outlet's tills only - the token carries a fingerprint of
it. The old single `CASHIER_PASSWORD` is no longer read, and tokens from before (no outlet in them) are
refused, so those tablets sign in again. Sessions last `CASHIER_SESSION_TTL_DAYS` (default 14). Wrong passwords have no limit (the owner's call,
2026-12-30: a locked-out till must never block service; the old ten-tries lockout is gone). Capitals and spaces at
either end of the password don't count (tablet keyboards capitalise the first letter).

**Which payments it shows:** only its own outlet's (the outlet names must match `OUTLETS` in
`mobile/app/record-benefit.tsx`), on both tabs below. `/api/cashier/outlets` answers with that one outlet,
so the screen skips its outlet picker and shows the outlet's name in the top bar.

**Two tabs** (the control sits just before "Sign out"):

- **Live payments** - a board of **bills** that always fills the screen: 2x2
  for up to 4 bills, then 3x2 (5-6), 3x3 (7-9) and 4x3 (10-12), so nothing
  scrolls until there are more than 12. One bill number at one outlet is one card, however
  many employees paid it: the bill's ONE OTP is shown once on the card and each payer is listed
  with their share (a voucher line is on the bill too and shares its OTP; a long list scrolls inside the card). A card **stays until someone presses Accept** (or every payer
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

**On the device:** it beeps on a new payment, always: there is no sound switch (removed 2026-12-30;
browsers only allow sound after a tap - a banner says so after a reload), keeps the screen awake, shows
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
"Voucher · <owner>" line; the voucher joins the bill's OTP (it creates the bill's OTP if it is the first on that bill, so a payment made afterwards gets the same code). See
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
| GET | `/api/me/benefits/transactions/in-progress` | employee | The employee's own payments the cashier hasn't accepted or rejected yet (last 24 h, vouchers excluded) - Home's "Payment in progress" bar |
| POST | `/api/me/benefits/transactions` | employee | Self-record a benefit spend (balance-enforced) |
| GET | `/api/me/benefits/transactions/:id/status` | employee | `status`, `accepted`, plus `bill` (everyone paying the same bill: `payers` and `total`) - polled while "Payment in progress" is shown |
| GET | `/api/me/benefits/vouchers` | employee | The employee's own vouchers, newest first, with state active / used / revoked / expired |
| POST | `/api/me/benefits/vouchers` | employee | Set `amount` (a multiple of ₹500, up to the redeemable balance) aside as a voucher with a 6-digit code (`409 insufficient_balance` otherwise) |
| POST | `/api/me/benefits/vouchers/:id/revoke` | employee | Revoke an unused voucher from this month; the amount returns to redeemable (`409 voucher_not_active` / `voucher_expired`) |
| POST | `/api/admin/login` | - | Admin login (shared password) |
| GET | `/api/admin/overview` | admin | Aggregate stats across all employees |
| GET | `/api/admin/employees` | admin | Every active employee's current balance (allowance already prorated for someone leaving this month) |
| POST | `/api/admin/employees/:employeeCode/revoke-balance` | admin | Take back any employee's remaining balance for this month and sign them out of the app on every device; Google sign-in is then refused like an unknown email for the rest of the month (stamps `BenefitPeriod.revokedAt`; listed under "Revoked Balance This Month" on the Employees tab, served with joiners/leavers by `GET /api/admin/employees/roster-changes`) |
| POST | `/api/admin/employees/:employeeCode/undo-revoke` | admin | "Undo revoke" on the Revoked Balance table: this month's allowance goes back to `BenefitPeriod.allowanceBeforeRevoke` (saved by the revoke; older revokes fall back to the role's allowance, never below used), `revokedAt` is cleared and Google sign-in works again. The vouchers the revoke cancelled (stamped with the revoke's own `revokedAt`) go back to active and their amounts back into `held`; ones the employee cancelled themselves stay cancelled. 409 `not_revoked` otherwise |
| GET | `/api/admin/transactions` | admin | Every benefit transaction, paginated |
| GET | `/api/admin/reconciliation-codes` | admin | Every OTP generated, paginated |
| POST | `/api/me/benefits/reconciliation-code` | employee | The 6-digit OTP for a recorded payment: a payment on a bill returns the bill's shared code (the same one everyone paying that bill gets); one without a bill gets its own |
| POST | `/api/admin/reconcile` | admin | Digitory Discount Report orders (`{ from, to, outlet, orders: [{ orderNo, date, time, cashier, discountName, discountAmount, discountReason, comment }] }`): matched by the Treat OTP in the comment; answers `matched`, `needsLook`, `noOtp`, `missing` and a `summary` |
| GET | `/api/admin/employees/export` | admin | `?category=all\|joiners\|leavers\|revoked` (default all): the chosen list in the import's column shape |
| GET | `/api/admin/events` | admin | The activity log as plain sentences: `{ events: [{ at, what, ok, problem }] }`; `?search=` filters the words, `?days=` the age |
| POST | `/api/cashier/login` | - | Server screen login: one password per outlet; answers `{ token, outlet, expiresInDays }` (401 wrong password, no limit on tries; 503 none set, or two outlets share one) |
| GET | `/api/cashier/outlets` | cashier | This screen's own outlet (one), so the screen skips its picker |
| GET | `/api/cashier/payments` | cashier | Bills not yet accepted (no `since`: all of them, up to 24 hours back; with `since`: the ones that changed), one entry per bill with all its payers - the live board, this screen's outlet only (`since`, `limit`) |
| GET | `/api/cashier/transactions` | cashier | Every confirmed payment since midnight IST at this screen's outlet, newest first |
| POST | `/api/cashier/vouchers/apply` | cashier | Apply a voucher to a bill at this screen's outlet (8-digit `billNo`; a card of its own if nobody paid it): `{ code, billNo }`; reserves it (`pending`) and adds it as a line on the bill, spent only when the bill is accepted; returns `{ payment }` (the new line) |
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
