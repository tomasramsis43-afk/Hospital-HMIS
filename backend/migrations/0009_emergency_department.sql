CREATE TABLE IF NOT EXISTS triage_categories (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS emergency_encounters (
  id TEXT PRIMARY KEY NOT NULL,
  encounter_number TEXT NOT NULL UNIQUE,
  patient_id TEXT REFERENCES patients(id),
  temporary_patient_name TEXT,
  triage_category_id TEXT REFERENCES triage_categories(id),
  status TEXT NOT NULL CHECK (status IN ('registered','triaged','in_care','admitted','discharged','transferred')),
  presenting_complaint TEXT,
  registered_by TEXT NOT NULL REFERENCES users(id),
  triaged_by TEXT REFERENCES users(id),
  registered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  triaged_at TEXT,
  CHECK (patient_id IS NOT NULL OR temporary_patient_name IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_emergency_status_time ON emergency_encounters(status,registered_at);
CREATE INDEX IF NOT EXISTS idx_emergency_triage ON emergency_encounters(triage_category_id,status);
