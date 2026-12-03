-- An invoice can be settled by multiple payments (installments, reversals, waivers).
-- Keep one row per payment; idempotency_key and payment_number stay unique.
CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);
CREATE INDEX IF NOT EXISTS idx_payments_collected_at ON payments(collected_at);
