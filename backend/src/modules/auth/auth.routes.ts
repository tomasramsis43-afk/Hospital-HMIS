import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { database } from "../../infrastructure/database/client.js";

const scrypt = promisify(scryptCallback);
type Role = "system_admin" | "emergency" | "medical_director" | "reception" | "cashier" | "medical_records" | "lab" | "radiology" | "pharmacy" | "finance" | "auditor";
const allowedRoles: Role[] = ["system_admin","emergency","medical_director","reception","cashier","medical_records","lab","radiology","pharmacy","finance","auditor"];

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = await scrypt(password, salt, 64) as Buffer;
  return `scrypt:${salt}:${derived.toString("hex")}`;
}
async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, salt, hash] = stored.split(":");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "hex");
  const actual = await scrypt(password, salt, expected.length) as Buffer;
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function requireAuth(request: FastifyRequest): Promise<void> {
  await request.jwtVerify();
}

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  app.post<{Body:{username?:string;password?:string}}>("/api/auth/login", {config:{rateLimit:{max:5,timeWindow:"15 minutes"}}}, async (request, reply) => {
    const username = request.body?.username?.trim().toLowerCase();
    const password = request.body?.password;
    if (!username || !password || password.length > 256) return reply.code(400).send({error:"invalid_credentials"});
    const result = await database.execute({sql:"SELECT id,username,password_hash,display_name,role,is_active,failed_login_count,locked_until FROM users WHERE username = ?",args:[username]});
    const user = result.rows[0] as Record<string, unknown> | undefined;
    if (!user || Number(user.is_active) !== 1) return reply.code(401).send({error:"invalid_credentials"});
    if (typeof user.locked_until === "string" && Date.parse(user.locked_until) > Date.now()) return reply.code(423).send({error:"account_temporarily_locked"});
    const valid = await verifyPassword(password, String(user.password_hash));
    if (!valid) {
      const attempts = Number(user.failed_login_count ?? 0) + 1;
      const lock = attempts >= 5 ? new Date(Date.now()+15*60*1000).toISOString() : null;
      await database.execute({sql:"UPDATE users SET failed_login_count=?,locked_until=? WHERE id=?",args:[attempts,lock,String(user.id)]});
      return reply.code(401).send({error:"invalid_credentials"});
    }
    await database.execute({sql:"UPDATE users SET failed_login_count=0,locked_until=NULL WHERE id=?",args:[String(user.id)]});
    await database.execute({sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),String(user.id),"auth.login","user",String(user.id),JSON.stringify({success:true})]});
    const token = app.jwt.sign({sub:String(user.id),username:String(user.username),role:String(user.role)},{expiresIn:"15m"});
    return {accessToken:token,tokenType:"Bearer",expiresIn:900,user:{id:user.id,username:user.username,displayName:user.display_name,role:user.role}};
  });

  app.post<{Body:{bootstrapToken?:string;username?:string;password?:string;displayName?:string}}>("/api/auth/bootstrap-admin", async (request, reply) => {
    const configured = process.env.BOOTSTRAP_ADMIN_TOKEN;
    if (!configured || !request.body?.bootstrapToken || request.body.bootstrapToken !== configured) return reply.code(404).send({error:"not_found"});
    const count = await database.execute("SELECT COUNT(*) AS total FROM users");
    if (Number(count.rows[0]?.total ?? 0) !== 0) return reply.code(409).send({error:"bootstrap_already_used"});
    const username = request.body.username?.trim().toLowerCase();
    const password = request.body.password;
    const displayName = request.body.displayName?.trim();
    if (!username || username.length < 4 || !password || password.length < 12 || !displayName) return reply.code(400).send({error:"username_min_4_password_min_12_and_display_name_required"});
    const id = randomUUID();
    await database.batch([{sql:"INSERT INTO users(id,username,password_hash,display_name,role) VALUES(?,?,?,?,?)",args:[id,username,await hashPassword(password),displayName,"system_admin"]},{sql:"INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",args:[randomUUID(),id,"auth.bootstrap_admin","user",id,JSON.stringify({})]}],"write");
    return reply.code(201).send({id,username,displayName,role:"system_admin"});
  });
}
