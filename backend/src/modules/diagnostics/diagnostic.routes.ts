import type {FastifyInstance} from "fastify";
import {randomUUID} from "node:crypto";
import {database} from "../../infrastructure/database/client.js";
import {requireAuth} from "../auth/auth.routes.js";

type CreateOrder={medicalDocumentId?:string;modality?:"lab"|"radiology";requestedItems?:string[];priority?:"routine"|"urgent"|"stat"};
type StatusBody={status?:"collected"|"in_progress"|"completed"|"cancelled";note?:string};
type ResultBody={result?:Record<string,unknown>;reportObjectKey?:string};
const rolesFor=(modality:"lab"|"radiology")=>modality==="lab"?["system_admin","medical_records","lab","medical_director","auditor"]:["system_admin","medical_records","radiology","medical_director","auditor"];
function safeKey(value?:string):boolean{return !value||(value.length<=512&&!value.startsWith("/")&&!value.includes("..")&&!/^https?:/i.test(value)&&/^[A-Za-z0-9/_ .-]+$/.test(value));}
export async function registerDiagnosticRoutes(app:FastifyInstance):Promise<void>{
 app.post<{Body:CreateOrder}>("/api/diagnostics/orders",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};const b=request.body??{};
  if(!actor.sub||!["system_admin","medical_records"].includes(actor.role??""))return reply.code(403).send({error:"medical_records_staff_required"});
  if(!b.medicalDocumentId||!["lab","radiology"].includes(b.modality??"")||!Array.isArray(b.requestedItems)||!b.requestedItems.length||b.requestedItems.length>50||b.requestedItems.some(x=>typeof x!=="string"||!x.trim()||x.length>180)||!["routine","urgent","stat"].includes(b.priority??"routine"))return reply.code(400).send({error:"invalid_diagnostic_order"});
  const doc=await database.execute({sql:"SELECT id,patient_id,visit_id,emergency_encounter_id,document_type FROM medical_documents WHERE id=?",args:[b.medicalDocumentId]});
  if(!doc.rows.length)return reply.code(404).send({error:"medical_document_not_found"});
  const source=doc.rows[0] as Record<string,unknown>;
  const allowedType=b.modality==="lab"?"lab_order":"radiology_order";
  if(source.document_type!==allowedType)return reply.code(400).send({error:"document_type_does_not_match_modality"});
  const id=randomUUID();const orderNumber="DX-"+Date.now().toString(36).toUpperCase()+"-"+randomUUID().slice(0,6).toUpperCase();
  await database.batch([
   {sql:"INSERT INTO diagnostic_orders(id,order_number,medical_document_id,patient_id,visit_id,emergency_encounter_id,modality,requested_items_json,priority,entered_by) VALUES(?,?,?,?,?,?,?,?,?,?)",args:[id,orderNumber,b.medicalDocumentId,source.patient_id as string,(source.visit_id as string|null)??null,(source.emergency_encounter_id as string|null)??null,b.modality,JSON.stringify(b.requestedItems.map(x=>x.trim())),b.priority??"routine",actor.sub]},
   {sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"diagnostic_order.created","diagnostic_order",id,JSON.stringify({modality:b.modality,priority:b.priority??"routine",itemsCount:b.requestedItems.length})]}
  ],"write");
  return reply.code(201).send({id,orderNumber,status:"queued"});
 });
 app.get<{Querystring:{status?:string;priority?:string}}>("/api/diagnostics/lab/worklist",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};if(!actor.sub||!rolesFor("lab").includes(actor.role??""))return reply.code(403).send({error:"lab_access_required"});
  return worklist("lab",request.query.status,request.query.priority,actor.sub);
 });
 app.get<{Querystring:{status?:string;priority?:string}}>("/api/diagnostics/radiology/worklist",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};if(!actor.sub||!rolesFor("radiology").includes(actor.role??""))return reply.code(403).send({error:"radiology_access_required"});
  return worklist("radiology",request.query.status,request.query.priority,actor.sub);
 });
 async function worklist(modality:"lab"|"radiology",status?:string,priority?:string,actorId?:string){
  const statuses=["queued","collected","in_progress","completed","cancelled"];
  if(status&&!statuses.includes(status))return {items:[]};
  const result=await database.execute({sql:`SELECT o.id,o.order_number,o.patient_id,p.mrn,p.full_name,o.visit_id,o.emergency_encounter_id,o.requested_items_json,o.priority,o.status,o.created_at,
   d.document_type,d.source_document_date
   FROM diagnostic_orders o JOIN patients p ON p.id=o.patient_id JOIN medical_documents d ON d.id=o.medical_document_id
   WHERE o.modality=? AND (?='' OR o.status=?) AND (?='' OR o.priority=?) ORDER BY CASE o.priority WHEN 'stat' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END,o.created_at ASC LIMIT 200`,args:[modality,status??"",status??"",priority??"",priority??""]});
  if(actorId)await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actorId,"diagnostic_worklist.viewed","diagnostic_worklist",modality,JSON.stringify({count:result.rows.length})]});
  return {items:result.rows.map(row=>({...row,requestedItems:JSON.parse(String(row.requested_items_json))}))};
 }
 app.post<{Params:{id:string};Body:StatusBody}>("/api/diagnostics/orders/:id/status",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};if(!actor.sub)return reply.code(401).send({error:"unauthorized"});
  const {status,note}=request.body??{};if(!["collected","in_progress","completed","cancelled"].includes(status??""))return reply.code(400).send({error:"invalid_status"});
  const found=await database.execute({sql:"SELECT modality,status FROM diagnostic_orders WHERE id=?",args:[request.params.id]});if(!found.rows.length)return reply.code(404).send({error:"order_not_found"});
  const modality=String(found.rows[0]?.modality) as "lab"|"radiology";if(!["system_admin",modality].includes(actor.role??""))return reply.code(403).send({error:"department_access_required"});
  const current=String(found.rows[0]?.status);const allowed:Record<string,string[]>={queued:["collected","cancelled"],collected:["in_progress","cancelled"],in_progress:["cancelled"]};
  if(!allowed[current]?.includes(status!))return reply.code(409).send({error:"invalid_order_transition"});
  await database.batch([
   {sql:"UPDATE diagnostic_orders SET status=? WHERE id=?",args:[status!,request.params.id]},
   {sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"diagnostic_order.status_changed","diagnostic_order",request.params.id,JSON.stringify({from:current,to:status,note:note?.trim()??null})]}
  ],"write");return {status};
 });
 app.post<{Params:{id:string};Body:ResultBody}>("/api/diagnostics/orders/:id/results",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};if(!actor.sub)return reply.code(401).send({error:"unauthorized"});
  const {result,reportObjectKey}=request.body??{};if(!result||typeof result!=="object"||Array.isArray(result)||JSON.stringify(result).length>64000||!safeKey(reportObjectKey))return reply.code(400).send({error:"invalid_result"});
  const found=await database.execute({sql:"SELECT modality,status FROM diagnostic_orders WHERE id=?",args:[request.params.id]});if(!found.rows.length)return reply.code(404).send({error:"order_not_found"});
  const modality=String(found.rows[0]?.modality) as "lab"|"radiology";if(!["system_admin",modality].includes(actor.role??""))return reply.code(403).send({error:"department_access_required"});
  if(found.rows[0]?.status!=="in_progress")return reply.code(409).send({error:"order_must_be_in_progress"});
  const id=randomUUID();
  try{
   await database.batch([
    {sql:"INSERT INTO diagnostic_results(id,diagnostic_order_id,result_json,report_object_key,entered_by) VALUES(?,?,?,?,?)",args:[id,request.params.id,JSON.stringify(result),reportObjectKey??null,actor.sub]},
    {sql:"UPDATE diagnostic_orders SET status='completed' WHERE id=? AND status='in_progress'",args:[request.params.id]},
    {sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"diagnostic_result.entered","diagnostic_order",request.params.id,JSON.stringify({resultId:id,hasReport:!!reportObjectKey})]}
   ],"write");
  }catch{return reply.code(409).send({error:"result_already_recorded_or_order_changed"});}
  return reply.code(201).send({id,status:"completed"});
 });
 app.get<{Params:{id:string}}>("/api/diagnostics/orders/:id/results",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};if(!actor.sub||!["system_admin","medical_records","medical_director","auditor","lab","radiology"].includes(actor.role??""))return reply.code(403).send({error:"forbidden"});
  const order=await database.execute({sql:"SELECT modality FROM diagnostic_orders WHERE id=?",args:[request.params.id]});if(!order.rows.length)return reply.code(404).send({error:"order_not_found"});const modality=String(order.rows[0]?.modality);if(!["system_admin","medical_records","medical_director","auditor",modality].includes(actor.role??""))return reply.code(403).send({error:"department_access_required"});\n  const result=await database.execute({sql:"SELECT r.id,r.result_json,r.report_object_key,r.created_at,u.display_name AS entered_by FROM diagnostic_results r JOIN users u ON u.id=r.entered_by WHERE r.diagnostic_order_id=? ORDER BY r.created_at",args:[request.params.id]});
  await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"diagnostic_result.viewed","diagnostic_order",request.params.id,JSON.stringify({count:result.rows.length})]});
  return {items:result.rows.map(row=>({...row,result:JSON.parse(String(row.result_json))}))};
 });
}
