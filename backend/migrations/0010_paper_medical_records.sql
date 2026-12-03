CREATE TABLE IF NOT EXISTS medical_documents (
  id TEXT PRIMARY KEY NOT NULL,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  visit_id TEXT REFERENCES visits(id),
  emergency_encounter_id TEXT REFERENCES emergency_encounters(id),
  document_type TEXT NOT NULL CHECK (document_type IN ('outpatient_consultation','medical_history','examination','diagnosis','treatment_plan','prescription','lab_order','radiology_order','referral','follow_up','emergency_assessment','emergency_treatment','nursing_note','medication_administration','admission_note','discharge_summary')),
  author_provider_id TEXT NOT NULL REFERENCES providers(id),
  source_document_date TEXT NOT NULL,
  entered_by TEXT NOT NULL REFERENCES users(id),
  scan_object_key TEXT NOT NULL,
  structured_content_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  CHECK (visit_id IS NULL OR emergency_encounter_id IS NULL)
);
CREATE INDEX IF NOT EXISTS idx_medical_documents_patient_date ON medical_documents(patient_id,source_document_date);
CREATE INDEX IF NOT EXISTS idx_medical_documents_visit ON medical_documents(visit_id);
CREATE INDEX IF NOT EXISTS idx_medical_documents_er ON medical_documents(emergency_encounter_id);

CREATE TABLE IF NOT EXISTS medical_document_reviews (
  id TEXT PRIMARY KEY NOT NULL,
  medical_document_id TEXT NOT NULL REFERENCES medical_documents(id),
  reviewer_user_id TEXT NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL CHECK (decision IN ('verified_transcription','correction_required')),
  note TEXT,
  reviewed_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS idx_medical_document_reviews_doc ON medical_document_reviews(medical_document_id,reviewed_at);

CREATE TABLE IF NOT EXISTS medical_document_amendments (
  id TEXT PRIMARY KEY NOT NULL,
  medical_document_id TEXT NOT NULL REFERENCES medical_documents(id),
  amended_by TEXT NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  amendment_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS idx_medical_document_amendments_doc ON medical_document_amendments(medical_document_id,created_at);

CREATE OR REPLACE FUNCTION medical_document_reviews_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'medical document reviews are append-only';
END;
$$;
CREATE TRIGGER medical_document_reviews_no_update BEFORE UPDATE ON medical_document_reviews FOR EACH ROW EXECUTE FUNCTION medical_document_reviews_append_only();
CREATE TRIGGER medical_document_reviews_no_delete BEFORE DELETE ON medical_document_reviews FOR EACH ROW EXECUTE FUNCTION medical_document_reviews_append_only();

CREATE OR REPLACE FUNCTION medical_document_amendments_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'medical document amendments are append-only';
END;
$$;
CREATE TRIGGER medical_document_amendments_no_update BEFORE UPDATE ON medical_document_amendments FOR EACH ROW EXECUTE FUNCTION medical_document_amendments_append_only();
CREATE TRIGGER medical_document_amendments_no_delete BEFORE DELETE ON medical_document_amendments FOR EACH ROW EXECUTE FUNCTION medical_document_amendments_append_only();

CREATE OR REPLACE FUNCTION medical_documents_no_delete_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'medical documents cannot be deleted';
END;
$$;
CREATE TRIGGER medical_documents_no_delete BEFORE DELETE ON medical_documents FOR EACH ROW EXECUTE FUNCTION medical_documents_no_delete_fn();

CREATE OR REPLACE FUNCTION medical_documents_no_update_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'medical source documents are immutable; append an amendment';
END;
$$;
CREATE TRIGGER medical_documents_no_update BEFORE UPDATE ON medical_documents FOR EACH ROW EXECUTE FUNCTION medical_documents_no_update_fn();
