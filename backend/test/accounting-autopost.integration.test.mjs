import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "hmis-autopost-"));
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
    if (role === "cashier") ids.cashier = created.body.id;
    tokens[role] = await login(username, "staff-password-123");
  }
  ids.clinic = (await call("POST", "/api/admin/clinics", tokens.admin, { code: "gen", nameAr: "عامة", nameEn: "General" })).body.id;
  ids.provider = (await call("POST", "/api/admin/providers", tokens.admin, { staffCode: "D-1", displayName: "Dr Ledger", clinicId: ids.clinic })).body.id;
  ids.service = (await call("POST", "/api/admin/services", tokens.admin, { code: "CONS", nameAr: "كشف", nameEn: "Consultation", priceMinor: 10000, currencyCode: "EGP", effectiveFrom: "2026-01-01" })).body.id;
  ids.book = (await call("POST", "/api/admin/receipt-books", tokens.admin, { bookCode: "B-1", sequenceFrom: 1, sequenceTo: 100, assignedTo: ids.cashier })).body.id;
  const shift = await call("POST", "/api/cashier/shifts/open", tokens.cashier, { openingFloatMinor: 0, currencyCode: "EGP" });
  assert.equal(shift.status, 201);
  ids.shift = shift.body.id;
  const patient = await call("POST", "/api/patients", tokens.reception, { fullName: "Ledger Patient", phone: "0105555555", nationalId: "29001011234567", address: "Cairo" });
  assert.equal(patient.status, 201);
  ids.patient = patient.body.id;
});

after(async () => {
  await app.close();
  await database.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("patient registration detects duplicates and requires explicit confirmation", async () => {
  const duplicate = await call("POST", "/api/patients", tokens.reception, { fullName: "Ledger Patient", phone: "0105555555" });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error, "possible_duplicate_patient");
  assert.equal(duplicate.body.requiresConfirmation, true);
  assert.ok(duplicate.body.duplicates.some(item => item.matchReason === "phone" || item.matchReason === "national_id"));

  const confirmed = await call("POST", "/api/patients", tokens.reception, { fullName: "Ledger Patient", phone: "0105555555", confirmDuplicate: true });
  assert.equal(confirmed.status, 201);
  ids.secondPatient = confirmed.body.id;

  const detail = await call("GET", `/api/patients/${ids.patient}`, tokens.reception);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.patient.nationalIdPresent, true);
  assert.equal(detail.body.patient.address, "Cairo");
});

test("invoice accrual and cash payment post balanced double-entry journals", async () => {
  const rule = await call("POST", "/api/commission/rules", tokens.finance, { providerId: ids.provider, kind: "percent", percentBps: 2000, effectiveFrom: "2026-01-01" });
  assert.equal(rule.status, 201);

  const visit = await call("POST", "/api/reception/visits", tokens.reception, { patientId: ids.patient, clinicId: ids.clinic, providerId: ids.provider, serviceId: ids.service });
  assert.equal(visit.status, 201);
  const invoiceId = visit.body.invoice.id;

  const accrual = await database.execute({ sql: "SELECT id FROM journal_entries WHERE source_type='invoice_commission' AND source_id=?", args: [invoiceId] });
  assert.equal(accrual.rows.length, 1);

  const payment = await call("POST", "/api/cashier/payments", tokens.cashier, { invoiceId, amountMinor: 10000, method: "cash", receiptBookId: ids.book, idempotencyKey: "ledger-payment-key-0001" });
  assert.equal(payment.status, 201);

  const paymentEntry = await database.execute({ sql: "SELECT id FROM journal_entries WHERE source_type='payment' AND status='posted'" });
  assert.equal(paymentEntry.rows.length, 1);
  const lines = await database.execute({ sql: "SELECT account_id,debit_minor,credit_minor FROM journal_lines WHERE entry_id=? ORDER BY line_number", args: [paymentEntry.rows[0].id] });
  assert.deepEqual(lines.rows.map(row => [row.account_id, Number(row.debit_minor), Number(row.credit_minor)]), [
    ["acc-1110", 10000, 0],
    ["acc-4110", 0, 10000],
  ]);

  const trial = await call("GET", "/api/reports/trial-balance", tokens.finance);
  assert.equal(trial.status, 200);
  assert.equal(trial.body.totals.debitMinor, trial.body.totals.creditMinor);

  const income = await call("GET", "/api/reports/income-statement", tokens.finance);
  assert.equal(income.status, 200);
  assert.equal(income.body.totals.revenueMinor, 10000);
});

test("cashier shift reports expected cash, closes with zero variance and is approved independently", async () => {
  const current = await call("GET", "/api/cashier/shifts/current", tokens.cashier);
  assert.equal(current.status, 200);
  assert.equal(current.body.totals.cashCollectedMinor, 10000);
  assert.equal(current.body.totals.expectedCashMinor, 10000);

  assert.equal((await call("POST", `/api/cashier/shifts/${ids.shift}/approve`, tokens.finance, {})).status, 409);
  const closed = await call("POST", `/api/cashier/shifts/${ids.shift}/close`, tokens.cashier, { countedCashMinor: 10000, note: "balanced" });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.varianceMinor, 0);
  assert.equal(closed.body.expectedCashMinor, 10000);

  const approved = await call("POST", `/api/cashier/shifts/${ids.shift}/approve`, tokens.finance, { note: "checked" });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.status, "approved");
});

test("dashboard returns live counts instead of placeholders", async () => {
  const summary = await call("GET", "/api/dashboard/summary", tokens.admin);
  assert.equal(summary.status, 200);
  assert.ok(summary.body.counts.visitsToday >= 1);
  assert.ok(summary.body.counts.activePatients >= 1);
  assert.equal(summary.body.currencyCode, "EGP");
  assert.ok(Array.isArray(summary.body.activity));
});


