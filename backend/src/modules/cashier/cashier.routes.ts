import type { FastifyInstance } from "fastify";
import type { Row } from "../../infrastructure/database/client.js";
import { randomUUID } from "node:crypto";
import { newReceiptNumber } from "../../shared/receipt-number.js";
import { database } from "../../infrastructure/database/client.js";
import { requireAuth } from "../auth/auth.routes.js";
import { ConflictError } from "../../shared/errors.js";
import { remainingMinor } from "../../shared/service-case-policy.js";
import { postPaymentCollected } from "../accounting/accounting.service.js";
import { env } from "../../config/env.js";
import { hospitalDate } from "../../shared/hospital-time.js";

type PaymentBody={invoiceId?:string;amountMinor?:number;method?:"cash"|"card"|"bank_transfer"|"other";receiptBookId?:string;idempotencyKey?:string};
const paymentMethods=["cash","card","bank_transfer","other"];
const receiptSelect=`SELECT pay.payment_number,pay.amount_minor,pay.currency_code,pay.method,pay.collected_at,
  p.full_name AS patient_name,p.mrn,v.visit_number,v.queue_number,c.name_ar AS clinic_name,pr.display_name AS provider_name,s.name_ar AS service_name,
  i.invoice_number,i.original_amount_minor,i.discount_amount_minor,i.final_amount_minor,i.id AS invoice_id,sc.case_number,
  (SELECT COALESCE(SUM(p2.amount_minor),0) FROM payments p2 WHERE p2.invoice_id=pay.invoice_id AND p2.seq<=pay.seq) AS paid_to_date_minor
  FROM payments pay JOIN invoices i ON i.id=pay.invoice_id JOIN visits v ON v.id=i.visit_id JOIN patients p ON p.id=v.patient_id
  JOIN clinics c ON c.id=v.clinic_id JOIN providers pr ON pr.id=v.provider_id JOIN service_catalog s ON s.id=v.service_id
  LEFT JOIN service_cases sc ON sc.id=i.service_case_id`;

function patientReceipt(row:Row){
  const finalMinor=Number(row.final_amount_minor);
  const paidToDate=Number(row.paid_to_date_minor);
  return {status:"paid",receiptNumber:row.payment_number,amountMinor:Number(row.amount_minor),currencyCode:row.currency_code,method:row.method,paidAt:row.collected_at,
    patient:{name:row.patient_name,mrn:row.mrn},visit:{number:row.visit_number,queueNumber:row.queue_number,clinic:row.clinic_name,provider:row.provider_name,service:row.service_name},
    invoice:{number:row.invoice_number,originalAmountMinor:Number(row.original_amount_minor),discountAmountMinor:Number(row.discount_amount_minor),finalAmountMinor:finalMinor},
    paidToDateMinor:paidToDate,remainingMinor:remainingMinor(finalMinor,paidToDate),
    serviceCaseNumber:row.case_number===null?null:Number(row.case_number)};
}

