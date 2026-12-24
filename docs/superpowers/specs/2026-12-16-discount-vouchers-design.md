# Discount vouchers (% off, up to a ceiling) - design (2026-12-16)

## Why
Employees can already give a fixed-amount voucher (multiples of Rs 500) from their own monthly balance. The owner wants
a second kind for everyone: a **percentage discount up to a ceiling** ("20% off, up to Rs 500"), so a treat scales with
the bill instead of being a fixed sum that is used in full.

## Goals
- A new tab in the employee app's bottom bar, **"Discounts"**, with a polished screen to create, share and manage
  discount vouchers. The existing Vouchers tab (fixed vouchers) stays as it is.
- Creating one: the employee **types the percentage** in a box, and sets the **ceiling with a slider that moves in Rs 50
  steps**; optional note (same 60-char note as vouchers).
- At the till the cashier types **three things: bill no., bill amount, voucher code**, and Treat works out the
  discount by itself: `min(bill amount x percent / 100, ceiling)`.

## Non-goals
- No admin screen for discount vouchers (the admin side of vouchers is still to build for both kinds).
- No change to fixed vouchers, payments, the Rs 500 step, or the bill-amount-free payment flow (CLAUDE.md #9). The bill
  amount is asked only when applying a discount voucher.
- No company-funded discount: the money is always the creating employee's own balance.

## Decisions taken with the owner
- **Funded from the employee's own balance** (option A). Creating it sets the ceiling aside (`held`), like a voucher.
- **Percentage is typed** by the employee (not picked from a list).
- **Ceiling slider in Rs 50 steps.**
- **Cashier enters bill no., bill amount and code; the discount is computed automatically.**
- **Creating one asks the % first, then "Up to Rs _"** (the ceiling slider).
- **No maximum percentage for now** (the only limit is that it can't be over 100%).
- **Only one discount voucher per bill.**

## Approaches considered
1. **Picked: extend `Voucher` with a nullable `percent`.** `percent = null` is today's fixed voucher; a number makes it
   a discount voucher whose `amount` is the ceiling. Code generation, hold, WhatsApp share, revoke, month expiry,
   pending-until-Accept, the 24-hour release, admin "Revoke balance" cancelling vouchers and "Undo revoke" restoring
   them all keep working with no copy.
2. A separate `DiscountVoucher` table - rejected: duplicates every voucher rule above and both tables must share the
   6-digit code space per month anyway.
3. Discount entered by the cashier as a plain amount - rejected: the owner asked for the discount to be computed.

## How it behaves (the builder may not change these)
- **Percent:** whole number, **1 to 100** (owner: no maximum for now; 100 is the natural limit).
- **Ceiling:** slider from Rs 50 to the employee's redeemable balance rounded down to Rs 50; needs at least Rs 50
  redeemable to create one. Server checks: multiple of 50, at least 50, and the same atomic hold as vouchers
  (`used + held + amount <= LEAST(allowance, cap)`, CLAUDE.md #3).
- **Bill amount = the final bill total, tax included** (the figure printed at the bottom of the bill). Builder's call
  (the owner did not choose); the cashier enters Treat's computed figure in Digitory as a **flat** discount amount, not
  as a %, because Digitory takes % discounts before tax and its Discount Amount would then differ from Treat's.
- **Discount at the till:** `round(billAmount x percent / 100)` to whole rupees, capped at the ceiling; refused if it
  comes to less than Rs 1. Bill amount: positive, at most 2 decimals, at most Rs 10,00,000.
- **Mixing:** a discount voucher may go on a bill that also has employee payments or fixed vouchers, but only one
  discount voucher per bill (owner), and it is refused if the bill's Treat total (all open lines plus this discount)
  would exceed the bill amount typed (builder's call). The card shows the bill amount from the discount line.
- **Applying (cashier):** a line joins the bill's card under the bill's one OTP, exactly like an applied voucher
  (`BenefitTransaction` with `voucherId`, `amount` = the computed discount). The voucher goes `pending`; nothing is
  spent. The card shows e.g. "Discount 20% of Rs 1,240 (ceiling Rs 500)".
- **Accept:** the voucher becomes `used`; the owner's `held` drops by the **full ceiling** and `used` rises by the
  **discount only**, so the unused part of the ceiling returns to the redeemable balance. (Today Accept moves
  `t.amount` from held to used; for a discount voucher held must drop by `voucher.amount` instead.)
- **Reject:** voucher back to `active`, ceiling still held, as today.
- **Same as vouchers:** one bill only, valid till month end, revocable while active (ceiling returns), shareable on
  WhatsApp, "In progress" live on the owner's Discounts tab while pending, owner's History shows the discount given.
- **Reconciliation:** unchanged. The line amount is the discount given, which is what the bill total and Digitory's
  Discount Amount compare against.

## Screens
- **Employee app, Discounts tab:** create card (percent box, ceiling slider with the current value and the max,
  optional note, Create button), then the list of discount vouchers in the same order rules as Vouchers (active first,
  newest on top), each showing "20% off, up to Rs 500", status, code, Share on WhatsApp and Revoke. Same visual
  language as the app (warm light background, white/pastel cards, gold/sage accents; CLAUDE.md design note).
  WhatsApp text: same as the voucher message but "a TOIT discount voucher: *20% off your bill, up to Rs 500*".
- **Cashier screen:** a "Discount voucher" action (top bar, like the existing "Voucher" button, and on a bill's card)
  with three fields: bill no. (8 digits), bill amount, code. Before applying it shows the computed discount. Errors
  reuse the voucher wording (not found, used, revoked, expired, in use).
- **Fixed vouchers' Vouchers tab** lists only fixed vouchers; Discounts lists only discount vouchers.

## Also to update
- `schema.prisma` + a migration (`Voucher.percent Int?`); the TREAT scope doc's Database Schema section must mirror it.
- README "Vouchers" and CLAUDE.md item 8; BRD Change Log entry (Google Sheet `1OdKBJnN20uA-JXRrojYa5q6u5Ck4e5C31ajLbgv3kjg`, tab Change Log, next id after CH-31).

## Left to the builder
- Component structure of the new tab, slider implementation (Expo web PWA), copy details within the wording above.
- Where the bill amount is stored for display (e.g. in the line's `notes`) as long as the card can show it.
