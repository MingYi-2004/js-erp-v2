-- 012_transfer_perm_and_auto_po.sql
-- 1. 權限管理新增獨立「廠間調撥」開關（直接入庫免點收，僅開放者可執行調撥）
-- 2. 建立每月定期自動下訂規則表 recurring_po_rules（模式 B：預設每月 25 號遇假日提前產生待確認清單，支援大小月數量調整）

ALTER TABLE staff_members
  ADD COLUMN IF NOT EXISTS can_transfer BOOLEAN NOT NULL DEFAULT FALSE;

-- 最高管理者預設開啟廠間調撥
UPDATE staff_members
SET can_transfer = TRUE
WHERE is_admin = TRUE OR display_name = '陳明義';

CREATE TABLE IF NOT EXISTS recurring_po_rules (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku                TEXT NOT NULL UNIQUE REFERENCES product_catalog(sku) ON UPDATE CASCADE ON DELETE CASCADE,
  supplier_name      TEXT NOT NULL,
  default_qty        INTEGER NOT NULL CHECK (default_qty > 0),
  month_override_qty INTEGER CHECK (month_override_qty IS NULL OR month_override_qty > 0),
  override_ym        TEXT NOT NULL DEFAULT '',       -- YYYY-MM，僅對該月份生效之大小月臨時數量
  skip_ym            TEXT NOT NULL DEFAULT '',       -- YYYY-MM，設定本月暫停一次
  day_of_month       INTEGER NOT NULL DEFAULT 25 CHECK (day_of_month BETWEEN 1 AND 28),
  lead_days          INTEGER NOT NULL DEFAULT 7 CHECK (lead_days >= 0 AND lead_days <= 90),
  supplier_note      TEXT NOT NULL DEFAULT '',
  internal_note      TEXT NOT NULL DEFAULT '',
  is_active          BOOLEAN NOT NULL DEFAULT TRUE,
  last_submitted_ym  TEXT NOT NULL DEFAULT '',       -- YYYY-MM，防重複下單
  created_by         TEXT NOT NULL DEFAULT '',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recurring_po_active
  ON recurring_po_rules (is_active, day_of_month);

ALTER TABLE recurring_po_rules ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'recurring_po_rules'
      AND policyname = 'recurring_po_authenticated_read'
  ) THEN
    CREATE POLICY "recurring_po_authenticated_read"
      ON recurring_po_rules
      FOR SELECT
      USING (auth.role() = 'authenticated');
  END IF;
END $$;
