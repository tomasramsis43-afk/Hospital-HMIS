import test from "node:test";
import assert from "node:assert/strict";
import { evaluateDiscountPolicy } from "../dist/shared/discount-policy.js";

test("allows a discount within both configured caps",()=>{
  assert.deepEqual(evaluateDiscountPolicy(10000,500,1000,1000),{allowed:true,maximumDiscountMinor:1000,maximumByRateMinor:1000});
});
test("rejects a discount above the percentage cap",()=>{
  assert.equal(evaluateDiscountPolicy(10000,1001,5000,1000).allowed,false);
});
test("rejects a discount above the fixed amount cap",()=>{
  assert.equal(evaluateDiscountPolicy(10000,501,500,5000).allowed,false);
});
test("does not allow discounts above the service price",()=>{
  assert.equal(evaluateDiscountPolicy(100,101,1000,10000).allowed,false);
});
test("rejects invalid fractional monetary inputs",()=>{
  assert.throws(()=>evaluateDiscountPolicy(1000,1.5,500,1000),RangeError);
});
