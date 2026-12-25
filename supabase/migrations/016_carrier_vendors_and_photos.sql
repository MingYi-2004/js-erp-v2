-- ============================================================================
-- 016_carrier_vendors_and_photos.sql
-- 1. 新增外車廠商主檔表 carrier_vendors（供外車配送建立檔案與生管指派使用）
-- 2. 新增同事權限欄位：can_view_carriers（觀看外車檔案）、can_manage_carriers（建立／編輯外車檔案）
-- 3. 擴充 shipment_photos 欄位並建立私有儲存桶 shipment-photos（雲端分類資料夾歸檔）
-- 4. 預建 sites.is_default_accessory_site（預設配件出貨廠，預設 JS1，供第二批動態切換）
-- ============================================================================

-- 1. 權限欄位（管理者陳明義自動全開）
ALTER TABLE staff_members
  ADD COLUMN IF NOT EXISTS can_view_carriers   BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS can_manage_carriers BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE staff_members
SET
  can_view_carriers   = TRUE,
  can_manage_carriers = TRUE
WHERE is_admin = TRUE OR display_name = '陳明義';

-- 2. 預建預設配件出貨廠開關（預設 JS1）
ALTER TABLE sites
  ADD COLUMN IF NOT EXISTS is_default_accessory_site BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE sites
SET is_default_accessory_site = TRUE
WHERE code = 'JS1'
  AND NOT EXISTS (SELECT 1 FROM sites WHERE is_default_accessory_site = TRUE);

-- 3. 外車廠商主檔表
CREATE TABLE IF NOT EXISTS carrier_vendors (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL UNIQUE,
  contact_name  TEXT NOT NULL DEFAULT '',
  phone         TEXT NOT NULL DEFAULT '',
  default_plate TEXT NOT NULL DEFAULT '',
  note          TEXT NOT NULL DEFAULT '',
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_carrier_vendors_active
  ON carrier_vendors (is_active, name);

ALTER TABLE carrier_vendors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE carrier_vendors FROM anon;

-- 4. 擴充外車出貨照片表並封鎖 anon
ALTER TABLE shipment_photos
  ADD COLUMN IF NOT EXISTS storage_bucket TEXT NOT NULL DEFAULT 'shipment-photos',
  ADD COLUMN IF NOT EXISTS file_name      TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS file_size      INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS note           TEXT NOT NULL DEFAULT '';

ALTER TABLE shipment_photos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE shipment_photos FROM anon;

-- 5. 建立私有儲存桶 shipment-photos（僅透過後端簽章網址檢視，不對外公開）
INSERT INTO storage.buckets (id, name, public)
VALUES ('shipment-photos', 'shipment-photos', FALSE)
ON CONFLICT (id) DO NOTHING;
