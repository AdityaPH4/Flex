// How often a screen that is open on the phone asks the server whether what it shows has changed
// (a balance updated by the admin, a voucher or payment answered at the cashier). One light request
// each time; the screen reloads fully only when the answer differs from what is on screen.
export const LIVE_CHECK_MS = 1000;
