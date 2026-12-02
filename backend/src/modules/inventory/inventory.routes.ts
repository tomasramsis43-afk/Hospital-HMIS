import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { database } from "../../infrastructure/database/client.js";
import { requireAuth } from "../auth/auth.routes.js";

type Actor={sub?:string;role?:string};
type Line={itemId?:string;quantity?:number;unitCostMinor?:number};
const readRoles=["system_admin","pharmacy","auditor","medical_director","medical_records","reception","emergency","lab","radiology"];
const stockRoles=["system_admin","pharmacy"];
const actorOf=(request:{user:unknown})=>request.user as Actor;
const validText=(v:unknown,max:number)=>typeof v==="string"&&v.trim().length>0&&v.length<=max;
const validQty=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)&&v>0&&v<=100000000;

export async function registerInventoryRoutes(app:FastifyInstance):Promise<void>{
 app.get("/api/inventory/warehouses",{preHandler:requireAuth},async(request,reply)=>{
  const a=actorOf(request);if(!a.sub||!readRoles.includes(a.role??""))return reply.code(403).send({error:"forbidden"});
  const r=await database.execute("SELECT id,code,name_ar,name_en FROM inventory_warehouses WHERE is_active=1 ORDER BY code LIMIT 200");return {items:r.rows};
 });
 app.get("/api/inventory/items",{preHandler:requireAuth},async(request,reply)=>{
  const a=actorOf(request);if(!a.sub||!readRoles.includes(a.role??""))return reply.code(403).send({error:"forbidden"});
  const r=await database.execute("SELECT i.id,i.code,i.name_ar,i.name_en,i.reorder_level,u.code AS unit_code,u.name_ar AS unit_ar,u.name_en AS unit_en FROM inventory_items i JOIN inventory_units u ON u.id=i.unit_id WHERE i.is_active=1 ORDER BY i.code LIMIT 1000");return {items:r.rows};
 });
 app.get("/api/inventory/units",{preHandler:requireAuth},async(request,reply)=>{
  const a=actorOf(request);if(!a.sub||!readRoles.includes(a.role??""))return reply.code(403).send({error:"forbidden"});
  const r=await database.execute("SELECT id,code,name_ar,name_en FROM inventory_units WHERE is_active=1 ORDER BY code");return {items:r.rows};
 });
 app.get("/api/inventory/balances",{preHandler:requireAuth},async(request,reply)=>{
  const a=actorOf(request);if(!a.sub||!readRoles.includes(a.role??""))return reply.code(403).send({error:"forbidden"});
  const r=await database.execute(`SELECT w.id AS warehouse_id,w.code AS warehouse_code,w.name_ar AS warehouse_ar,w.name_en AS warehouse_en,
   i.id AS item_id,i.code AS item_code,i.name_ar AS item_ar,i.name_en AS item_en,u.code AS unit_code,b.quantity,i.reorder_level
   FROM inventory_balances b JOIN inventory_warehouses w ON w.id=b.warehouse_id JOIN inventory_items i ON i.id=b.item_id JOIN inventory_units u ON u.id=i.unit_id
   WHERE w.is_active=1 AND i.is_active=1 ORDER BY w.code,i.code LIMIT 3000`);return {items:r.rows};
 });
 app.get("/api/inventory/low-stock",{preHandler:requireAuth},async(request,reply)=>{
  const a=actorOf(request);if(!a.sub||!readRoles.includes(a.role??""))return reply.code(403).send({error:"forbidden"});
  const r=await database.execute(`SELECT w.code AS warehouse_code,w.name_ar AS warehouse_ar,i.code AS item_code,i.name_ar AS item_ar,b.quantity,i.reorder_level,u.code AS unit_code
   FROM inventory_balances b JOIN inventory_warehouses w ON w.id=b.warehouse_id JOIN inventory_items i ON i.id=b.item_id JOIN inventory_units u ON u.id=i.unit_id
   WHERE w.is_active=1 AND i.is_active=1 AND i.reorder_level>0 AND b.quantity<=i.reorder_level ORDER BY i.code LIMIT 1000`);return {items:r.rows};
 });
 app.get("/api/inventory/movements",{preHandler:requireAuth},async(request,reply)=>{
  const a=actorOf(request);if(!a.sub||!readRoles.includes(a.role??""))return reply.code(403).send({error:"forbidden"});
  const r=await database.execute(`SELECT m.id,m.movement_number,m.movement_type,m.reason,m.department,m.reference,m.created_at,u.display_name AS created_by,
   w.code AS warehouse_code,dw.code AS destination_code,COUNT(l.id) AS line_count
   FROM inventory_movements m JOIN inventory_warehouses w ON w.id=m.warehouse_id LEFT JOIN inventory_warehouses dw ON dw.id=m.destination_warehouse_id
   JOIN users u ON u.id=m.created_by LEFT JOIN inventory_movement_lines l ON l.movement_id=m.id
   GROUP BY m.id ORDER BY m.created_at DESC LIMIT 200`);return {items:r.rows};
 });
 app.post<{Body:{code?:string;nameAr?:string;nameEn?:string}}>("/api/inventory/warehouses",{preHandler:requireAuth},async(request,reply)=>{
  const a=actorOf(request);if(!a.sub||a.role!=="system_admin")return reply.code(403).send({error:"system_admin_required"});
  const b=request.body??{};if(!validText(b.code,30)||!validText(b.nameAr,120)||!validText(b.nameEn,120))return reply.code(400).send({error:"invalid_warehouse"});
  const id=randomUUID();try{await database.batch([{sql:"INSERT INTO inventory_warehouses(id,code,name_ar,name_en) VALUES(?,?,?,?)",args:[id,b.code!.trim().toUpperCase(),b.nameAr!.trim(),b.nameEn!.trim()]},{sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),a.sub,"inventory.warehouse.created","inventory_warehouse",id,JSON.stringify({code:b.code})]}],"write");return reply.code(201).send({id});}catch{return reply.code(409).send({error:"warehouse_code_exists"});}
 });
 app.post<{Body:{code?:string;nameAr?:string;nameEn?:string}}>("/api/inventory/units",{preHandler:requireAuth},async(request,reply)=>{
  const a=actorOf(request);if(!a.sub||a.role!=="system_admin")return reply.code(403).send({error:"system_admin_required"});
  const b=request.body??{};if(!validText(b.code,20)||!validText(b.nameAr,80)||!validText(b.nameEn,80))return reply.code(400).send({error:"invalid_unit"});
  const id=randomUUID();try{await database.batch([{sql:"INSERT INTO inventory_units(id,code,name_ar,name_en) VALUES(?,?,?,?)",args:[id,b.code!.trim().toUpperCase(),b.nameAr!.trim(),b.nameEn!.trim()]},{sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),a.sub,"inventory.unit.created","inventory_unit",id,JSON.stringify({code:b.code})]}],"write");return reply.code(201).send({id});}catch{return reply.code(409).send({error:"unit_code_exists"});}
 });
 app.post<{Body:{code?:string;nameAr?:string;nameEn?:string;unitId?:string;reorderLevel?:number}}>("/api/inventory/items",{preHandler:requireAuth},async(request,reply)=>{
  const a=actorOf(request);if(!a.sub||a.role!=="system_admin")return reply.code(403).send({error:"system_admin_required"});
  const b=request.body??{};if(!validText(b.code,40)||!validText(b.nameAr,160)||!validText(b.nameEn,160)||!b.unitId||typeof (b.reorderLevel??0)!=="number"||!Number.isFinite(b.reorderLevel??0)||(b.reorderLevel??0)<0)return reply.code(400).send({error:"invalid_inventory_item"});
  const id=randomUUID();try{await database.batch([{sql:"INSERT INTO inventory_items(id,code,name_ar,name_en,unit_id,reorder_level) VALUES(?,?,?,?,?,?)",args:[id,b.code!.trim().toUpperCase(),b.nameAr!.trim(),b.nameEn!.trim(),b.unitId,b.reorderLevel??0]},{sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),a.sub,"inventory.item.created","inventory_item",id,JSON.stringify({code:b.code,unitId:b.unitId})]}],"write");return reply.code(201).send({id});}catch{return reply.code(409).send({error:"item_code_or_unit_invalid"});}
 });
 app.post<{Body:{type?:string;warehouseId?:string;destinationWarehouseId?:string;department?:string;reference?:string;reason?:string;adjustmentDirection?:string;lines?:Line[]}}>("/api/inventory/movements",{preHandler:requireAuth},async(request,reply)=>{
  const a=actorOf(request);if(!a.sub||!stockRoles.includes(a.role??""))return reply.code(403).send({error:"inventory_operator_required"});
  const b=request.body??{};const type=b.type??"";
  if(!["receipt","issue","transfer","adjustment"].includes(type??"")||!b.warehouseId||!validText(b.reason,500)||!Array.isArray(b.lines)||b.lines.length<1||b.lines.length>100||b.lines.some(x=>!x.itemId||!validQty(x.quantity)||!Number.isSafeInteger(x.unitCostMinor??0)||(x.unitCostMinor??0)<0))return reply.code(400).send({error:"invalid_inventory_movement"});
  if(type==="transfer"&&(!b.destinationWarehouseId||b.destinationWarehouseId===b.warehouseId))return reply.code(400).send({error:"different_destination_warehouse_required"});
  if(type==="issue"&&!validText(b.department,120))return reply.code(400).send({error:"department_required_for_issue"});
  if(type==="adjustment"&&(a.role!=="system_admin"||!["increase","decrease"].includes(b.adjustmentDirection??"")))return reply.code(403).send({error:"system_admin_and_adjustment_direction_required"});
  const aggregated=new Map<string,{quantity:number;cost:number}>();for(const line of b.lines){const prev=aggregated.get(line.itemId!)??{quantity:0,cost:line.unitCostMinor??0};prev.quantity+=line.quantity!;aggregated.set(line.itemId!,prev);}
  const tx=await database.transaction("write");const movementId=randomUUID();const movementNumber="IM-"+Date.now().toString(36).toUpperCase()+"-"+movementId.slice(0,6).toUpperCase();
  try{
   const wh=await tx.execute({sql:"SELECT id FROM inventory_warehouses WHERE id=? AND is_active=1",args:[b.warehouseId]});if(!wh.rows.length){await tx.rollback();return reply.code(404).send({error:"active_warehouse_not_found"});}
   if(type==="transfer"){const dest=await tx.execute({sql:"SELECT id FROM inventory_warehouses WHERE id=? AND is_active=1",args:[b.destinationWarehouseId!]});if(!dest.rows.length){await tx.rollback();return reply.code(404).send({error:"destination_warehouse_not_found"});}}
   await tx.execute({sql:"INSERT INTO inventory_movements(id,movement_number,movement_type,warehouse_id,destination_warehouse_id,department,reference,reason,created_by) VALUES(?,?,?,?,?,?,?,?,?)",args:[movementId,movementNumber,type==="transfer"?"transfer_out":type,String(b.warehouseId),type==="transfer"?(b.destinationWarehouseId ? String(b.destinationWarehouseId) : null):null,b.department?.trim()??null,b.reference?.trim()??null,String(b.reason).trim(),String(a.sub)]});
   for(const [itemId,line] of aggregated){
    const item=await tx.execute({sql:"SELECT id FROM inventory_items WHERE id=? AND is_active=1",args:[itemId]});if(!item.rows.length)throw new Error("invalid_item");
    const lineId=randomUUID();await tx.execute({sql:"INSERT INTO inventory_movement_lines(id,movement_id,item_id,quantity,unit_cost_minor) VALUES(?,?,?,?,?)",args:[lineId,movementId,itemId,line.quantity,line.cost]});
    const sourceDelta=type==="receipt"||(type==="adjustment"&&b.adjustmentDirection==="increase")?line.quantity:-line.quantity;
    await tx.execute({sql:"INSERT INTO inventory_ledger(id,movement_id,movement_line_id,warehouse_id,item_id,quantity_delta) VALUES(?,?,?,?,?,?)",args:[randomUUID(),movementId,lineId,b.warehouseId,itemId,sourceDelta]});
    if(type==="transfer")await tx.execute({sql:"INSERT INTO inventory_ledger(id,movement_id,movement_line_id,warehouse_id,item_id,quantity_delta) VALUES(?,?,?,?,?,?)",args:[randomUUID(),movementId,lineId,b.destinationWarehouseId!,itemId,line.quantity]});
   }
   await tx.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),a.sub,"inventory.movement.posted","inventory_movement",movementId,JSON.stringify({type,warehouseId:b.warehouseId,destinationWarehouseId:b.destinationWarehouseId??null,lineCount:aggregated.size,department:b.department??null,reference:b.reference??null})]});
   await tx.commit();return reply.code(201).send({id:movementId,movementNumber,status:"posted"});
  }catch(error){await tx.rollback();const message=error instanceof Error?error.message:"";if(message.includes("insufficient_inventory_balance"))return reply.code(409).send({error:"insufficient_inventory_balance"});if(message==="invalid_item")return reply.code(400).send({error:"inventory_item_not_found"});app.log.error({err:error},"Inventory movement failed");return reply.code(409).send({error:"inventory_movement_conflict"});}
 });
}
