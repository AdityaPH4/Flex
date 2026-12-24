# Employee how-to video for TREAT - design (2026-12-04)

## Why
Employees should be able to use the TREAT app on their own, and know the situations that could confuse them,
from one short video. Cashiers and the admin are trained in person by the owner, so they are out of scope.

## Goals / non-goals
- One video, about 90 seconds, vertical (phone-shaped), shared with employees (e.g. on WhatsApp).
- Built from the real app's screens; captions on every scene so it works muted; Indian-English voiceover (macOS voice).
- Shows how to save TREAT as an app: on an Android phone, and on a Mac or Windows computer.
- Not: cashier screen or admin training; no separate clips; nothing done on the live app or real data.

## Approaches considered
1. **Picked (owner: "You only do"):** run the real app on this Mac against a throwaway local database with a made-up
   demo employee; capture each screen in a phone-sized browser; drive cashier Accept/Reject through the local cashier API.
2. Live app with a real account - rejected: test payments/vouchers would land in real records and reconciliation.
3. Owner screen-records their phone - rejected: too much acting for the owner.

## Script (about 90 s)
| Time | Scene | On-screen prompt |
|---|---|---|
| 0-5 | Title | TREAT: your monthly TOIT benefit |
| 5-17 | Save it as an app | Phone: open the link in Chrome, tap **Install** · Computer (Chrome/Edge, Mac or Windows): click the install icon in the address bar, then **Install** |
| 17-23 | Sign in | Use your company Google account. "Not registered"? Contact HR |
| 23-31 | Home | Monthly allowance, what's left, held in vouchers. Unused balance does not carry over |
| 31-50 | Pay | + → outlet → 8-digit bill no. → amount → Confirm → show the code to the cashier → tick. Pay the rest at the counter |
| 50-55 | Paying with friends | Same bill = same code for everyone |
| 55-62 | Rejected | Balance unchanged; the form comes back filled in - check and pay again |
| 62-67 | Left the screen? | Tap the "Payment in progress" bar to see the code again |
| 67-79 | Vouchers | ₹500 steps, add a note, share on WhatsApp; used in full on one bill; revoke an unused one |
| 79-84 | History | Every payment this month |
| 84-90 | When to call HR | "No balance detected" or wallet ended → contact HR. Offline? You'll see your last known balance |

## How it is built (builder's calls)
- Throwaway Postgres in the session scratchpad (not port 5432, not RDS, not Docker); backend run locally with a local
  JWT secret; a session token minted for the demo employee (Google sign-in can't be automated; the sign-in screen is shown as-is).
- Playwright (already installed) captures screens at phone size; ffmpeg assembles scenes with captions and a phone frame;
  `say -v Rishi` (or Aman) for the voice.
- The computer-install step is drawn as a clean mock of the browser address bar (a headless browser has no visible install button).
- Output: an MP4 in ~/Downloads. No app code changes.
