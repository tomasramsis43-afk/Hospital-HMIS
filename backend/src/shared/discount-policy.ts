export type DiscountPolicyResult = { allowed: boolean; maximumDiscountMinor: number; maximumByRateMinor: number };

export function evaluateDiscountPolicy(priceMinor:number,requestedMinor:number,limitMinor:number,limitBps:number):DiscountPolicyResult {
  for (const value of [priceMinor,requestedMinor,limitMinor,limitBps]) {
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Discount inputs must be non-negative safe integers");
  }
  if (limitBps > 10000) throw new RangeError("Discount rate cannot exceed 100 percent");
  const maximumByRateMinor=Math.floor(priceMinor*limitBps/10000);
  const maximumDiscountMinor=Math.min(limitMinor,maximumByRateMinor,priceMinor);
  return {allowed:requestedMinor<=maximumDiscountMinor,maximumDiscountMinor,maximumByRateMinor};
}
