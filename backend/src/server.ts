import Fastify from "fastify";
import { env } from "./config/env.js";
import { registerHealthRoutes } from "./modules/health/health.routes.js";

const app = Fastify({ logger: true, bodyLimit: 1_048_576 });
await registerHealthRoutes(app);

try {
  await app.listen({ host: env.host, port: env.port });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
