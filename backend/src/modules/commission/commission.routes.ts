import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { newReceiptNumber } from "../../shared/receipt-number.js";
import { database } from "../../infrastructure/database/client.js";
import { requireAuth } from "../auth/auth.routes.js";
import { datesOverlap, isRuleShapeValid } from "../../shared/commission-policy.js";
import { ConflictError } from "../../shared/errors.js";
import { postDoctorWaiverExecution } from "../accounting/accounting.service.js";
import { env } from "../../config/env.js";
import { hospitalDate } from "../../shared/hospital-time.js";

type RuleBody = { providerId?: string | null; serviceId?: string | null; clinicId?: string | null; kind?: string; percentBps?: number; fixedMinor?: number; effectiveFrom?: string; effectiveTo?: string | null };

const manageRoles = ["system_admin", "finance"];
const viewRoles = ["system_admin", "finance", "auditor", "medical_director"];
const dateFormat = /^\d{4}-\d{2}-\d{2}$/;

function actorOf(request: FastifyRequest): { sub: string; role: string } {
  const user = request.user as { sub?: string; role?: string };
  return { sub: user.sub ?? "", role: user.role ?? "" };
}

const auditSql = "INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)";

export async function registerCommissionRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/commission/rules", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !viewRoles.includes(actor.role)) return reply.code(403).send({ error: "forbidden" });
    const result = await database.execute(`SELECT r.id,r.kind,r.percent_bps,r.fixed_minor,r.effective_from,r.effective_to,r.created_at,
      r.provider_id,pr.display_name AS provider_name,r.service_id,s.name_ar AS service_name,r.clinic_id,c.name_ar AS clinic_name
      FROM doctor_commission_rules r LEFT JOIN providers pr ON pr.id=r.provider_id LEFT JOIN service_catalog s ON s.id=r.service_id LEFT JOIN clinics c ON c.id=r.clinic_id
      ORDER BY r.effective_from DESC,r.created_at DESC LIMIT 500`);
    return { items: result.rows };
  });

  app.post<{ Body: RuleBody }>("/api/commission/rules", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !manageRoles.includes(actor.role)) return reply.code(403).send({ error: "forbidden" });
    const body = request.body ?? {};
    const providerId = body.providerId || null, serviceId = body.serviceId || null, clinicId = body.clinicId || null;
    const effectiveTo = body.effectiveTo || null;
    const valid = (body.kind === "percent" && Number.isSafeInteger(body.percentBps) && body.percentBps! >= 0 && body.percentBps! <= 10000 && body.fixedMinor === undefined)
      || (body.kind === "fixed" && Number.isSafeInteger(body.fixedMinor) && body.fixedMinor! >= 0 && body.percentBps === undefined);
    if (!valid || !body.effectiveFrom || !dateFormat.test(body.effectiveFrom) || (effectiveTo && (!dateFormat.test(effectiveTo) || effectiveTo < body.effectiveFrom)) || !isRuleShapeValid({ providerId, serviceId, clinicId })) {
      return reply.code(400).send({ error: "invalid_commission_rule" });
    }
    const ruleId = randomUUID();
    const tx = await database.transaction("write");
    try {
      const same = await tx.execute({
        sql: `SELECT effective_from,effective_to FROM doctor_commission_rules
          WHERE provider_id IS ? AND service_id IS ? AND clinic_id IS ?`,
        args: [providerId, serviceId, clinicId],
      });
      if (same.rows.some(row => datesOverlap(body.effectiveFrom!, effectiveTo, String(row.effective_from), row.effective_to === null ? null : String(row.effective_to)))) {
        throw new ConflictError("commission_rule_overlaps_existing");
      }
      await tx.execute({
        sql: "INSERT INTO doctor_commission_rules(id,provider_id,service_id,clinic_id,kind,percent_bps,fixed_minor,effective_from,effective_to,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)",
        args: [ruleId, providerId, serviceId, clinicId, body.kind!, body.kind === "percent" ? body.percentBps! : null, body.kind === "fixed" ? body.fixedMinor! : null, body.effectiveFrom, effectiveTo, actor.sub],
      });
      await tx.execute({ sql: auditSql, args: [randomUUID(), actor.sub, "commission_rule.created", "commission_rule", ruleId, JSON.stringify({ providerId, serviceId, clinicId, kind: body.kind, percentBps: body.percentBps ?? null, fixedMinor: body.fixedMinor ?? null, effectiveFrom: body.effectiveFrom, effectiveTo })] });
      await tx.commit();
      return reply.code(201).send({ id: ruleId });
    } catch (error) {
      await tx.rollback();
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      app.log.error({ err: error }, "Commission rule creation failed");
      return reply.code(500).send({ error: "commission_rule_creation_failed" });
    }
  });

  app.post<{ Params: { id: string }; Body: { effectiveTo?: string } }>("/api/commission/rules/:id/end", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !manageRoles.includes(actor.role)) return reply.code(403).send({ error: "forbidden" });
    const effectiveTo = request.body?.effectiveTo;
    if (!effectiveTo || !dateFormat.test(effectiveTo)) return reply.code(400).send({ error: "invalid_end_date" });
    const found = await database.execute({ sql: "SELECT effective_from,effective_to FROM doctor_commission_rules WHERE id=?", args: [request.params.id] });
    if (!found.rows.length) return reply.code(404).send({ error: "commission_rule_not_found" });
    if (found.rows[0].effective_to !== null) return reply.code(409).send({ error: "commission_rule_already_ended" });
    if (effectiveTo < String(found.rows[0].effective_from)) return reply.code(400).send({ error: "invalid_end_date" });
    const updated = await database.execute({ sql: "UPDATE doctor_commission_rules SET effective_to=? WHERE id=? AND effective_to IS NULL", args: [effectiveTo, request.params.id] });
    if (updated.rowsAffected !== 1) return reply.code(409).send({ error: "commission_rule_already_ended" });
    await database.execute({ sql: auditSql, args: [randomUUID(), actor.sub, "commission_rule.ended", "commission_rule", request.params.id, JSON.stringify({ effectiveTo })] });
    return { id: request.params.id, effectiveTo };
  });

  app.post<{ Body: { invoiceId?: string; reason?: string } }>("/api/commission/waivers", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !manageRoles.includes(actor.role)) return reply.code(403).send({ error: "forbidden" });
    const invoiceId = request.body?.invoiceId, reason = request.body?.reason?.trim();
    if (!invoiceId || !reason || reason.length < 3) return reply.code(400).send({ error: "invalid_waiver_request" });
    const tx = await database.transaction("write");
    try {
      const found = await tx.execute({
        sql: `SELECT i.status,i.service_case_id,i.currency_code,i.paid_amount_minor,i.final_amount_minor,ic.provider_id,ic.doctor_share_minor,ic.hospital_share_minor,
          (SELECT p.id FROM payments p WHERE p.invoice_id=i.id AND p.reversal_waiver_id IS NULL ORDER BY p.collected_at LIMIT 1) AS payment_id,
          (SELECT COUNT(*) FROM payments p WHERE p.invoice_id=i.id) AS payment_count,
          (SELECT COUNT(*) FROM doctor_waivers dw WHERE dw.invoice_id=i.id) AS existing_waivers,
          (SELECT COUNT(*) FROM refund_requests rr WHERE rr.invoice_id=i.id AND rr.status IN ('requested','pending_review','approved','paid')) AS refund_count
          FROM invoices i JOIN invoice_commissions ic ON ic.invoice_id=i.id WHERE i.id=?`,
        args: [invoiceId],
      });
      if (!found.rows.length) { await tx.rollback(); return reply.code(404).send({ error: "invoice_with_commission_not_found" }); }
      const row = found.rows[0];
      if (row.service_case_id) throw new ConflictError("waiver_not_supported_for_service_case");
      if (row.status !== "paid" || Number(row.payment_count) !== 1 || Number(row.paid_amount_minor) !== Number(row.final_amount_minor)) throw new ConflictError("waiver_requires_fully_paid_single_payment_invoice");
      if (Number(row.existing_waivers) > 0) throw new ConflictError("waiver_already_exists");
      if (Number(row.refund_count) > 0) throw new ConflictError("waiver_blocked_by_refund");
      if (Number(row.doctor_share_minor) <= 0) throw new ConflictError("no_doctor_share_to_waive");
      const id = randomUUID();
      await tx.execute({
        sql: `INSERT INTO doctor_waivers(id,invoice_id,provider_id,original_payment_id,original_amount_minor,waived_minor,hospital_share_minor,currency_code,reason,status,approved_by)
          VALUES(?,?,?,?,?,?,?,?,?,'approved',?)`,
        args: [id, invoiceId, row.provider_id, row.payment_id, Number(row.doctor_share_minor) + Number(row.hospital_share_minor), row.doctor_share_minor, row.hospital_share_minor, row.currency_code, reason, actor.sub],
      });
      await tx.execute({ sql: auditSql, args: [randomUUID(), actor.sub, "doctor_waiver.approved", "doctor_waiver", id, JSON.stringify({ invoiceId, waivedMinor: Number(row.doctor_share_minor), hospitalShareMinor: Number(row.hospital_share_minor) })] });
      await tx.commit();
      return reply.code(201).send({ id, waivedMinor: Number(row.doctor_share_minor), hospitalShareMinor: Number(row.hospital_share_minor), currencyCode: row.currency_code });
    } catch (error) {
      await tx.rollback();
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      app.log.error({ err: error }, "Doctor waiver approval failed");
      return reply.code(500).send({ error: "doctor_waiver_failed" });
    }
  });

  app.post<{ Params: { id: string }; Body: { method?: string; receiptBookId?: string; idempotencyKey?: string } }>("/api/commission/waivers/:id/execute", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !["system_admin", "cashier"].includes(actor.role)) return reply.code(403).send({ error: "forbidden" });
    const { method, receiptBookId, idempotencyKey } = request.body ?? {};
    if (!receiptBookId || !["cash", "card", "bank_transfer", "other"].includes(method ?? "") || !idempotencyKey || idempotencyKey.length < 12 || idempotencyKey.length > 128) return reply.code(400).send({ error: "invalid_waiver_execution" });
    const tx = await database.transaction("write");
    try {
      const waiver = await tx.execute({ sql: "SELECT * FROM doctor_waivers WHERE id=?", args: [request.params.id] });
      if (!waiver.rows.length) { await tx.rollback(); return reply.code(404).send({ error: "waiver_not_found" }); }
      const w = waiver.rows[0];
      if (w.status === "executed") {
        const done = await tx.execute({ sql: "SELECT payment_number FROM payments WHERE id=?", args: [w.replacement_payment_id] });
        await tx.rollback();
        return { status: "already_executed", receiptNumber: done.rows[0]?.payment_number ?? null };
      }
      const book = await tx.execute({ sql: "SELECT sequence_from,sequence_to,last_used_sequence,assigned_to,status FROM receipt_books WHERE id=?", args: [receiptBookId] });
      if (!book.rows.length || book.rows[0].status !== "active" || (book.rows[0].assigned_to !== actor.sub && actor.role !== "system_admin")) { await tx.rollback(); return reply.code(403).send({ error: "receipt_book_not_assigned_or_inactive" }); }
      const shift = await tx.execute({ sql: "SELECT id,currency_code FROM cashier_shifts WHERE cashier_user_id=? AND status='open' LIMIT 1", args: [actor.sub] });
      if (!shift.rows.length) { await tx.rollback(); return reply.code(409).send({ error: "open_cashier_shift_required" }); }
      const shiftId = String(shift.rows[0].id);
      if (String(shift.rows[0].currency_code) !== String(w.currency_code)) { await tx.rollback(); return reply.code(409).send({ error: "shift_currency_mismatch" }); }
      const service = await tx.execute({
        sql: "SELECT s.code FROM invoices i JOIN visits v ON v.id=i.visit_id JOIN service_catalog s ON s.id=v.service_id WHERE i.id=?",
        args: [w.invoice_id],
      });
      const last = book.rows[0].last_used_sequence === null ? Number(book.rows[0].sequence_from) - 1 : Number(book.rows[0].last_used_sequence);
      const receiptSequence = last + 1, payoutSequence = last + 2;
      if (payoutSequence > Number(book.rows[0].sequence_to)) throw new ConflictError("receipt_book_exhausted");
      const bookUpdate = await tx.execute({ sql: "UPDATE receipt_books SET last_used_sequence=? WHERE id=? AND status='active' AND COALESCE(last_used_sequence,sequence_from-1)=?", args: [payoutSequence, receiptBookId, last] });
      if (bookUpdate.rowsAffected !== 1) throw new ConflictError("receipt_book_sequence_conflict");

      const reversed = await tx.execute({ sql: "UPDATE payments SET reversal_waiver_id=? WHERE id=? AND reversal_waiver_id IS NULL", args: [request.params.id, w.original_payment_id] });
      if (reversed.rowsAffected !== 1) throw new ConflictError("original_receipt_already_reversed");
      const paymentId = randomUUID(), receiptNumber = newReceiptNumber();
      const hospitalShare = Number(w.hospital_share_minor);
      if (hospitalShare > 0) {
        await tx.execute({
          sql: "INSERT INTO payments(id,payment_number,invoice_id,amount_minor,currency_code,method,cashier_user_id,receipt_book_id,physical_receipt_sequence,idempotency_key,cashier_shift_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
          args: [paymentId, receiptNumber, w.invoice_id, hospitalShare, w.currency_code, method!, actor.sub, receiptBookId, receiptSequence, idempotencyKey, shiftId],
        });
      }
      await tx.execute({
        sql: `UPDATE doctor_waivers SET status='executed',replacement_payment_id=?,payout_method=?,payout_receipt_book_id=?,payout_receipt_sequence=?,executed_by=?,cashier_shift_id=?,executed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status='approved'`,
        args: [hospitalShare > 0 ? paymentId : String(w.original_payment_id), method!, receiptBookId, payoutSequence, actor.sub, shiftId, request.params.id],
      });
      await tx.execute({ sql: "UPDATE invoices SET paid_amount_minor=? WHERE id=?", args: [hospitalShare, w.invoice_id] });
      await postDoctorWaiverExecution(tx, {
        waiverId: request.params.id,
        originalAmountMinor: Number(w.original_amount_minor),
        hospitalShareMinor: hospitalShare,
        waivedMinor: Number(w.waived_minor),
        method: method!,
        currencyCode: String(w.currency_code),
        entryDate: hospitalDate(env.hospitalTimezone),
        createdBy: actor.sub,
        serviceCode: service.rows[0]?.code === undefined ? null : String(service.rows[0].code),
      });
      await tx.execute({ sql: auditSql, args: [randomUUID(), actor.sub, "doctor_waiver.executed", "doctor_waiver", request.params.id, JSON.stringify({ invoiceId: w.invoice_id, reversedPaymentId: w.original_payment_id, replacementPaymentId: hospitalShare > 0 ? paymentId : null, returnedToPatientMinor: Number(w.waived_minor), receiptBookId, receiptSequence, payoutSequence })] });
      await tx.commit();
      return reply.code(201).send({ status: "executed", receiptNumber: hospitalShare > 0 ? receiptNumber : null, replacementAmountMinor: hospitalShare, returnedToPatientMinor: Number(w.waived_minor), currencyCode: w.currency_code });
    } catch (error) {
      await tx.rollback();
      if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
      app.log.error({ err: error }, "Doctor waiver execution failed");
      return reply.code(500).send({ error: "doctor_waiver_execution_failed" });
    }
  });

  app.get("/api/commission/waivers", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || ![...viewRoles, "cashier"].includes(actor.role)) return reply.code(403).send({ error: "forbidden" });
    const result = await database.execute(`SELECT w.id,w.status,w.waived_minor,w.hospital_share_minor,w.original_amount_minor,w.currency_code,w.reason,w.created_at,w.executed_at,
      i.invoice_number,pr.display_name AS provider_name,op.payment_number AS reversed_receipt,np.payment_number AS replacement_receipt
      FROM doctor_waivers w JOIN invoices i ON i.id=w.invoice_id JOIN providers pr ON pr.id=w.provider_id JOIN payments op ON op.id=w.original_payment_id LEFT JOIN payments np ON np.id=w.replacement_payment_id AND np.id<>w.original_payment_id
      ORDER BY w.created_at DESC LIMIT 200`);
    return { items: result.rows };
  });

  app.get<{ Querystring: { from?: string; to?: string; providerId?: string } }>("/api/reports/doctor-entitlements", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !viewRoles.includes(actor.role)) return reply.code(403).send({ error: "forbidden" });
    const { from = "", to = "", providerId = "" } = request.query;
    if ((from && !dateFormat.test(from)) || (to && !dateFormat.test(to))) return reply.code(400).send({ error: "invalid_report_filters" });
    const result = await database.execute({
      sql: `SELECT pr.id AS provider_id,pr.display_name AS provider_name,COUNT(*) AS invoices,
        SUM(ic.basis_amount_minor-COALESCE(w.waived_minor,0)) AS basis_minor,SUM(ic.doctor_share_minor-COALESCE(w.waived_minor,0)) AS doctor_minor,SUM(ic.hospital_share_minor) AS hospital_minor,
        COALESCE(SUM(w.waived_minor),0) AS waived_minor
        FROM invoice_commissions ic JOIN providers pr ON pr.id=ic.provider_id JOIN invoices i ON i.id=ic.invoice_id
        LEFT JOIN doctor_waivers w ON w.invoice_id=ic.invoice_id AND w.status='executed'
        WHERE i.status IN ('paid','partially_refunded') AND (?='' OR date(i.created_at)>=?) AND (?='' OR date(i.created_at)<=?) AND (?='' OR ic.provider_id=?)
        GROUP BY pr.id,pr.display_name ORDER BY pr.display_name`,
      args: [from, from, to, to, providerId, providerId],
    });
    await database.execute({ sql: auditSql, args: [randomUUID(), actor.sub, "report.doctor_entitlements_viewed", "report", actor.sub, JSON.stringify({ from, to, providerId })] });
    return { items: result.rows.map(row => ({ providerId: row.provider_id, providerName: row.provider_name, invoices: Number(row.invoices), basisMinor: Number(row.basis_minor), doctorMinor: Number(row.doctor_minor), hospitalMinor: Number(row.hospital_minor), waivedMinor: Number(row.waived_minor) })) };
  });
}
