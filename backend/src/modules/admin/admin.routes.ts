import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { randomUUID } from "node:crypto";
import { database } from "../../infrastructure/database/client.js";
import { hashPassword, requireAuth } from "../auth/auth.routes.js";

async function requireAdmin(request:FastifyRequest,reply:FastifyReply):Promise<void>{
  await requireAuth(request);
  const user=request.user as {role?:string};
  if(user.role!=="system_admin") await reply.code(403).send({error:"system_admin_required"});
}
const roles=["system_admin","emergency","medical_director","reception","cashier","medical_records","lab","radiology","pharmacy","finance","auditor"] as const;

export async function registerAdminRoutes(app:FastifyInstance):Promise<void>{
  app.get("/api/admin/users",{preHandler:requireAdmin},async(request,reply)=>{
    const result=await database.execute("SELECT id,username,display_name,role,is_active,failed_login_count,locked_until,created_at,discount_limit_minor,discount_limit_bps FROM users ORDER BY created_at DESC LIMIT 500");
    return {items:result.rows};
  });

  app.patch<{Params:{id:string};Body:{isActive?:boolean}}>("/api/admin/users/:id/status",{preHandler:requireAdmin},async(request,reply)=>{
    const actor=request.user as {sub?:string};
    const targetId=request.params.id;
    const isActive=request.body?.isActive;
    if(typeof isActive!=="boolean") return reply.code(400).send({error:"is_active_boolean_required"});
    if(targetId===actor.sub && !isActive) return reply.code(409).send({error:"cannot_deactivate_current_account"});
    const tx=await database.transaction("write");
    try{
      const target=await tx.execute({sql:"SELECT id,role,is_active FROM users WHERE id=?",args:[targetId]});
      if(!target.rows.length){await tx.rollback();return reply.code(404).send({error:"user_not_found"});}
      if(Number(target.rows[0].is_active)===(isActive?1:0)){await tx.rollback();return {status:"unchanged"};}
      if(!isActive && target.rows[0].role==="system_admin"){
        const admins=await tx.execute("SELECT COUNT(*) AS total FROM users WHERE role='system_admin' AND is_active=1");
        if(Number(admins.rows[0]?.total??0)<=1){await tx.rollback();return reply.code(409).send({error:"cannot_deactivate_last_active_admin"});}
      }
      await tx.execute({sql:"UPDATE users SET is_active=? WHERE id=?",args:[isActive?1:0,targetId]});
      await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub!,isActive?"admin.user_activated":"admin.user_deactivated","user",targetId,JSON.stringify({})]});
      await tx.commit();
      return {status:"updated",isActive};
    }catch(error){await tx.rollback();app.log.error({err:error},"User status update failed");return reply.code(409).send({error:"user_status_update_failed"});}
  });

  app.post<{Body:{username?:string;password?:string;displayName?:string;role?:typeof roles[number]}}>("/api/admin/users",{preHandler:requireAdmin},async(request,reply)=>{
    const {username,password,displayName,role}=request.body??{};
    if(!username || username.trim().length<4 || !password || password.length<12 || !displayName?.trim() || !roles.includes(role as typeof roles[number])) return reply.code(400).send({error:"invalid_user_data"});
    if(password.length>256) return reply.code(400).send({error:"password_too_long"});
    const id=randomUUID();
    const tx=await database.transaction("write");
    try{
      await tx.execute({sql:"INSERT INTO users(id,username,password_hash,display_name,role) VALUES(?,?,?,?,?)",args:[id,username.trim().toLowerCase(),await hashPassword(password),displayName.trim(),role!]});
      await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),(request.user as {sub:string}).sub,"admin.user_created","user",id,JSON.stringify({role})]});
      await tx.commit();
      return reply.code(201).send({id,username:username.trim().toLowerCase(),displayName:displayName.trim(),role});
    }catch(error){await tx.rollback();app.log.error({err:error},"User creation failed");return reply.code(409).send({error:"username_already_exists_or_creation_failed"});}
  });

  app.patch<{Params:{id:string};Body:{discountLimitMinor?:number;discountLimitBps?:number}}>("/api/admin/users/:id/discount-policy",{preHandler:requireAdmin},async(request,reply)=>{
    const {discountLimitMinor,discountLimitBps}=request.body??{};
    if(!Number.isSafeInteger(discountLimitMinor) || (discountLimitMinor??-1)<0 || !Number.isSafeInteger(discountLimitBps) || (discountLimitBps??-1)<0 || (discountLimitBps??10001)>10000) return reply.code(400).send({error:"invalid_discount_policy"});
    const result=await database.execute({sql:"UPDATE users SET discount_limit_minor=?,discount_limit_bps=? WHERE id=? AND role='reception'",args:[discountLimitMinor!,discountLimitBps!,request.params.id]});
    if(result.rowsAffected===0) return reply.code(404).send({error:"reception_user_not_found"});
    return {status:"updated"};
  });

  app.post<{Body:{code?:string;nameAr?:string;nameEn?:string}}>("/api/admin/clinics",{preHandler:requireAdmin},async(request,reply)=>{
    const {code,nameAr,nameEn}=request.body??{};
    if(!code?.trim() || !nameAr?.trim() || !nameEn?.trim()) return reply.code(400).send({error:"clinic_fields_required"});
    const id=randomUUID();
    try{await database.execute({sql:"INSERT INTO clinics(id,code,name_ar,name_en) VALUES(?,?,?,?)",args:[id,code.trim().toUpperCase(),nameAr.trim(),nameEn.trim()]});return reply.code(201).send({id,code:code.trim().toUpperCase(),nameAr,nameEn});}
    catch{return reply.code(409).send({error:"clinic_code_exists"});}
  });

  app.post<{Body:{staffCode?:string;displayName?:string;clinicId?:string}}>("/api/admin/providers",{preHandler:requireAdmin},async(request,reply)=>{
    const {staffCode,displayName,clinicId}=request.body??{};
    if(!staffCode?.trim() || !displayName?.trim() || !clinicId) return reply.code(400).send({error:"provider_fields_required"});
    const id=randomUUID();
    try{await database.execute({sql:"INSERT INTO providers(id,staff_code,display_name,specialty_clinic_id) VALUES(?,?,?,?)",args:[id,staffCode.trim(),displayName.trim(),clinicId!]});return reply.code(201).send({id,staffCode,displayName,clinicId});}
    catch{return reply.code(409).send({error:"provider_code_or_clinic_invalid"});}
  });

  app.post<{Body:{code?:string;nameAr?:string;nameEn?:string;priceMinor?:number;currencyCode?:string;effectiveFrom?:string}}>("/api/admin/services",{preHandler:requireAdmin},async(request,reply)=>{
    const {code,nameAr,nameEn,priceMinor,currencyCode,effectiveFrom}=request.body??{};
    if(!code?.trim() || !nameAr?.trim() || !nameEn?.trim() || !Number.isSafeInteger(priceMinor) || (priceMinor??-1)<0 || !/^[A-Z]{3}$/.test(currencyCode??"") || !effectiveFrom || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)) return reply.code(400).send({error:"invalid_service_data"});
    const id=randomUUID();
    try{await database.execute({sql:"INSERT INTO service_catalog(id,code,name_ar,name_en,price_minor,currency_code,effective_from) VALUES(?,?,?,?,?,?,?)",args:[id,code.trim().toUpperCase(),nameAr.trim(),nameEn.trim(),priceMinor!,currencyCode!,effectiveFrom!]});return reply.code(201).send({id,code,nameAr,nameEn,priceMinor,currencyCode,effectiveFrom});}
    catch{return reply.code(409).send({error:"service_code_exists"});}
  });

  app.get("/api/admin/receipt-books",{preHandler:requireAdmin},async()=>{
    const result=await database.execute(`SELECT b.id,b.book_code,b.sequence_from,b.sequence_to,b.last_used_sequence,b.assigned_to,b.status,
      u.username AS assigned_username,u.display_name AS assigned_name,
      CASE WHEN b.last_used_sequence IS NULL THEN 0 ELSE b.last_used_sequence-b.sequence_from+1 END AS used_count,
      b.sequence_to-b.sequence_from+1-CASE WHEN b.last_used_sequence IS NULL THEN 0 ELSE b.last_used_sequence-b.sequence_from+1 END AS remaining_count
      FROM receipt_books b JOIN users u ON u.id=b.assigned_to ORDER BY b.book_code`);
    return {items:result.rows};
  });

  app.patch<{Params:{id:string};Body:{status?:"active"|"closed"|"returned"|"under_review"}}>("/api/admin/receipt-books/:id/status",{preHandler:requireAdmin},async(request,reply)=>{
    const {status}=request.body??{};
    if(!["active","closed","returned","under_review"].includes(status??"")) return reply.code(400).send({error:"invalid_receipt_book_status"});
    const tx=await database.transaction("write");
    try{
      const book=await tx.execute({sql:"SELECT id,status,last_used_sequence FROM receipt_books WHERE id=?",args:[request.params.id]});
      if(!book.rows.length){await tx.rollback();return reply.code(404).send({error:"receipt_book_not_found"});}
      const current=String(book.rows[0].status);
      if(current===status){await tx.rollback();return {status:"unchanged"};}
      if(current==="returned" || (current==="closed" && status==="active")) {
        await tx.rollback();return reply.code(409).send({error:"receipt_book_transition_not_allowed"});
      }
      if(status==="active" && current!=="under_review") {
        await tx.rollback();return reply.code(409).send({error:"only_reviewed_books_can_be_reactivated"});
      }
      await tx.execute({sql:"UPDATE receipt_books SET status=? WHERE id=?",args:[status!,request.params.id]});
      const actor=request.user as {sub:string};
      await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"admin.receipt_book_status_changed","receipt_book",request.params.id,JSON.stringify({from:current,to:status,lastUsedSequence:book.rows[0].last_used_sequence})]});
      await tx.commit();
      return {status:"updated",bookStatus:status};
    }catch(error){await tx.rollback();app.log.error({err:error},"Receipt book status update failed");return reply.code(409).send({error:"receipt_book_status_update_failed"});}
  });

  app.post<{Body:{bookCode?:string;sequenceFrom?:number;sequenceTo?:number;assignedTo?:string}}>("/api/admin/receipt-books",{preHandler:requireAdmin},async(request,reply)=>{
    const {bookCode,sequenceFrom,sequenceTo,assignedTo}=request.body??{};
    if(!bookCode?.trim() || !Number.isSafeInteger(sequenceFrom) || !Number.isSafeInteger(sequenceTo) || (sequenceFrom??0)<1 || (sequenceTo??0)<(sequenceFrom??0) || !assignedTo) return reply.code(400).send({error:"invalid_receipt_book"});
    const id=randomUUID();
    const tx=await database.transaction("write");
    try{
      const user=await tx.execute({sql:"SELECT id,role,is_active FROM users WHERE id=?",args:[assignedTo!]});
      if(!user.rows.length || user.rows[0].role!=="cashier" || Number(user.rows[0].is_active)!==1){await tx.rollback();return reply.code(400).send({error:"active_cashier_required_for_receipt_book"});}
      await tx.execute({sql:"INSERT INTO receipt_books(id,book_code,sequence_from,sequence_to,last_used_sequence,assigned_to,status) VALUES(?,?,?,?,?,?,?)",args:[id,bookCode.trim(),sequenceFrom!,sequenceTo!,sequenceFrom!-1,assignedTo!,"active"]});
      const actor=request.user as {sub:string};
      await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),actor.sub,"admin.receipt_book_created","receipt_book",id,JSON.stringify({bookCode:bookCode.trim(),sequenceFrom,sequenceTo,assignedTo})]});
      await tx.commit();
      return reply.code(201).send({id,bookCode,sequenceFrom,sequenceTo,assignedTo,status:"active"});
    }catch(error){await tx.rollback();app.log.error({err:error},"Receipt book creation failed");return reply.code(409).send({error:"receipt_book_code_exists_or_creation_failed"});}
  });

  app.post<{Body:{code?:string;nameAr?:string;nameEn?:string;sortOrder?:number}}>("/api/admin/triage-categories",{preHandler:requireAdmin},async(request,reply)=>{
    const {code,nameAr,nameEn,sortOrder}=request.body??{};
    if(!code?.trim() || !nameAr?.trim() || !nameEn?.trim() || !Number.isSafeInteger(sortOrder)) return reply.code(400).send({error:"invalid_triage_category"});
    const id=randomUUID();
    try{await database.execute({sql:"INSERT INTO triage_categories(id,code,name_ar,name_en,sort_order) VALUES(?,?,?,?,?)",args:[id,code.trim().toUpperCase(),nameAr.trim(),nameEn.trim(),sortOrder!]});return reply.code(201).send({id,code,nameAr,nameEn,sortOrder});}
    catch{return reply.code(409).send({error:"triage_category_code_exists"});}
  });

  app.get("/api/catalog/clinics",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {role?:string};
    if(!["system_admin","reception","emergency"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const result=await database.execute("SELECT id,code,name_ar,name_en FROM clinics WHERE is_active=1 ORDER BY name_ar");
    return {items:result.rows};
  });
  app.get<{Querystring:{clinicId?:string}}>("/api/catalog/providers",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {role?:string};
    if(!["system_admin","reception","medical_records","medical_director"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const result=await database.execute({sql:"SELECT id,staff_code,display_name,specialty_clinic_id FROM providers WHERE is_active=1 AND (?='' OR specialty_clinic_id=?) ORDER BY display_name",args:[request.query.clinicId??"",request.query.clinicId??""]});
    return {items:result.rows};
  });
  app.get("/api/catalog/services",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {role?:string};
    if(!["system_admin","reception"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const result=await database.execute("SELECT id,code,name_ar,name_en,price_minor,currency_code FROM service_catalog WHERE is_active=1 ORDER BY name_ar");
    return {items:result.rows};
  });
  app.get("/api/catalog/triage-categories",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {role?:string};
    if(!["system_admin","emergency"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const result=await database.execute("SELECT id,code,name_ar,name_en,sort_order FROM triage_categories WHERE is_active=1 ORDER BY sort_order");
    return {items:result.rows};
  });
  app.get("/api/cashier/receipt-books",{preHandler:requireAuth},async(request,reply)=>{
    const actor=request.user as {sub?:string;role?:string};
    if(!actor.sub || !["system_admin","cashier"].includes(actor.role??"")) return reply.code(403).send({error:"forbidden"});
    const result=await database.execute({sql:"SELECT id,book_code,sequence_from,sequence_to,last_used_sequence,status FROM receipt_books WHERE status='active' AND (?='system_admin' OR assigned_to=?) ORDER BY book_code",args:[actor.role??"",actor.sub]});
    return {items:result.rows};
  });
}
