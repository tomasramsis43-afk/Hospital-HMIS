CREATE TABLE IF NOT EXISTS diagnostic_orders (
  id TEXT PRIMARY KEY NOT NULL,
  order_number TEXT NOT NULL UNIQUE,
  medical_document_id TEXT NOT NULL REFERENCES medical_documents(id),
  patient_id TEXT NOT NULL REFERENCES patients(id),
  visit_id TEXT REFERENCES visits(id),
  emergency_encounter_id TEXT REFERENCES emergency_encounters(id),
  modality TEXT NOT NULL CHECK (modality IN ('lab','radiology')),
  requested_items_json TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'routine' CHECK (priority IN ('routine','urgent','stat')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','collected','in_progress','completed','cancelled')),
  entered_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  CHECK (visit_id IS NULL OR emergency_encounter_id IS NULL)
);
CREATE INDEX IF NOT EXISTS idx_diagnostic_orders_worklist ON diagnostic_orders(modality,status,priority,created_at);
CREATE INDEX IF NOT EXISTS idx_diagnostic_orders_patient ON diagnostic_orders(patient_id,created_at);

CREATE TABLE IF NOT EXISTS diagnostic_results (
  id TEXT PRIMARY KEY NOT NULL,
  diagnostic_order_id TEXT NOT NULL REFERENCES diagnostic_orders(id),
  result_json TEXT NOT NULL,
  report_object_key TEXT,
  entered_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS idx_diagnostic_results_order ON diagnostic_results(diagnostic_order_id,created_at);

CREATE OR REPLACE FUNCTION diagnostic_results_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'diagnostic results are append-only';
END;
$$;
CREATE TRIGGER diagnostic_results_no_update BEFORE UPDATE ON diagnostic_results FOR EACH ROW EXECUTE FUNCTION diagnostic_results_append_only();
CREATE TRIGGER diagnostic_results_no_delete BEFORE DELETE ON diagnostic_results FOR EACH ROW EXECUTE FUNCTION diagnostic_results_append_only();
