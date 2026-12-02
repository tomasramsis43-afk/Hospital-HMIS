import type { FastifyInstance } from "fastify";
import { randomInt, randomUUID } from "node:crypto";
import { database } from "../../infrastructure/database/client.js";
import { requireAuth } from "../auth/auth.routes.js";

type PaymentBody={invoiceId?:string;amountMinor?:number;method?:"cash"|"card"|"bank_transfer"|"other";receiptBookId?:string;idempotencyKey?:string};
const receiptSelect=`SELECT pay.payment_number,pay.amount_minor,pay.currency_code,pay.method,pay.collected_at,
  p.full_name AS patient_name,p.mrn,v.visit_number,v.queue_number,c.name_ar AS clinic_name,pr.display_name AS provider_name,s.name_ar AS service_name,
  i.invoice_number,i.original_amount_minor,i.discount_amount_minor,i.final_amount_minor,i.id AS invoice_id
  FROM payments pay JOIN invoices i ON i.id=pay.invoice_id JOIN visits v ON v.id=i.visit_id JOIN patients p ON p.id=v.patient_id
  JOIN clinics c ON c.id=v.clinic_id JOIN providers pr ON pr.id=v.provider_id JOIN service_catalog s ON s.id=v.service_id`;
function patientReceipt(row:any){
  return {status:"paid",receiptNumber:row.payment_number,amountMinor:Number(row.amount_minor),currencyCode:row.currency_code,method:row.method,paidAt:row.collected_at,
    patient:{name:row.patient_name,mrn:row.mrn},visit:{number:row.visit_number,queueNumber:row.queue_number,clinic:row.clinic_name,provider:row.provider_name,service:row.service_name},
    invoice:{number:row.invoice_number,originalAmountMinor:Number(row.original_amount_minor),discountAmountMinor:Number(row.discount_amount_minor),finalAmountMinor:Number(row.final_amount_minor)}};
}
export async function registerCashierRoutes(app:FastifyInstance):Promise<void>{
  app.get("/api/cashier/receipt-books",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","cashier"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const result=actor.role==="system_admin"
      ? await database.execute("SELECT id,book_code,sequence_from,sequence_to,last_used_sequence,status FROM receipt_books WHERE status='active' ORDER BY book_code")
      : await database.execute({sql:"SELECT id,book_code,sequence_from,sequence_to,last_used_sequence,status FROM receipt_books WHERE status='active' AND assigned_to=? ORDER BY book_code",args:[actor.sub]});
    return {items:result.rows};
  });

  app.post<{Body:PaymentBody}>("/api/cashier/payments",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","cashier"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const {invoiceId,amountMinor,method,receiptBookId,idempotencyKey}=request.body??{};
    if(!invoiceId || !receiptBookId || !Number.isSafeInteger(amountMinor) || (amountMinor??0)<=0 || !["cash","card","bank_transfer","other"].includes(method??"") || !idempotencyKey || idempotencyKey.length<12 || idempotencyKey.length>128){
      return reply.code(400).send({error:"invalid_payment_data"});
    }
    const tx=await database.transaction("write");
    try{
      const duplicate=await tx.execute({sql:`SELECT pay.invoice_id,pay.amount_minor,pay.payment_number FROM payments pay WHERE pay.idempotency_key=?`,args:[idempotencyKey]});
      if(duplicate.rows.length){
        const prior=duplicate.rows[0];
        if(prior.invoice_id!==invoiceId || Number(prior.amount_minor)!==amountMinor){
          await tx.rollback();return reply.code(409).send({error:"idempotency_key_reused_with_different_payment"});
        }
        const details=await tx.execute({sql:receiptSelect+" WHERE pay.payment_number=?",args:[prior.payment_number]});
        if(!details.rows.length) throw new Error("idempotent_payment_receipt_missing");
        await tx.rollback();
        return patientReceipt(details.rows[0]);
      }
      const invoice=await tx.execute({sql:`SELECT i.id,i.invoice_number,i.original_amount_minor,i.discount_amount_minor,i.final_amount_minor,i.currency_code,i.status,v.id AS visit_id,v.visit_number,v.queue_number,p.mrn,p.full_name AS patient_name,c.name_ar AS clinic_name,pr.display_name AS provider_name,s.name_ar AS service_name
        FROM invoices i JOIN visits v ON v.id=i.visit_id JOIN patients p ON p.id=v.patient_id JOIN clinics c ON c.id=v.clinic_id JOIN providers pr ON pr.id=v.provider_id JOIN service_catalog s ON s.id=v.service_id WHERE i.id=?`,args:[invoiceId]});
      if(!invoice.rows.length){await tx.rollback();return reply.code(404).send({error:"invoice_not_found"});}
      const row=invoice.rows[0];
      if(row.status!=="pending" || Number(row.final_amount_minor)!==amountMinor || Number(row.final_amount_minor)<=0){await tx.rollback();return reply.code(409).send({error:"invoice_not_payable_or_amount_mismatch"});}
      const book=await tx.execute({sql:"SELECT id,sequence_from,sequence_to,last_used_sequence,assigned_to,status FROM receipt_books WHERE id=?",args:[receiptBookId]});
      if(!book.rows.length || book.rows[0].status!=="active" || (book.rows[0].assigned_to!==actor.sub && actor.role!=="system_admin")){await tx.rollback();return reply.code(403).send({error:"receipt_book_not_assigned_or_inactive"});}
      const last=book.rows[0].last_used_sequence===null?Number(book.rows[0].sequence_from)-1:Number(book.rows[0].last_used_sequence);
      const next=last+1;
      if(next>Number(book.rows[0].sequence_to)){await tx.rollback();return reply.code(409).send({error:"receipt_book_exhausted"});}
      const bookUpdate=await tx.execute({sql:"UPDATE receipt_books SET last_used_sequence=? WHERE id=? AND status='active' AND COALESCE(last_used_sequence,sequence_from-1)=?",args:[next,receiptBookId,last]});
      if(bookUpdate.rowsAffected!==1) throw new Error("receipt_book_sequence_conflict");
      const paymentId=randomUUID();
      const receiptNumber=`RCT-${Date.now()}-${randomInt(1000,9999)}`;
      await tx.execute({sql:"INSERT INTO payments(id,payment_number,invoice_id,amount_minor,currency_code,method,cashier_user_id,receipt_book_id,physical_receipt_sequence,idempotency_key) VALUES(?,?,?,?,?,?,?,?,?,?)",args:[paymentId,receiptNumber,invoiceId,amountMinor,row.currency_code,method!,actor.sub,receiptBookId,next,idempotencyKey]});
      const invoiceUpdate=await tx.execute({sql:"UPDATE invoices SET status='paid' WHERE id=? AND status='pending'",args:[invoiceId]});
      if(invoiceUpdate.rowsAffected!==1) throw new Error("invoice_state_transition_conflict");
      const visitUpdate=await tx.execute({sql:"UPDATE visits SET status='paid_waiting' WHERE id=? AND status='awaiting_payment'",args:[row.visit_id]});
      if(visitUpdate.rowsAffected!==1) throw new Error("visit_state_transition_conflict");
      await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"payment.collected","payment",paymentId,JSON.stringify({invoiceId,amountMinor,method,receiptBookId,physicalReceiptSequence:next})]});
      await tx.commit();
      return reply.code(201).send({status:"paid",receiptNumber,amountMinor,currencyCode:row.currency_code,method,paidAt:new Date().toISOString(),
        patient:{name:row.patient_name,mrn:row.mrn},visit:{number:row.visit_number,queueNumber:row.queue_number,clinic:row.clinic_name,provider:row.provider_name,service:row.service_name},
        invoice:{number:row.invoice_number,originalAmountMinor:Number(row.original_amount_minor),discountAmountMinor:Number(row.discount_amount_minor),finalAmountMinor:Number(row.final_amount_minor)}});
    }catch(error){
      await tx.rollback();app.log.error({err:error},"Cashier payment transaction failed");
      return reply.code(409).send({error:"payment_processing_conflict"});
    }
  });

  app.get<{Params:{receiptNumber:string}}>("/api/cashier/receipts/:receiptNumber",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","cashier","auditor"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const result=await database.execute({sql:receiptSelect+" WHERE pay.payment_number=?",args:[request.params.receiptNumber]});
    if(!result.rows.length) return reply.code(404).send({error:"receipt_not_found"});
    await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"payment.receipt_reprinted","payment_receipt",request.params.receiptNumber,JSON.stringify({})]});
    return patientReceipt(result.rows[0]);
  });
}
