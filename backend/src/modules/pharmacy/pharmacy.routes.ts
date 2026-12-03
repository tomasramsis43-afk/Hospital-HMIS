import type {FastifyInstance} from "fastify";
import {randomUUID} from "node:crypto";
import {database} from "../../infrastructure/database/client.js";
import {requireAuth} from "../auth/auth.routes.js";
type MedicationBody={code?:string;genericName?:string;brandName?:string;strength?:string;dosageForm?:string;unitName?:string};
type StockBody={medicationId?:string;lotNumber?:string;expiryDate?:string;quantity?:number;unitCostMinor?:number};
type PrescriptionBody={medicalDocumentId?:string};
type DispenseBody={prescriptionItemId?:string;stockLotId?:string;quantity?:number};
const allowed=(actor:{sub?:string;role?:string},roles:string[])=>!!actor.sub&&roles.includes(actor.role??"");
const roles=["system_admin","pharmacy","medical_records","medical_director","auditor"];
export async function registerPharmacyRoutes(app:FastifyInstance):Promise<void>{
 app.post<{Body:MedicationBody}>("/api/pharmacy/medications",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};if(!allowed(actor,["system_admin"]))return reply.code(403).send({error:"system_admin_required"});
  const b=request.body??{};if(!b.code?.trim()||!b.genericName?.trim()||!b.strength?.trim()||!b.dosageForm?.trim()||!b.unitName?.trim()||b.code.length>40)return reply.code(400).send({error:"invalid_medication"});
  const id=randomUUID();try{await database.batch([
   {sql:"INSERT INTO medications(id,code,generic_name,brand_name,strength,dosage_form,unit_name) VALUES(?,?,?,?,?,?,?)",args:[id,b.code.trim().toUpperCase(),b.genericName.trim(),b.brandName?.trim()??null,b.strength.trim(),b.dosageForm.trim(),b.unitName.trim()]},
   {sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub!,"pharmacy.medication_created","medication",id,JSON.stringify({code:b.code.trim().toUpperCase()})]}
  ],"write");return reply.code(201).send({id});}catch{return reply.code(409).send({error:"medication_code_exists"});}
 });
 app.get("/api/pharmacy/catalog",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};if(!allowed(actor,roles))return reply.code(403).send({error:"pharmacy_access_required"});
  const result=await database.execute("SELECT id,code,generic_name,brand_name,strength,dosage_form,unit_name FROM medications WHERE is_active=1 ORDER BY generic_name,brand_name");
  await audit(actor.sub!,"pharmacy.catalog_viewed","medication_catalog","all",{count:result.rows.length});return {items:result.rows};
 });
 app.post<{Body:StockBody}>("/api/pharmacy/stock-lots",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};if(!allowed(actor,["system_admin","pharmacy"]))return reply.code(403).send({error:"pharmacy_stock_access_required"});
  const b=request.body??{};if(!b.medicationId||!b.lotNumber?.trim()||!b.expiryDate||!/^\d{4}-\d{2}-\d{2}$/.test(b.expiryDate)||Number.isNaN(Date.parse(b.expiryDate+"T00:00:00Z"))||new Date(b.expiryDate+"T00:00:00Z").toISOString().slice(0,10)!==b.expiryDate||!Number.isSafeInteger(b.quantity)||!b.quantity||b.quantity<1||b.quantity>1000000||!Number.isSafeInteger(b.unitCostMinor??0)||(b.unitCostMinor??0)<0)return reply.code(400).send({error:"invalid_stock_lot"});
  if(b.expiryDate<new Date().toISOString().slice(0,10))return reply.code(400).send({error:"expired_lot_cannot_be_received"});
  const id=randomUUID();try{await database.batch([
   {sql:"INSERT INTO pharmacy_stock_lots(id,medication_id,lot_number,expiry_date,quantity_received,quantity_available,unit_cost_minor,received_by) VALUES(?,?,?,?,?,?,?,?)",args:[id,b.medicationId,b.lotNumber.trim(),b.expiryDate,b.quantity,b.quantity,b.unitCostMinor??0,actor.sub!]},
   {sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub!,"pharmacy.stock_received","stock_lot",id,JSON.stringify({medicationId:b.medicationId,quantity:b.quantity,expiryDate:b.expiryDate})]}
  ],"write");return reply.code(201).send({id,status:"received"});}catch{return reply.code(409).send({error:"lot_exists_or_medication_invalid"});}
 });
 app.get<{Params:{medicationId:string}}>("/api/pharmacy/medications/:medicationId/lots",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};if(!allowed(actor,roles))return reply.code(403).send({error:"pharmacy_access_required"});
  const result=await database.execute({sql:"SELECT id,lot_number,expiry_date,quantity_available FROM pharmacy_stock_lots WHERE medication_id=? AND quantity_available>0 AND expiry_date>=to_char(CURRENT_DATE,'YYYY-MM-DD') ORDER BY expiry_date ASC",args:[request.params.medicationId]});
  return {items:result.rows};
 });
 app.post<{Body:PrescriptionBody}>("/api/pharmacy/prescriptions",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};if(!allowed(actor,["system_admin","medical_records"]))return reply.code(403).send({error:"medical_records_staff_required"});
  const docId=request.body?.medicalDocumentId;if(!docId)return reply.code(400).send({error:"medical_document_required"});
  const d=await database.execute({sql:"SELECT id,patient_id,document_type,structured_content_json,(SELECT decision FROM medical_document_reviews r WHERE r.medical_document_id=medical_documents.id ORDER BY reviewed_at DESC LIMIT 1) AS latest_review FROM medical_documents WHERE id=?",args:[docId]});
  if(!d.rows.length)return reply.code(404).send({error:"medical_document_not_found"});
  const doc=d.rows[0] as Record<string,unknown>;if(doc.document_type!=="prescription")return reply.code(400).send({error:"document_is_not_a_prescription"});if(doc.latest_review!=="verified_transcription")return reply.code(409).send({error:"prescription_transcription_must_be_verified_first"});
  let parsed:unknown;try{parsed=JSON.parse(String(doc.structured_content_json));}catch{return reply.code(400).send({error:"invalid_prescription_content"});}
  const lines=(parsed as {items?:unknown})?.items;if(!Array.isArray(lines)||!lines.length||lines.length>40)return reply.code(400).send({error:"prescription_items_required"});
  const normalized:{medicationId:string;quantity:number;instructions:string}[]=[];
  for(const line of lines){const x=line as {medicationId?:unknown;quantity?:unknown;instructions?:unknown};if(typeof x?.medicationId!=="string"||!Number.isSafeInteger(x.quantity)||Number(x.quantity)<1||Number(x.quantity)>10000||typeof (x.instructions??"")!=="string")return reply.code(400).send({error:"invalid_prescription_item"});const med=await database.execute({sql:"SELECT id FROM medications WHERE id=? AND is_active=1",args:[x.medicationId]});if(!med.rows.length)return reply.code(400).send({error:"prescribed_medication_not_found"});normalized.push({medicationId:x.medicationId,quantity:Number(x.quantity),instructions:String(x.instructions??"").slice(0,500)});}
  const id=randomUUID();const statements=[{sql:"INSERT INTO pharmacy_prescriptions(id,medical_document_id,patient_id,created_by) VALUES(?,?,?,?)",args:[id,docId,doc.patient_id as string,actor.sub!]},...normalized.map(x=>({sql:"INSERT INTO pharmacy_prescription_items(id,prescription_id,medication_id,quantity_requested,instructions) VALUES(?,?,?,?,?)",args:[randomUUID(),id,x.medicationId,x.quantity,x.instructions]})),{sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub!,"pharmacy.prescription_queued","pharmacy_prescription",id,JSON.stringify({items:normalized.length})]}];
  try{await database.batch(statements,"write");return reply.code(201).send({id,status:"queued",items:normalized.length});}catch{return reply.code(409).send({error:"prescription_already_queued_or_invalid"});}
 });
 app.get("/api/pharmacy/worklist",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};if(!allowed(actor,roles))return reply.code(403).send({error:"pharmacy_access_required"});
  const result=await database.execute("SELECT p.id,p.status,p.created_at,pt.mrn,pt.full_name,md.source_document_date,md.id AS medical_document_id,(SELECT COUNT(*) FROM pharmacy_prescription_items i WHERE i.prescription_id=p.id) AS item_count FROM pharmacy_prescriptions p JOIN patients pt ON pt.id=p.patient_id JOIN medical_documents md ON md.id=p.medical_document_id WHERE p.status IN ('queued','partially_dispensed') ORDER BY p.created_at ASC LIMIT 200");
  await audit(actor.sub!,"pharmacy.worklist_viewed","pharmacy_worklist","open",{count:result.rows.length});return {items:result.rows};
 });
 app.get<{Params:{id:string}}>("/api/pharmacy/prescriptions/:id",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};if(!allowed(actor,roles))return reply.code(403).send({error:"pharmacy_access_required"});
  const p=await database.execute({sql:"SELECT p.id,p.status,p.created_at,pt.id AS patient_id,pt.mrn,pt.full_name FROM pharmacy_prescriptions p JOIN patients pt ON pt.id=p.patient_id WHERE p.id=?",args:[request.params.id]});if(!p.rows.length)return reply.code(404).send({error:"prescription_not_found"});
  const items=await database.execute({sql:"SELECT i.id,i.medication_id,i.quantity_requested,i.quantity_dispensed,i.instructions,i.status,m.code,m.generic_name,m.brand_name,m.strength,m.dosage_form,m.unit_name FROM pharmacy_prescription_items i JOIN medications m ON m.id=i.medication_id WHERE i.prescription_id=? ORDER BY m.generic_name",args:[request.params.id]});
  await audit(actor.sub!,"pharmacy.prescription_viewed","pharmacy_prescription",request.params.id,{items:items.rows.length});return {prescription:p.rows[0],items:items.rows};
 });
 app.post<{Body:DispenseBody}>("/api/pharmacy/dispenses",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};if(!allowed(actor,["system_admin","pharmacy"]))return reply.code(403).send({error:"pharmacy_staff_required"});
  const b=request.body??{};if(!b.prescriptionItemId||!b.stockLotId||!Number.isSafeInteger(b.quantity)||!b.quantity||b.quantity<1||b.quantity>10000)return reply.code(400).send({error:"invalid_dispense"});
  const id=randomUUID();try{await database.batch([
   {sql:"INSERT INTO pharmacy_dispenses(id,prescription_item_id,stock_lot_id,quantity,dispensed_by) VALUES(?,?,?,?,?)",args:[id,b.prescriptionItemId,b.stockLotId,b.quantity,actor.sub!]},
   {sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub!,"pharmacy.item_dispensed","pharmacy_dispense",id,JSON.stringify({prescriptionItemId:b.prescriptionItemId,stockLotId:b.stockLotId,quantity:b.quantity})]}
  ],"write");return reply.code(201).send({id,status:"dispensed"});}catch{return reply.code(409).send({error:"insufficient_stock_expired_lot_or_quantity_exceeded"});}
 });
 app.get<{Params:{id:string}}>("/api/pharmacy/prescriptions/:id/dispenses",{preHandler:requireAuth},async(request,reply)=>{
  const actor=request.user as {sub?:string;role?:string};if(!allowed(actor,roles))return reply.code(403).send({error:"pharmacy_access_required"});
  const result=await database.execute({sql:"SELECT d.id,d.quantity,d.dispensed_at,l.lot_number,l.expiry_date,m.generic_name,m.strength,u.display_name AS dispensed_by FROM pharmacy_dispenses d JOIN pharmacy_prescription_items i ON i.id=d.prescription_item_id JOIN pharmacy_stock_lots l ON l.id=d.stock_lot_id JOIN medications m ON m.id=i.medication_id JOIN users u ON u.id=d.dispensed_by WHERE i.prescription_id=? ORDER BY d.dispensed_at",args:[request.params.id]});
  await audit(actor.sub!,"pharmacy.dispenses_viewed","pharmacy_prescription",request.params.id,{count:result.rows.length});return {items:result.rows};
 });
 async function audit(actorId:string,action:string,type:string,id:string,metadata:Record<string,unknown>){await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actorId,action,type,id,JSON.stringify(metadata)]});}
}
