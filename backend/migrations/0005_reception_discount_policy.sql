ALTER TABLE users ADD COLUMN discount_limit_minor INTEGER NOT NULL DEFAULT 0 CHECK (discount_limit_minor >= 0);
ALTER TABLE users ADD COLUMN discount_limit_bps INTEGER NOT NULL DEFAULT 0 CHECK (discount_limit_bps >= 0 AND discount_limit_bps <= 10000);
CREATE UNIQUE INDEX IF NOT EXISTS idx_visits_queue_number_unique ON visits(queue_number);
CREATE INDEX IF NOT EXISTS idx_invoices_status_created ON invoices(status,created_at);
