import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomInt, randomUUID } from "node:crypto";
import { database } from "../../infrastructure/database/client.js";
import { env } from "../../config/env.js";
import { requireAuth } from "../auth/auth.routes.js";
import { ConflictError } from "../../shared/errors.js";
import { hospitalDate } from "../../shared/hospital-time.js";
import { allocateQueueNumber } from "../../shared/queue.js";
import { snapshotInvoiceCommission } from "../commission/commission.service.js";
import { postInvoiceCommissionAccrual } from "../accounting/accounting.service.js";
import { canTransitionSession, financialState, isSessionStatus, openSessionStatuses, plannedSessionStatuses, remainingMinor } from "../../shared/service-case-policy.js";

type CreateCaseBody = { patientId?: string; clinicId?: string; providerId?: string; serviceId?: string; plannedSessions?: number };
type ReportQuery = { from?: string; to?: string; providerId?: string; q?: string; outstandingOnly?: string; clinicCode?: string };

const frontDeskRoles = ["system_admin", "reception"];
const lookupRoles = ["system_admin", "reception", "cashier", "finance", "auditor", "medical_director"];
const sessionStatusRoles = ["system_admin", "reception", "medical_director"];
const reportRoles = ["system_admin", "finance", "auditor", "medical_director"];
const dateFormat = /^\d{4}-\d{2}-\d{2}$/;

function actorOf(request: FastifyRequest): { sub: string; role: string } {
  const user = request.user as { sub?: string; role?: string };
  return { sub: user.sub ?? "", role: user.role ?? "" };
}

function auditSql(): string {
  return "INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)";
}

const caseSummarySelect = `SELECT sc.id AS case_id,sc.case_number,sc.planned_sessions,sc.currency_code,sc.created_at,
  p.full_name AS patient_name,p.mrn,p.phone,c.name_ar AS clinic_name,pr.display_name AS provider_name,s.name_ar AS service_name,
  i.id AS invoice_id,i.final_amount_minor AS total_minor,i.paid_amount_minor AS paid_minor,
  (SELECT COUNT(*) FROM service_case_sessions x WHERE x.case_id=sc.id AND x.status='completed') AS completed_sessions,
  (SELECT COUNT(*) FROM service_case_sessions x WHERE x.case_id=sc.id) AS total_sessions,
  (SELECT MIN(v.created_at) FROM service_case_sessions x JOIN visits v ON v.id=x.visit_id WHERE x.case_id=sc.id) AS first_session_at,
  (SELECT MAX(v.created_at) FROM service_case_sessions x JOIN visits v ON v.id=x.visit_id WHERE x.case_id=sc.id) AS last_session_at,
  (SELECT MAX(pay.collected_at) FROM payments pay WHERE pay.invoice_id=i.id) AS last_payment_at
  FROM service_cases sc JOIN patients p ON p.id=sc.patient_id JOIN clinics c ON c.id=sc.clinic_id
  JOIN providers pr ON pr.id=sc.provider_id JOIN service_catalog s ON s.id=sc.service_id JOIN invoices i ON i.service_case_id=sc.id`;

function caseSummary(row: Record<string, unknown>) {
  const total = Number(row.total_minor);
  const paid = Number(row.paid_minor);
  const planned = row.planned_sessions === null ? null : Number(row.planned_sessions);
  const completed = Number(row.completed_sessions);
  return {
    caseId: row.case_id, caseNumber: Number(row.case_number), invoiceId: row.invoice_id,
    patient: { name: row.patient_name, mrn: row.mrn, phone: row.phone },
    clinic: row.clinic_name, provider: row.provider_name, service: row.service_name, currencyCode: row.currency_code,
    totalMinor: total, paidMinor: paid, remainingMinor: remainingMinor(total, paid), financialState: financialState(total, paid),
    plannedSessions: planned, completedSessions: completed, totalSessions: Number(row.total_sessions),
    remainingSessions: planned === null ? null : Math.max(0, planned - completed),
    firstSessionAt: row.first_session_at, lastSessionAt: row.last_session_at, lastPaymentAt: row.last_payment_at, createdAt: row.created_at,
  };
}

