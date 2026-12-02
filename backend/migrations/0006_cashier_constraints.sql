-- OPD invoice is settled by one full payment in the initial cashier workflow.
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_invoice_once ON payments(invoice_id);
CREATE INDEX IF NOT EXISTS idx_payments_collected_at ON payments(collected_at);
