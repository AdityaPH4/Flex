import React from "react";
import { VoucherKindScreen } from "./vouchers";

// The Discounts tab: percent% off one bill, up to an amount (see VoucherKindScreen).
export default function DiscountsScreen() {
  return <VoucherKindScreen kind="discount" />;
}
