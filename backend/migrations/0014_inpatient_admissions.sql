-- Inpatient ward, room, bed and admission lifecycle.
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS inpatient_wards (
 id TEXT PRIMARY KEY NOT NULL, code TEXT NOT NULL UNIQUE, name_ar TEXT NOT NULL, name_en TEXT NOT NULL,
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS inpatient_rooms (
 id TEXT PRIMARY KEY NOT NULL, ward_id TEXT NOT NULL REFERENCES inpatient_wards(id),
 room_number TEXT NOT NULL, room_type TEXT NOT NULL DEFAULT 'standard',
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)), UNIQUE(ward_id,room_number)
);
CREATE TABLE IF NOT EXISTS inpatient_beds (
 id TEXT PRIMARY KEY NOT NULL, room_id TEXT NOT NULL REFERENCES inpatient_rooms(id),
 bed_number TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available','maintenance','inactive')),
 UNIQUE(room_id,bed_number)
);
CREATE TABLE IF NOT EXISTS inpatient_admissions (
 id TEXT PRIMARY KEY NOT NULL, admission_number TEXT NOT NULL UNIQUE,
 patient_id TEXT NOT NULL REFERENCES patients(id),
 visit_id TEXT REFERENCES visits(id), emergency_encounter_id TEXT REFERENCES emergency_encounters(id),
 admission_reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'admitted' CHECK(status IN ('admitted','discharged','cancelled')),
 admitted_by TEXT NOT NULL REFERENCES users(id), admitted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 discharged_by TEXT REFERENCES users(id), discharged_at TEXT, discharge_note TEXT,
 CHECK((status='discharged' AND discharged_at IS NOT NULL AND discharged_by IS NOT NULL) OR status<>'discharged')
);
CREATE INDEX IF NOT EXISTS idx_inpatient_admissions_patient ON inpatient_admissions(patient_id,status);
CREATE INDEX IF NOT EXISTS idx_inpatient_admissions_status ON inpatient_admissions(status,admitted_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_admission_per_patient ON inpatient_admissions(patient_id) WHERE status='admitted';
CREATE TABLE IF NOT EXISTS inpatient_bed_assignments (
 id TEXT PRIMARY KEY NOT NULL, admission_id TEXT NOT NULL REFERENCES inpatient_admissions(id),
 bed_id TEXT NOT NULL REFERENCES inpatient_beds(id),
 assigned_by TEXT NOT NULL REFERENCES users(id),
 assigned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 released_by TEXT REFERENCES users(id), released_at TEXT, release_reason TEXT,
 CHECK((released_at IS NULL AND released_by IS NULL) OR (released_at IS NOT NULL AND released_by IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_assignment_per_bed ON inpatient_bed_assignments(bed_id) WHERE released_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_bed_per_admission ON inpatient_bed_assignments(admission_id) WHERE released_at IS NULL;
CREATE TRIGGER IF NOT EXISTS inpatient_assignment_requires_available_bed
BEFORE INSERT ON inpatient_bed_assignments
WHEN (SELECT status FROM inpatient_beds WHERE id=NEW.bed_id) <> 'available'
BEGIN SELECT RAISE(ABORT,'bed_not_available'); END;
CREATE TRIGGER IF NOT EXISTS inpatient_assignment_requires_active_admission
BEFORE INSERT ON inpatient_bed_assignments
WHEN (SELECT status FROM inpatient_admissions WHERE id=NEW.admission_id) <> 'admitted'
BEGIN SELECT RAISE(ABORT,'admission_not_active'); END;
CREATE TRIGGER IF NOT EXISTS inpatient_assignments_no_delete
BEFORE DELETE ON inpatient_bed_assignments BEGIN SELECT RAISE(ABORT,'bed_assignments_are_append_only'); END;
CREATE TABLE IF NOT EXISTS inpatient_transfers (
 id TEXT PRIMARY KEY NOT NULL, admission_id TEXT NOT NULL REFERENCES inpatient_admissions(id),
 from_bed_id TEXT NOT NULL REFERENCES inpatient_beds(id), to_bed_id TEXT NOT NULL REFERENCES inpatient_beds(id),
 transferred_by TEXT NOT NULL REFERENCES users(id), transferred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 reason TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inpatient_transfer_admission ON inpatient_transfers(admission_id,transferred_at);
