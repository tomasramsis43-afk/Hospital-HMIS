import type { FastifyInstance } from "fastify";
import { randomInt, randomUUID } from "node:crypto";
import { database } from "../../infrastructure/database/client.js";
import { requireAuth } from "../auth/auth.routes.js";
import { calculateRefundableBalance } from "../../shared/refund-policy.js";
import { postRefundPaid, postRefundCommissionReversal } from "../accounting/accounting.service.js";
import { env } from "../../config/env.js";
import { hospitalDate } from "../../shared/hospital-time.js";

type RequestBody={invoiceId?:string;paymentId?:string;amountMinor?:number;reason?:string};
type ApprovalBody={decision?:"approved"|"rejected";note?:string};
type ExecuteBody={refundRequestId?:string;method?:"cash"|"card"|"bank_transfer"|"other";receiptBookId?:string;idempotencyKey?:string};

export async function registerRefundRoutes(app:FastifyInstance):Promise<void>{
  app.post<{Body:RequestBody}>("/api/refunds/requests",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","reception"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const {invoiceId,paymentId,amountMinor,reason}=request.body??{};
    if(!invoiceId || !paymentId || !Number.isSafeInteger(amountMinor) || (amountMinor??0)<=0 || !reason?.trim() || reason.trim().length<3) return reply.code(400).send({error:"invalid_refund_request"});
    const tx=await database.transaction("write");
    try{
      const source=await tx.execute({sql:`SELECT i.id AS invoice_id,i.status AS invoice_status,i.service_case_id,p.id AS payment_id,p.amount_minor,p.reversal_waiver_id,v.status AS visit_status
        FROM invoices i JOIN payments p ON p.invoice_id=i.id JOIN visits v ON v.id=i.visit_id
        WHERE i.id=? AND p.id=?`,args:[invoiceId,paymentId]});
      if(!source.rows.length){await tx.rollback();return reply.code(404).send({error:"paid_invoice_or_payment_not_found"});}
      if(source.rows[0].invoice_status==="void"){await tx.rollback();return reply.code(409).send({error:"invoice_void"});}
      if(source.rows[0].reversal_waiver_id){await tx.rollback();return reply.code(409).send({error:"payment_reversed_by_doctor_waiver"});}
      if(source.rows[0].service_case_id){await tx.rollback();return reply.code(409).send({error:"service_case_refund_requires_settlement"});}
      // Reserve amounts from every non-rejected request, not only payouts already executed.
      // This prevents multiple pending requests from collectively exceeding the original payment.
      const reserved=await tx.execute({sql:"SELECT COALESCE(SUM(requested_amount_minor),0) AS total FROM refund_requests WHERE original_payment_id=? AND status IN ('requested','pending_review','approved','paid')",args:[paymentId]});
      const outstanding=calculateRefundableBalance(Number(source.rows[0].amount_minor),Number(reserved.rows[0]?.total??0));
      if(amountMinor!>outstanding){await tx.rollback();return reply.code(409).send({error:"refund_exceeds_remaining_payment",remainingRefundableMinor:outstanding});}
      const requiresClinical= ["in_consultation","completed"].includes(String(source.rows[0].visit_status));
      const id=randomUUID();
      await tx.execute({sql:"INSERT INTO refund_requests(id,invoice_id,original_payment_id,requested_amount_minor,reason,requested_by,status) VALUES(?,?,?,?,?,?,?)",args:[id,invoiceId,paymentId,amountMinor!,reason.trim(),actor.sub,requiresClinical?"pending_review":"requested"]});
      await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"refund.requested","refund_request",id,JSON.stringify({invoiceId,paymentId,amountMinor,requiresClinical})]});
      await tx.commit();
      return reply.code(201).send({id,status:requiresClinical?"pending_review":"requested",amountMinor,requiresClinicalReview:requiresClinical});
    }catch(error){await tx.rollback();app.log.error({err:error},"Refund request failed");return reply.code(500).send({error:"refund_request_failed"});}
  });

  app.post<{Params:{id:string};Body:ApprovalBody}>("/api/refunds/:id/approve",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["finance","medical_director"].includes(actor.role??"")) return reply.code(403).send({error:"independent_approval_role_required"});
    const decision=request.body?.decision;
    if(!["approved","rejected"].includes(decision??"")) return reply.code(400).send({error:"invalid_decision"});
    const tx=await database.transaction("write");
    try{
      const refund=await tx.execute({sql:"SELECT id,status,requested_amount_minor,invoice_id FROM refund_requests WHERE id=?",args:[request.params.id]});
      if(!refund.rows.length){await tx.rollback();return reply.code(404).send({error:"refund_not_found"});}
      if(!["requested","pending_review"].includes(String(refund.rows[0].status))){await tx.rollback();return reply.code(409).send({error:"refund_not_awaiting_approval"});}
      await tx.execute({sql:"INSERT INTO refund_approvals(id,refund_request_id,approver_user_id,approval_role,decision,note) VALUES(?,?,?,?,?,?)",args:[randomUUID(),request.params.id,actor.sub,actor.role!,decision!,request.body?.note?.trim()??null]});
      if(decision==="rejected"){
        await tx.execute({sql:"UPDATE refund_requests SET status='rejected',approved_by=? WHERE id=?",args:[actor.sub,request.params.id]});
      }else{
        const count=await tx.execute({sql:"SELECT approval_role FROM refund_approvals WHERE refund_request_id=? AND decision='approved'",args:[request.params.id]});
        const roles=new Set(count.rows.map(row=>String(row.approval_role)));
        const ready=refund.rows[0].status==="pending_review" ? roles.has("finance") && roles.has("medical_director") : roles.has("finance");
        if(ready){
          await tx.execute({sql:"UPDATE refund_requests SET status='approved',approved_amount_minor=requested_amount_minor,approved_by=? WHERE id=?",args:[actor.sub,request.params.id]});
        }
      }
      await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"refund.reviewed","refund_request",request.params.id,JSON.stringify({decision,role:actor.role})]});
      await tx.commit();
      return {status:decision==="rejected"?"rejected":"approval_recorded"};
    }catch(error){await tx.rollback();app.log.error({err:error},"Refund approval failed");return reply.code(409).send({error:"approval_conflict_or_failure"});}
  });

  app.post<{Body:ExecuteBody}>("/api/refunds/execute",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","cashier"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const {refundRequestId,method,receiptBookId,idempotencyKey}=request.body??{};
    if(!refundRequestId || !receiptBookId || !["cash","card","bank_transfer","other"].includes(method??"") || !idempotencyKey || idempotencyKey.length<12 || idempotencyKey.length>128) return reply.code(400).send({error:"invalid_refund_execution"});
    const tx=await database.transaction("write");
    try{
      const duplicate=await tx.execute({sql:"SELECT id FROM refund_payments WHERE idempotency_key=?",args:[idempotencyKey]});
      if(duplicate.rows.length){await tx.rollback();return {status:"already_processed",refundPaymentId:duplicate.rows[0].id};}
      const refund=await tx.execute({sql:`SELECT rr.id,rr.invoice_id,rr.original_payment_id,rr.approved_amount_minor,rr.status,i.currency_code,
        (SELECT s.code FROM visits v JOIN service_catalog s ON s.id=v.service_id WHERE v.id=i.visit_id) AS service_code
        FROM refund_requests rr JOIN invoices i ON i.id=rr.invoice_id WHERE rr.id=?`,args:[refundRequestId]});
      if(!refund.rows.length || refund.rows[0].status!=="approved"){await tx.rollback();return reply.code(409).send({error:"refund_not_approved"});}
      const shift=await tx.execute({sql:"SELECT id,currency_code FROM cashier_shifts WHERE cashier_user_id=? AND status='open' LIMIT 1",args:[actor.sub]});
      if(!shift.rows.length){await tx.rollback();return reply.code(409).send({error:"open_cashier_shift_required"});}
      const shiftId=String(shift.rows[0].id);
      if(String(shift.rows[0].currency_code)!==String(refund.rows[0].currency_code)){await tx.rollback();return reply.code(409).send({error:"shift_currency_mismatch"});}
      const paid=await tx.execute({sql:"SELECT COALESCE(SUM(amount_minor),0) AS total FROM refund_payments WHERE refund_request_id IN (SELECT id FROM refund_requests WHERE original_payment_id=?)",args:[refund.rows[0].original_payment_id]});
      const original=await tx.execute({sql:"SELECT amount_minor FROM payments WHERE id=?",args:[refund.rows[0].original_payment_id]});
      const amount=Number(refund.rows[0].approved_amount_minor);
      if(!original.rows.length || Number(paid.rows[0]?.total??0)+amount>Number(original.rows[0].amount_minor)){await tx.rollback();return reply.code(409).send({error:"refund_exceeds_remaining_payment"});}
      const book=await tx.execute({sql:"SELECT id,sequence_from,sequence_to,last_used_sequence,assigned_to,status FROM receipt_books WHERE id=?",args:[receiptBookId]});
      if(!book.rows.length || book.rows[0].status!=="active" || (book.rows[0].assigned_to!==actor.sub && actor.role!=="system_admin")){await tx.rollback();return reply.code(403).send({error:"payout_book_not_assigned_or_active"});}
      const last=book.rows[0].last_used_sequence===null?Number(book.rows[0].sequence_from)-1:Number(book.rows[0].last_used_sequence);
      const next=last+1;
      if(next>Number(book.rows[0].sequence_to)){await tx.rollback();return reply.code(409).send({error:"payout_book_exhausted"});}
      await tx.execute({sql:"UPDATE receipt_books SET last_used_sequence=? WHERE id=? AND status='active' AND COALESCE(last_used_sequence,sequence_from-1)=?",args:[next,receiptBookId,last]});
      const id=randomUUID(), refundNumber=`RFN-${Date.now()}-${randomInt(1000,9999)}`;
      await tx.execute({sql:"INSERT INTO refund_payments(id,refund_request_id,amount_minor,method,cashier_user_id,idempotency_key,receipt_book_id,physical_receipt_sequence,cashier_shift_id) VALUES(?,?,?,?,?,?,?,?,?)",args:[id,refundRequestId,amount,method!,actor.sub,idempotencyKey,receiptBookId,next,shiftId]});
      await tx.execute({sql:"UPDATE refund_requests SET status='paid' WHERE id=? AND status='approved'",args:[refundRequestId]});
      const totals=await tx.execute({sql:"SELECT p.amount_minor,COALESCE(SUM(rp.amount_minor),0) AS refunded FROM payments p LEFT JOIN refund_payments rp ON rp.refund_request_id IN (SELECT id FROM refund_requests WHERE original_payment_id=p.id) WHERE p.id=? GROUP BY p.id",args:[refund.rows[0].original_payment_id]});
      const invoiceStatus=Number(totals.rows[0].refunded)>=Number(totals.rows[0].amount_minor)?"refunded":"partially_refunded";
      await tx.execute({sql:"UPDATE invoices SET status=? WHERE id=?",args:[invoiceStatus,refund.rows[0].invoice_id]});
      if(invoiceStatus==="refunded") await tx.execute({sql:"UPDATE visits SET status='cancelled' WHERE id=(SELECT visit_id FROM invoices WHERE id=?) AND status='paid_waiting'",args:[refund.rows[0].invoice_id]});
      await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"refund.paid","refund_payment",id,JSON.stringify({refundRequestId,amountMinor:amount,receiptBookId,physicalReceiptSequence:next,cashierShiftId:shiftId})]});
      await postRefundPaid(tx,{refundPaymentId:id,amountMinor:amount,method:method!,currencyCode:String(refund.rows[0].currency_code),entryDate:hospitalDate(env.hospitalTimezone),createdBy:actor.sub,serviceCode:refund.rows[0].service_code===null?null:String(refund.rows[0].service_code),isServiceCase:false});
      await postRefundCommissionReversal(tx,{invoiceId:String(refund.rows[0].invoice_id),refundPaymentId:id,currencyCode:String(refund.rows[0].currency_code),entryDate:hospitalDate(env.hospitalTimezone),createdBy:actor.sub});
      await tx.commit();
      // The patient-facing response omits internal payout book and paper sequence.
      return reply.code(201).send({status:"paid",refundNumber,amountMinor:amount,method,refundedAt:new Date().toISOString()});
    }catch(error){await tx.rollback();app.log.error({err:error},"Refund execution failed");return reply.code(409).send({error:"refund_execution_failed"});}
  });

  app.get("/api/refunds/eligible",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","reception","finance"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const result=await database.execute(`SELECT i.id AS invoice_id,i.invoice_number,p.id AS payment_id,p.payment_number,p.amount_minor,p.currency_code,
      (SELECT COALESCE(SUM(rp.amount_minor),0) FROM refund_payments rp JOIN refund_requests rr ON rr.id=rp.refund_request_id WHERE rr.original_payment_id=p.id) AS refunded_minor,
      v.status AS visit_status,paypatient.full_name AS patient_name,paypatient.mrn
      FROM invoices i JOIN payments p ON p.invoice_id=i.id JOIN visits v ON v.id=i.visit_id JOIN patients paypatient ON paypatient.id=v.patient_id
      WHERE i.status IN ('paid','partially_refunded') AND i.service_case_id IS NULL AND p.reversal_waiver_id IS NULL ORDER BY p.collected_at DESC LIMIT 100`);
    await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"refund_eligible_list.viewed","refund_worklist",actor.sub,JSON.stringify({count:result.rows.length})]});
    return {items:result.rows.filter(row=>Number(row.refunded_minor)<Number(row.amount_minor)).map(row=>({...row,remaining_refundable_minor:Number(row.amount_minor)-Number(row.refunded_minor)}))};
  });

  app.get("/api/refunds/queue",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","finance","medical_director","cashier","reception"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const result=await database.execute(`SELECT rr.id,rr.invoice_id,rr.original_payment_id,rr.requested_amount_minor,rr.approved_amount_minor,rr.reason,rr.status,rr.created_at,
      p.full_name AS patient_name,p.mrn,i.invoice_number,
      (SELECT group_concat(approval_role,',') FROM refund_approvals ra WHERE ra.refund_request_id=rr.id AND ra.decision='approved') AS approved_roles
      FROM refund_requests rr JOIN invoices i ON i.id=rr.invoice_id JOIN visits v ON v.id=i.visit_id JOIN patients p ON p.id=v.patient_id
      WHERE rr.status IN ('requested','pending_review','approved') ORDER BY rr.created_at ASC LIMIT 150`);
    await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"refund_queue.viewed","refund_worklist",actor.sub,JSON.stringify({count:result.rows.length})]});
    return {items:result.rows};
  });
}
