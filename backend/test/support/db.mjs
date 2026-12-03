import "dotenv/config";
import "dotenv/config";
import pg from "pg";
import { randomUUID } from "node:crypto";

const baseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!baseUrl) {
  throw new Error("Set TEST_DATABASE_URL or DATABASE_URL to run the integration tests");
}

function cleanConnectionString(raw) {
  const url = new URL(raw);
  url.searchParams.delete("channel_binding");
  return url.toString();
}

/**
 * Each test file runs in its own PostgreSQL schema on the configured database.
 * The schema is dropped after the suite, so tests never touch real data and
 * never collide with each other when node:test runs files in parallel.
 */
export async function createTestDatabase() {
  const schema = `t_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const admin = new pg.Client({ connectionString: cleanConnectionString(baseUrl) });
  await admin.connect();
  await admin.query(`CREATE SCHEMA "${schema}"`);

  process.env.DATABASE_URL = baseUrl;
  process.env.DATABASE_SCHEMA = schema;
  process.env.DATABASE_POOL_MAX = process.env.DATABASE_POOL_MAX || "3";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-with-more-than-thirty-two-bytes";
  process.env.BOOTSTRAP_ADMIN_TOKEN = process.env.BOOTSTRAP_ADMIN_TOKEN || "bootstrap-token-for-tests";

  return {
    schema,
    async cleanup(database) {
      try {
        await database?.close();
      } catch {
        // The pool may already be closed when a suite fails early.
      }
      try {
        await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await admin.end();
      }
    },
  };
}
