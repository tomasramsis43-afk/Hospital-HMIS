import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { database } from "../../infrastructure/database/client.js";
import { requireAuth } from "../auth/auth.routes.js";

type Actor={sub?:string;role?:string};
const operationalRoles=["system_admin","reception","emergency","medical_director","medical_records","auditor"];
const configRoles=["system_admin"];
function actorOf(request:{user:unknown}):Actor{return request.user as Actor;}

export async function registerInpatientRoutes(app:FastifyInstance):Promise<void>{
  app.get("/api/inpatient/wards",{preHandler:requireAuth},async(request,reply)=>{
    const actor=actorOf(request);if(!actor.sub||!operationalRoles.includes(actor.role??""))return reply.code(403).send({error:"forbidden"});
    const result=await database.execute("SELECT id,code,name_ar,name_en FROM inpatient_wards WHERE is_active=1 ORDER BY code LIMIT 200");
    return {items:result.rows};
  });
  app.get("/api/inpatient/admissions",{preHandler:requireAuth},async(request,reply)=>{
    const actor=actorOf(request);if(!actor.sub||!operationalRoles.includes(actor.role??""))return reply.code(403).send({error:"forbidden"});
    const result=await database.execute(`SELECT a.id,a.admission_number,a.admission_reason,a.admitted_at,p.mrn,p.full_name,
      ba.bed_id,b.bed_number,r.room_number,w.code AS ward_code,w.name_ar AS ward_name_ar,w.name_en AS ward_name_en
      FROM inpatient_admissions a JOIN patients p ON p.id=a.patient_id
      LEFT JOIN inpatient_bed_assignments ba ON ba.admission_id=a.id AND ba.released_at IS NULL
      LEFT JOIN inpatient_beds b ON b.id=ba.bed_id LEFT JOIN inpatient_rooms r ON r.id=b.room_id
      LEFT JOIN inpatient_wards w ON w.id=r.ward_id
      WHERE a.status='admitted' ORDER BY a.admitted_at LIMIT 300`);
    return {items:result.rows};
  });
  app.get("/api/inpatient/beds",{preHandler:requireAuth},async(request,reply)=>{
    const actor=actorOf(request);
    if(!actor.sub||!operationalRoles.includes(actor.role??""))return reply.code(403).send({error:"forbidden"});
    const result=await database.execute(`SELECT b.id AS bed_id,b.bed_number,b.status AS bed_status,r.id AS room_id,r.room_number,r.room_type,w.id AS ward_id,w.code AS ward_code,w.name_ar AS ward_name_ar,w.name_en AS ward_name_en,
      a.id AS admission_id,a.admission_number,p.mrn,p.full_name
      FROM inpatient_beds b JOIN inpatient_rooms r ON r.id=b.room_id JOIN inpatient_wards w ON w.id=r.ward_id
      LEFT JOIN inpatient_bed_assignments ba ON ba.bed_id=b.id AND ba.released_at IS NULL
      LEFT JOIN inpatient_admissions a ON a.id=ba.admission_id AND a.status='admitted'
      LEFT JOIN patients p ON p.id=a.patient_id
      WHERE w.is_active=1 AND r.is_active=1 ORDER BY w.code,r.room_number,b.bed_number LIMIT 500`);
    await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"inpatient.beds.viewed","inpatient_bed_list",actor.sub,JSON.stringify({count:result.rows.length})]});
    return {items:result.rows};
  });

  app.post<{Body:{code?:string;nameAr?:string;nameEn?:string}}>("/api/inpatient/wards",{preHandler:requireAuth},async(request,reply)=>{
    const actor=actorOf(request);if(!actor.sub||!configRoles.includes(actor.role??""))return reply.code(403).send({error:"system_admin_required"});
    const {code,nameAr,nameEn}=request.body??{};if(!code?.trim()||!nameAr?.trim()||!nameEn?.trim()||code.length>30||nameAr.length>120||nameEn.length>120)return reply.code(400).send({error:"valid_ward_fields_required"});
    const id=randomUUID();try{await database.execute({sql:"INSERT INTO inpatient_wards(id,code,name_ar,name_en) VALUES(?,?,?,?)",args:[id,code.trim().toUpperCase(),nameAr.trim(),nameEn.trim()]});}catch{return reply.code(409).send({error:"ward_code_already_exists"});}
    await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"inpatient.ward.created","inpatient_ward",id,JSON.stringify({code})]});return reply.code(201).send({id});
  });

  app.post<{Body:{wardId?:string;roomNumber?:string;roomType?:string;bedNumbers?:string[]}}>("/api/inpatient/rooms",{preHandler:requireAuth},async(request,reply)=>{
    const actor=actorOf(request);if(!actor.sub||!configRoles.includes(actor.role??""))return reply.code(403).send({error:"system_admin_required"});
    const {wardId,roomNumber,roomType="standard",bedNumbers}=request.body??{};
    if(!wardId||!roomNumber?.trim()||roomNumber.length>30||typeof roomType!=="string"||roomType.length>40||!Array.isArray(bedNumbers)||bedNumbers.length<1||bedNumbers.length>20||bedNumbers.some(x=>typeof x!=="string"||!x.trim()||x.length>20)||new Set(bedNumbers).size!==bedNumbers.length)return reply.code(400).send({error:"valid_room_and_unique_bed_numbers_required"});
    const ward=await database.execute({sql:"SELECT id FROM inpatient_wards WHERE id=? AND is_active=1",args:[wardId]});if(!ward.rows.length)return reply.code(404).send({error:"active_ward_not_found"});
    const roomId=randomUUID(),statements=[{sql:"INSERT INTO inpatient_rooms(id,ward_id,room_number,room_type) VALUES(?,?,?,?)",args:[roomId,wardId,roomNumber.trim(),roomType.slice(0,40)]},...bedNumbers.map(b=>({sql:"INSERT INTO inpatient_beds(id,room_id,bed_number) VALUES(?,?,?)",args:[randomUUID(),roomId,b.trim()]})),{sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"inpatient.room.created","inpatient_room",roomId,JSON.stringify({wardId,roomNumber,bedCount:bedNumbers.length})]}];
    try{await database.batch(statements,"write");}catch{return reply.code(409).send({error:"room_or_bed_number_conflict"});}return reply.code(201).send({roomId,bedCount:bedNumbers.length});
  });

  app.post<{Body:{patientId?:string;patientMrn?:string;bedId?:string;visitId?:string;emergencyEncounterId?:string;admissionReason?:string}}>("/api/inpatient/admissions",{preHandler:requireAuth},async(request,reply)=>{
    const actor=actorOf(request);if(!actor.sub||!operationalRoles.includes(actor.role??""))return reply.code(403).send({error:"admissions_role_required"});
    const body=request.body??{};if((!body.patientId&&!body.patientMrn)||!body.bedId||!body.admissionReason?.trim()||body.admissionReason.length>2000||(body.visitId&&body.emergencyEncounterId))return reply.code(400).send({error:"patient_bed_and_admission_reason_required"});
    const patient=await database.execute({sql:body.patientId&&body.patientMrn?"SELECT id FROM patients WHERE id=? AND mrn=? AND status='active'":body.patientId?"SELECT id FROM patients WHERE id=? AND status='active'":"SELECT id FROM patients WHERE mrn=? AND status='active'",args:body.patientId&&body.patientMrn?[body.patientId,body.patientMrn]:body.patientId?[body.patientId]:[body.patientMrn??""]});if(!patient.rows.length)return reply.code(404).send({error:"active_patient_not_found"});
    const patientId=String(patient.rows[0].id),admissionId=randomUUID(),assignmentId=randomUUID(),admissionNumber="IP-"+Date.now().toString(36).toUpperCase()+"-"+randomUUID().slice(0,6).toUpperCase();
    const tx=await database.transaction("write");try{
      const bed=await tx.execute({sql:"SELECT b.id,b.status FROM inpatient_beds b JOIN inpatient_rooms r ON r.id=b.room_id JOIN inpatient_wards w ON w.id=r.ward_id WHERE b.id=? AND r.is_active=1 AND w.is_active=1",args:[body.bedId]});
      if(!bed.rows.length){await tx.rollback();return reply.code(404).send({error:"active_bed_not_found"});}
      if(String(bed.rows[0].status)!=="available"){await tx.rollback();return reply.code(409).send({error:"bed_not_available"});}
      if(body.visitId){const v=await tx.execute({sql:"SELECT id,patient_id FROM visits WHERE id=?",args:[body.visitId]});if(!v.rows.length||String(v.rows[0].patient_id)!==patientId){await tx.rollback();return reply.code(400).send({error:"visit_does_not_match_patient"});}}
      if(body.emergencyEncounterId){const e=await tx.execute({sql:"SELECT id,patient_id,status FROM emergency_encounters WHERE id=?",args:[body.emergencyEncounterId]});if(!e.rows.length||String(e.rows[0].patient_id??"")!==patientId||["discharged","transferred"].includes(String(e.rows[0].status))){await tx.rollback();return reply.code(400).send({error:"emergency_encounter_does_not_match_active_patient"});}}
      const active=await tx.execute({sql:"SELECT id FROM inpatient_admissions WHERE patient_id=? AND status='admitted'",args:[patientId]});if(active.rows.length){await tx.rollback();return reply.code(409).send({error:"patient_already_admitted"});}
      await tx.execute({sql:"INSERT INTO inpatient_admissions(id,admission_number,patient_id,visit_id,emergency_encounter_id,admission_reason,admitted_by) VALUES(?,?,?,?,?,?,?)",args:[admissionId,admissionNumber,patientId,body.visitId??null,body.emergencyEncounterId??null,body.admissionReason.trim(),actor.sub]});
      await tx.execute({sql:"INSERT INTO inpatient_bed_assignments(id,admission_id,bed_id,assigned_by) VALUES(?,?,?,?)",args:[assignmentId,admissionId,body.bedId,actor.sub]});
      await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"inpatient.admission.created","inpatient_admission",admissionId,JSON.stringify({patientId,bedId:body.bedId,admissionNumber})]});
      await tx.commit();return reply.code(201).send({id:admissionId,admissionNumber,status:"admitted",bedId:body.bedId});
    }catch(error){await tx.rollback();app.log.error({err:error},"Admission transaction failed");return reply.code(409).send({error:"admission_conflict_or_bed_unavailable"});}
  });

  app.post<{Params:{id:string};Body:{toBedId?:string;reason?:string}}>("/api/inpatient/admissions/:id/transfer",{preHandler:requireAuth},async(request,reply)=>{
    const actor=actorOf(request);if(!actor.sub||!operationalRoles.includes(actor.role??""))return reply.code(403).send({error:"forbidden"});
    const {toBedId,reason}=request.body??{};if(!toBedId||!reason?.trim()||reason.length>1000)return reply.code(400).send({error:"destination_bed_and_reason_required"});
    const tx=await database.transaction("write");try{
      const current=await tx.execute({sql:"SELECT ba.id AS assignment_id,ba.bed_id,a.status FROM inpatient_bed_assignments ba JOIN inpatient_admissions a ON a.id=ba.admission_id WHERE ba.admission_id=? AND ba.released_at IS NULL",args:[request.params.id]});
      if(!current.rows.length||String(current.rows[0].status)!=="admitted"){await tx.rollback();return reply.code(404).send({error:"active_admission_assignment_not_found"});}
      const dest=await tx.execute({sql:"SELECT b.id,b.status FROM inpatient_beds b JOIN inpatient_rooms r ON r.id=b.room_id JOIN inpatient_wards w ON w.id=r.ward_id WHERE b.id=? AND r.is_active=1 AND w.is_active=1",args:[toBedId]});if(!dest.rows.length||String(dest.rows[0].status)!=="available"){await tx.rollback();return reply.code(409).send({error:"destination_bed_not_available"});}
      const fromBed=String(current.rows[0].bed_id);if(fromBed===toBedId){await tx.rollback();return reply.code(400).send({error:"destination_is_current_bed"});}
      await tx.execute({sql:"UPDATE inpatient_bed_assignments SET released_by=?,released_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),release_reason=? WHERE id=? AND released_at IS NULL",args:[actor.sub,reason.trim(),String(current.rows[0].assignment_id)]});
      await tx.execute({sql:"INSERT INTO inpatient_bed_assignments(id,admission_id,bed_id,assigned_by) VALUES(?,?,?,?)",args:[randomUUID(),request.params.id,toBedId,actor.sub]});
      await tx.execute({sql:"INSERT INTO inpatient_transfers(id,admission_id,from_bed_id,to_bed_id,transferred_by,reason) VALUES(?,?,?,?,?,?)",args:[randomUUID(),request.params.id,fromBed,toBedId,actor.sub,reason.trim()]});
      await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"inpatient.bed.transferred","inpatient_admission",request.params.id,JSON.stringify({fromBed,toBedId,reason})]});
      await tx.commit();return {status:"transferred",bedId:toBedId};
    }catch(error){await tx.rollback();app.log.error({err:error},"Bed transfer failed");return reply.code(409).send({error:"bed_transfer_conflict"});}
  });

  app.post<{Params:{id:string};Body:{dischargeNote?:string}}>("/api/inpatient/admissions/:id/discharge",{preHandler:requireAuth},async(request,reply)=>{
    const actor=actorOf(request);if(!actor.sub||!["system_admin","medical_director","medical_records","emergency"].includes(actor.role??""))return reply.code(403).send({error:"clinical_discharge_authority_required"});
    const note=request.body?.dischargeNote?.trim()??"";if(!note||note.length>4000)return reply.code(400).send({error:"discharge_note_required"});
    const tx=await database.transaction("write");try{
      const admission=await tx.execute({sql:"SELECT status FROM inpatient_admissions WHERE id=?",args:[request.params.id]});if(!admission.rows.length){await tx.rollback();return reply.code(404).send({error:"admission_not_found"});}
      if(String(admission.rows[0].status)!=="admitted"){await tx.rollback();return reply.code(409).send({error:"admission_not_active"});}
      await tx.execute({sql:"UPDATE inpatient_bed_assignments SET released_by=?,released_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),release_reason='discharge' WHERE admission_id=? AND released_at IS NULL",args:[actor.sub,request.params.id]});
      await tx.execute({sql:"UPDATE inpatient_admissions SET status='discharged',discharged_by=?,discharged_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),discharge_note=? WHERE id=?",args:[actor.sub,note,request.params.id]});
      await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"inpatient.admission.discharged","inpatient_admission",request.params.id,JSON.stringify({note})]});
      await tx.commit();return {id:request.params.id,status:"discharged"};
    }catch(error){await tx.rollback();app.log.error({err:error},"Discharge failed");return reply.code(500).send({error:"discharge_failed"});}
  });
}
