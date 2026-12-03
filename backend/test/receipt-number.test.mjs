import test from "node:test";
import assert from "node:assert/strict";
import { newReceiptNumber } from "../dist/shared/receipt-number.js";

test("receipt numbers are unique even when generated in the same millisecond", () => {
  const numbers = new Set(Array.from({ length: 20000 }, () => newReceiptNumber()));
  assert.equal(numbers.size, 20000);
});

test("receipt number format is stable", () => {
  assert.match(newReceiptNumber(), /^RCT-\d{13}-[0-9A-F]{8}$/);
});
