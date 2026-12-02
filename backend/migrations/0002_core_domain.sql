-- Core hospital workflow schema. Apply only to a fresh/test database until migration review is complete.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS patients (
  id TEXT PRIMARY KEY NOT NULL,
  mrn TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  date_of_birth TEXT,
  sex TEXT CHECK (sex IN ('female','male','unknown')),
  phone TEXT,
  national_id_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','merged','inactive'))
);
CREATE INDEX IF NOT EXISTS idx_patients_name ON patients(full_name);
CREATE INDEX IF NOT EXISTS idx_patients_phone ON patients(phone);

CREATE TABLE IF NOT EXISTS clinics (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);
CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY NOT NULL,
  staff_code TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  specialty_clinic_id TEXT REFERENCES clinics(id),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);
CREATE TABLE IF NOT EXISTS service_catalog (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
  currency_code TEXT NOT NULL CHECK (length(currency_code)=3),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  effective_from TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS visits (
  id TEXT PRIMARY KEY NOT NULL,
  visit_number TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  clinic_id TEXT NOT NULL REFERENCES clinics(id),
  provider_id TEXT NOT NULL REFERENCES providers(id),
  service_id TEXT NOT NULL REFERENCES service_catalog(id),
  queue_number TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('awaiting_payment','paid_waiting','in_consultation','completed','cancelled','emergency')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_visits_queue ON visits(clinic_id,status,created_at);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY NOT NULL,
  invoice_number TEXT NOT NULL UNIQUE,
  visit_id TEXT NOT NULL UNIQUE REFERENCES visits(id),
  original_amount_minor INTEGER NOT NULL CHECK (original_amount_minor >= 0),
  discount_amount_minor INTEGER NOT NULL DEFAULT 0 CHECK (discount_amount_minor >= 0),
  final_amount_minor INTEGER NOT NULL CHECK (final_amount_minor >= 0),
  currency_code TEXT NOT NULL CHECK (length(currency_code)=3),
  discount_reason TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','paid','partially_refunded','refunded','void')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (discount_amount_minor <= original_amount_minor),
  CHECK (final_amount_minor = original_amount_minor - discount_amount_minor)
);

CREATE TABLE IF NOT EXISTS receipt_books (
  id TEXT PRIMARY KEY NOT NULL,
  book_code TEXT NOT NULL UNIQUE,
  sequence_from INTEGER NOT NULL,
  sequence_to INTEGER NOT NULL,
  last_used_sequence INTEGER,
  assigned_to TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','closed','returned','under_review')),
  CHECK (sequence_from > 0 AND sequence_to >= sequence_from),
  CHECK (last_used_sequence IS NULL OR (last_used_sequence >= sequence_from-1 AND last_used_sequence <= sequence_to))
);
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY NOT NULL,
  payment_number TEXT NOT NULL UNIQUE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency_code TEXT NOT NULL CHECK (length(currency_code)=3),
  method TEXT NOT NULL CHECK (method IN ('cash','card','bank_transfer','other')),
  cashier_user_id TEXT NOT NULL,
  receipt_book_id TEXT REFERENCES receipt_books(id),
  physical_receipt_sequence INTEGER,
  collected_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  idempotency_key TEXT NOT NULL UNIQUE,
  UNIQUE(receipt_book_id,physical_receipt_sequence),
  CHECK ((receipt_book_id IS NULL AND physical_receipt_sequence IS NULL) OR (receipt_book_id IS NOT NULL AND physical_receipt_sequence IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS refund_requests (
  id TEXT PRIMARY KEY NOT NULL,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  original_payment_id TEXT NOT NULL REFERENCES payments(id),
  requested_amount_minor INTEGER NOT NULL CHECK (requested_amount_minor > 0),
  approved_amount_minor INTEGER CHECK (approved_amount_minor IS NULL OR approved_amount_minor >= 0),
  reason TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  approved_by TEXT,
  status TEXT NOT NULL CHECK (status IN ('requested','pending_review','approved','rejected','paid')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS refund_payments (
  id TEXT PRIMARY KEY NOT NULL,
  refund_request_id TEXT NOT NULL REFERENCES refund_requests(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  method TEXT NOT NULL,
  cashier_user_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  refunded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY NOT NULL,
  actor_user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  correlation_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_events(entity_type,entity_id,occurred_at);
CREATE TRIGGER IF NOT EXISTS audit_events_no_update
BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT,'audit_events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_events_no_delete
BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT,'audit_events are append-only'); END;