export async function registerCashierRoutes(app:FastifyInstance):Promise<void>{
  app.post<{Body:PaymentBody}>("/api/cashier/payments",{preHandler:requireAuth,config:{rateLimit:{max:30,timeWindow:"1 minute"}}},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","cashier"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const {invoiceId,amountMinor,method,receiptBookId,idempotencyKey}=request.body??{};
    if(!invoiceId || !receiptBookId || typeof amountMinor!=="number" || !Number.isSafeInteger(amountMinor) || amountMinor<=0 || !paymentMethods.includes(method??"") || !idempotencyKey || idempotencyKey.length<12 || idempotencyKey.length>128){
      return reply.code(400).send({error:"invalid_payment_data"});
    }
    const tx=await database.transaction("write");
    try{
      const duplicate=await tx.execute({sql:"SELECT invoice_id,amount_minor,payment_number FROM payments WHERE idempotency_key=?",args:[idempotencyKey]});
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
      const invoice=await tx.execute({sql:`SELECT i.id,i.visit_id,i.final_amount_minor,i.paid_amount_minor,i.currency_code,i.status,i.service_case_id,
        (SELECT s.code FROM visits v JOIN service_catalog s ON s.id=v.service_id WHERE v.id=i.visit_id) AS service_code
        FROM invoices i WHERE i.id=?`,args:[invoiceId]});
      if(!invoice.rows.length){await tx.rollback();return reply.code(404).send({error:"invoice_not_found"});}
      const row=invoice.rows[0];
      const finalMinor=Number(row.final_amount_minor);
      const outstanding=remainingMinor(finalMinor,Number(row.paid_amount_minor));
      const isCase=row.service_case_id!==null;
      if(row.status!=="pending" || finalMinor<=0){await tx.rollback();return reply.code(409).send({error:"invoice_not_payable_or_amount_mismatch"});}
      const shift=await tx.execute({sql:"SELECT id,currency_code FROM cashier_shifts WHERE cashier_user_id=? AND status='open' LIMIT 1",args:[actor.sub]});
      if(!shift.rows.length){await tx.rollback();return reply.code(409).send({error:"open_cashier_shift_required"});}
      const shiftId=String(shift.rows[0].id);
      if(String(shift.rows[0].currency_code)!==String(row.currency_code)){await tx.rollback();return reply.code(409).send({error:"shift_currency_mismatch"});}
      if(isCase ? amountMinor>outstanding : amountMinor!==finalMinor){
        await tx.rollback();
        return reply.code(409).send({error:isCase?"amount_exceeds_remaining_balance":"invoice_not_payable_or_amount_mismatch",remainingMinor:outstanding});
      }
      const book=await tx.execute({sql:"SELECT id,sequence_from,sequence_to,last_used_sequence,assigned_to,status FROM receipt_books WHERE id=?",args:[receiptBookId]});
      if(!book.rows.length || book.rows[0].status!=="active" || (book.rows[0].assigned_to!==actor.sub && actor.role!=="system_admin")){await tx.rollback();return reply.code(403).send({error:"receipt_book_not_assigned_or_inactive"});}
      const last=book.rows[0].last_used_sequence===null?Number(book.rows[0].sequence_from)-1:Number(book.rows[0].last_used_sequence);
      const next=last+1;
      if(next>Number(book.rows[0].sequence_to)){await tx.rollback();return reply.code(409).send({error:"receipt_book_exhausted"});}
      const bookUpdate=await tx.execute({sql:"UPDATE receipt_books SET last_used_sequence=? WHERE id=? AND status='active' AND COALESCE(last_used_sequence,sequence_from-1)=?",args:[next,receiptBookId,last]});
      if(bookUpdate.rowsAffected!==1) throw new ConflictError("receipt_book_sequence_conflict");
      const paymentId=randomUUID();
      const receiptNumber=newReceiptNumber();
      await tx.execute({sql:"INSERT INTO payments(id,payment_number,invoice_id,amount_minor,currency_code,method,cashier_user_id,receipt_book_id,physical_receipt_sequence,idempotency_key,cashier_shift_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)",args:[paymentId,receiptNumber,invoiceId,amountMinor,row.currency_code,method!,actor.sub,receiptBookId,next,idempotencyKey,shiftId]});
      const invoiceUpdate=await tx.execute({sql:`UPDATE invoices SET paid_amount_minor=paid_amount_minor+?,
        status=CASE WHEN paid_amount_minor+?=final_amount_minor THEN 'paid' ELSE 'pending' END
        WHERE id=? AND status='pending' AND paid_amount_minor+?<=final_amount_minor`,args:[amountMinor,amountMinor,invoiceId,amountMinor]});
      if(invoiceUpdate.rowsAffected!==1) throw new ConflictError("invoice_state_transition_conflict");
      if(isCase){
        await tx.execute({sql:`UPDATE visits SET status='paid_waiting' WHERE id=(
          SELECT s.visit_id FROM service_case_sessions s JOIN visits v ON v.id=s.visit_id
          WHERE s.case_id=? AND v.status='awaiting_payment' ORDER BY s.session_number DESC LIMIT 1)`,args:[row.service_case_id]});
      }else{
        const visitUpdate=await tx.execute({sql:"UPDATE visits SET status='paid_waiting' WHERE id=? AND status='awaiting_payment'",args:[row.visit_id]});
        if(visitUpdate.rowsAffected!==1) throw new ConflictError("visit_state_transition_conflict");
      }
      await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"payment.collected","payment",paymentId,JSON.stringify({invoiceId,amountMinor,method,receiptBookId,physicalReceiptSequence:next,serviceCaseId:row.service_case_id,cashierShiftId:shiftId})]});
      await postPaymentCollected(tx,{paymentId,invoiceId,amountMinor,method:method!,currencyCode:String(row.currency_code),entryDate:hospitalDate(env.hospitalTimezone),createdBy:actor.sub,serviceCode:row.service_code===null?null:String(row.service_code),isServiceCase:isCase});
      const saved=await tx.execute({sql:receiptSelect+" WHERE pay.id=?",args:[paymentId]});
      await tx.commit();
      return reply.code(201).send(patientReceipt(saved.rows[0]));
    }catch(error){
      await tx.rollback();
      app.log.error({err:error},"Cashier payment transaction failed");
      if(error instanceof ConflictError) return reply.code(409).send({error:"payment_processing_conflict"});
      return reply.code(500).send({error:"payment_internal_error"});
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
