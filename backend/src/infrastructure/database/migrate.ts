import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { database } from "./client.js";

const migrations = ["0001_initial.sql", "0002_core_domain.sql", "0003_users_auth.sql", "0004_patient_indexes.sql", "0005_reception_discount_policy.sql", "0006_cashier_constraints.sql", "0007_refund_approvals.sql", "0008_daily_queue_counters.sql", "0009_emergency_department.sql", "0010_paper_medical_records.sql", "0011_diagnostic_workflows.sql", "0012_diagnostic_result_uniqueness.sql", "0013_pharmacy_inventory.sql", "0014_inpatient_admissions.sql", "0015_general_inventory.sql", "0016_service_cases.sql", "0017_doctor_commission.sql", "0018_doctor_waivers.sql", "0019_accounting_core.sql", "0020_cashier_shifts.sql", "0021_patient_identity.sql"];

const timestampNow = `DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export async function runMigrations(): Promise<void> {
  await database.executeMultiple(`CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL ${timestampNow});`);
  for (const version of migrations) {
    const existing = await database.execute({
      sql: "SELECT version FROM schema_migrations WHERE version = ?",
      args: [version],
    });
    if (existing.rows.length > 0) continue;

    const sql = await readFile(resolve(process.cwd(), "migrations", version), "utf8");
    // Each migration file is a single simple query, executed atomically by
    // PostgreSQL. Record the version only after every statement succeeded.
    await database.executeMultiple(sql);
    await database.execute({
      sql: "INSERT INTO schema_migrations(version) VALUES (?)",
      args: [version],
    });
  }
}
