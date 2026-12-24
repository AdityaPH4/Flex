# Discount Vouchers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Employees create "% off, up to Rs X" vouchers from their own balance on a new Discounts tab; the cashier applies one with bill no. + bill amount + code and Treat computes the discount.

**Architecture:** Extend `Voucher` with nullable `percent` (null = today's fixed voucher, `amount` = the ceiling for a discount voucher) and `BenefitTransaction` with nullable `billAmount`. A pure `discountFor()` does the maths; `redeemDiscountVoucher()` mirrors `redeemVoucher()`; Accept releases the whole ceiling from `held` but moves only the line amount into `used`. New Expo tab and a cashier "Discount voucher" dialog reuse the voucher UI patterns.

**Tech Stack:** Express/TypeScript/Prisma/Postgres, Expo Router web PWA, static cashier JS. Tests: `node:test` run with `npx tsx --test` (no new dependency).

**Spec:** `docs/superpowers/specs/2026-12-16-discount-vouchers-design.md`

## Global Constraints

- Percent: whole number 1-100. Ceiling: multiple of 50, at least 50. Fixed vouchers keep `VOUCHER_STEP = 500`.
- Discount = `Math.round(billAmount * percent / 100)`, capped at the ceiling; refuse if < 1. Bill amount > 0, <= 2 decimals, <= 1,000,000.
- One discount voucher per bill; refuse if the bill's confirmed lines (last 24 h, same group) + this discount > bill amount.
- Balance changes stay single atomic UPDATEs (CLAUDE.md #3). Nothing is spent before the cashier's Accept.
- Integration tests run ONLY against a scratch Postgres on `localhost:5440` (backend/.env points at production RDS). Each test file asserts that before touching the DB.
- No design-language change; Discounts tab uses `mobile/src/theme/tokens.ts`. No commits or deploys unless the owner asks.

## Review Focus

- Integration test run against RDS by accident -> test helper throws unless `DATABASE_URL` contains `localhost:5440` (Task 1).
- Fixed-voucher code typed into the discount dialog, or discount code into "Apply voucher" -> clear refusal (`not_discount_voucher` / `is_discount_voucher`), nothing changes (Task 3 tests).
- Accept on a discount line releasing only the discount from `held` (ceiling stays stuck) -> Task 3 test checks held/used after Accept.
- Admin "Revoke balance" / "Undo revoke" with an active discount voucher -> unchanged code works on `amount` (ceiling); Task 3 test revokes and checks held returns to 0.
- Old app copies / old fixed vouchers -> GET vouchers returns `percent: null` for them and the Vouchers tab still lists them (Task 2, Task 4).

---

### Task 1: Schema, migration, discount maths, test harness

**Files:** Modify `backend/prisma/schema.prisma` (Voucher, BenefitTransaction); create `backend/prisma/migrations/20261216100000_discount_vouchers/migration.sql`, `backend/src/lib/discount.ts`, `backend/test/discount.test.ts`, `backend/test/db.ts`; add script `"test": "tsx --test test/*.test.ts"` to `backend/package.json`.

**Interfaces:** Produces `Voucher.percent Int?`, `BenefitTransaction.billAmount Decimal(10,2)?`; `discountFor(billAmount: number, percent: number, ceiling: number): number`; `DISCOUNT_STEP = 50`; `test/db.ts` exports `testDb()` (throws unless DATABASE_URL has `localhost:5440`) and `resetDb()`.

- [ ] Write `discount.test.ts`: `discountFor(1240, 20, 500) === 248`; `discountFor(4000, 20, 500) === 500`; `discountFor(999.5, 10, 500) === 100`; `discountFor(3, 10, 500) === 0` (caller refuses < 1).
- [ ] Run `npx tsx --test test/discount.test.ts` -> FAIL (module missing).
- [ ] Implement `lib/discount.ts`; schema fields + migration SQL (two `ALTER TABLE ... ADD COLUMN`).
- [ ] Run -> PASS. Start scratch Postgres on 5440 (`initdb`, `pg_ctl -o "-p 5440 -k ''"`), `prisma migrate deploy` with the scratch URL after checking `SELECT inet_server_port()` = 5440; `prisma migrate diff --from-url <scratch> --to-schema-datamodel prisma/schema.prisma --script` -> empty.

### Task 2: Creating and listing discount vouchers (employee API)

**Files:** Modify `backend/src/lib/voucher.ts` (`createVoucher`, `voucherView`), `backend/src/routes/me.ts` (POST/GET vouchers). Test `backend/test/discountVoucher.test.ts`.

**Interfaces:** `createVoucher(employeeId, amount, note?, percent?: number)`; POST `/api/me/benefits/vouchers` body `{ amount, note?, percent? }`: with `percent` -> `amount` multiple of 50 >= 50, percent int 1-100; without -> unchanged (multiple of 500). `voucherView` adds `percent: number | null`.

- [ ] Tests: create percent 20 / amount 500 -> `held` +500, view has `percent: 20`; amount 520 with percent -> 400 `invalid_body`; percent 0 and 101 -> 400; fixed voucher amount 500 without percent still works; GET lists both with `percent` null on the fixed one.
- [ ] Run -> FAIL. Implement. Run -> PASS.

### Task 3: Applying, accepting, rejecting at the till (cashier API)

**Files:** Modify `backend/src/lib/voucher.ts` (add `redeemDiscountVoucher`, make `redeemVoucher` refuse discount codes), `backend/src/routes/cashier.ts` (new routes, Accept change, card line fields). Test `backend/test/discountVoucher.test.ts`.

**Interfaces:**
- `redeemDiscountVoucher(code, bill: { billNo, outletName, billAmount }): Promise<{ txnId } | { error: RedeemError | "not_discount_voucher" | "discount_too_small" | "bill_has_discount" | "over_bill_amount" }>`; `redeemVoucher` returns `{ error: "is_discount_voucher" }` for a voucher with percent.
- `GET /api/cashier/vouchers/:code/discount?billAmount=` -> `{ percent, ceiling, discount }` or the same errors (no change made).
- `POST /api/cashier/vouchers/apply-discount` body `{ code, billNo (8 digits), billAmount, outlet }` -> `{ payment }` like `/vouchers/apply`.
- Accept: for a line whose voucher has `percent`, `held -= voucher.amount`, `used += line.amount` (one UPDATE). Card/bill line JSON gains `percent`, `billAmount`.

- [ ] Tests: bill 1240, 20%, ceiling 500 -> line amount 248, voucher pending, held unchanged; Accept -> held 0, used 248, voucher used; Reject before Accept -> voucher active, held 500; second discount voucher on the same bill -> `bill_has_discount`; employee line 1000 on a 1000 bill then 20% -> `over_bill_amount`; fixed code to apply-discount -> `not_discount_voucher`; discount code to `/vouchers/apply` -> `is_discount_voucher`; bill 3 at 10% -> `discount_too_small`; admin revoke-balance path (`revokeBalance` as used by admin.ts) with an active discount voucher -> voucher revoked, held back to 0.
- [ ] Run -> FAIL. Implement. Run `npm test` -> all PASS; `npx tsc --noEmit` clean.

### Task 4: Employee app Discounts tab

**Files:** Create `mobile/app/(tabs)/discounts.tsx`, `mobile/src/components/DiscountCard.tsx`, `mobile/src/components/StepSlider.tsx`; modify `mobile/app/(tabs)/_layout.tsx` (tab right of "+", before History, icon `Percent` from lucide), `mobile/app/(tabs)/vouchers.tsx` (list only `percent == null`), `mobile/src/api/client.ts` (`createDiscountVoucher(percent, amount, note?)`), `mobile/src/api/types.ts` (`Voucher.percent?: number | null`), `mobile/src/utils/voucher.ts` (`whatsappShareUrl` discount wording: "a TOIT discount voucher: *20% off your bill, up to ₹500*").

**Interfaces:** consumes Task 2's API. `StepSlider({ min, max, step, value, onChange })` (pointer/touch drag, snaps to `step`).

- [ ] Screen: "% off" number box (digits only, 1-100), then "Up to ₹" slider 50..floor(remaining/50)*50 in steps of 50 showing current value and max; note box (60 chars); Create; list like Vouchers (active first, newest first), live poll via `mobile/src/utils/live.ts` like Vouchers. Under ₹50 redeemable: create card disabled with "You need at least ₹50 left to create one."
- [ ] Verify: `npx tsc --noEmit` in `mobile/`; web export + Playwright screenshots against the scratch backend (create, list, share link, in-progress); look at each.

### Task 5: Cashier "Discount voucher" dialog

**Files:** Modify `backend/public/cashier/app.js`, `index.html`, `styles.css`.

- [ ] Top-bar button "Discount voucher" next to "Voucher", and "Apply discount" on a bill card. Dialog: bill no. (8 digits; prefilled and fixed from a card), bill amount, code; once all three are valid it calls the preview and shows "20% of ₹1,240 = ₹248 (up to ₹500)"; Apply posts `apply-discount`. Error texts: existing voucher ones plus `not_discount_voucher` "This is a fixed voucher. Use Apply voucher.", `is_discount_voucher` "This is a discount voucher. Use Discount voucher.", `discount_too_small` "The discount comes to less than ₹1.", `bill_has_discount` "This bill already has a discount voucher.", `over_bill_amount` "This would be more than the bill amount." Card line: "Discount 20% · " + owner name, amount; under it "of ₹1,240".
- [ ] Verify with Playwright on the scratch backend: apply, preview text, card line, Accept, each error; screenshots checked.

### Task 6: Docs and records

- [ ] README "Vouchers" (discount vouchers paragraph), CLAUDE.md item 8 (one paragraph), TREAT scope doc Database Schema (Voucher.percent, BenefitTransaction.billAmount), BRD Change Log new row CH-32 (Major), memory `project_vouchers.md`.
- [ ] Stop scratch Postgres and backend.
