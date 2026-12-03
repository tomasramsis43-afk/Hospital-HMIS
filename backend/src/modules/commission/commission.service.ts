import type { Row, Transaction } from "../../infrastructure/database/client.js";
import { computeShares, selectRule } from "../../shared/commission-policy.js";
import type { CommissionRule, Shares } from "../../shared/commission-policy.js";

export function ruleFromRow(row: Row): CommissionRule {
  return {
    id: String(row.id),
    providerId: row.provider_id === null ? null : String(row.provider_id),
    serviceId: row.service_id === null ? null : String(row.service_id),
    clinicId: row.clinic_id === null ? null : String(row.clinic_id),
    kind: row.kind === "fixed" ? "fixed" : "percent",
    percentBps: row.percent_bps === null ? null : Number(row.percent_bps),
    fixedMinor: row.fixed_minor === null ? null : Number(row.fixed_minor),
    effectiveFrom: String(row.effective_from),
    effectiveTo: row.effective_to === null ? null : String(row.effective_to),
  };
}

export async function snapshotInvoiceCommission(tx: Transaction, input: { invoiceId: string; providerId: string; serviceId: string; clinicId: string; basisMinor: number; onDate: string }): Promise<Shares> {
  const result = await tx.execute({
    sql: `SELECT id,provider_id,service_id,clinic_id,kind,percent_bps,fixed_minor,effective_from,effective_to FROM doctor_commission_rules
      WHERE effective_from<=? AND (effective_to IS NULL OR effective_to>=?)
      AND (provider_id IS NULL OR provider_id=?) AND (service_id IS NULL OR service_id=?) AND (clinic_id IS NULL OR clinic_id=?)`,
    args: [input.onDate, input.onDate, input.providerId, input.serviceId, input.clinicId],
  });
  const rule = selectRule(result.rows.map(ruleFromRow), input, input.onDate);
  const shares = computeShares(input.basisMinor, rule);
  await tx.execute({
    sql: "INSERT INTO invoice_commissions(invoice_id,provider_id,rule_id,basis_amount_minor,doctor_share_minor,hospital_share_minor) VALUES(?,?,?,?,?,?)",
    args: [input.invoiceId, input.providerId, rule?.id ?? null, input.basisMinor, shares.doctorShareMinor, shares.hospitalShareMinor],
  });
  return shares;
}
