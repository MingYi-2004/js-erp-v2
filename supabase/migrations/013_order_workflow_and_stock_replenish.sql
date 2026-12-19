ALTER TABLE staff_members
  ADD COLUMN IF NOT EXISTS can_stock_plan       BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS can_dispatch         BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS can_driver           BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS can_external_carrier BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE staff_members
SET
  can_stock_plan       = TRUE,
  can_dispatch         = TRUE,
  can_driver           = TRUE,
  can_external_carrier = TRUE
WHERE is_admin = TRUE OR display_name = '陳明義';

DO $$
DECLARE
  cname TEXT;
BEGIN
  FOR cname IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'production_schedules'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%delivery_method%'
  LOOP
    EXECUTE format('ALTER TABLE production_schedules DROP CONSTRAINT IF EXISTS %I', cname);
  END LOOP;
END $$;

UPDATE production_schedules
SET delivery_method = '外務配送'
WHERE delivery_method = '公司送貨';

ALTER TABLE production_schedules
  ALTER COLUMN delivery_method SET DEFAULT '外務配送';

ALTER TABLE production_schedules
  ADD CONSTRAINT production_schedules_delivery_method_check
  CHECK (delivery_method IN ('外務配送', '外車配送', '客戶自取', '補單製作', '公司送貨'));

DO $$
DECLARE
  cname TEXT;
BEGIN
  FOR cname IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'production_schedules'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) ILIKE '%order_purpose%'
        OR pg_get_constraintdef(oid) ILIKE '%shipping_status%'
      )
  LOOP
    EXECUTE format('ALTER TABLE production_schedules DROP CONSTRAINT IF EXISTS %I', cname);
  END LOOP;
END $$;

ALTER TABLE production_schedules
  ADD COLUMN IF NOT EXISTS order_purpose             TEXT NOT NULL DEFAULT 'customer',
  ADD COLUMN IF NOT EXISTS shipping_status           TEXT NOT NULL DEFAULT 'pending_prod',
  ADD COLUMN IF NOT EXISTS shipped_at                TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS shipped_by                TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS assigned_driver           TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS assigned_at               TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS assigned_by               TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS dispatch_order            INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dispatch_note             TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS delivery_issue            TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS carrier_name              TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS carrier_plate             TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS carrier_batch_id          TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS borrowed_from_schedule_id UUID REFERENCES production_schedules(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS borrowed_qty              INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS auto_restock_tx_ids       JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE production_schedules
  ADD CONSTRAINT production_schedules_order_purpose_check
    CHECK (order_purpose IN ('customer', 'restock', 'repay_customer')),
  ADD CONSTRAINT production_schedules_shipping_status_check
    CHECK (shipping_status IN (
      'pending_prod',
      'ready_pickup',
      'ready_dispatch',
      'dispatched',
      'ready_carrier',
      'shipped',
      'closed_restock'
    ));

UPDATE production_schedules
SET shipping_status = CASE
  WHEN is_voided THEN 'pending_prod'
  WHEN status <> '已完成' THEN 'pending_prod'
  WHEN ship_date < (CURRENT_DATE - INTERVAL '30 days') THEN 'shipped'
  WHEN order_purpose IN ('restock', 'repay_customer') OR delivery_method = '補單製作' THEN 'closed_restock'
  WHEN delivery_method = '客戶自取' THEN 'ready_pickup'
  WHEN delivery_method = '外車配送' THEN 'ready_carrier'
  ELSE 'ready_dispatch'
END
WHERE shipping_status = 'pending_prod' AND status = '已完成';

CREATE INDEX IF NOT EXISTS idx_sched_shipping_status
  ON production_schedules (shipping_status, ship_date)
  WHERE NOT is_voided;

CREATE INDEX IF NOT EXISTS idx_sched_driver
  ON production_schedules (assigned_driver, shipping_status)
  WHERE NOT is_voided AND assigned_driver <> '';

CREATE INDEX IF NOT EXISTS idx_sched_borrowed_from
  ON production_schedules (borrowed_from_schedule_id)
  WHERE borrowed_from_schedule_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS stock_replenish_rules (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku                TEXT NOT NULL UNIQUE REFERENCES product_catalog(sku) ON UPDATE CASCADE ON DELETE CASCADE,
  default_qty        INTEGER NOT NULL CHECK (default_qty > 0),
  month_override_qty INTEGER CHECK (month_override_qty IS NULL OR month_override_qty > 0),
  override_ym        TEXT NOT NULL DEFAULT '',
  preferred_factory  TEXT NOT NULL DEFAULT '',
  note               TEXT NOT NULL DEFAULT '',
  is_active          BOOLEAN NOT NULL DEFAULT TRUE,
  last_scheduled_at  TIMESTAMPTZ,
  created_by         TEXT NOT NULL DEFAULT '',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stock_replenish_active
  ON stock_replenish_rules (is_active, updated_at DESC);

ALTER TABLE stock_replenish_rules ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'stock_replenish_rules'
      AND policyname = 'stock_replenish_authenticated_read'
  ) THEN
    CREATE POLICY "stock_replenish_authenticated_read"
      ON stock_replenish_rules
      FOR SELECT
      USING (auth.role() = 'authenticated');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS shipment_photos (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_path  TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE shipment_photos
  ADD COLUMN IF NOT EXISTS schedule_id   UUID REFERENCES production_schedules(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS mo_no         TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS customer_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS ship_date     DATE,
  ADD COLUMN IF NOT EXISTS folder_label  TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS matched_by    TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS ai_raw_json   JSONB,
  ADD COLUMN IF NOT EXISTS uploaded_by   TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_shipment_photos_sched
  ON shipment_photos (schedule_id, created_at DESC);

ALTER TABLE shipment_photos ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'shipment_photos'
      AND policyname = 'shipment_photos_authenticated_read'
  ) THEN
    CREATE POLICY "shipment_photos_authenticated_read"
      ON shipment_photos
      FOR SELECT
      USING (auth.role() = 'authenticated');
  END IF;
END $$;
