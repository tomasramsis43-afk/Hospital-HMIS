import type {FastifyInstance} from "fastify";
import {randomInt,randomUUID} from "node:crypto";
import {database} from "../../infrastructure/database/client.js";
import {requireAuth} from "../auth/auth.routes.js";

type RegisterBody={patientId?:string;patientMrn?:string;temporaryPatientName?:string;presentingComplaint?:string};
type TriageBody={triageCategoryId?:string;presentingSymptoms?:string;vitalSigns?:Record<string,string|number|null>};
type StatusBody={status?:"in_care"|"admitted"|"discharged"|"transferred"};
export async function registerEmergencyRoutes(app:FastifyInstance):Promise<void>{
  app.post<{Body:RegisterBody}>("/api/emergency/encounters",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","emergency","reception"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const {patientId,patientMrn,temporaryPatientName,presentingComplaint}=request.body??{};
    if((!patientId && !patientMrn && !temporaryPatientName?.trim()) || (temporaryPatientName && temporaryPatientName.length>180) || (presentingComplaint && presentingComplaint.length>2000)) return reply.code(400).send({error:"patient_identity_or_valid_complaint_required"});
    let resolvedPatientId=patientId??null;
    if(patientId || patientMrn){
      const p=await database.execute({sql:"SELECT id FROM patients WHERE (id=? OR mrn=?) AND status='active'",args:[patientId??"",patientMrn??""]});
      if(!p.rows.length) return reply.code(404).send({error:"patient_not_found"});
      resolvedPatientId=String(p.rows[0].id);
    }
    const id=randomUUID(),number=`ER-${Date.now()}-${randomInt(1000,9999)}`;
    await database.batch([
      {sql:"INSERT INTO emergency_encounters(id,encounter_number,patient_id,temporary_patient_name,status,presenting_complaint,registered_by) VALUES(?,?,?,?,?,?,?)",args:[id,number,resolvedPatientId,temporaryPatientName?.trim()??null,"registered",presentingComplaint?.trim()??null,actor.sub]},
      {sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"emergency.registered","emergency_encounter",id,JSON.stringify({encounterNumber:number,paymentRequired:false})]}
    ],"write");
    return reply.code(201).send({id,encounterNumber:number,status:"registered",paymentRequired:false});
  });

  app.post<{Params:{id:string};Body:TriageBody}>("/api/emergency/encounters/:id/triage",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","emergency"].includes(actor.role??"")) return reply.code(403).send({error:"emergency_staff_required"});
    const {triageCategoryId,presentingSymptoms,vitalSigns}=request.body??{};
    if(!triageCategoryId || !presentingSymptoms?.trim() || presentingSymptoms.length>4000) return reply.code(400).send({error:"triage_category_and_symptoms_required"});
    const vitalsJson=JSON.stringify(vitalSigns??{});
    if(vitalsJson.length>4000) return reply.code(400).send({error:"vital_signs_payload_too_large"});
    const category=await database.execute({sql:"SELECT id FROM triage_categories WHERE id=? AND is_active=1",args:[triageCategoryId]});
    if(!category.rows.length) return reply.code(400).send({error:"triage_category_not_configured"});
    const tx=await database.transaction("write");
    try{
      const encounter=await tx.execute({sql:"SELECT id,status FROM emergency_encounters WHERE id=?",args:[request.params.id]});
      if(!encounter.rows.length){await tx.rollback();return reply.code(404).send({error:"emergency_encounter_not_found"});}
      if(["discharged","transferred"].includes(String(encounter.rows[0].status))){await tx.rollback();return reply.code(409).send({error:"encounter_closed"});}
      await tx.execute({sql:"INSERT INTO triage_assessments(id,emergency_encounter_id,triage_category_id,recorded_by,presenting_symptoms,vital_signs_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),request.params.id,triageCategoryId,actor.sub,presentingSymptoms.trim(),vitalsJson]});
      await tx.execute({sql:"UPDATE emergency_encounters SET triage_category_id=?,triaged_by=?,triaged_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),status=CASE WHEN status='registered' THEN 'triaged' ELSE status END WHERE id=?",args:[triageCategoryId,actor.sub,request.params.id]});
      await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"emergency.triaged","emergency_encounter",request.params.id,JSON.stringify({triageCategoryId})]});
      await tx.commit();
      return {status:"triaged"};
    }catch(error){await tx.rollback();app.log.error({err:error},"Emergency triage failed");return reply.code(500).send({error:"triage_recording_failed"});}
  });

  app.get("/api/emergency/queue",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","emergency","medical_director","auditor"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const result=await database.execute(`SELECT e.id,e.encounter_number,e.patient_id,p.mrn AS patient_mrn,p.full_name AS patient_name,e.temporary_patient_name,e.status,e.presenting_complaint,e.registered_at,t.code AS triage_code,t.name_ar AS triage_name
      FROM emergency_encounters e LEFT JOIN patients p ON p.id=e.patient_id LEFT JOIN triage_categories t ON t.id=e.triage_category_id
      WHERE e.status NOT IN ('discharged','transferred') ORDER BY e.registered_at ASC LIMIT 200`);
    await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"emergency_queue.viewed","emergency_queue",actor.sub,JSON.stringify({count:result.rows.length})]});
    return {items:result.rows};
  });

  app.patch<{Params:{id:string};Body:StatusBody}>("/api/emergency/encounters/:id/status",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","emergency"].includes(actor.role??"")) return reply.code(403).send({error:"emergency_staff_required"});
    const next=request.body?.status;
    if(!["in_care","admitted","discharged","transferred"].includes(next??"")) return reply.code(400).send({error:"invalid_emergency_status"});
    const current=await database.execute({sql:"SELECT status FROM emergency_encounters WHERE id=?",args:[request.params.id]});
    if(!current.rows.length) return reply.code(404).send({error:"emergency_encounter_not_found"});
    const prior=String(current.rows[0].status);
    const allowed=(prior==="registered" || prior==="triaged") && next==="in_care" || (prior==="in_care" && ["admitted","discharged","transferred"].includes(next??"")) || (prior==="admitted" && ["discharged","transferred"].includes(next??""));
    if(!allowed) return reply.code(409).send({error:"invalid_status_transition"});
    await database.batch([
      {sql:"UPDATE emergency_encounters SET status=? WHERE id=?",args:[next!,request.params.id]},
      {sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"emergency.status_changed","emergency_encounter",request.params.id,JSON.stringify({from:prior,to:next})]}
    ],"write");
    return {id:request.params.id,status:next};
  });
}
