import type { Transaction } from "../infrastructure/database/client.js";

export async function allocateQueueNumber(tx: Transaction, clinicId: string, queueDate: string): Promise<string> {
  const result = await tx.execute({
    sql: "INSERT INTO queue_counters(clinic_id,queue_date,last_number) VALUES(?,?,1) ON CONFLICT(clinic_id,queue_date) DO UPDATE SET last_number=last_number+1 RETURNING last_number",
    args: [clinicId, queueDate],
  });
  const value = result.rows[0]?.last_number;
  if (value === undefined || value === null) throw new Error("queue_number_allocation_failed");
  return String(value).padStart(3, "0");
}
