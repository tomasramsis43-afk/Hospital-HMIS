import type { FastifyInstance } from "fastify";
import { database } from "../../infrastructure/database/client.js";
import { requireAuth } from "../auth/auth.routes.js";
import { env } from "../../config/env.js";
import { hospitalDate } from "../../shared/hospital-time.js";

// Read-only audit noise (searches, page views, logins) is excluded so the
// dashboard activity feed only shows events that changed hospital state.
const BUSINESS_ACTIONS = [
  "patient.created",
  "patient.updated",
  "patient.merged",
  "visit.created",
  "payment.collected",
  "refund.requested",
  "refund.reviewed",
  "refund.paid",
  "cashier_shift.opened",
  "cashier_shift.expense_recorded",
  "cashier_shift.closed",
  "cashier_shift.approved",
  "doctor_waiver.approved",
  "doctor_waiver.executed",
  "accounting.journal.posted",
  "accounting.journal.reversed",
  "accounting.period.closed",
  "service_case.created",
  "service_case.session_status_changed",
];

/**
 * Real operational summary for the dashboard. Every number is derived from the
 * database; nothing here is a placeholder. Financial totals are in minor units
 * so the client can format them together with the currency code.
 */
export async function registerDashboardRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/dashboard/summary", { preHandler: requireAuth }, async (request, reply) => {
    const actor = request.user as { sub?: string; role?: string };
    if (!actor.sub) return reply.code(403).send({ error: "forbidden" });

    const today = hospitalDate(env.hospitalTimezone);
    const [visits, waiting, collected, patients, refunds, queue, activity, currency] = await Promise.all([
      database.execute({ sql: "SELECT COUNT(*) AS count FROM visits WHERE queue_date=? AND status<>'cancelled'", args: [today] }),
      database.execute({ sql: "SELECT COUNT(*) AS count FROM visits WHERE queue_date=? AND status='paid_waiting'", args: [today] }),
      database.execute({
        sql: "SELECT COALESCE(SUM(amount_minor),0) AS total, COUNT(*) AS count FROM payments WHERE substr(collected_at,1,10)=? AND reversal_waiver_id IS NULL",
        args: [today],
      }),
      database.execute("SELECT COUNT(*) AS count FROM patients WHERE status='active' AND merged_into_patient_id IS NULL"),
      database.execute("SELECT COUNT(*) AS count FROM refund_requests WHERE status IN ('requested','pending_review','approved')"),
      database.execute({
        sql: `SELECT v.id,v.visit_number,v.queue_number,v.status,p.full_name AS patient_name,p.mrn,c.name_ar AS clinic_name,pr.display_name AS provider_name
          FROM visits v JOIN patients p ON p.id=v.patient_id JOIN clinics c ON c.id=v.clinic_id JOIN providers pr ON pr.id=v.provider_id
          WHERE v.status='paid_waiting' ORDER BY v.queue_date ASC,v.queue_number ASC LIMIT 6`,
      }),
      database.execute({
        sql: `SELECT e.action,e.entity_type,e.entity_id,e.occurred_at AS created_at,COALESCE(u.display_name,'System') AS actor_name
          FROM audit_events e LEFT JOIN users u ON u.id=e.actor_user_id
          WHERE e.action IN (${BUSINESS_ACTIONS.map(() => "?").join(",")})
          ORDER BY e.occurred_at DESC LIMIT 8`,
        args: BUSINESS_ACTIONS,
      }),
      database.execute("SELECT currency_code FROM service_catalog ORDER BY effective_from DESC LIMIT 1"),
    ]);

    return {
      date: today,
      generatedAt: new Date().toISOString(),
      currencyCode: currency.rows.length ? String(currency.rows[0].currency_code) : null,
      counts: {
        visitsToday: Number(visits.rows[0]?.count ?? 0),
        waitingForConsultation: Number(waiting.rows[0]?.count ?? 0),
        paymentsToday: Number(collected.rows[0]?.count ?? 0),
        activePatients: Number(patients.rows[0]?.count ?? 0),
        pendingRefunds: Number(refunds.rows[0]?.count ?? 0),
      },
      collectionsTodayMinor: Number(collected.rows[0]?.total ?? 0),
      queue: queue.rows,
      activity: activity.rows,
    };
  });
}
