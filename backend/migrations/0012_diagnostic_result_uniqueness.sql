CREATE UNIQUE INDEX IF NOT EXISTS idx_diagnostic_results_one_per_order ON diagnostic_results(diagnostic_order_id);
