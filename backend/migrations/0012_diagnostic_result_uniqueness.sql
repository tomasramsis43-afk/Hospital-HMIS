CREATE UNIQUE INDEX IF NOT EXISTS idx_diagnostic_results_one_per_order ON diagnostic_results(diagnostic_order_id);
CREATE TRIGGER IF NOT EXISTS diagnostic_result_requires_in_progress
BEFORE INSERT ON diagnostic_results
WHEN (SELECT status FROM diagnostic_orders WHERE id=NEW.diagnostic_order_id) <> 'in_progress'
BEGIN SELECT RAISE(ABORT,'diagnostic order must be in progress before result entry'); END;

CREATE TRIGGER IF NOT EXISTS diagnostic_result_completes_order
AFTER INSERT ON diagnostic_results
BEGIN UPDATE diagnostic_orders SET status='completed' WHERE id=NEW.diagnostic_order_id; END;

CREATE TRIGGER IF NOT EXISTS diagnostic_order_status_transition_guard
BEFORE UPDATE OF status ON diagnostic_orders
WHEN NOT (
  (OLD.status='queued' AND NEW.status IN ('collected','cancelled')) OR
  (OLD.status='collected' AND NEW.status IN ('in_progress','cancelled')) OR
  (OLD.status='in_progress' AND NEW.status IN ('completed','cancelled')) OR
  (OLD.status=NEW.status)
)
BEGIN SELECT RAISE(ABORT,'invalid diagnostic order status transition'); END;
