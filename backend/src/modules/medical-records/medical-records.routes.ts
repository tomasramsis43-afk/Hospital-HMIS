import type {FastifyInstance} from "fastify";
import {randomUUID} from "node:crypto";
import {database} from "../../infrastructure/database/client.js";
import {requireAuth} from "../auth/auth.routes.js";

const documentTypes=["outpatient_consultation","medical_history","examination","diagnosis","treatment_plan","prescription","lab_order","radiology_order","referral","follow_up","emergency_assessment","emergency_treatment","nursing_note","medication_administration","admission_note","discharge_summary"] as const;
type DocumentBody={patientId?:string;visitId?:string;emergencyEncounterId?:string;documentType?:typeof documentTypes[number];authorProviderId?:string;sourceDocumentDate?:string;scanObjectKey?:string;structuredContent?:Record<string,unknown>};
type ReviewBody={decision?:"verified_transcription"|"correction_required";note?:string};
type AmendmentBody={reason?:string;amendment?:Record<string,unknown>};
function validDate(value?:string):boolean{return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value+"T00:00:00Z").toISOString().slice(0,10)===value;}
function validObjectKey(value?:string):boolean{return !!value && value.length<=512 && !value.startsWith("/") && !value.includes("..") && /^[A-Za-z0-9/_ .-]+$/.test(value) && !/^https?:/i.test(value);}

