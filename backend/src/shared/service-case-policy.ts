export type SessionStatus = "scheduled" | "attended" | "in_progress" | "completed" | "postponed" | "cancelled";
export type FinancialState = "unpaid" | "partially_paid" | "paid";

const transitions: Record<SessionStatus, readonly SessionStatus[]> = {
  scheduled: ["attended", "postponed", "cancelled"],
  attended: ["in_progress", "postponed", "cancelled"],
  in_progress: ["completed", "postponed"],
  completed: [],
  postponed: [],
  cancelled: [],
};

export const openSessionStatuses: readonly SessionStatus[] = ["scheduled", "attended", "in_progress"];
export const plannedSessionStatuses: readonly SessionStatus[] = ["scheduled", "attended", "in_progress", "completed"];

export function isSessionStatus(value: unknown): value is SessionStatus {
  return typeof value === "string" && value in transitions;
}

export function canTransitionSession(from: SessionStatus, to: SessionStatus): boolean {
  return transitions[from].includes(to);
}

function assertMoney(...values: number[]): void {
  for (const value of values) {
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Amounts must be non-negative safe integers");
  }
}

export function remainingMinor(totalMinor: number, paidMinor: number): number {
  assertMoney(totalMinor, paidMinor);
  return Math.max(0, totalMinor - paidMinor);
}

export function financialState(totalMinor: number, paidMinor: number): FinancialState {
  assertMoney(totalMinor, paidMinor);
  if (paidMinor === 0) return "unpaid";
  return paidMinor >= totalMinor ? "paid" : "partially_paid";
}
