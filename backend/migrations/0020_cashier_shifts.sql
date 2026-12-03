-- Cashier shift lifecycle and cash reconciliation.
-- A shift is opened by a cashier with a starting float, records collections,
-- refunds, authorized expenses and doctor-waiver cash movements, then is
-- closed with a counted amount. Finance approves the closed shift.
-- Additive only.

CREATE TABLE IF NOT EXISTS cashier_shifts (
  id TEXT PRIMARY KEY NOT NULL,
  cashier_user_id TEXT NOT NULL REFERENCES users(id),
  currency_code TEXT NOT NULL CHECK (length(currency_code)=3),
  opening_float_minor INTEGER NOT NULL CHECK (opening_float_minor >= 0),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  opened_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  closed_at TEXT,
  closed_by TEXT REFERENCES users(id),
  counted_cash_minor INTEGER CHECK (counted_cash_minor IS NULL OR counted_cash_minor >= 0),
  expected_cash_minor INTEGER CHECK (expected_cash_minor IS NULL OR expected_cash_minor >= 0),
  variance_minor INTEGER,
  note TEXT,
  approved_by TEXT REFERENCES users(id),
  approved_at TEXT,
  CHECK ((status='open' AND closed_at IS NULL AND closed_by IS NULL AND counted_cash_minor IS NULL AND expected_cash_minor IS NULL
          AND approved_by IS NULL AND approved_at IS NULL)
      OR (status='closed' AND closed_at IS NOT NULL AND closed_by IS NOT NULL AND counted_cash_minor IS NOT NULL
          AND expected_cash_minor IS NOT NULL AND variance_minor IS NOT NULL))
);

-- One open shift per cashier at any time.
CREATE UNIQUE INDEX IF NOT EXISTS idx_cashier_shifts_one_open
  ON cashier_shifts(cashier_user_id) WHERE status='open';
CREATE INDEX IF NOT EXISTS idx_cashier_shifts_cashier_time
  ON cashier_shifts(cashier_user_id,opened_at);

CREATE TABLE IF NOT EXISTS cashier_shift_expenses (
  id TEXT PRIMARY KEY NOT NULL,
  shift_id TEXT NOT NULL REFERENCES cashier_shifts(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  reason TEXT NOT NULL CHECK (length(trim(reason)) >= 3),
  authorized_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS idx_cashier_shift_expenses_shift
  ON cashier_shift_expenses(shift_id,created_at);

ALTER TABLE payments ADD COLUMN cashier_shift_id TEXT REFERENCES cashier_shifts(id);
ALTER TABLE refund_payments ADD COLUMN cashier_shift_id TEXT REFERENCES cashier_shifts(id);
ALTER TABLE doctor_waivers ADD COLUMN cashier_shift_id TEXT REFERENCES cashier_shifts(id);
CREATE INDEX IF NOT EXISTS idx_payments_shift ON payments(cashier_shift_id);
CREATE INDEX IF NOT EXISTS idx_refund_payments_shift ON refund_payments(cashier_shift_id);
CREATE INDEX IF NOT EXISTS idx_doctor_waivers_shift ON doctor_waivers(cashier_shift_id);

-- Closed shifts are frozen except for the finance approval stamp.
CREATE OR REPLACE FUNCTION cashier_shifts_closed_immutable_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status='closed' AND (
    NEW.id IS DISTINCT FROM OLD.id OR NEW.cashier_user_id IS DISTINCT FROM OLD.cashier_user_id
    OR NEW.currency_code IS DISTINCT FROM OLD.currency_code OR NEW.opening_float_minor IS DISTINCT FROM OLD.opening_float_minor
    OR NEW.status IS DISTINCT FROM OLD.status OR NEW.opened_at IS DISTINCT FROM OLD.opened_at
    OR NEW.closed_at IS DISTINCT FROM OLD.closed_at OR NEW.closed_by IS DISTINCT FROM OLD.closed_by
    OR NEW.counted_cash_minor IS DISTINCT FROM OLD.counted_cash_minor OR NEW.expected_cash_minor IS DISTINCT FROM OLD.expected_cash_minor
    OR NEW.variance_minor IS DISTINCT FROM OLD.variance_minor OR NEW.note IS DISTINCT FROM OLD.note
  ) THEN
    RAISE EXCEPTION 'closed cashier shifts are immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER cashier_shifts_closed_immutable BEFORE UPDATE ON cashier_shifts FOR EACH ROW EXECUTE FUNCTION cashier_shifts_closed_immutable_fn();

CREATE OR REPLACE FUNCTION cashier_shifts_no_delete_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'cashier shifts cannot be deleted';
END;
$$;
CREATE TRIGGER cashier_shifts_no_delete BEFORE DELETE ON cashier_shifts FOR EACH ROW EXECUTE FUNCTION cashier_shifts_no_delete_fn();

CREATE OR REPLACE FUNCTION cashier_shift_expenses_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'shift expenses are append-only';
END;
$$;
CREATE TRIGGER cashier_shift_expenses_no_update BEFORE UPDATE ON cashier_shift_expenses FOR EACH ROW EXECUTE FUNCTION cashier_shift_expenses_append_only();
CREATE TRIGGER cashier_shift_expenses_no_delete BEFORE DELETE ON cashier_shift_expenses FOR EACH ROW EXECUTE FUNCTION cashier_shift_expenses_append_only();
