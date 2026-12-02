import type { FastifyInstance } from "fastify";
import { verifyDatabaseConnection } from "../../infrastructure/database/client.js";

export async function registerHealthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/health/live", async () => ({ status: "ok" }));
  app.get("/health/ready", async (_request, reply) => {
    try {
      await verifyDatabaseConnection();
      return { status: "ready", database: "connected" };
    } catch {
      return reply.code(503).send({ status: "not_ready", database: "unavailable" });
    }
  });
}
