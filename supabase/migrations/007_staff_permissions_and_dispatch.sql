-- 007_staff_permissions_and_dispatch.sql
-- 1. 補齊同事細項操作權限（庫存異動、客戶預扣、客戶取貨）與同事自訂前後排序欄位
-- 2. 建立「廠區 × 產線接單指派表」供管理者集中指派各廠接單人員（支援多選防請假）

ALTER TABLE staff_members
  ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS can_stock_tx BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS can_reserve BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS can_ship_kiosk BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS dispatch_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  factory_code TEXT NOT NULL CHECK (factory_code IN ('JS1', 'JSH')),
  line_type TEXT NOT NULL CHECK (line_type IN ('線槽', '線架', '燈槽', '配件')),
  staff_names TEXT[] NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (factory_code, line_type)
);

CREATE INDEX IF NOT EXISTS idx_staff_members_sort_order
  ON staff_members (sort_order ASC, display_name ASC);
