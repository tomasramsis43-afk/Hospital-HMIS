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
  const boot = await call("POST", "/api/auth/bootstrap-admin", null, { bootstrapToken: process.env.BOOTSTRAP_ADMIN_TOKEN, username: "admin1", password: "admin-password-123", displayName: "Admin" });
  assert.equal(boot.status, 201);
  tokens.admin = await login("admin1", "admin-password-123");
  for (const [username, role] of [["recep1", "reception"], ["cash1", "cashier"], ["fin1", "finance"]]) {
    const created = await call("POST", "/api/admin/users", tokens.admin, { username, password: "staff-password-123", displayName: username, role });
    assert.equal(created.status, 201);
    ids[role] = created.body.id;
    tokens[role] = await login(username, "staff-password-123");
  }
  const clinic = await call("POST", "/api/admin/clinics", tokens.admin, { code: "dental", nameAr: "الأسنان", nameEn: "Dental" });
  ids.clinic = clinic.body.id;
  const provider = await call("POST", "/api/admin/providers", tokens.admin, { staffCode: "D-1", displayName: "Dr Test", clinicId: ids.clinic });
  ids.provider = provider.body.id;
  const service = await call("POST", "/api/admin/services", tokens.admin, { code: "ROOT", nameAr: "علاج عصب", nameEn: "Root canal", priceMinor: 90000, currencyCode: "EGP", effectiveFrom: "2026-01-01" });
  ids.service = service.body.id;
  const book = await call("POST", "/api/admin/receipt-books", tokens.admin, { bookCode: "B-1", sequenceFrom: 1, sequenceTo: 100, assignedTo: ids.cashier });
  ids.book = book.body.id;
  const shift = await call("POST", "/api/cashier/shifts/open", tokens.cashier, { openingFloatMinor: 0, currencyCode: "EGP" });
  assert.equal(shift.status, 201);
  const patient = await call("POST", "/api/patients", tokens.reception, { fullName: "Test Patient", phone: "0100000000" });
  ids.patient = patient.body.id;
});

