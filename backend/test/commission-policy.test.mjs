import test from "node:test";
import assert from "node:assert/strict";
import { computeShares, datesOverlap, isEffectiveOn, isRuleShapeValid, selectRule } from "../dist/shared/commission-policy.js";

const rule = (overrides) => ({ id: "r", providerId: null, serviceId: null, clinicId: null, kind: "percent", percentBps: 5000, fixedMinor: null, effectiveFrom: "2026-01-01", effectiveTo: null, ...overrides });
const scope = { providerId: "p1", serviceId: "s1", clinicId: "c1" };

test("percent share rounds down to the minor unit and shares always add up to the basis", () => {
  for (const [basis, bps] of [[10000, 6000], [9999, 3333], [1, 5000], [12345, 1], [100000, 10000], [777, 0]]) {
    const shares = computeShares(basis, rule({ percentBps: bps }));
    assert.equal(shares.doctorShareMinor + shares.hospitalShareMinor, basis);
    assert.equal(shares.doctorShareMinor, Math.floor((basis * bps) / 10000));
  }
});

test("fixed share is capped at the amount charged", () => {
  assert.deepEqual(computeShares(5000, rule({ kind: "fixed", percentBps: null, fixedMinor: 8000 })), { doctorShareMinor: 5000, hospitalShareMinor: 0 });
  assert.deepEqual(computeShares(9000, rule({ kind: "fixed", percentBps: null, fixedMinor: 8000 })), { doctorShareMinor: 8000, hospitalShareMinor: 1000 });
});

test("without a rule the hospital keeps the full amount", () => {
  assert.deepEqual(computeShares(4200, null), { doctorShareMinor: 0, hospitalShareMinor: 4200 });
});

test("invalid basis is rejected", () => {
  assert.throws(() => computeShares(-1, null), RangeError);
  assert.throws(() => computeShares(1.5, null), RangeError);
});

test("most specific rule wins: provider+service, then provider, then service, then clinic, then default", () => {
  const rules = [
    rule({ id: "default" }),
    rule({ id: "clinic", clinicId: "c1" }),
    rule({ id: "service", serviceId: "s1" }),
    rule({ id: "provider", providerId: "p1" }),
    rule({ id: "both", providerId: "p1", serviceId: "s1" }),
  ];
  assert.equal(selectRule(rules, scope, "2026-06-01").id, "both");
  assert.equal(selectRule(rules.filter(r => r.id !== "both"), scope, "2026-06-01").id, "provider");
  assert.equal(selectRule(rules.filter(r => !["both", "provider"].includes(r.id)), scope, "2026-06-01").id, "service");
  assert.equal(selectRule(rules.filter(r => ["default", "clinic"].includes(r.id)), scope, "2026-06-01").id, "clinic");
  assert.equal(selectRule(rules.filter(r => r.id === "default"), scope, "2026-06-01").id, "default");
  assert.equal(selectRule(rules, { providerId: "other", serviceId: "other", clinicId: "other" }, "2026-06-01").id, "default");
});

test("rules outside their dates are ignored", () => {
  const ended = rule({ effectiveFrom: "2026-01-01", effectiveTo: "2026-03-31" });
  assert.equal(isEffectiveOn(ended, "2026-03-31"), true);
  assert.equal(isEffectiveOn(ended, "2026-04-01"), false);
  assert.equal(selectRule([ended], scope, "2026-04-01"), null);
  assert.equal(selectRule([rule({ effectiveFrom: "2026-07-01" })], scope, "2026-06-30"), null);
});

test("date overlap detection includes touching boundaries", () => {
  assert.equal(datesOverlap("2026-01-01", "2026-03-31", "2026-03-31", null), true);
  assert.equal(datesOverlap("2026-01-01", "2026-03-30", "2026-03-31", null), false);
  assert.equal(datesOverlap("2026-01-01", null, "2030-01-01", null), true);
});

test("a clinic rule cannot also name a provider or service", () => {
  assert.equal(isRuleShapeValid({ providerId: null, serviceId: null, clinicId: "c1" }), true);
  assert.equal(isRuleShapeValid({ providerId: "p1", serviceId: null, clinicId: "c1" }), false);
});
