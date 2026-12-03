import type { FastifyInstance } from "fastify";
import { randomInt, randomUUID } from "node:crypto";
import { database } from "../../infrastructure/database/client.js";
import { requireAuth } from "../auth/auth.routes.js";
import { evaluateDiscountPolicy } from "../../shared/discount-policy.js";
import { env } from "../../config/env.js";
import { hospitalDate } from "../../shared/hospital-time.js";
import { allocateQueueNumber } from "../../shared/queue.js";
import { snapshotInvoiceCommission } from "../commission/commission.service.js";
import { postInvoiceCommissionAccrual } from "../accounting/accounting.service.js";

type CreateVisitBody = {
  patientId?: string; clinicId?: string; providerId?: string; serviceId?: string;
  discountAmountMinor?: number; discountReason?: string;
};
export async function registerReceptionRoutes(app: FastifyInstance): Promise<void> {
  app.post<{Body:CreateVisitBody}>("/api/reception/visits", {preHandler:requireAuth}, async (request, reply) => {
    const actor = request.user as {sub?:string;role?:string};
    if (!actor.sub || !["system_admin","reception"].includes(actor.role ?? "")) return reply.code(403).send({error:"forbidden"});
    const {patientId,clinicId,providerId,serviceId} = request.body ?? {};
    const discount = request.body?.discountAmountMinor ?? 0;
    const reason = request.body?.discountReason?.trim() ?? "";
    if (!patientId || !clinicId || !providerId || !serviceId || !Number.isSafeInteger(discount) || discount < 0 || (discount > 0 && reason.length < 3)) {
      return reply.code(400).send({error:"invalid_visit_data"});
    }

    const [patient,clinic,provider,service,user] = await Promise.all([
      database.execute({sql:"SELECT id FROM patients WHERE id=? AND status='active'",args:[patientId]}),
      database.execute({sql:"SELECT id FROM clinics WHERE id=? AND is_active=1",args:[clinicId]}),
      database.execute({sql:"SELECT id FROM providers WHERE id=? AND specialty_clinic_id=? AND is_active=1",args:[providerId,clinicId]}),
      database.execute({sql:"SELECT id,price_minor,currency_code FROM service_catalog WHERE id=? AND is_active=1",args:[serviceId]}),
      database.execute({sql:"SELECT discount_limit_minor,discount_limit_bps FROM users WHERE id=? AND is_active=1",args:[actor.sub]})
    ]);
    if (!patient.rows.length || !clinic.rows.length || !provider.rows.length || !service.rows.length || !user.rows.length) {
      return reply.code(404).send({error:"patient_clinic_provider_or_service_not_found"});
    }
    const price = Number(service.rows[0].price_minor);
    if(price<=0 || discount>=price) return reply.code(400).send({error:"zero_value_invoice_requires_authorized_compensation_workflow"});
    const policy=evaluateDiscountPolicy(price,discount,Number(user.rows[0].discount_limit_minor),Number(user.rows[0].discount_limit_bps));
    if (!policy.allowed) return reply.code(403).send({error:"discount_exceeds_user_limit",maximumDiscountMinor:policy.maximumDiscountMinor,requires_supervisor_approval:true});

    const visitId=randomUUID(), invoiceId=randomUUID();
    const visitNumber=`V-${Date.now()}-${randomInt(1000,9999)}`;
    const invoiceNumber=`INV-${Date.now()}-${randomInt(100,999)}`;
    const currency=String(service.rows[0].currency_code);
    const queueDate=hospitalDate(env.hospitalTimezone);
    const tx=await database.transaction("write");
    let queueNumber="";
    try{
      queueNumber=await allocateQueueNumber(tx,clinicId,queueDate);
      await tx.execute({sql:"INSERT INTO visits(id,visit_number,patient_id,clinic_id,provider_id,service_id,queue_number,queue_date,status,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)",args:[visitId,visitNumber,patientId,clinicId,providerId,serviceId,queueNumber,queueDate,"awaiting_payment",actor.sub]});
      await tx.execute({sql:"INSERT INTO invoices(id,invoice_number,visit_id,original_amount_minor,discount_amount_minor,final_amount_minor,currency_code,discount_reason,status,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)",args:[invoiceId,invoiceNumber,visitId,price,discount,price-discount,currency,discount?reason:null,"pending",actor.sub]});
      const shares=await snapshotInvoiceCommission(tx,{invoiceId,providerId,serviceId,clinicId,basisMinor:price-discount,onDate:queueDate});
      await postInvoiceCommissionAccrual(tx,{invoiceId,doctorShareMinor:shares.doctorShareMinor,currencyCode:currency,entryDate:queueDate,createdBy:actor.sub});
      await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"visit.created","visit",visitId,JSON.stringify({invoiceId,queueNumber,discountAmountMinor:discount})]});
      await tx.commit();
    }catch(error){
      await tx.rollback();
      app.log.error({err:error},"Reception visit creation failed");
      return reply.code(500).send({error:"visit_creation_failed"});
    }
    return reply.code(201).send({visitId,visitNumber,queueNumber,status:"awaiting_payment",invoice:{id:invoiceId,invoiceNumber,originalAmountMinor:price,discountAmountMinor:discount,finalAmountMinor:price-discount,currencyCode:currency,status:"pending"}});
  });

  app.get<{Params:{clinicId:string}}>("/api/clinics/:clinicId/queue",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","reception"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const clinic=await database.execute({sql:"SELECT id,name_ar,name_en FROM clinics WHERE id=? AND is_active=1",args:[request.params.clinicId]});
    if(!clinic.rows.length) return reply.code(404).send({error:"clinic_not_found"});
    const queueDate=hospitalDate(env.hospitalTimezone);
    const result=await database.execute({sql:`SELECT v.id AS visit_id,v.visit_number,v.queue_number,v.status,p.mrn,p.full_name AS patient_name,
      pr.display_name AS provider_name,s.name_ar AS service_name,v.created_at
      FROM visits v JOIN patients p ON p.id=v.patient_id JOIN providers pr ON pr.id=v.provider_id
      JOIN service_catalog s ON s.id=v.service_id
      WHERE v.clinic_id=? AND v.queue_date=? AND v.status='paid_waiting'
      ORDER BY v.queue_number ASC LIMIT 200`,args:[request.params.clinicId,queueDate]});
    await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"clinic.queue_viewed","clinic",request.params.clinicId,JSON.stringify({queueDate,count:result.rows.length})]});
    return {clinic:clinic.rows[0],queueDate,items:result.rows};
  });

  app.get("/api/reception/pending-payment", {preHandler:requireAuth}, async (request, reply) => {
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","reception","cashier","auditor"].includes(actor.role ?? "")) return reply.code(403).send({error:"forbidden"});
    const result=await database.execute(`SELECT v.id AS visit_id,v.visit_number,v.queue_number,p.mrn,p.full_name AS patient_name,c.name_ar AS clinic_name,pr.display_name AS provider_name,s.name_ar AS service_name,i.id AS invoice_id,i.invoice_number,i.original_amount_minor,i.discount_amount_minor,i.final_amount_minor,i.currency_code,i.discount_reason
      FROM visits v JOIN patients p ON p.id=v.patient_id JOIN clinics c ON c.id=v.clinic_id JOIN providers pr ON pr.id=v.provider_id JOIN service_catalog s ON s.id=v.service_id JOIN invoices i ON i.visit_id=v.id
      WHERE v.status='awaiting_payment' AND i.status='pending' ORDER BY v.created_at ASC LIMIT 100`);
    await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"cashier_worklist.viewed","invoice_worklist",actor.sub,JSON.stringify({count:result.rows.length})]});
    return {items:result.rows};
  });
}
