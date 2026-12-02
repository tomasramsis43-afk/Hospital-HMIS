import test from "node:test";
import assert from "node:assert/strict";
import { calculateRefundableBalance } from "../dist/shared/refund-policy.js";

test("reserves pending refund requests before allowing another request",()=>{
  assert.equal(calculateRefundableBalance(10000,6500),3500);
});
test("returns zero when existing refund reservations exhaust the payment",()=>{
  assert.equal(calculateRefundableBalance(10000,10000),0);
});
test("never returns a negative refundable balance for over-reserved legacy data",()=>{
  assert.equal(calculateRefundableBalance(10000,12000),0);
});
test("rejects fractional or unsafe monetary amounts",()=>{
  assert.throws(()=>calculateRefundableBalance(10000,1.25),RangeError);
  assert.throws(()=>calculateRefundableBalance(Number.MAX_SAFE_INTEGER+1,0),RangeError);
});
