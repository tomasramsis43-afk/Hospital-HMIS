ALTER TABLE payments ADD COLUMN reversal_waiver_id TEXT;

CREATE TABLE IF NOT EXISTS doctor_waivers (
  id TEXT PRIMARY KEY NOT NULL,
  invoice_id TEXT NOT NULL UNIQUE REFERENCES invoices(id),
  provider_id TEXT NOT NULL REFERENCES providers(id),
  original_payment_id TEXT NOT NULL REFERENCES payments(id),
  original_amount_minor INTEGER NOT NULL CHECK (original_amount_minor > 0),
  waived_minor INTEGER NOT NULL CHECK (waived_minor > 0),
  hospital_share_minor INTEGER NOT NULL CHECK (hospital_share_minor >= 0),
  currency_code TEXT NOT NULL CHECK (length(currency_code)=3),
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('approved','executed')),
  approved_by TEXT NOT NULL,
  replacement_payment_id TEXT REFERENCES payments(id),
  payout_method TEXT CHECK (payout_method IS NULL OR payout_method IN ('cash','card','bank_transfer','other')),
  payout_receipt_book_id TEXT REFERENCES receipt_books(id),
  payout_receipt_sequence INTEGER,
  executed_by TEXT,
  executed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (waived_minor + hospital_share_minor = original_amount_minor),
  CHECK ((status='approved' AND replacement_payment_id IS NULL AND executed_at IS NULL)
      OR (status='executed' AND replacement_payment_id IS NOT NULL AND executed_at IS NOT NULL AND executed_by IS NOT NULL
          AND payout_method IS NOT NULL AND payout_receipt_book_id IS NOT NULL AND payout_receipt_sequence IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_waiver_payout_sequence ON doctor_waivers(payout_receipt_book_id,payout_receipt_sequence) WHERE payout_receipt_book_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_waivers_provider ON doctor_waivers(provider_id);

CREATE TRIGGER IF NOT EXISTS doctor_waivers_no_delete
BEFORE DELETE ON doctor_waivers BEGIN SELECT RAISE(ABORT,'doctor waivers cannot be deleted'); END;
CREATE TRIGGER IF NOT EXISTS doctor_waivers_execute_once
BEFORE UPDATE ON doctor_waivers
WHEN OLD.status='executed'
  OR NEW.invoice_id IS NOT OLD.invoice_id OR NEW.provider_id IS NOT OLD.provider_id OR NEW.original_payment_id IS NOT OLD.original_payment_id
  OR NEW.original_amount_minor IS NOT OLD.original_amount_minor OR NEW.waived_minor IS NOT OLD.waived_minor
  OR NEW.hospital_share_minor IS NOT OLD.hospital_share_minor OR NEW.approved_by IS NOT OLD.approved_by OR NEW.reason IS NOT OLD.reason
BEGIN SELECT RAISE(ABORT,'doctor waivers can only be executed once'); END;
