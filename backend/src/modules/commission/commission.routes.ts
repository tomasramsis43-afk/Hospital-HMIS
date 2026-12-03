import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { database } from "../../infrastructure/database/client.js";
import { requireAuth } from "../auth/auth.routes.js";
import { datesOverlap, isRuleShapeValid } from "../../shared/commission-policy.js";
import { ConflictError } from "../../shared/errors.js";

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

  app.get<{ Querystring: { from?: string; to?: string; providerId?: string } }>("/api/reports/doctor-entitlements", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !viewRoles.includes(actor.role)) return reply.code(403).send({ error: "forbidden" });
    const { from = "", to = "", providerId = "" } = request.query;
    if ((from && !dateFormat.test(from)) || (to && !dateFormat.test(to))) return reply.code(400).send({ error: "invalid_report_filters" });
    const result = await database.execute({
      sql: `SELECT pr.id AS provider_id,pr.display_name AS provider_name,COUNT(*) AS invoices,
        SUM(ic.basis_amount_minor) AS basis_minor,SUM(ic.doctor_share_minor) AS doctor_minor,SUM(ic.hospital_share_minor) AS hospital_minor
        FROM invoice_commissions ic JOIN providers pr ON pr.id=ic.provider_id JOIN invoices i ON i.id=ic.invoice_id
        WHERE i.status IN ('paid','partially_refunded') AND (?='' OR date(i.created_at)>=?) AND (?='' OR date(i.created_at)<=?) AND (?='' OR ic.provider_id=?)
        GROUP BY pr.id,pr.display_name ORDER BY pr.display_name`,
      args: [from, from, to, to, providerId, providerId],
    });
    await database.execute({ sql: auditSql, args: [randomUUID(), actor.sub, "report.doctor_entitlements_viewed", "report", actor.sub, JSON.stringify({ from, to, providerId })] });
    return { items: result.rows.map(row => ({ providerId: row.provider_id, providerName: row.provider_name, invoices: Number(row.invoices), basisMinor: Number(row.basis_minor), doctorMinor: Number(row.doctor_minor), hospitalMinor: Number(row.hospital_minor) })) };
  });
}
