-- 009_catalog_normalization_and_bom.sql
-- 1. 產品型錄新增獨立拆解欄位：槽體／底板、蓋板配置、線架橫桿間距
ALTER TABLE product_catalog
  ADD COLUMN IF NOT EXISTS body_structure TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS cover_option   TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS rung_spacing   TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_catalog_norm_filters
  ON product_catalog (is_disabled, is_stockable, nature, body_structure, cover_option, surface_treatment, rung_spacing);

-- 2. 建立套件 BOM 拆解表（例：線槽 A/A- → 1×槽體 B/B- ＋ 1×蓋板 C）
CREATE TABLE IF NOT EXISTS sku_bom_components (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_sku     TEXT NOT NULL REFERENCES product_catalog(sku) ON UPDATE CASCADE ON DELETE CASCADE,
  child_sku      TEXT NOT NULL REFERENCES product_catalog(sku) ON UPDATE CASCADE ON DELETE RESTRICT,
  qty_per_unit   INTEGER NOT NULL DEFAULT 1 CHECK (qty_per_unit > 0),
  component_role TEXT NOT NULL DEFAULT 'body'
                   CHECK (component_role IN ('body', 'cover', 'bottom', 'part')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (parent_sku, child_sku)
);

CREATE INDEX IF NOT EXISTS idx_bom_parent ON sku_bom_components (parent_sku);
CREATE INDEX IF NOT EXISTS idx_bom_child  ON sku_bom_components (child_sku);

ALTER TABLE sku_bom_components ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'sku_bom_components'
      AND policyname = 'bom_read_authenticated'
  ) THEN
    CREATE POLICY "bom_read_authenticated" ON sku_bom_components
      FOR SELECT USING (auth.role() = 'authenticated');
  END IF;
END $$;
