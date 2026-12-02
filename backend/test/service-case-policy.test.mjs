import test from "node:test";
import assert from "node:assert/strict";
import { canTransitionSession, financialState, isSessionStatus, remainingMinor } from "../dist/shared/service-case-policy.js";
import { hospitalDate } from "../dist/shared/hospital-time.js";

test("remaining balance never goes negative", () => {
  assert.equal(remainingMinor(90000, 30000), 60000);
  assert.equal(remainingMinor(90000, 90000), 0);
  assert.equal(remainingMinor(90000, 95000), 0);
});

test("rejects fractional and negative amounts", () => {
  assert.throws(() => remainingMinor(90000, 10.5), RangeError);
  assert.throws(() => financialState(-1, 0), RangeError);
});

test("financial state follows paid amount", () => {
  assert.equal(financialState(90000, 0), "unpaid");
  assert.equal(financialState(90000, 30000), "partially_paid");
  assert.equal(financialState(90000, 90000), "paid");
});

test("completed, postponed and cancelled sessions are final", () => {
  for (const status of ["completed", "postponed", "cancelled"]) {
    for (const target of ["attended", "in_progress", "completed", "scheduled"]) {
      assert.equal(canTransitionSession(status, target), false);
    }
  }
});

test("session moves attended, in progress, completed in order", () => {
  assert.equal(canTransitionSession("attended", "in_progress"), true);
  assert.equal(canTransitionSession("attended", "completed"), false);
  assert.equal(canTransitionSession("in_progress", "completed"), true);
  assert.equal(isSessionStatus("done"), false);
});

test("hospital date uses the hospital time zone, not UTC", () => {
  const instant = new Date("2026-12-02T22:30:00Z");
  assert.equal(hospitalDate("UTC", instant), "2026-12-02");
  assert.equal(hospitalDate("Africa/Cairo", instant), "2026-12-03");
});
