-- Multi-session services (for example dental root canal) paid in installments against one fixed reference number.

CREATE TABLE IF NOT EXISTS service_case_counter (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  last_number INTEGER NOT NULL DEFAULT 0 CHECK (last_number >= 0)
);
INSERT INTO service_case_counter(id,last_number) VALUES (1,0) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS service_cases (
  id TEXT PRIMARY KEY NOT NULL,
  case_number INTEGER NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  clinic_id TEXT NOT NULL REFERENCES clinics(id),
  provider_id TEXT NOT NULL REFERENCES providers(id),
  service_id TEXT NOT NULL REFERENCES service_catalog(id),
  total_amount_minor INTEGER NOT NULL CHECK (total_amount_minor > 0),
  currency_code TEXT NOT NULL CHECK (length(currency_code)=3),
  planned_sessions INTEGER CHECK (planned_sessions IS NULL OR (planned_sessions BETWEEN 1 AND 60)),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS idx_service_cases_patient ON service_cases(patient_id);
CREATE INDEX IF NOT EXISTS idx_service_cases_clinic_created ON service_cases(clinic_id,created_at);

CREATE TABLE IF NOT EXISTS service_case_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  case_id TEXT NOT NULL REFERENCES service_cases(id),
  session_number INTEGER NOT NULL CHECK (session_number >= 1),
  visit_id TEXT NOT NULL UNIQUE REFERENCES visits(id),
  status TEXT NOT NULL CHECK (status IN ('scheduled','attended','in_progress','completed','postponed','cancelled')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  UNIQUE(case_id,session_number)
);

ALTER TABLE invoices ADD COLUMN paid_amount_minor INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount_minor >= 0);
ALTER TABLE invoices ADD COLUMN service_case_id TEXT REFERENCES service_cases(id);
UPDATE invoices SET paid_amount_minor=final_amount_minor WHERE status IN ('paid','partially_refunded','refunded');
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_service_case ON invoices(service_case_id) WHERE service_case_id IS NOT NULL;

CREATE OR REPLACE FUNCTION invoices_paid_not_above_final_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.paid_amount_minor > NEW.final_amount_minor THEN
    RAISE EXCEPTION 'paid amount cannot exceed invoice total';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoices_paid_not_above_final BEFORE UPDATE OF paid_amount_minor ON invoices FOR EACH ROW EXECUTE FUNCTION invoices_paid_not_above_final_fn();

-- Case invoices accept several payments. Non-case invoices stay single-payment, enforced by the cashier transaction.
DROP INDEX IF EXISTS idx_payments_invoice_once;
CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);
