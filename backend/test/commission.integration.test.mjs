import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "hmis-commission-"));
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
const price = 75000;

async function call(method, url, token, payload) {
  const response = await app.inject({ method, url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: response.statusCode, body: response.body ? JSON.parse(response.body) : null };
}
const login = async (username, password) => (await call("POST", "/api/auth/login", null, { username, password })).body.accessToken;
const newVisit = async () => (await call("POST", "/api/reception/visits", tokens.reception, { patientId: ids.patient, clinicId: ids.clinic, providerId: ids.provider, serviceId: ids.service })).body;
const snapshot = async (invoiceId) => (await database.execute({ sql: "SELECT * FROM invoice_commissions WHERE invoice_id=?", args: [invoiceId] })).rows[0];

before(async () => {
  await runMigrations();
  app = await buildApp({ logger: false });
  await call("POST", "/api/auth/bootstrap-admin", null, { bootstrapToken: process.env.BOOTSTRAP_ADMIN_TOKEN, username: "admin1", password: "admin-password-123", displayName: "Admin" });
  tokens.admin = await login("admin1", "admin-password-123");
  for (const [username, role] of [["recep1", "reception"], ["fin1", "finance"], ["cash1", "cashier"]]) {
    await call("POST", "/api/admin/users", tokens.admin, { username, password: "staff-password-123", displayName: username, role });
    tokens[role] = await login(username, "staff-password-123");
  }
  ids.clinic = (await call("POST", "/api/admin/clinics", tokens.admin, { code: "derm", nameAr: "جلدية", nameEn: "Dermatology" })).body.id;
  ids.provider = (await call("POST", "/api/admin/providers", tokens.admin, { staffCode: "D-9", displayName: "Dr Rule", clinicId: ids.clinic })).body.id;
  ids.service = (await call("POST", "/api/admin/services", tokens.admin, { code: "CONS", nameAr: "كشف", nameEn: "Consultation", priceMinor: price, currencyCode: "EGP", effectiveFrom: "2026-01-01" })).body.id;
  ids.patient = (await call("POST", "/api/patients", tokens.reception, { fullName: "Rule Patient", phone: "0111111111" })).body.id;
  const shift = await call("POST", "/api/cashier/shifts/open", tokens.cashier, { openingFloatMinor: 0, currencyCode: "EGP" });
  assert.equal(shift.status, 201);
});

after(async () => {
  await app.close();
  await database.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("a visit without any rule gives the hospital the full amount", async () => {
  const visit = await newVisit();
  const row = await snapshot(visit.invoice.id);
  assert.equal(Number(row.doctor_share_minor), 0);
  assert.equal(Number(row.hospital_share_minor), price);
  assert.equal(row.rule_id, null);
});

test("a rule is applied at invoice creation and frozen afterwards", async () => {
  const created = await call("POST", "/api/commission/rules", tokens.finance, { providerId: ids.provider, kind: "percent", percentBps: 4500, effectiveFrom: "2026-01-01" });
  assert.equal(created.status, 201);
  ids.ruleA = created.body.id;
  const visitA = await newVisit();
  const rowA = await snapshot(visitA.invoice.id);
  assert.equal(Number(rowA.doctor_share_minor), Math.floor(price * 0.45));
  assert.equal(Number(rowA.hospital_share_minor), price - Math.floor(price * 0.45));
  assert.equal(rowA.rule_id, ids.ruleA);

  assert.equal((await call("POST", `/api/commission/rules/${ids.ruleA}/end`, tokens.finance, { effectiveTo: "2026-01-01" })).status, 200);
  const replacement = await call("POST", "/api/commission/rules", tokens.finance, { providerId: ids.provider, kind: "fixed", fixedMinor: 20000, effectiveFrom: "2026-01-02" });
  assert.equal(replacement.status, 201);
  const visitB = await newVisit();
  assert.equal(Number((await snapshot(visitB.invoice.id)).doctor_share_minor), 20000);
  assert.equal(Number((await snapshot(visitA.invoice.id)).doctor_share_minor), Math.floor(price * 0.45), "rule change must not touch earlier invoices");
});

test("overlapping rules for the same scope are rejected", async () => {
  const overlap = await call("POST", "/api/commission/rules", tokens.finance, { providerId: ids.provider, kind: "percent", percentBps: 3000, effectiveFrom: "2026-02-01" });
  assert.equal(overlap.status, 409);
  assert.equal(overlap.body.error, "commission_rule_overlaps_existing");
  const otherScope = await call("POST", "/api/commission/rules", tokens.finance, { providerId: ids.provider, serviceId: ids.service, kind: "percent", percentBps: 3000, effectiveFrom: "2026-02-01" });
  assert.equal(otherScope.status, 201);
});

test("rules cannot be edited or deleted at the database level", async () => {
  await assert.rejects(database.execute({ sql: "UPDATE doctor_commission_rules SET percent_bps=1 WHERE id=?", args: [ids.ruleA] }), /can only be ended/);
  await assert.rejects(database.execute({ sql: "DELETE FROM doctor_commission_rules WHERE id=?", args: [ids.ruleA] }), /cannot be deleted/);
  await assert.rejects(database.execute("UPDATE invoice_commissions SET doctor_share_minor=0"), /immutable/);
});

test("validation and permissions", async () => {
  const bad = [
    { kind: "percent", percentBps: 10001, effectiveFrom: "2026-01-01" },
    { kind: "percent", percentBps: 50.5, effectiveFrom: "2026-01-01" },
    { kind: "percent", percentBps: 5000, fixedMinor: 100, effectiveFrom: "2026-01-01" },
    { kind: "fixed", fixedMinor: -1, effectiveFrom: "2026-01-01" },
    { kind: "percent", percentBps: 5000, effectiveFrom: "01/01/2026" },
    { kind: "percent", percentBps: 5000, effectiveFrom: "2026-05-01", effectiveTo: "2026-04-01" },
    { kind: "percent", percentBps: 5000, clinicId: ids.clinic, providerId: ids.provider, effectiveFrom: "2026-01-01" },
  ];
  for (const payload of bad) assert.equal((await call("POST", "/api/commission/rules", tokens.finance, payload)).status, 400, JSON.stringify(payload));
  assert.equal((await call("POST", "/api/commission/rules", tokens.reception, { kind: "percent", percentBps: 100, effectiveFrom: "2026-01-01" })).status, 403);
  assert.equal((await call("GET", "/api/commission/rules", tokens.cashier)).status, 403);
  assert.equal((await call("GET", "/api/commission/rules", tokens.finance)).status, 200);
});

test("installment cases freeze the entitlement on the case invoice", async () => {
  const created = await call("POST", "/api/service-cases", tokens.reception, { patientId: ids.patient, clinicId: ids.clinic, providerId: ids.provider, serviceId: ids.service, plannedSessions: 2 });
  assert.equal(created.status, 201);
  const row = await snapshot(created.body.invoice.id);
  assert.equal(Number(row.doctor_share_minor) + Number(row.hospital_share_minor), price);
  assert.equal(Number(row.basis_amount_minor), price);
});

test("doctor waiver reverses the receipt, issues a hospital-share receipt and returns the doctor share", async () => {
  const cashier = (await call("GET", "/api/admin/users", tokens.admin)).body.items.find(u => u.username === "cash1");
  const book = await call("POST", "/api/admin/receipt-books", tokens.admin, { bookCode: "W-1", sequenceFrom: 1, sequenceTo: 50, assignedTo: cashier.id });
  assert.equal(book.status, 201);
  const ruleId = (await call("GET", "/api/commission/rules", tokens.finance)).body.items.find(r => r.kind === "fixed" && !r.effective_to && !r.service_id).id;
  assert.ok(ruleId);
  const visit = await newVisit();
  const invoiceId = visit.invoice.id;
  const share = await snapshot(invoiceId);
  const doctor = Number(share.doctor_share_minor), hospital = Number(share.hospital_share_minor);
  assert.ok(doctor > 0);

  const early = await call("POST", "/api/commission/waivers", tokens.finance, { invoiceId, reason: "doctor waives share" });
  assert.equal(early.status, 409, "unpaid invoice cannot be waived");

  const pay = await call("POST", "/api/cashier/payments", tokens.cashier, { invoiceId, amountMinor: price, method: "cash", receiptBookId: book.body.id, idempotencyKey: "waiver-pay-key-0001" });
  assert.equal(pay.status, 201);

  assert.equal((await call("POST", "/api/commission/waivers", tokens.reception, { invoiceId, reason: "x y z" })).status, 403);
  assert.equal((await call("POST", "/api/commission/waivers", tokens.finance, { invoiceId, reason: "" })).status, 400);
  const approved = await call("POST", "/api/commission/waivers", tokens.finance, { invoiceId, reason: "doctor waives share" });
  assert.equal(approved.status, 201);
  assert.equal(approved.body.waivedMinor, doctor);
  assert.equal(approved.body.hospitalShareMinor, hospital);
  assert.equal((await call("POST", "/api/commission/waivers", tokens.finance, { invoiceId, reason: "again please" })).status, 409);

  const exec = { method: "cash", receiptBookId: book.body.id, idempotencyKey: "waiver-exec-key-0001" };
  assert.equal((await call("POST", `/api/commission/waivers/${approved.body.id}/execute`, tokens.finance, exec)).status, 403);
  const done = await call("POST", `/api/commission/waivers/${approved.body.id}/execute`, tokens.cashier, exec);
  assert.equal(done.status, 201);
  assert.equal(done.body.replacementAmountMinor, hospital);
  assert.equal(done.body.returnedToPatientMinor, doctor);
  assert.equal((await call("POST", `/api/commission/waivers/${approved.body.id}/execute`, tokens.cashier, exec)).body.status, "already_executed");

  const payments = (await database.execute({ sql: "SELECT amount_minor,reversal_waiver_id FROM payments WHERE invoice_id=? ORDER BY collected_at,rowid", args: [invoiceId] })).rows;
  assert.equal(payments.length, 2);
  assert.equal(payments[0].reversal_waiver_id, approved.body.id);
  assert.equal(Number(payments[1].amount_minor), hospital);
  const invoice = (await database.execute({ sql: "SELECT paid_amount_minor,final_amount_minor,status FROM invoices WHERE id=?", args: [invoiceId] })).rows[0];
  assert.equal(Number(invoice.paid_amount_minor), hospital);
  assert.equal(Number(invoice.final_amount_minor), price);
  assert.equal(invoice.status, "paid");

  const report = (await call("GET", "/api/reports/doctor-entitlements", tokens.finance)).body.items.find(i => i.providerId === ids.provider);
  assert.ok(report.waivedMinor >= doctor);

  const refund = await call("POST", "/api/refunds/requests", tokens.reception, { invoiceId, paymentId: (await database.execute({ sql: "SELECT id FROM payments WHERE reversal_waiver_id=?", args: [approved.body.id] })).rows[0].id, amountMinor: 100, reason: "try reversed" });
  assert.equal(refund.status, 409);
  assert.equal(refund.body.error, "payment_reversed_by_doctor_waiver");

  await assert.rejects(database.execute({ sql: "UPDATE doctor_waivers SET waived_minor=1 WHERE id=?", args: [approved.body.id] }), /executed once/);
  await assert.rejects(database.execute({ sql: "DELETE FROM doctor_waivers WHERE id=?", args: [approved.body.id] }), /cannot be deleted/);

  const listed = (await call("GET", "/api/commission/waivers", tokens.finance)).body.items;
  assert.equal(listed.find(i => i.id === approved.body.id).status, "executed");
});
