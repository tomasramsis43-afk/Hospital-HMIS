-- General consumables inventory. Medicines remain exclusively in pharmacy inventory.
CREATE TABLE IF NOT EXISTS inventory_warehouses (
 id TEXT PRIMARY KEY NOT NULL, code TEXT NOT NULL UNIQUE, name_ar TEXT NOT NULL, name_en TEXT NOT NULL,
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
 created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE TABLE IF NOT EXISTS inventory_units (
 id TEXT PRIMARY KEY NOT NULL, code TEXT NOT NULL UNIQUE, name_ar TEXT NOT NULL, name_en TEXT NOT NULL,
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1))
);
CREATE TABLE IF NOT EXISTS inventory_items (
 id TEXT PRIMARY KEY NOT NULL, code TEXT NOT NULL UNIQUE, name_ar TEXT NOT NULL, name_en TEXT NOT NULL,
 unit_id TEXT NOT NULL REFERENCES inventory_units(id), reorder_level DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK(reorder_level>=0),
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
 created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE TABLE IF NOT EXISTS inventory_balances (
 warehouse_id TEXT NOT NULL REFERENCES inventory_warehouses(id), item_id TEXT NOT NULL REFERENCES inventory_items(id),
 quantity DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK(quantity>=0), updated_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 PRIMARY KEY(warehouse_id,item_id)
);
CREATE TABLE IF NOT EXISTS inventory_movements (
 id TEXT PRIMARY KEY NOT NULL, movement_number TEXT NOT NULL UNIQUE,
 movement_type TEXT NOT NULL CHECK(movement_type IN ('receipt','issue','transfer_out','transfer_in','adjustment')),
 warehouse_id TEXT NOT NULL REFERENCES inventory_warehouses(id), destination_warehouse_id TEXT REFERENCES inventory_warehouses(id),
 department TEXT, reference TEXT, reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('posted','reversed')),
 created_by TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 CHECK((movement_type IN ('transfer_out','transfer_in') AND destination_warehouse_id IS NOT NULL) OR movement_type NOT IN ('transfer_out','transfer_in'))
);
CREATE TABLE IF NOT EXISTS inventory_movement_lines (
 id TEXT PRIMARY KEY NOT NULL, movement_id TEXT NOT NULL REFERENCES inventory_movements(id),
 item_id TEXT NOT NULL REFERENCES inventory_items(id), quantity DOUBLE PRECISION NOT NULL CHECK(quantity>0),
 unit_cost_minor INTEGER NOT NULL DEFAULT 0 CHECK(unit_cost_minor>=0)
);
CREATE TABLE IF NOT EXISTS inventory_ledger (
 id TEXT PRIMARY KEY NOT NULL, movement_id TEXT NOT NULL REFERENCES inventory_movements(id),
 movement_line_id TEXT NOT NULL REFERENCES inventory_movement_lines(id), warehouse_id TEXT NOT NULL REFERENCES inventory_warehouses(id),
 item_id TEXT NOT NULL REFERENCES inventory_items(id), quantity_delta DOUBLE PRECISION NOT NULL CHECK(quantity_delta<>0),
 created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS idx_inventory_ledger_item ON inventory_ledger(item_id,warehouse_id,created_at);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_date ON inventory_movements(created_at,movement_type);
CREATE INDEX IF NOT EXISTS idx_inventory_items_reorder ON inventory_items(is_active,reorder_level);

CREATE OR REPLACE FUNCTION inventory_ledger_apply_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO inventory_balances(warehouse_id,item_id,quantity)
    VALUES (NEW.warehouse_id, NEW.item_id, NEW.quantity_delta)
    ON CONFLICT (warehouse_id,item_id) DO UPDATE
    SET quantity = inventory_balances.quantity + EXCLUDED.quantity_delta,
        updated_at = to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  RETURN NEW;
END;
$$;
CREATE TRIGGER inventory_ledger_apply AFTER INSERT ON inventory_ledger FOR EACH ROW EXECUTE FUNCTION inventory_ledger_apply_fn();

CREATE OR REPLACE FUNCTION inventory_ledger_prevent_negative_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF COALESCE((SELECT quantity FROM inventory_balances WHERE warehouse_id=NEW.warehouse_id AND item_id=NEW.item_id),0) + NEW.quantity_delta < -0.000001 THEN
    RAISE EXCEPTION 'insufficient_inventory_balance';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER inventory_ledger_prevent_negative BEFORE INSERT ON inventory_ledger FOR EACH ROW EXECUTE FUNCTION inventory_ledger_prevent_negative_fn();

CREATE OR REPLACE FUNCTION inventory_ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'inventory ledger is append-only';
END;
$$;
CREATE TRIGGER inventory_ledger_no_update BEFORE UPDATE ON inventory_ledger FOR EACH ROW EXECUTE FUNCTION inventory_ledger_append_only();
CREATE TRIGGER inventory_ledger_no_delete BEFORE DELETE ON inventory_ledger FOR EACH ROW EXECUTE FUNCTION inventory_ledger_append_only();

CREATE OR REPLACE FUNCTION inventory_movement_lines_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'movement lines are immutable';
END;
$$;
CREATE TRIGGER inventory_movement_lines_no_update BEFORE UPDATE ON inventory_movement_lines FOR EACH ROW EXECUTE FUNCTION inventory_movement_lines_immutable();
CREATE TRIGGER inventory_movement_lines_no_delete BEFORE DELETE ON inventory_movement_lines FOR EACH ROW EXECUTE FUNCTION inventory_movement_lines_immutable();

CREATE OR REPLACE FUNCTION inventory_movements_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'inventory movements are append-only';
END;
$$;
CREATE TRIGGER inventory_movements_no_update BEFORE UPDATE ON inventory_movements FOR EACH ROW EXECUTE FUNCTION inventory_movements_append_only();
CREATE TRIGGER inventory_movements_no_delete BEFORE DELETE ON inventory_movements FOR EACH ROW EXECUTE FUNCTION inventory_movements_append_only();
