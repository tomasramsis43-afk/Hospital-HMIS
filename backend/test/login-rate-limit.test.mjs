import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "hmis-test-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "test.db")}`;
process.env.TURSO_AUTH_TOKEN = "test-token";
process.env.JWT_SECRET = "test-secret-with-more-than-thirty-two-bytes";
process.env.BOOTSTRAP_ADMIN_TOKEN = "bootstrap-token-for-tests";

const { buildApp } = await import("../dist/app.js");
const { runMigrations } = await import("../dist/infrastructure/database/migrate.js");
const { database } = await import("../dist/infrastructure/database/client.js");

let app;
before(async () => { await runMigrations(); app = await buildApp({ logger: false }); });
after(async () => { await app.close(); await database.close(); await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

const attempt = username => app.inject({ method: "POST", url: "/api/auth/login", payload: { username, password: "wrong-password-123" } });

test("login limit is per IP and username, so one noisy account does not lock out other staff", async () => {
  for (let i = 0; i < 10; i++) assert.notEqual((await attempt("noisy.user")).statusCode, 429);
  assert.equal((await attempt("noisy.user")).statusCode, 429);
  assert.notEqual((await attempt("another.user")).statusCode, 429);
});
