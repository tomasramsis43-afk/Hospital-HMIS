CREATE UNIQUE INDEX IF NOT EXISTS idx_diagnostic_results_one_per_order ON diagnostic_results(diagnostic_order_id);

CREATE OR REPLACE FUNCTION diagnostic_result_requires_in_progress_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT status FROM diagnostic_orders WHERE id = NEW.diagnostic_order_id) IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION 'diagnostic order must be in progress before result entry';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER diagnostic_result_requires_in_progress BEFORE INSERT ON diagnostic_results FOR EACH ROW EXECUTE FUNCTION diagnostic_result_requires_in_progress_fn();

CREATE OR REPLACE FUNCTION diagnostic_result_completes_order_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE diagnostic_orders SET status='completed' WHERE id = NEW.diagnostic_order_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER diagnostic_result_completes_order AFTER INSERT ON diagnostic_results FOR EACH ROW EXECUTE FUNCTION diagnostic_result_completes_order_fn();

CREATE OR REPLACE FUNCTION diagnostic_order_status_transition_guard_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT (
    (OLD.status='queued' AND NEW.status IN ('collected','cancelled')) OR
    (OLD.status='collected' AND NEW.status IN ('in_progress','cancelled')) OR
    (OLD.status='in_progress' AND NEW.status IN ('completed','cancelled')) OR
    (OLD.status=NEW.status)
  ) THEN
    RAISE EXCEPTION 'invalid diagnostic order status transition';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER diagnostic_order_status_transition_guard BEFORE UPDATE OF status ON diagnostic_orders FOR EACH ROW EXECUTE FUNCTION diagnostic_order_status_transition_guard_fn();