export async function registerServiceCaseRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: CreateCaseBody }>("/api/service-cases", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !frontDeskRoles.includes(actor.role)) return reply.code(403).send({ error: "forbidden" });
    const { patientId, clinicId, providerId, serviceId, plannedSessions } = request.body ?? {};
    const planned = plannedSessions ?? null;
    if (!patientId || !clinicId || !providerId || !serviceId || (planned !== null && (!Number.isSafeInteger(planned) || planned < 1 || planned > 60))) {
      return reply.code(400).send({ error: "invalid_service_case_data" });
    }
    const [patient, clinic, provider, service] = await Promise.all([
      database.execute({ sql: "SELECT id FROM patients WHERE id=? AND status='active'", args: [patientId] }),
      database.execute({ sql: "SELECT id FROM clinics WHERE id=? AND is_active=1", args: [clinicId] }),
      database.execute({ sql: "SELECT id FROM providers WHERE id=? AND specialty_clinic_id=? AND is_active=1", args: [providerId, clinicId] }),
      database.execute({ sql: "SELECT price_minor,currency_code FROM service_catalog WHERE id=? AND is_active=1", args: [serviceId] }),
    ]);
    if (!patient.rows.length || !clinic.rows.length || !provider.rows.length || !service.rows.length) {
      return reply.code(404).send({ error: "patient_clinic_provider_or_service_not_found" });
    }
    const total = Number(service.rows[0].price_minor);
    if (total <= 0) return reply.code(400).send({ error: "service_has_no_price" });
    const currency = String(service.rows[0].currency_code);
    const caseId = randomUUID(), visitId = randomUUID(), invoiceId = randomUUID(), sessionId = randomUUID();
    const visitNumber = `V-${Date.now()}-${randomInt(1000, 9999)}`;
    const invoiceNumber = `INV-${Date.now()}-${randomInt(100, 999)}`;
    const queueDate = hospitalDate(env.hospitalTimezone);
    const tx = await database.transaction("write");
    try {
      const counter = await tx.execute("UPDATE service_case_counter SET last_number=last_number+1 WHERE id=1 RETURNING last_number");
      const caseNumber = Number(counter.rows[0]?.last_number);
      if (!Number.isSafeInteger(caseNumber)) throw new Error("service_case_number_allocation_failed");
      const queueNumber = await allocateQueueNumber(tx, clinicId, queueDate);
      await tx.execute({ sql: "INSERT INTO service_cases(id,case_number,patient_id,clinic_id,provider_id,service_id,total_amount_minor,currency_code,planned_sessions,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)", args: [caseId, caseNumber, patientId, clinicId, providerId, serviceId, total, currency, planned, actor.sub] });
      await tx.execute({ sql: "INSERT INTO visits(id,visit_number,patient_id,clinic_id,provider_id,service_id,queue_number,queue_date,status,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)", args: [visitId, visitNumber, patientId, clinicId, providerId, serviceId, queueNumber, queueDate, "awaiting_payment", actor.sub] });
      await tx.execute({ sql: "INSERT INTO invoices(id,invoice_number,visit_id,original_amount_minor,discount_amount_minor,final_amount_minor,currency_code,status,created_by,service_case_id) VALUES(?,?,?,?,?,?,?,?,?,?)", args: [invoiceId, invoiceNumber, visitId, total, 0, total, currency, "pending", actor.sub, caseId] });
      const shares = await snapshotInvoiceCommission(tx, { invoiceId, providerId, serviceId, clinicId, basisMinor: total, onDate: queueDate });
      await postInvoiceCommissionAccrual(tx, { invoiceId, doctorShareMinor: shares.doctorShareMinor, currencyCode: currency, entryDate: queueDate, createdBy: actor.sub });
      await tx.execute({ sql: "INSERT INTO service_case_sessions(id,case_id,session_number,visit_id,status,created_by) VALUES(?,?,?,?,?,?)", args: [sessionId, caseId, 1, visitId, "attended", actor.sub] });
      await tx.execute({ sql: auditSql(), args: [randomUUID(), actor.sub, "service_case.created", "service_case", caseId, JSON.stringify({ caseNumber, invoiceId, totalMinor: total, plannedSessions: planned })] });
      await tx.commit();
      return reply.code(201).send({ caseId, caseNumber, sessionNumber: 1, visitId, queueNumber, invoice: { id: invoiceId, invoiceNumber, totalMinor: total, paidMinor: 0, remainingMinor: total, currencyCode: currency, status: "pending" } });
    } catch (error) {
      await tx.rollback();
      app.log.error({ err: error }, "Service case creation failed");
      return reply.code(500).send({ error: "service_case_creation_failed" });
    }
  });

  app.post<{ Params: { id: string } }>("/api/service-cases/:id/sessions", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !frontDeskRoles.includes(actor.role)) return reply.code(403).send({ error: "forbidden" });
    const queueDate = hospitalDate(env.hospitalTimezone);
    const tx = await database.transaction("write");
    try {
      const found = await tx.execute({ sql: `SELECT sc.id,sc.patient_id,sc.clinic_id,sc.provider_id,sc.service_id,sc.planned_sessions,i.final_amount_minor,i.paid_amount_minor
        FROM service_cases sc JOIN invoices i ON i.service_case_id=sc.id WHERE sc.id=?`, args: [request.params.id] });
      if (!found.rows.length) { await tx.rollback(); return reply.code(404).send({ error: "service_case_not_found" }); }
      const row = found.rows[0];
      const open = await tx.execute({ sql: `SELECT COUNT(*) AS total FROM service_case_sessions WHERE case_id=? AND status IN (${openSessionStatuses.map(() => "?").join(",")})`, args: [request.params.id, ...openSessionStatuses] });
      if (Number(open.rows[0]?.total) > 0) { await tx.rollback(); return reply.code(409).send({ error: "open_session_exists" }); }
      if (row.planned_sessions !== null) {
        const used = await tx.execute({ sql: `SELECT COUNT(*) AS total FROM service_case_sessions WHERE case_id=? AND status IN (${plannedSessionStatuses.map(() => "?").join(",")})`, args: [request.params.id, ...plannedSessionStatuses] });
        if (Number(used.rows[0]?.total) >= Number(row.planned_sessions)) { await tx.rollback(); return reply.code(409).send({ error: "all_planned_sessions_used" }); }
      }
      const sequence = await tx.execute({ sql: "SELECT COALESCE(MAX(session_number),0)+1 AS next FROM service_case_sessions WHERE case_id=?", args: [request.params.id] });
      const sessionNumber = Number(sequence.rows[0]?.next);
      const outstanding = remainingMinor(Number(row.final_amount_minor), Number(row.paid_amount_minor));
      const visitStatus = outstanding === 0 ? "paid_waiting" : "awaiting_payment";
      const queueNumber = await allocateQueueNumber(tx, String(row.clinic_id), queueDate);
      const visitId = randomUUID(), sessionId = randomUUID();
      const visitNumber = `V-${Date.now()}-${randomInt(1000, 9999)}`;
      await tx.execute({ sql: "INSERT INTO visits(id,visit_number,patient_id,clinic_id,provider_id,service_id,queue_number,queue_date,status,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)", args: [visitId, visitNumber, row.patient_id, row.clinic_id, row.provider_id, row.service_id, queueNumber, queueDate, visitStatus, actor.sub] });
      await tx.execute({ sql: "INSERT INTO service_case_sessions(id,case_id,session_number,visit_id,status,created_by) VALUES(?,?,?,?,?,?)", args: [sessionId, request.params.id, sessionNumber, visitId, "attended", actor.sub] });
      await tx.execute({ sql: auditSql(), args: [randomUUID(), actor.sub, "service_case.session_created", "service_case_session", sessionId, JSON.stringify({ caseId: request.params.id, sessionNumber, visitId })] });
      await tx.commit();
      return reply.code(201).send({ sessionId, sessionNumber, visitId, queueNumber, visitStatus, remainingMinor: outstanding });
    } catch (error) {
      await tx.rollback();
      app.log.error({ err: error }, "Service case session creation failed");
      return reply.code(500).send({ error: "service_case_session_failed" });
    }
  });

  app.patch<{ Params: { sessionId: string }; Body: { status?: string } }>("/api/service-case-sessions/:sessionId/status", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !sessionStatusRoles.includes(actor.role)) return reply.code(403).send({ error: "forbidden" });
    const target = request.body?.status;
    if (!isSessionStatus(target)) return reply.code(400).send({ error: "invalid_session_status" });
    const tx = await database.transaction("write");
    try {
      const found = await tx.execute({ sql: "SELECT s.id,s.status,s.visit_id,v.status AS visit_status FROM service_case_sessions s JOIN visits v ON v.id=s.visit_id WHERE s.id=?", args: [request.params.sessionId] });
      if (!found.rows.length) { await tx.rollback(); return reply.code(404).send({ error: "session_not_found" }); }
      const current = String(found.rows[0].status);
      if (!isSessionStatus(current) || !canTransitionSession(current, target)) { await tx.rollback(); return reply.code(409).send({ error: "session_transition_not_allowed", from: current, to: target }); }
      const visitStatus = String(found.rows[0].visit_status);
      if (target === "in_progress" && visitStatus !== "paid_waiting") throw new ConflictError("session_visit_not_paid");
      const visitTarget: Record<string, string | undefined> = { in_progress: "in_consultation", completed: "completed", postponed: "cancelled", cancelled: "cancelled" };
      const nextVisit = visitTarget[target];
      await tx.execute({ sql: "UPDATE service_case_sessions SET status=? WHERE id=? AND status=?", args: [target, request.params.sessionId, current] });
      if (nextVisit) await tx.execute({ sql: "UPDATE visits SET status=? WHERE id=? AND status IN ('awaiting_payment','paid_waiting','in_consultation')", args: [nextVisit, found.rows[0].visit_id] });
      await tx.execute({ sql: auditSql(), args: [randomUUID(), actor.sub, "service_case.session_status_changed", "service_case_session", request.params.sessionId, JSON.stringify({ from: current, to: target })] });
      await tx.commit();
      return { status: target };
    } catch (error) {
      await tx.rollback();
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      app.log.error({ err: error }, "Session status update failed");
      return reply.code(500).send({ error: "session_status_update_failed" });
    }
  });

  app.get<{ Querystring: { q?: string; outstandingOnly?: string } }>("/api/service-cases", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !lookupRoles.includes(actor.role)) return reply.code(403).send({ error: "forbidden" });
    const q = request.query.q?.trim() ?? "";
    if (q.length > 100) return reply.code(400).send({ error: "query_too_long" });
    const caseNumber = /^\d{1,9}$/.test(q) ? Number(q) : -1;
    const result = await database.execute({
      sql: `${caseSummarySelect}
        WHERE (?='' OR p.mrn ILIKE ? OR p.full_name ILIKE ? OR p.phone ILIKE ? OR sc.case_number=?)
        AND (?=0 OR i.paid_amount_minor<i.final_amount_minor)
        ORDER BY sc.created_at DESC LIMIT 50`,
      args: [q, `%${q}%`, `%${q}%`, `%${q}%`, caseNumber, request.query.outstandingOnly === "1" ? 1 : 0],
    });
    await database.execute({ sql: auditSql(), args: [randomUUID(), actor.sub, "service_case.search", "service_case_search", actor.sub, JSON.stringify({ queryLength: q.length, resultCount: result.rows.length })] });
    return { items: result.rows.map(caseSummary) };
  });

  app.get<{ Params: { id: string } }>("/api/service-cases/:id", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !lookupRoles.includes(actor.role)) return reply.code(403).send({ error: "forbidden" });
    const summary = await database.execute({ sql: `${caseSummarySelect} WHERE sc.id=?`, args: [request.params.id] });
    if (!summary.rows.length) return reply.code(404).send({ error: "service_case_not_found" });
    const [sessions, payments] = await Promise.all([
      database.execute({ sql: "SELECT s.id,s.session_number,s.status,v.visit_number,v.queue_number,v.status AS visit_status,v.created_at FROM service_case_sessions s JOIN visits v ON v.id=s.visit_id WHERE s.case_id=? ORDER BY s.session_number", args: [request.params.id] }),
      database.execute({ sql: "SELECT pay.payment_number,pay.amount_minor,pay.method,pay.collected_at,pay.physical_receipt_sequence FROM payments pay JOIN invoices i ON i.id=pay.invoice_id WHERE i.service_case_id=? ORDER BY pay.seq", args: [request.params.id] }),
    ]);
    await database.execute({ sql: auditSql(), args: [randomUUID(), actor.sub, "service_case.viewed", "service_case", request.params.id, JSON.stringify({})] });
    return { ...caseSummary(summary.rows[0]), sessions: sessions.rows, payments: payments.rows };
  });

  app.get<{ Querystring: ReportQuery }>("/api/reports/dental-outstanding-balances", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !reportRoles.includes(actor.role)) return reply.code(403).send({ error: "forbidden" });
    const { from = "", to = "", providerId = "", outstandingOnly } = request.query;
    const q = request.query.q?.trim() ?? "";
    const clinicCode = (request.query.clinicCode?.trim() || "DENTAL").toUpperCase();
    if ((from && !dateFormat.test(from)) || (to && !dateFormat.test(to)) || q.length > 100) return reply.code(400).send({ error: "invalid_report_filters" });
    const outstandingFlag = outstandingOnly === "0" ? 0 : 1;
    const where = `WHERE c.code=? AND (?='' OR substr(sc.created_at,1,10)>=?) AND (?='' OR substr(sc.created_at,1,10)<=?) AND (?='' OR sc.provider_id=?)
      AND (?='' OR p.mrn ILIKE ? OR p.full_name ILIKE ? OR p.phone ILIKE ? OR sc.case_number=?)
      AND (?=0 OR i.paid_amount_minor<i.final_amount_minor)`;
    const args = [clinicCode, from, from, to, to, providerId, providerId, q, `%${q}%`, `%${q}%`, `%${q}%`, /^\d{1,9}$/.test(q) ? Number(q) : -1, outstandingFlag];
    const [rows, totals] = await Promise.all([
      database.execute({ sql: `${caseSummarySelect} ${where} ORDER BY sc.case_number LIMIT 1000`, args }),
      database.execute({ sql: `SELECT COUNT(*) AS cases,COALESCE(SUM(i.final_amount_minor),0) AS total_minor,COALESCE(SUM(i.paid_amount_minor),0) AS paid_minor
        FROM service_cases sc JOIN patients p ON p.id=sc.patient_id JOIN clinics c ON c.id=sc.clinic_id JOIN invoices i ON i.service_case_id=sc.id ${where}`, args }),
    ]);
    await database.execute({ sql: auditSql(), args: [randomUUID(), actor.sub, "report.dental_outstanding_viewed", "report", actor.sub, JSON.stringify({ clinicCode, from, to, providerId, outstandingOnly: outstandingFlag === 1, resultCount: rows.rows.length })] });
    const totalMinor = Number(totals.rows[0].total_minor), paidMinor = Number(totals.rows[0].paid_minor);
    return { clinicCode, items: rows.rows.map(caseSummary), totals: { cases: Number(totals.rows[0].cases), totalMinor, paidMinor, remainingMinor: remainingMinor(totalMinor, paidMinor) } };
  });
}
