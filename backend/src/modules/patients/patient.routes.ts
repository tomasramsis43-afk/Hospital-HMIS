import type { FastifyInstance } from "fastify";
import { createHmac, randomInt, randomUUID } from "node:crypto";
import { database } from "../../infrastructure/database/client.js";
import { requireAuth } from "../auth/auth.routes.js";
import { env } from "../../config/env.js";

type PatientBody = {
  fullName?: string;
  dateOfBirth?: string;
  sex?: "female" | "male" | "unknown";
  phone?: string;
  nationalId?: string;
  address?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  confirmDuplicate?: boolean;
};
type PatientUpdateBody = Omit<PatientBody, "confirmDuplicate">;

const createRoles = ["system_admin", "reception"];
const readRoles = ["system_admin", "reception", "medical_records", "auditor", "medical_director", "cashier", "finance", "emergency"];
const updateRoles = ["system_admin", "reception", "medical_records"];
const mergeRoles = ["system_admin", "medical_records"];
const auditSql = "INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)";

function validDate(value?: string): boolean { return !value || /^\d{4}-\d{2}-\d{2}$/.test(value); }

/**
 * National identifiers are never stored in plain text. HMAC keeps lookups
 * deterministic for duplicate detection while removing the raw value from the
 * database. The JWT secret is already a required deployment secret, so reuse it
 * rather than introducing another mandatory environment variable.
 */
function hashNationalId(value: string): string {
  return createHmac("sha256", env.jwtSecret).update(`national-id:${value}`).digest("hex");
}

function normalizeNationalId(value: string | undefined): string | null {
  if (!value) return null;
  const normalized = value.replace(/[\s-]/g, "").toUpperCase();
  return normalized.length >= 6 && normalized.length <= 30 ? normalized : null;
}

function normalizePhone(value: string | undefined): string | null {
  if (!value) return null;
  const normalized = value.replace(/[^\d+]/g, "");
  return normalized.length >= 5 && normalized.length <= 30 ? normalized : null;
}

const patientSelect = `SELECT p.id,p.mrn,p.full_name,p.date_of_birth,p.sex,p.phone,p.address,
  p.emergency_contact_name,p.emergency_contact_phone,p.national_id_hash IS NOT NULL AS national_id_present,
  p.status,p.merged_into_patient_id,p.created_at,
  (SELECT m.full_name FROM patients m WHERE m.id=p.merged_into_patient_id) AS merged_into_name
  FROM patients p`;

function patientDto(row: Record<string, unknown>) {
  return {
    id: row.id, mrn: row.mrn, fullName: row.full_name, dateOfBirth: row.date_of_birth, sex: row.sex,
    phone: row.phone, address: row.address,
    emergencyContactName: row.emergency_contact_name, emergencyContactPhone: row.emergency_contact_phone,
    nationalIdPresent: Number(row.national_id_present) === 1,
    status: row.status, mergedIntoPatientId: row.merged_into_patient_id, mergedIntoName: row.merged_into_name,
    createdAt: row.created_at,
  };
}

async function findDuplicates(input: { fullName?: string; dateOfBirth?: string; phone?: string; nationalId?: string; excludeId?: string }) {
  const nationalIdHash = input.nationalId ? hashNationalId(input.nationalId) : null;
  const phone = normalizePhone(input.phone);
  const result = await database.execute({
    sql: `SELECT p.id,p.mrn,p.full_name,p.date_of_birth,p.sex,p.phone,p.status,
      CASE
        WHEN ? IS NOT NULL AND p.national_id_hash=? THEN 'national_id'
        WHEN ? IS NOT NULL AND replace(replace(replace(replace(p.phone,' ',''),'-',''),'(',''),')','')=? THEN 'phone'
        WHEN ? IS NOT NULL AND p.date_of_birth=? AND lower(trim(p.full_name))=lower(trim(?)) THEN 'name_and_dob'
        ELSE NULL
      END AS match_reason
      FROM patients p
      WHERE p.status<>'merged' AND p.merged_into_patient_id IS NULL AND p.id<>?
        AND (
          (? IS NOT NULL AND p.national_id_hash=?)
          OR (? IS NOT NULL AND replace(replace(replace(replace(p.phone,' ',''),'-',''),'(',''),')','')=?)
          OR (? IS NOT NULL AND p.date_of_birth IS NOT NULL AND p.date_of_birth=?
              AND lower(trim(p.full_name))=lower(trim(?)))
        )
      ORDER BY p.created_at DESC LIMIT 10`,
    args: [
      nationalIdHash, nationalIdHash, phone, phone, input.dateOfBirth ?? null, input.dateOfBirth ?? null, input.fullName ?? "",
      input.excludeId ?? "", nationalIdHash, nationalIdHash, phone, phone, input.dateOfBirth ?? null, input.dateOfBirth ?? null, input.fullName ?? "",
    ],
  });
  return result.rows
    .filter(row => row.match_reason !== null)
    .map(row => ({ id: row.id, mrn: row.mrn, fullName: row.full_name, dateOfBirth: row.date_of_birth, sex: row.sex, phone: row.phone, matchReason: row.match_reason }));
}

