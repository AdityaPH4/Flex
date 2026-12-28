# Phone sign-in with a WhatsApp code (2026-12-28)

Approved by Aditya on 2026-12-28.

## Why
Some employees should be able to sign in without a Google account. They get a one-time code on WhatsApp from the
TOIT business number and type it into Treat. Google sign-in stays; the employee picks either.

## What employees see
- Login screen: **Continue with Google** (unchanged) and **Sign in with phone number**.
- Phone: enter the 10-digit mobile number, tap **Send code on WhatsApp**. TOIT sends the "treat" template
  ("Treat - 482913. Enjoy."). Type the 6 digits, signed in. Same session and "stay signed in" as Google.

## Rules
- Only active employees whose roster phone (HR upload `phone_number`) matches on the last 10 digits (spaces, +91, a
  leading 0 don't matter). Unknown or switched-off number (or balance revoked this month, as for Google):
  "This number isn't registered with Treat. Please ask HR."
- Two employees with the same number: that number can't be used for phone sign-in (they use Google).
- Code: 6 digits, valid 10 minutes, single use, stored only as a hash. 5 wrong tries use it up.
- Resend after 30 seconds; at most 3 codes per number in 15 minutes (each WhatsApp message is paid).
- WhatsApp refuses: "Couldn't send the code. Try again, or use Google." A code that was never sent doesn't count
  against the limit.

## How (decided)
- Backend: `POST /auth/phone/request`, `POST /auth/phone/verify` in `routes/auth.ts`; table `PhoneLoginCode`;
  `lib/whatsapp.ts` sends the template from `WHATSAPP_TEMPLATE_NAME` / `WHATSAPP_TEMPLATE_LANGUAGE` with the code
  as `{{1}}` through the Cloud API (`WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`).
- Switching to an Authentication template later = changing the two template settings (and its parameters if it
  has a copy-code button).
- Tests use a fake WhatsApp API (`WHATSAPP_API_URL`), never the real one.

## Approaches considered
- Template sent by Treat (chosen): one step for the employee; needs an approved template on the paid account.
- Employee messages TOIT first and gets a free reply (no template): works without Meta's approval but needs a
  webhook and more steps for the employee.

## Risk
"treat" is a Marketing template. WhatsApp's rules put login codes in Authentication templates (blocked for this
account for now), so the template could be paused; marketing delivery to Indian users is capped and costs more.
A Meta support ticket to enable Authentication templates is the fix.

## Not included
SMS fallback, changing your own number in the app, phone sign-in for the admin or cashier screens.
