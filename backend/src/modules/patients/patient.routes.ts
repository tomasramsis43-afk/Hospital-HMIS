import type { FastifyInstance } from "fastify";
import { randomInt, randomUUID } from "node:crypto";
import { database } from "../../infrastructure/database/client.js";
import { requireAuth } from "../auth/auth.routes.js";

type PatientBody = { fullName?:string; dateOfBirth?:string; sex?:"female"|"male"|"unknown"; phone?:string };
function validDate(value?: string): boolean { return !value || /^\d{4}-\d{2}-\d{2}$/.test(value); }

export async function registerPatientRoutes(app: FastifyInstance): Promise<void> {
  app.post<{Body:PatientBody}>("/api/patients", {preHandler:requireAuth}, async (request, reply) => {
    const fullName = request.body?.fullName?.trim();
    const {dateOfBirth,sex,phone} = request.body ?? {};
    if (!fullName || fullName.length < 2 || fullName.length > 180 || !validDate(dateOfBirth) || (sex && !["female","male","unknown"].includes(sex)) || (phone && phone.length > 30)) {
      return reply.code(400).send({error:"invalid_patient_data"});
    }
    const actor = request.user as {sub?:string;role?:string};
    if (!actor.sub || !["system_admin","reception"].includes(actor.role ?? "")) return reply.code(403).send({error:"forbidden"});
    const id = randomUUID();
    const year = new Date().getUTCFullYear();
    let mrn = "";
    for (let attempt=0; attempt<4; attempt++) {
      mrn = `H${year}-${randomInt(10000000,100000000)}`;
      const exists = await database.execute({sql:"SELECT 1 FROM patients WHERE mrn=?",args:[mrn]});
      if (exists.rows.length === 0) break;
      mrn = "";
    }
    if (!mrn) return reply.code(503).send({error:"mrn_generation_unavailable"});
    await database.batch([
      {sql:"INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,phone,created_by) VALUES(?,?,?,?,?,?,?)",args:[id,mrn,fullName,dateOfBirth ?? null,sex ?? "unknown",phone?.trim() ?? null,actor.sub]},
      {sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"patient.created","patient",id,JSON.stringify({mrn})]}
    ],"write");
    return reply.code(201).send({id,mrn,fullName,dateOfBirth:dateOfBirth ?? null,sex:sex ?? "unknown",phone:phone?.trim() ?? null,status:"active"});
  });

  app.get<{Querystring:{q?:string;limit?:string}}>("/api/patients", {preHandler:requireAuth}, async (request, reply) => {
    const actor = request.user as {sub?:string;role?:string};
    if (!actor.sub || !["system_admin","reception","medical_records","auditor"].includes(actor.role ?? "")) return reply.code(403).send({error:"forbidden"});
    const q = request.query.q?.trim() ?? "";
    if (q.length > 100) return reply.code(400).send({error:"query_too_long"});
    const limit = Math.min(Math.max(Number(request.query.limit ?? 20) || 20,1),50);
    const result = await database.execute({sql:"SELECT id,mrn,full_name,date_of_birth,sex,phone,status,created_at FROM patients WHERE (? = '' OR mrn LIKE ? OR full_name LIKE ? OR phone LIKE ?) ORDER BY created_at DESC LIMIT ?",args:[q,`%${q}%`,`%${q}%`,`%${q}%`,limit]});
    await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"patient.search","patient_search",actor.sub,JSON.stringify({queryLength:q.length,resultCount:result.rows.length})]});
    return {items:result.rows.map(row=>({id:row.id,mrn:row.mrn,fullName:row.full_name,dateOfBirth:row.date_of_birth,sex:row.sex,phone:row.phone,status:row.status,createdAt:row.created_at})),limit};
  });
}
