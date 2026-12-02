ALTER TABLE visits ADD COLUMN queue_date TEXT;
UPDATE visits SET queue_date=substr(created_at,1,10) WHERE queue_date IS NULL;
DROP INDEX IF EXISTS idx_visits_queue_number_unique;
CREATE UNIQUE INDEX IF NOT EXISTS idx_visits_queue_scope ON visits(clinic_id,queue_date,queue_number);
CREATE TABLE IF NOT EXISTS queue_counters (
  clinic_id TEXT NOT NULL REFERENCES clinics(id),
  queue_date TEXT NOT NULL,
  last_number INTEGER NOT NULL DEFAULT 0 CHECK (last_number >= 0),
  PRIMARY KEY(clinic_id,queue_date)
);
