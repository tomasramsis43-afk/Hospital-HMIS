CREATE TABLE IF NOT EXISTS medications (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE,
  generic_name TEXT NOT NULL,
  brand_name TEXT,
  strength TEXT NOT NULL,
  dosage_form TEXT NOT NULL,
  unit_name TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS idx_medications_name ON medications(generic_name,brand_name);

CREATE TABLE IF NOT EXISTS pharmacy_stock_lots (
  id TEXT PRIMARY KEY NOT NULL,
  medication_id TEXT NOT NULL REFERENCES medications(id),
  lot_number TEXT NOT NULL,
  expiry_date TEXT NOT NULL,
  quantity_received INTEGER NOT NULL CHECK (quantity_received > 0),
  quantity_available INTEGER NOT NULL CHECK (quantity_available >= 0 AND quantity_available <= quantity_received),
  unit_cost_minor INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost_minor >= 0),
  received_by TEXT NOT NULL REFERENCES users(id),
  received_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  UNIQUE(medication_id,lot_number)
);
CREATE INDEX IF NOT EXISTS idx_pharmacy_lots_med_expiry ON pharmacy_stock_lots(medication_id,expiry_date,quantity_available);

CREATE TABLE IF NOT EXISTS pharmacy_prescriptions (
  id TEXT PRIMARY KEY NOT NULL,
  medical_document_id TEXT NOT NULL UNIQUE REFERENCES medical_documents(id),
  patient_id TEXT NOT NULL REFERENCES patients(id),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','partially_dispensed','dispensed','cancelled')),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS idx_pharmacy_prescriptions_worklist ON pharmacy_prescriptions(status,created_at);

CREATE TABLE IF NOT EXISTS pharmacy_prescription_items (
  id TEXT PRIMARY KEY NOT NULL,
  prescription_id TEXT NOT NULL REFERENCES pharmacy_prescriptions(id),
  medication_id TEXT NOT NULL REFERENCES medications(id),
  quantity_requested INTEGER NOT NULL CHECK (quantity_requested > 0),
  quantity_dispensed INTEGER NOT NULL DEFAULT 0 CHECK (quantity_dispensed >= 0 AND quantity_dispensed <= quantity_requested),
  instructions TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','partially_dispensed','dispensed'))
);
CREATE INDEX IF NOT EXISTS idx_pharmacy_items_prescription ON pharmacy_prescription_items(prescription_id,status);

CREATE TABLE IF NOT EXISTS pharmacy_dispenses (
  id TEXT PRIMARY KEY NOT NULL,
  prescription_item_id TEXT NOT NULL REFERENCES pharmacy_prescription_items(id),
  stock_lot_id TEXT NOT NULL REFERENCES pharmacy_stock_lots(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  dispensed_by TEXT NOT NULL REFERENCES users(id),
  dispensed_at TEXT NOT NULL DEFAULT to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX IF NOT EXISTS idx_pharmacy_dispenses_item ON pharmacy_dispenses(prescription_item_id,dispensed_at);

CREATE OR REPLACE FUNCTION pharmacy_dispense_validate_fn() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  available INTEGER;
  expiry TEXT;
  lot_medication TEXT;
  item_medication TEXT;
  item_dispensed INTEGER;
  item_requested INTEGER;
  prescription_status TEXT;
BEGIN
  SELECT quantity_available, expiry_date, medication_id
    INTO available, expiry, lot_medication
    FROM pharmacy_stock_lots WHERE id = NEW.stock_lot_id;
  SELECT medication_id, quantity_dispensed, quantity_requested
    INTO item_medication, item_dispensed, item_requested
    FROM pharmacy_prescription_items WHERE id = NEW.prescription_item_id;
  SELECT status INTO prescription_status
    FROM pharmacy_prescriptions
    WHERE id = (SELECT prescription_id FROM pharmacy_prescription_items WHERE id = NEW.prescription_item_id);

  IF available IS NULL OR expiry IS NULL OR item_medication IS NULL THEN
    RAISE EXCEPTION 'invalid pharmacy dispense, expired or insufficient stock';
  END IF;
  IF available < NEW.quantity
     OR expiry < to_char(CURRENT_DATE, 'YYYY-MM-DD')
     OR lot_medication <> item_medication
     OR item_dispensed + NEW.quantity > item_requested
     OR prescription_status IN ('dispensed','cancelled') THEN
    RAISE EXCEPTION 'invalid pharmacy dispense, expired or insufficient stock';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pharmacy_dispense_validate BEFORE INSERT ON pharmacy_dispenses FOR EACH ROW EXECUTE FUNCTION pharmacy_dispense_validate_fn();

CREATE OR REPLACE FUNCTION pharmacy_dispense_apply_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE pharmacy_stock_lots SET quantity_available=quantity_available-NEW.quantity WHERE id=NEW.stock_lot_id;
  UPDATE pharmacy_prescription_items
    SET quantity_dispensed=quantity_dispensed+NEW.quantity,
        status=CASE WHEN quantity_dispensed+NEW.quantity>=quantity_requested THEN 'dispensed' ELSE 'partially_dispensed' END
    WHERE id=NEW.prescription_item_id;
  UPDATE pharmacy_prescriptions
    SET status=CASE
      WHEN NOT EXISTS (SELECT 1 FROM pharmacy_prescription_items i WHERE i.prescription_id=pharmacy_prescriptions.id AND i.quantity_dispensed<i.quantity_requested) THEN 'dispensed'
      WHEN EXISTS (SELECT 1 FROM pharmacy_prescription_items i WHERE i.prescription_id=pharmacy_prescriptions.id AND i.quantity_dispensed>0) THEN 'partially_dispensed'
      ELSE 'queued' END
    WHERE id=(SELECT prescription_id FROM pharmacy_prescription_items WHERE id=NEW.prescription_item_id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER pharmacy_dispense_apply AFTER INSERT ON pharmacy_dispenses FOR EACH ROW EXECUTE FUNCTION pharmacy_dispense_apply_fn();

CREATE OR REPLACE FUNCTION pharmacy_dispenses_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'dispense records are append-only';
END;
$$;
CREATE TRIGGER pharmacy_dispenses_no_update BEFORE UPDATE ON pharmacy_dispenses FOR EACH ROW EXECUTE FUNCTION pharmacy_dispenses_append_only();
CREATE TRIGGER pharmacy_dispenses_no_delete BEFORE DELETE ON pharmacy_dispenses FOR EACH ROW EXECUTE FUNCTION pharmacy_dispenses_append_only();