export async function registerMedicalRecordsRoutes(app:FastifyInstance):Promise<void>{
  app.post<{Body:DocumentBody}>("/api/medical-records/documents",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","medical_records"].includes(actor.role??"")) return reply.code(403).send({error:"medical_records_staff_required"});
    const body=request.body??{};
    if(!body.patientId || !body.documentType || !documentTypes.includes(body.documentType) || !body.authorProviderId || !validDate(body.sourceDocumentDate) || !validObjectKey(body.scanObjectKey) || (body.visitId&&body.emergencyEncounterId)) return reply.code(400).send({error:"invalid_paper_document_metadata"});
    const content=JSON.stringify(body.structuredContent??{});
    if(content.length>32000) return reply.code(400).send({error:"document_content_too_large"});
    const patient=await database.execute({sql:"SELECT id FROM patients WHERE id=? AND status='active'",args:[body.patientId]});
    const provider=await database.execute({sql:"SELECT id FROM providers WHERE id=?",args:[body.authorProviderId]});
    if(!patient.rows.length || !provider.rows.length) return reply.code(404).send({error:"patient_or_original_author_not_found"});
    if(body.visitId){const v=await database.execute({sql:"SELECT id FROM visits WHERE id=? AND patient_id=?",args:[body.visitId,body.patientId]});if(!v.rows.length)return reply.code(400).send({error:"visit_patient_mismatch"});}
    if(body.emergencyEncounterId){const e=await database.execute({sql:"SELECT id FROM emergency_encounters WHERE id=? AND patient_id=?",args:[body.emergencyEncounterId,body.patientId]});if(!e.rows.length)return reply.code(400).send({error:"emergency_patient_mismatch"});}
    const id=randomUUID();
    await database.batch([
      {sql:"INSERT INTO medical_documents(id,patient_id,visit_id,emergency_encounter_id,document_type,author_provider_id,source_document_date,entered_by,scan_object_key,structured_content_json) VALUES(?,?,?,?,?,?,?,?,?,?)",args:[id,body.patientId!,body.visitId??null,body.emergencyEncounterId??null,body.documentType!,body.authorProviderId!,body.sourceDocumentDate!,actor.sub!,body.scanObjectKey!,content]},
      {sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub!,"medical_document.entered","medical_document",id,JSON.stringify({documentType:body.documentType,authorProviderId:body.authorProviderId,sourceDocumentDate:body.sourceDocumentDate})]}
    ],"write");
    return reply.code(201).send({id,status:"pending_transcription_review"});
  });

  app.get<{Params:{patientId:string}}>("/api/medical-records/patients/:patientId",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","medical_records","medical_director","auditor"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const result=await database.execute({sql:`SELECT d.id,d.document_type,d.source_document_date,d.created_at,d.visit_id,d.emergency_encounter_id,
      pr.display_name AS original_author,u.display_name AS entered_by,
      (SELECT decision FROM medical_document_reviews r WHERE r.medical_document_id=d.id ORDER BY reviewed_at DESC LIMIT 1) AS latest_review,
      (SELECT COUNT(*) FROM medical_document_amendments a WHERE a.medical_document_id=d.id) AS amendment_count
      FROM medical_documents d JOIN providers pr ON pr.id=d.author_provider_id JOIN users u ON u.id=d.entered_by
      WHERE d.patient_id=? ORDER BY d.source_document_date DESC,d.created_at DESC LIMIT 200`,args:[request.params.patientId]});
    await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub!,"medical_record.list_viewed","patient_medical_record",request.params.patientId,JSON.stringify({count:result.rows.length})]});
    return {items:result.rows};
  });

  app.post<{Params:{id:string};Body:ReviewBody}>("/api/medical-records/documents/:id/reviews",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","medical_director"].includes(actor.role??"")) return reply.code(403).send({error:"medical_director_review_required"});
    const {decision,note}=request.body??{};
    if(!["verified_transcription","correction_required"].includes(decision??"")) return reply.code(400).send({error:"invalid_review_decision"});
    const doc=await database.execute({sql:"SELECT id FROM medical_documents WHERE id=?",args:[request.params.id]});
    if(!doc.rows.length)return reply.code(404).send({error:"medical_document_not_found"});
    await database.batch([
      {sql:"INSERT INTO medical_document_reviews(id,medical_document_id,reviewer_user_id,decision,note) VALUES(?,?,?,?,?)",args:[randomUUID(),request.params.id,actor.sub!,decision!,note?.trim()??null]},
      {sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub!,"medical_document.reviewed","medical_document",request.params.id,JSON.stringify({decision})]}
    ],"write");
    return {status:"review_recorded"};
  });

  app.post<{Params:{id:string};Body:AmendmentBody}>("/api/medical-records/documents/:id/amendments",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","medical_records"].includes(actor.role??"")) return reply.code(403).send({error:"medical_records_staff_required"});
    const {reason,amendment}=request.body??{};
    if(!reason?.trim() || reason.trim().length<3 || !amendment || typeof amendment!=="object" || Array.isArray(amendment)) return reply.code(400).send({error:"amendment_reason_and_object_required"});
    const payload=JSON.stringify(amendment);
    if(payload.length>16000)return reply.code(400).send({error:"amendment_too_large"});
    const doc=await database.execute({sql:"SELECT id FROM medical_documents WHERE id=?",args:[request.params.id]});
    if(!doc.rows.length)return reply.code(404).send({error:"medical_document_not_found"});
    const id=randomUUID();
    await database.batch([
      {sql:"INSERT INTO medical_document_amendments(id,medical_document_id,amended_by,reason,amendment_json) VALUES(?,?,?,?,?)",args:[id,request.params.id,actor.sub!,reason.trim(),payload]},
      {sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub!,"medical_document.amended","medical_document",request.params.id,JSON.stringify({amendmentId:id,reason:reason.trim()})]}
    ],"write");
    return reply.code(201).send({id,status:"amendment_appended"});
  });

  app.get<{Params:{id:string}}>("/api/medical-records/documents/:id",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","medical_records","medical_director","auditor"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const result=await database.execute({sql:`SELECT d.id,d.patient_id,d.visit_id,d.emergency_encounter_id,d.document_type,d.source_document_date,d.scan_object_key,d.structured_content_json,d.created_at,
      pr.display_name AS original_author,u.display_name AS entered_by
      FROM medical_documents d JOIN providers pr ON pr.id=d.author_provider_id JOIN users u ON u.id=d.entered_by WHERE d.id=?`,args:[request.params.id]});
    if(!result.rows.length)return reply.code(404).send({error:"medical_document_not_found"});
    const reviews=await database.execute({sql:"SELECT decision,note,reviewed_at FROM medical_document_reviews WHERE medical_document_id=? ORDER BY reviewed_at",args:[request.params.id]});
    const amendments=await database.execute({sql:"SELECT amended_by,reason,amendment_json,created_at FROM medical_document_amendments WHERE medical_document_id=? ORDER BY created_at",args:[request.params.id]});
    await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub!,"medical_document.viewed","medical_document",request.params.id,JSON.stringify({})]});
    return {document:{...result.rows[0],structuredContent:JSON.parse(String(result.rows[0].structured_content_json))},reviews:reviews.rows,amendments:amendments.rows};
  });
}
