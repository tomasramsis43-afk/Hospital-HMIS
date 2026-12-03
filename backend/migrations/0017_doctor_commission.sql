-- Doctor entitlement rules with effective dates. Rules are never edited or deleted; a rule can only be ended.
-- Each invoice stores the entitlement computed when it was created, so later rule changes never alter past transactions.

CREATE TABLE IF NOT EXISTS doctor_commission_rules (
  id TEXT PRIMARY KEY NOT NULL,
  provider_id TEXT REFERENCES providers(id),
  service_id TEXT REFERENCES service_catalog(id),
  clinic_id TEXT REFERENCES clinics(id),
  kind TEXT NOT NULL CHECK (kind IN ('percent','fixed')),
  percent_bps INTEGER CHECK (percent_bps IS NULL OR (percent_bps BETWEEN 0 AND 10000)),
  fixed_minor INTEGER CHECK (fixed_minor IS NULL OR fixed_minor >= 0),
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((kind='percent' AND percent_bps IS NOT NULL AND fixed_minor IS NULL) OR (kind='fixed' AND fixed_minor IS NOT NULL AND percent_bps IS NULL)),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CHECK (clinic_id IS NULL OR (provider_id IS NULL AND service_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_commission_rules_scope ON doctor_commission_rules(provider_id,service_id,clinic_id,effective_from);

CREATE TRIGGER IF NOT EXISTS commission_rules_no_delete
BEFORE DELETE ON doctor_commission_rules BEGIN SELECT RAISE(ABORT,'commission rules cannot be deleted'); END;
CREATE TRIGGER IF NOT EXISTS commission_rules_end_only
BEFORE UPDATE ON doctor_commission_rules
WHEN NEW.id IS NOT OLD.id OR NEW.provider_id IS NOT OLD.provider_id OR NEW.service_id IS NOT OLD.service_id OR NEW.clinic_id IS NOT OLD.clinic_id
  OR NEW.kind IS NOT OLD.kind OR NEW.percent_bps IS NOT OLD.percent_bps OR NEW.fixed_minor IS NOT OLD.fixed_minor
  OR NEW.effective_from IS NOT OLD.effective_from OR NEW.created_by IS NOT OLD.created_by OR OLD.effective_to IS NOT NULL
BEGIN SELECT RAISE(ABORT,'commission rules can only be ended once'); END;

CREATE TABLE IF NOT EXISTS invoice_commissions (
  invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES invoices(id),
  provider_id TEXT NOT NULL REFERENCES providers(id),
  rule_id TEXT REFERENCES doctor_commission_rules(id),
  basis_amount_minor INTEGER NOT NULL CHECK (basis_amount_minor >= 0),
  doctor_share_minor INTEGER NOT NULL CHECK (doctor_share_minor >= 0),
  hospital_share_minor INTEGER NOT NULL CHECK (hospital_share_minor >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (doctor_share_minor + hospital_share_minor = basis_amount_minor)
);
CREATE INDEX IF NOT EXISTS idx_invoice_commissions_provider ON invoice_commissions(provider_id);

CREATE TRIGGER IF NOT EXISTS invoice_commissions_no_update
BEFORE UPDATE ON invoice_commissions BEGIN SELECT RAISE(ABORT,'invoice commissions are immutable'); END;
CREATE TRIGGER IF NOT EXISTS invoice_commissions_no_delete
BEFORE DELETE ON invoice_commissions BEGIN SELECT RAISE(ABORT,'invoice commissions are immutable'); END;