after(async () => {
  await app.close();
  await database.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

const pay = (invoiceId, amountMinor, key) => call("POST", "/api/cashier/payments", tokens.cashier, { invoiceId, amountMinor, method: "cash", receiptBookId: ids.book, idempotencyKey: key });
const caseState = async () => (await call("GET", `/api/service-cases/${ids.caseId}`, tokens.cashier)).body;

test("installment lifecycle for a three-session dental case", async () => {
  const created = await call("POST", "/api/service-cases", tokens.reception, { patientId: ids.patient, clinicId: ids.clinic, providerId: ids.provider, serviceId: ids.service, plannedSessions: 3 });
  assert.equal(created.status, 201);
  ids.caseId = created.body.caseId;
  ids.invoice = created.body.invoice.id;
  assert.equal(created.body.caseNumber, 1);
  assert.equal(created.body.invoice.remainingMinor, 90000);

  const first = await pay(ids.invoice, 30000, "key-first-payment-001");
  assert.equal(first.status, 201);
  assert.equal(first.body.paidToDateMinor, 30000);
  assert.equal(first.body.remainingMinor, 60000);
  assert.equal(first.body.serviceCaseNumber, 1);

  const replay = await pay(ids.invoice, 30000, "key-first-payment-001");
  assert.equal(replay.status, 200);
  assert.equal(replay.body.receiptNumber, first.body.receiptNumber);
  assert.equal((await caseState()).paidMinor, 30000);

  const reused = await pay(ids.invoice, 20000, "key-first-payment-001");
  assert.equal(reused.status, 409);

  const tooMuch = await pay(ids.invoice, 70000, "key-too-much-payment-1");
  assert.equal(tooMuch.status, 409);
  assert.equal(tooMuch.body.error, "amount_exceeds_remaining_balance");
  assert.equal(tooMuch.body.remainingMinor, 60000);

  const early = await call("POST", `/api/service-cases/${ids.caseId}/sessions`, tokens.reception);
  assert.equal(early.status, 409);
  assert.equal(early.body.error, "open_session_exists");

  const state = await caseState();
  const session1 = state.sessions[0].id;
  assert.equal((await call("PATCH", `/api/service-case-sessions/${session1}/status`, tokens.reception, { status: "completed" })).status, 409);
  assert.equal((await call("PATCH", `/api/service-case-sessions/${session1}/status`, tokens.reception, { status: "in_progress" })).status, 200);
  assert.equal((await call("PATCH", `/api/service-case-sessions/${session1}/status`, tokens.reception, { status: "completed" })).status, 200);

  const second = await call("POST", `/api/service-cases/${ids.caseId}/sessions`, tokens.reception);
  assert.equal(second.status, 201);
  assert.equal(second.body.sessionNumber, 2);
  assert.equal(second.body.visitStatus, "awaiting_payment");
  assert.equal(second.body.remainingMinor, 60000);
});

test("concurrent payments never push the case above its total", async () => {
  const results = await Promise.all([
    pay(ids.invoice, 40000, "key-concurrent-aaaa-1"),
    pay(ids.invoice, 40000, "key-concurrent-bbbb-2"),
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
  const state = await caseState();
  assert.equal(state.paidMinor, 70000);
  assert.equal(state.remainingMinor, 20000);
  const sum = await database.execute("SELECT COALESCE(SUM(amount_minor),0) AS total FROM payments");
  assert.equal(Number(sum.rows[0].total), 70000);
  const visit = await database.execute({ sql: "SELECT v.status FROM service_case_sessions s JOIN visits v ON v.id=s.visit_id WHERE s.case_id=? AND s.session_number=2", args: [ids.caseId] });
  assert.equal(visit.rows[0].status, "paid_waiting");
});

test("final payment settles the case and blocks further collection", async () => {
  const last = await pay(ids.invoice, 20000, "key-final-payment-0001");
  assert.equal(last.status, 201);
  assert.equal(last.body.remainingMinor, 0);
  const state = await caseState();
  assert.equal(state.financialState, "paid");
  assert.equal(state.payments.length, 3);
  const extra = await pay(ids.invoice, 100, "key-extra-payment-00001");
  assert.equal(extra.status, 409);
  const invoice = await database.execute({ sql: "SELECT status,paid_amount_minor FROM invoices WHERE id=?", args: [ids.invoice] });
  assert.equal(invoice.rows[0].status, "paid");
  assert.equal(Number(invoice.rows[0].paid_amount_minor), 90000);
});

test("database rejects a paid amount above the invoice total", async () => {
  await assert.rejects(database.execute({ sql: "UPDATE invoices SET paid_amount_minor=final_amount_minor+1 WHERE id=?", args: [ids.invoice] }), /cannot exceed/);
});

test("planned session limit is enforced", async () => {
  const state = await caseState();
  const session2 = state.sessions[1].id;
  for (const status of ["in_progress", "completed"]) {
    assert.equal((await call("PATCH", `/api/service-case-sessions/${session2}/status`, tokens.reception, { status })).status, 200);
  }
  assert.equal((await call("POST", `/api/service-cases/${ids.caseId}/sessions`, tokens.reception)).status, 201);
  const session3 = (await caseState()).sessions[2];
  assert.equal(session3.visit_status, "paid_waiting");
  for (const status of ["in_progress", "completed"]) {
    assert.equal((await call("PATCH", `/api/service-case-sessions/${session3.id}/status`, tokens.reception, { status })).status, 200);
  }
  const fourth = await call("POST", `/api/service-cases/${ids.caseId}/sessions`, tokens.reception);
  assert.equal(fourth.status, 409);
  assert.equal(fourth.body.error, "all_planned_sessions_used");
});

test("refunds on installment cases are blocked until a settlement flow exists", async () => {
  const paymentId = (await database.execute({ sql: "SELECT id FROM payments WHERE invoice_id=? LIMIT 1", args: [ids.invoice] })).rows[0].id;
  const refund = await call("POST", "/api/refunds/requests", tokens.reception, { invoiceId: ids.invoice, paymentId, amountMinor: 1000, reason: "test refund" });
  assert.equal(refund.status, 409);
  assert.equal(refund.body.error, "service_case_refund_requires_settlement");
});

test("outstanding balances report", async () => {
  const second = await call("POST", "/api/service-cases", tokens.reception, { patientId: ids.patient, clinicId: ids.clinic, providerId: ids.provider, serviceId: ids.service });
  assert.equal(second.status, 201);
  assert.equal(second.body.caseNumber, 2);
  assert.equal((await pay(second.body.invoice.id, 25000, "key-second-case-pay-1")).status, 201);

  const report = await call("GET", "/api/reports/dental-outstanding-balances", tokens.finance);
  assert.equal(report.status, 200);
  assert.equal(report.body.items.length, 1);
  assert.equal(report.body.items[0].caseNumber, 2);
  assert.equal(report.body.items[0].remainingMinor, 65000);
  assert.equal(report.body.totals.remainingMinor, 65000);

  const all = await call("GET", "/api/reports/dental-outstanding-balances?outstandingOnly=0", tokens.finance);
  assert.equal(all.body.items.length, 2);
  assert.equal(all.body.totals.totalMinor, 180000);
  assert.equal(all.body.totals.paidMinor, 115000);

  assert.equal((await call("GET", "/api/reports/dental-outstanding-balances", tokens.cashier)).status, 403);
  assert.equal((await call("GET", "/api/reports/dental-outstanding-balances?from=bad", tokens.finance)).status, 400);
});

test("roles are enforced on the server", async () => {
  assert.equal((await call("POST", "/api/service-cases", tokens.cashier, { patientId: ids.patient, clinicId: ids.clinic, providerId: ids.provider, serviceId: ids.service })).status, 403);
  assert.equal((await call("POST", "/api/cashier/payments", tokens.reception, { invoiceId: ids.invoice, amountMinor: 1, method: "cash", receiptBookId: ids.book, idempotencyKey: "key-role-check-000001" })).status, 403);
  assert.equal((await call("GET", "/api/service-cases")).status, 401);
});
