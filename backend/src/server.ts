import Fastify from "fastify";
import jwt from "@fastify/jwt";
import rateLimit from "@fastify/rate-limit";
import helmet from "@fastify/helmet";
import cors from "@fastify/cors";
import { env } from "./config/env.js";
import { registerHealthRoutes } from "./modules/health/health.routes.js";
import { registerAuthRoutes } from "./modules/auth/auth.routes.js";
import { registerPatientRoutes } from "./modules/patients/patient.routes.js";
import { registerReceptionRoutes } from "./modules/reception/reception.routes.js";
import { registerCashierRoutes } from "./modules/cashier/cashier.routes.js";
import { registerRefundRoutes } from "./modules/refunds/refund.routes.js";
import { registerAdminRoutes } from "./modules/admin/admin.routes.js";
import { registerEmergencyRoutes } from "./modules/emergency/emergency.routes.js";
import { registerMedicalRecordsRoutes } from "./modules/medical-records/medical-records.routes.js";
import { registerDiagnosticRoutes } from "./modules/diagnostics/diagnostic.routes.js";
import { registerPharmacyRoutes } from "./modules/pharmacy/pharmacy.routes.js";
import { registerInpatientRoutes } from "./modules/inpatient/inpatient.routes.js";
import { registerInventoryRoutes } from "./modules/inventory/inventory.routes.js";

const app = Fastify({ logger: true, bodyLimit: 1_048_576, trustProxy: true });
await app.register(helmet, { contentSecurityPolicy: false });
await app.register(cors, { origin: env.corsOrigin.split(",").map(value => value.trim()), credentials: false, methods: ["GET","POST","PATCH","PUT","DELETE"] });
await app.register(rateLimit, { max: 100, timeWindow: "1 minute" });
await app.register(jwt, { secret: env.jwtSecret });
await registerHealthRoutes(app);
await registerAuthRoutes(app);
await registerPatientRoutes(app);
await registerReceptionRoutes(app);
await registerCashierRoutes(app);
await registerRefundRoutes(app);
await registerAdminRoutes(app);
await registerEmergencyRoutes(app);
await registerMedicalRecordsRoutes(app);
await registerDiagnosticRoutes(app);
await registerPharmacyRoutes(app);
await registerInpatientRoutes(app);
await registerInventoryRoutes(app);

try {
  await app.listen({ host: env.host, port: env.port });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
