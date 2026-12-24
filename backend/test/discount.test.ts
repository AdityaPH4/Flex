import { test } from "node:test";
import assert from "node:assert/strict";
import { discountFor } from "../src/lib/discount";

test("percent of the bill, rounded to whole rupees", () => {
  assert.equal(discountFor(1240, 20, 500), 248);
  assert.equal(discountFor(999.5, 10, 500), 100);
});

test("capped at the ceiling", () => {
  assert.equal(discountFor(4000, 20, 500), 500);
});

test("a tiny bill can come to zero (the caller refuses it)", () => {
  assert.equal(discountFor(3, 10, 500), 0);
});
