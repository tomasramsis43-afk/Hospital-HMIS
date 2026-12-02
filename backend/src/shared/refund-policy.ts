export function calculateRefundableBalance(originalPaidMinor:number,reservedRefundMinor:number):number {
  for (const value of [originalPaidMinor,reservedRefundMinor]) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError("Refund amounts must be non-negative safe integers");
    }
  }
  return Math.max(0, originalPaidMinor - reservedRefundMinor);
}
