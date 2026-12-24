// A discount voucher's ceiling is a multiple of this many rupees (the app's slider moves in these steps).
export const DISCOUNT_STEP = 50;

/** What a "percent% off, up to ceiling" voucher takes off a bill: whole rupees, never more than the ceiling. */
export const discountFor = (billAmount: number, percent: number, ceiling: number) =>
  Math.min(Math.round((billAmount * percent) / 100), ceiling);
