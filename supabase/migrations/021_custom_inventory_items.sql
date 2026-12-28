-- 021_custom_inventory_items.sql
-- 客製／特殊備註庫存（獨立存放「同產編但具特殊規格備註品」與「現場未建檔臨時新品」）
-- 不汙染正式 product_catalog 與標準 inventory_balances，同時讓倉管於「廠房庫存」與「產編查詢」同屏搜尋檢視並日常領用異動。

CREATE TABLE IF NOT EXISTS custom_inventory_items (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_kind         TEXT NOT NULL CHECK (item_kind IN ('remark_variant', 'unlisted')),
  dedup_key         TEXT NOT NULL UNIQUE,
  base_sku          TEXT NOT NULL DEFAULT '',
  spec_summary      TEXT NOT NULL,
  remark_label      TEXT NOT NULL DEFAULT '',
  remark_key        TEXT NOT NULL DEFAULT '',
  nature            TEXT NOT NULL DEFAULT '',
  attribute         TEXT NOT NULL DEFAULT '',
  unit              TEXT NOT NULL DEFAULT '只',
  site_quantities   JSONB NOT NULL DEFAULT '{}'::jsonb,
  total_qty         INTEGER NOT NULL DEFAULT 0,
  source_session_id UUID REFERENCES stocktake_sessions(id) ON DELETE SET NULL,
  note              TEXT NOT NULL DEFAULT '',
  updated_by        TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_custom_inv_base_sku
  ON custom_inventory_items (base_sku)
  WHERE base_sku <> '';

CREATE INDEX IF NOT EXISTS idx_custom_inv_kind_total
  ON custom_inventory_items (item_kind, total_qty DESC);

ALTER TABLE custom_inventory_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON custom_inventory_items FROM anon, public;
GRANT SELECT ON custom_inventory_items TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'custom_inventory_items'
      AND policyname = 'custom_inventory_items_authenticated_read'
  ) THEN
    CREATE POLICY "custom_inventory_items_authenticated_read"
      ON custom_inventory_items
      FOR SELECT
      USING (auth.role() = 'authenticated');
  END IF;
END $$;
