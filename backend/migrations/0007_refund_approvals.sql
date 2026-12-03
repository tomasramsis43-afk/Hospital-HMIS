-- Dual authorization for refunds, including extra review after care has begun.
CREATE TABLE IF NOT EXISTS refund_approvals (
  id TEXT PRIMARY KEY NOT NULL,
  refund_request_id TEXT NOT NULL REFERENCES refund_requests(id),
  approver_user_id TEXT NOT NULL REFERENCES users(id),
  approval_role TEXT NOT NULL CHECK (approval_role IN ('finance','medical_director','system_admin')),
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  note TEXT,
  decided_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  UNIQUE(refund_request_id,approval_role)
);
ALTER TABLE refund_payments ADD COLUMN receipt_book_id TEXT REFERENCES receipt_books(id);
ALTER TABLE refund_payments ADD COLUMN physical_receipt_sequence INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS idx_refund_payout_book_sequence ON refund_payments(receipt_book_id,physical_receipt_sequence);
CREATE UNIQUE INDEX IF NOT EXISTS idx_refund_request_paid_once ON refund_payments(refund_request_id);
CREATE INDEX IF NOT EXISTS idx_refund_approvals_request ON refund_approvals(refund_request_id,decision);
