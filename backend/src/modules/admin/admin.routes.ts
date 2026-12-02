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
  app.post<{Body:{username?:string;password?:string;displayName?:string;role?:typeof roles[number]}}>("/api/admin/users",{preHandler:requireAdmin},async(request,reply)=>{
    const {username,password,displayName,role}=request.body??{};
    if(!username || username.trim().length<4 || !password || password.length<12 || !displayName?.trim() || !roles.includes(role as typeof roles[number])) return reply.code(400).send({error:"invalid_user_data"});
    const id=randomUUID();
    try{
      await database.execute({sql:"INSERT INTO users(id,username,password_hash,display_name,role) VALUES(?,?,?,?,?)",args:[id,username.trim().toLowerCase(),await hashPassword(password),displayName.trim(),role!]});
      return reply.code(201).send({id,username:username.trim().toLowerCase(),displayName:displayName.trim(),role});
    }catch{return reply.code(409).send({error:"username_already_exists"});}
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

  app.post<{Body:{bookCode?:string;sequenceFrom?:number;sequenceTo?:number;assignedTo?:string}}>("/api/admin/receipt-books",{preHandler:requireAdmin},async(request,reply)=>{
    const {bookCode,sequenceFrom,sequenceTo,assignedTo}=request.body??{};
    if(!bookCode?.trim() || !Number.isSafeInteger(sequenceFrom) || !Number.isSafeInteger(sequenceTo) || (sequenceFrom??0)<1 || (sequenceTo??0)<(sequenceFrom??0) || !assignedTo) return reply.code(400).send({error:"invalid_receipt_book"});
    const id=randomUUID();
    try{await database.execute({sql:"INSERT INTO receipt_books(id,book_code,sequence_from,sequence_to,last_used_sequence,assigned_to,status) VALUES(?,?,?,?,?,?,?)",args:[id,bookCode.trim(),sequenceFrom!,sequenceTo!,sequenceFrom!-1,assignedTo!,"active"]});return reply.code(201).send({id,bookCode,sequenceFrom,sequenceTo,assignedTo,status:"active"});}
    catch{return reply.code(409).send({error:"receipt_book_code_or_user_invalid"});}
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