export async function registerPatientRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: PatientBody }>("/api/patients", { preHandler: requireAuth }, async (request, reply) => {
    const actor = request.user as { sub?: string; role?: string };
    if (!actor.sub || !createRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
    const body = request.body ?? {};
    const fullName = body.fullName?.trim();
    const { dateOfBirth, sex, confirmDuplicate } = body;
    const phone = body.phone?.trim() || null;
    const nationalId = normalizeNationalId(body.nationalId);
    const address = body.address?.trim() || null;
    const emergencyContactName = body.emergencyContactName?.trim() || null;
    const emergencyContactPhone = body.emergencyContactPhone?.trim() || null;
    if (!fullName || fullName.length < 2 || fullName.length > 180 || !validDate(dateOfBirth)
      || (sex && !["female", "male", "unknown"].includes(sex))
      || (phone && phone.length > 30) || (body.nationalId && !nationalId)
      || (address && address.length > 300)
      || (emergencyContactName && emergencyContactName.length > 180)
      || (emergencyContactPhone && emergencyContactPhone.length > 30)) {
      return reply.code(400).send({ error: "invalid_patient_data" });
    }

    let duplicates: { id: string; mrn: string; fullName: string; dateOfBirth: string | null; sex: string; phone: string | null; matchReason: string }[] = [];
    try {
      duplicates = await findDuplicates({ fullName, dateOfBirth, phone: phone ?? undefined, nationalId: nationalId ?? undefined });
    } catch (error) {
      app.log.error({ err: error }, "Patient duplicate detection failed");
      return reply.code(500).send({ error: "duplicate_detection_failed" });
    }
    if (duplicates.length && confirmDuplicate !== true) {
      return reply.code(409).send({ error: "possible_duplicate_patient", requiresConfirmation: true, duplicates });
    }

    const id = randomUUID();
    const year = new Date().getUTCFullYear();
    let mrn = "";
    for (let attempt = 0; attempt < 4; attempt++) {
      mrn = `H${year}-${randomInt(10000000, 100000000)}`;
      const exists = await database.execute({ sql: "SELECT 1 FROM patients WHERE mrn=?", args: [mrn] });
      if (exists.rows.length === 0) break;
      mrn = "";
    }
    if (!mrn) return reply.code(503).send({ error: "mrn_generation_unavailable" });
    await database.batch([
      {
        sql: `INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,phone,national_id_hash,address,emergency_contact_name,emergency_contact_phone,created_by)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        args: [id, mrn, fullName, dateOfBirth ?? null, sex ?? "unknown", phone, nationalId ? hashNationalId(nationalId) : null, address, emergencyContactName, emergencyContactPhone, actor.sub],
      },
      { sql: auditSql, args: [randomUUID(), actor.sub, "patient.created", "patient", id, JSON.stringify({ duplicatesAcknowledged: duplicates.length > 0, duplicateCount: duplicates.length })] },
    ], "write");
    return reply.code(201).send({
      id, mrn, fullName, dateOfBirth: dateOfBirth ?? null, sex: sex ?? "unknown", phone,
      address, emergencyContactName, emergencyContactPhone, nationalIdPresent: Boolean(nationalId), status: "active",
    });
  });

  app.get<{ Querystring: { q?: string; limit?: string; includeMerged?: string } }>("/api/patients", { preHandler: requireAuth }, async (request, reply) => {
    const actor = request.user as { sub?: string; role?: string };
    if (!actor.sub || !readRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
    const q = request.query.q?.trim() ?? "";
    if (q.length > 100) return reply.code(400).send({ error: "query_too_long" });
    const limit = Math.min(Math.max(Number(request.query.limit ?? 20) || 20, 1), 50);
    const includeMerged = request.query.includeMerged === "1";
    const result = await database.execute({
      sql: `SELECT id,mrn,full_name,date_of_birth,sex,phone,status,created_at FROM patients
        WHERE (? = '' OR mrn ILIKE ? OR full_name ILIKE ? OR phone ILIKE ?)
          AND (?=1 OR (status<>'merged' AND merged_into_patient_id IS NULL))
        ORDER BY created_at DESC LIMIT ?`,
      args: [q, `%${q}%`, `%${q}%`, `%${q}%`, includeMerged ? 1 : 0, limit],
    });
    await database.execute({ sql: auditSql, args: [randomUUID(), actor.sub, "patient.search", "patient_search", actor.sub, JSON.stringify({ queryLength: q.length, resultCount: result.rows.length })] });
    return { items: result.rows.map(row => ({ id: row.id, mrn: row.mrn, fullName: row.full_name, dateOfBirth: row.date_of_birth, sex: row.sex, phone: row.phone, status: row.status, createdAt: row.created_at })), limit };
  });

  app.post<{ Body: { fullName?: string; dateOfBirth?: string; phone?: string; nationalId?: string } }>(
    "/api/patients/duplicates",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = request.user as { sub?: string; role?: string };
      if (!actor.sub || !readRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
      const body = request.body ?? {};
      const nationalId = normalizeNationalId(body.nationalId);
      if (!body.fullName?.trim() && !body.phone?.trim() && !nationalId) return reply.code(400).send({ error: "duplicate_check_requires_name_phone_or_national_id" });
      const items = await findDuplicates({ fullName: body.fullName?.trim(), dateOfBirth: body.dateOfBirth, phone: body.phone, nationalId: nationalId ?? undefined });
      await database.execute({ sql: auditSql, args: [randomUUID(), actor.sub, "patient.duplicates_checked", "patient_search", actor.sub, JSON.stringify({ resultCount: items.length })] });
      return { items };
    },
  );

  app.get<{ Params: { id: string } }>("/api/patients/:id", { preHandler: requireAuth }, async (request, reply) => {
    const actor = request.user as { sub?: string; role?: string };
    if (!actor.sub || !readRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
    const result = await database.execute({ sql: `${patientSelect} WHERE p.id=?`, args: [request.params.id] });
    if (!result.rows.length) return reply.code(404).send({ error: "patient_not_found" });
    const mergedFrom = await database.execute({
      sql: "SELECT id,mrn,full_name,created_at FROM patients WHERE merged_into_patient_id=? ORDER BY created_at",
      args: [request.params.id],
    });
    await database.execute({ sql: auditSql, args: [randomUUID(), actor.sub, "patient.viewed", "patient", request.params.id, JSON.stringify({})] });
    return { patient: patientDto(result.rows[0]), mergedFrom: mergedFrom.rows };
  });

  app.patch<{ Params: { id: string }; Body: PatientUpdateBody }>("/api/patients/:id", { preHandler: requireAuth }, async (request, reply) => {
    const actor = request.user as { sub?: string; role?: string };
    if (!actor.sub || !updateRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
    const existing = await database.execute({ sql: "SELECT id,status,merged_into_patient_id FROM patients WHERE id=?", args: [request.params.id] });
    if (!existing.rows.length) return reply.code(404).send({ error: "patient_not_found" });
    if (existing.rows[0].status === "merged" || existing.rows[0].merged_into_patient_id !== null) return reply.code(409).send({ error: "merged_patient_is_read_only" });
    const body = request.body ?? {};
    const updates: string[] = [];
    const args: (string | null)[] = [];
    const assign = (column: string, value: string | null) => { updates.push(`${column}=?`); args.push(value); };
    if (body.fullName !== undefined) {
      const value = body.fullName.trim();
      if (value.length < 2 || value.length > 180) return reply.code(400).send({ error: "invalid_full_name" });
      assign("full_name", value);
    }
    if (body.dateOfBirth !== undefined) {
      if (!validDate(body.dateOfBirth)) return reply.code(400).send({ error: "invalid_date_of_birth" });
      assign("date_of_birth", body.dateOfBirth || null);
    }
    if (body.sex !== undefined) {
      if (!["female", "male", "unknown"].includes(body.sex)) return reply.code(400).send({ error: "invalid_sex" });
      assign("sex", body.sex);
    }
    if (body.phone !== undefined) {
      const value = body.phone.trim() || null;
      if (value && value.length > 30) return reply.code(400).send({ error: "invalid_phone" });
      assign("phone", value);
    }
    if (body.address !== undefined) {
      const value = body.address.trim() || null;
      if (value && value.length > 300) return reply.code(400).send({ error: "invalid_address" });
      assign("address", value);
    }
    if (body.emergencyContactName !== undefined) {
      const value = body.emergencyContactName.trim() || null;
      if (value && value.length > 180) return reply.code(400).send({ error: "invalid_emergency_contact_name" });
      assign("emergency_contact_name", value);
    }
    if (body.emergencyContactPhone !== undefined) {
      const value = body.emergencyContactPhone.trim() || null;
      if (value && value.length > 30) return reply.code(400).send({ error: "invalid_emergency_contact_phone" });
      assign("emergency_contact_phone", value);
    }
    if (body.nationalId !== undefined) {
      const nationalId = normalizeNationalId(body.nationalId);
      if (body.nationalId && !nationalId) return reply.code(400).send({ error: "invalid_national_id" });
      const hash = nationalId ? hashNationalId(nationalId) : null;
      if (hash) {
        const clash = await database.execute({ sql: "SELECT id FROM patients WHERE national_id_hash=? AND id<>? AND status<>'merged'", args: [hash, request.params.id] });
        if (clash.rows.length) return reply.code(409).send({ error: "national_id_already_registered" });
      }
      assign("national_id_hash", hash);
    }
    if (!updates.length) return reply.code(400).send({ error: "no_patient_fields_to_update" });
    args.push(request.params.id);
    await database.batch([
      { sql: `UPDATE patients SET ${updates.join(",")} WHERE id=?`, args },
      { sql: auditSql, args: [randomUUID(), actor.sub, "patient.updated", "patient", request.params.id, JSON.stringify({ fields: updates.map(item => item.slice(0, item.indexOf("="))) })] },
    ], "write");
    const saved = await database.execute({ sql: `${patientSelect} WHERE p.id=?`, args: [request.params.id] });
    return { patient: patientDto(saved.rows[0]) };
  });

  app.post<{ Params: { id: string }; Body: { targetPatientId?: string; reason?: string; confirm?: boolean } }>(
    "/api/patients/:id/merge",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = request.user as { sub?: string; role?: string };
      if (!actor.sub || !mergeRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
      const sourceId = request.params.id;
      const targetId = request.body?.targetPatientId;
      const reason = request.body?.reason?.trim();
      if (!targetId || targetId === sourceId || !reason || reason.length < 5 || reason.length > 500) return reply.code(400).send({ error: "invalid_merge_request" });
      if (request.body?.confirm !== true) return reply.code(400).send({ error: "merge_requires_explicit_confirmation" });

      const tx = await database.transaction("write");
      try {
        const rows = await tx.execute({ sql: "SELECT id,mrn,status,merged_into_patient_id FROM patients WHERE id IN (?,?)", args: [sourceId, targetId] });
        const source = rows.rows.find(row => row.id === sourceId);
        const target = rows.rows.find(row => row.id === targetId);
        if (!source || !target) throw new Error("patient_not_found");
        if (source.status === "merged" || source.merged_into_patient_id !== null) throw new Error("source_patient_already_merged");
        if (target.status !== "active" || target.merged_into_patient_id !== null) throw new Error("target_patient_not_active");
        if (source.status !== "active") throw new Error("source_patient_not_active");

        for (const table of ["visits", "emergency_encounters", "medical_documents", "diagnostic_orders", "pharmacy_prescriptions", "inpatient_admissions", "service_cases"]) {
          await tx.execute({ sql: `UPDATE ${table} SET patient_id=? WHERE patient_id=?`, args: [targetId, sourceId] });
        }
        await tx.execute({ sql: "UPDATE patients SET status='merged',merged_into_patient_id=? WHERE id=?", args: [targetId, sourceId] });
        await tx.execute({
          sql: "INSERT INTO patient_merges(id,source_patient_id,target_patient_id,reason,merged_by) VALUES(?,?,?,?,?)",
          args: [randomUUID(), sourceId, targetId, reason, actor.sub],
        });
        await tx.execute({
          sql: auditSql,
          args: [randomUUID(), actor.sub, "patient.merged", "patient", sourceId, JSON.stringify({ targetPatientId: targetId, reason, sourceMrn: source.mrn, targetMrn: target.mrn })],
        });
        await tx.commit();
        return { status: "merged", sourcePatientId: sourceId, targetPatientId: targetId };
      } catch (error) {
        await tx.rollback();
        const message = error instanceof Error ? error.message : "";
        if (message === "patient_not_found") return reply.code(404).send({ error: message });
        if (message.includes("UNIQUE") || message.includes("constraint")) {
          app.log.warn({ err: error }, "Patient merge blocked by a dependent constraint");
          return reply.code(409).send({ error: "patient_merge_conflicts_with_existing_records" });
        }
        if (message.endsWith("_merged") || message.endsWith("_active")) return reply.code(409).send({ error: message });
        app.log.error({ err: error }, "Patient merge failed");
        return reply.code(500).send({ error: "patient_merge_failed" });
      }
    },
  );
}
