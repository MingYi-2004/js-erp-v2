-- ============================================================================
-- Migration 003:
-- 1. production_schedules 新增配送方式（公司送貨 / 客戶自取）與選填料號
-- 2. reservations 新增製造單號 (mo_no, OO開頭) 與銷貨單號 (sales_order_no, IS開頭)
-- ============================================================================

ALTER TABLE production_schedules
  ADD COLUMN IF NOT EXISTS delivery_method TEXT NOT NULL DEFAULT '公司送貨'
    CHECK (delivery_method IN ('公司送貨', '客戶自取')),
  ADD COLUMN IF NOT EXISTS sku TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_sched_pickup
  ON production_schedules (delivery_method, ship_date)
  WHERE NOT is_voided AND delivery_method = '客戶自取';

ALTER TABLE reservations
  ADD COLUMN IF NOT EXISTS mo_no TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS sales_order_no TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_res_mo_no
  ON reservations (mo_no)
  WHERE mo_no <> '';

CREATE INDEX IF NOT EXISTS idx_res_so_no
  ON reservations (sales_order_no)
  WHERE sales_order_no <> '';
