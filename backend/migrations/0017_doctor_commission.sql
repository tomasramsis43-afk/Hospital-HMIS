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
  created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  CHECK ((kind='percent' AND percent_bps IS NOT NULL AND fixed_minor IS NULL) OR (kind='fixed' AND fixed_minor IS NOT NULL AND percent_bps IS NULL)),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CHECK (clinic_id IS NULL OR (provider_id IS NULL AND service_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_commission_rules_scope ON doctor_commission_rules(provider_id,service_id,clinic_id,effective_from);

CREATE TABLE IF NOT EXISTS invoice_commissions (
  invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES invoices(id),
  provider_id TEXT NOT NULL REFERENCES providers(id),
  rule_id TEXT REFERENCES doctor_commission_rules(id),
  basis_amount_minor INTEGER NOT NULL CHECK (basis_amount_minor >= 0),
  doctor_share_minor INTEGER NOT NULL CHECK (doctor_share_minor >= 0),
  hospital_share_minor INTEGER NOT NULL CHECK (hospital_share_minor >= 0),
  created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  CHECK (doctor_share_minor + hospital_share_minor = basis_amount_minor)
);
CREATE INDEX IF NOT EXISTS idx_invoice_commissions_provider ON invoice_commissions(provider_id);

CREATE OR REPLACE FUNCTION commission_rules_no_delete_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'commission rules cannot be deleted';
END;
$$;
CREATE TRIGGER commission_rules_no_delete BEFORE DELETE ON doctor_commission_rules FOR EACH ROW EXECUTE FUNCTION commission_rules_no_delete_fn();

CREATE OR REPLACE FUNCTION commission_rules_end_only_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.provider_id IS DISTINCT FROM OLD.provider_id OR NEW.service_id IS DISTINCT FROM OLD.service_id OR NEW.clinic_id IS DISTINCT FROM OLD.clinic_id
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.percent_bps IS DISTINCT FROM OLD.percent_bps OR NEW.fixed_minor IS DISTINCT FROM OLD.fixed_minor
     OR NEW.effective_from IS DISTINCT FROM OLD.effective_from OR NEW.created_by IS DISTINCT FROM OLD.created_by OR OLD.effective_to IS NOT NULL THEN
    RAISE EXCEPTION 'commission rules can only be ended once';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER commission_rules_end_only BEFORE UPDATE ON doctor_commission_rules FOR EACH ROW EXECUTE FUNCTION commission_rules_end_only_fn();

CREATE OR REPLACE FUNCTION invoice_commissions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'invoice commissions are immutable';
END;
$$;
CREATE TRIGGER invoice_commissions_no_update BEFORE UPDATE ON invoice_commissions FOR EACH ROW EXECUTE FUNCTION invoice_commissions_immutable();
CREATE TRIGGER invoice_commissions_no_delete BEFORE DELETE ON invoice_commissions FOR EACH ROW EXECUTE FUNCTION invoice_commissions_immutable();
