-- Patient demographic profile, duplicate detection support and an audited merge trail.
-- national_id_hash already exists from migration 0002; only its lookup index is added here.
-- Additive only.

ALTER TABLE patients ADD COLUMN address TEXT;
ALTER TABLE patients ADD COLUMN emergency_contact_name TEXT;
ALTER TABLE patients ADD COLUMN emergency_contact_phone TEXT;
ALTER TABLE patients ADD COLUMN merged_into_patient_id TEXT REFERENCES patients(id);

CREATE INDEX IF NOT EXISTS idx_patients_national_id_hash ON patients(national_id_hash);
CREATE INDEX IF NOT EXISTS idx_patients_merged_into ON patients(merged_into_patient_id);

CREATE TABLE IF NOT EXISTS patient_merges (
  id TEXT PRIMARY KEY NOT NULL,
  source_patient_id TEXT NOT NULL UNIQUE REFERENCES patients(id),
  target_patient_id TEXT NOT NULL REFERENCES patients(id),
  reason TEXT NOT NULL,
  merged_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  CHECK (source_patient_id <> target_patient_id)
);
CREATE INDEX IF NOT EXISTS idx_patient_merges_target ON patient_merges(target_patient_id,created_at);

CREATE OR REPLACE FUNCTION patient_merges_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'patient merges are append-only';
END;
$$;
CREATE TRIGGER patient_merges_no_update BEFORE UPDATE ON patient_merges FOR EACH ROW EXECUTE FUNCTION patient_merges_append_only();
CREATE TRIGGER patient_merges_no_delete BEFORE DELETE ON patient_merges FOR EACH ROW EXECUTE FUNCTION patient_merges_append_only();
