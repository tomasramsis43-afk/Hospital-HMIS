import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "hmis-refund-gl-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "test.db")}`;
process.env.TURSO_AUTH_TOKEN = "test-token";
process.env.JWT_SECRET = "test-secret-with-more-than-thirty-two-bytes";
process.env.BOOTSTRAP_ADMIN_TOKEN = "bootstrap-token-for-tests";

const { buildApp } = await import("../dist/app.js");
const { runMigrations } = await import("../dist/infrastructure/database/migrate.js");
const { database } = await import("../dist/infrastructure/database/client.js");

let app;
const tokens = {};
const ids = {};

async function call(method, url, token, payload) {
  const response = await app.inject({ method, url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: response.statusCode, body: response.body ? JSON.parse(response.body) : null };
}

async function login(username, password) {
  const result = await call("POST", "/api/auth/login", null, { username, password });
  assert.equal(result.status, 200);
  return result.body.accessToken;
}

before(async () => {
  await runMigrations();
  app = await buildApp({ logger: false });
  assert.equal((await call("POST", "/api/auth/bootstrap-admin", null, { bootstrapToken: process.env.BOOTSTRAP_ADMIN_TOKEN, username: "admin1", password: "admin-password-123", displayName: "Admin" })).status, 201);
  tokens.admin = await login("admin1", "admin-password-123");
  for (const [username, role] of [["recep1", "reception"], ["cash1", "cashier"], ["fin1", "finance"]]) {
    const created = await call("POST", "/api/admin/users", tokens.admin, { username, password: "staff-password-123", displayName: username, role });
    assert.equal(created.status, 201);
    if (role === "cashier") ids.cashier = created.body.id;
    tokens[role] = await login(username, "staff-password-123");
  }
  ids.clinic = (await call("POST", "/api/admin/clinics", tokens.admin, { code: "gen", nameAr: "عامة", nameEn: "General" })).body.id;
  ids.provider = (await call("POST", "/api/admin/providers", tokens.admin, { staffCode: "D-1", displayName: "Dr Refund", clinicId: ids.clinic })).body.id;
  ids.service = (await call("POST", "/api/admin/services", tokens.admin, { code: "CONS", nameAr: "كشف", nameEn: "Consultation", priceMinor: 10000, currencyCode: "EGP", effectiveFrom: "2026-01-01" })).body.id;
  ids.book = (await call("POST", "/api/admin/receipt-books", tokens.admin, { bookCode: "B-1", sequenceFrom: 1, sequenceTo: 100, assignedTo: ids.cashier })).body.id;
  assert.equal((await call("POST", "/api/cashier/shifts/open", tokens.cashier, { openingFloatMinor: 0, currencyCode: "EGP" })).status, 201);
  ids.patient = (await call("POST", "/api/patients", tokens.reception, { fullName: "Refund Patient", phone: "0107777777" })).body.id;
  assert.equal((await call("POST", "/api/commission/rules", tokens.finance, { providerId: ids.provider, kind: "percent", percentBps: 2000, effectiveFrom: "2026-01-01" })).status, 201);
});

after(async () => {
  await app.close();
  await database.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("a full refund reverses patient revenue and the doctor accrual without unbalancing the ledger", async () => {
  const visit = await call("POST", "/api/reception/visits", tokens.reception, { patientId: ids.patient, clinicId: ids.clinic, providerId: ids.provider, serviceId: ids.service });
  assert.equal(visit.status, 201);
  const invoiceId = visit.body.invoice.id;

  const payment = await call("POST", "/api/cashier/payments", tokens.cashier, { invoiceId, amountMinor: 10000, method: "cash", receiptBookId: ids.book, idempotencyKey: "refund-gl-payment-001" });
  assert.equal(payment.status, 201);
  const paymentId = (await database.execute({ sql: "SELECT id FROM payments WHERE invoice_id=?", args: [invoiceId] })).rows[0].id;

  const request = await call("POST", "/api/refunds/requests", tokens.reception, { invoiceId, paymentId, amountMinor: 10000, reason: "full refund test" });
  assert.equal(request.status, 201);
  assert.equal(request.body.status, "requested");

  assert.equal((await call("POST", `/api/refunds/${request.body.id}/approve`, tokens.finance, { decision: "approved" })).status, 200);
  const payout = await call("POST", "/api/refunds/execute", tokens.cashier, { refundRequestId: request.body.id, method: "cash", receiptBookId: ids.book, idempotencyKey: "refund-gl-execute-001" });
  assert.equal(payout.status, 201);

  const replay = await call("POST", "/api/refunds/execute", tokens.cashier, { refundRequestId: request.body.id, method: "cash", receiptBookId: ids.book, idempotencyKey: "refund-gl-execute-001" });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.status, "already_processed");

  const entries = await database.execute({ sql: "SELECT source_type FROM journal_entries ORDER BY entry_number" });
  assert.deepEqual(entries.rows.map(row => row.source_type), ["invoice_commission", "payment", "refund_payment", "refund_commission"]);

  const balances = await database.execute({
    sql: `SELECT a.id,COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS balance
      FROM accounting_accounts a LEFT JOIN journal_lines l ON l.account_id=a.id
      LEFT JOIN journal_entries e ON e.id=l.entry_id AND e.status='posted'
      WHERE a.id IN ('acc-1110','acc-4110','acc-2140','acc-5100') GROUP BY a.id`,
  });
  const byId = Object.fromEntries(balances.rows.map(row => [row.id, Number(row.balance)]));
  assert.equal(byId["acc-1110"], 0, "cash is returned to the pre-payment level");
  assert.equal(byId["acc-4110"], 0, "patient revenue is fully reversed");
  assert.equal(byId["acc-2140"], 0, "doctor dues are fully reversed");
  assert.equal(byId["acc-5100"], 0, "doctor cost is fully reversed");

  const trial = await call("GET", "/api/reports/trial-balance", tokens.finance);
  assert.equal(trial.body.totals.debitMinor, trial.body.totals.creditMinor);

  const current = await call("GET", "/api/cashier/shifts/current", tokens.cashier);
  assert.equal(current.body.totals.expectedCashMinor, 0);
  assert.equal(current.body.totals.cashRefundedMinor, 10000);
});
