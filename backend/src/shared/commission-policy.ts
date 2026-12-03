export type CommissionRule = {
  id: string;
  providerId: string | null;
  serviceId: string | null;
  clinicId: string | null;
  kind: "percent" | "fixed";
  percentBps: number | null;
  fixedMinor: number | null;
  effectiveFrom: string;
  effectiveTo: string | null;
};

export type Shares = { doctorShareMinor: number; hospitalShareMinor: number };

export function ruleSpecificity(rule: Pick<CommissionRule, "providerId" | "serviceId" | "clinicId">): number {
  if (rule.providerId && rule.serviceId) return 4;
  if (rule.providerId) return 3;
  if (rule.serviceId) return 2;
  if (rule.clinicId) return 1;
  return 0;
}

export function isRuleShapeValid(rule: Pick<CommissionRule, "providerId" | "serviceId" | "clinicId">): boolean {
  return !rule.clinicId || (!rule.providerId && !rule.serviceId);
}

export function isEffectiveOn(rule: Pick<CommissionRule, "effectiveFrom" | "effectiveTo">, date: string): boolean {
  return rule.effectiveFrom <= date && (rule.effectiveTo === null || date <= rule.effectiveTo);
}

export function datesOverlap(aFrom: string, aTo: string | null, bFrom: string, bTo: string | null): boolean {
  return aFrom <= (bTo ?? "9999-12-31") && bFrom <= (aTo ?? "9999-12-31");
}

export function selectRule(rules: readonly CommissionRule[], scope: { providerId: string; serviceId: string; clinicId: string }, date: string): CommissionRule | null {
  const matching = rules.filter(rule =>
    isEffectiveOn(rule, date)
    && (rule.providerId === null || rule.providerId === scope.providerId)
    && (rule.serviceId === null || rule.serviceId === scope.serviceId)
    && (rule.clinicId === null || rule.clinicId === scope.clinicId));
  matching.sort((a, b) => ruleSpecificity(b) - ruleSpecificity(a));
  return matching[0] ?? null;
}

export function computeShares(basisMinor: number, rule: CommissionRule | null): Shares {
  if (!Number.isSafeInteger(basisMinor) || basisMinor < 0) throw new RangeError("Basis amount must be a non-negative safe integer");
  if (!rule) return { doctorShareMinor: 0, hospitalShareMinor: basisMinor };
  const raw = rule.kind === "percent"
    ? Number((BigInt(basisMinor) * BigInt(rule.percentBps ?? 0)) / 10000n)
    : (rule.fixedMinor ?? 0);
  const doctorShareMinor = Math.min(raw, basisMinor);
  return { doctorShareMinor, hospitalShareMinor: basisMinor - doctorShareMinor };
}
