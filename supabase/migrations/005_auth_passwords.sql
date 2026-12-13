-- ============================================================================
-- 靖聖 V2 輔助型 ERP — 登入認證與密碼欄位擴充 (005)
-- 內容：
--   1. staff_members 新增 password_hash（NULL 代表允許空白登入）與 is_admin
--   2. 僅綁定「陳明義」為最高權限管理者，其餘一律由管理者分派下放權限
--   3. suppliers 新增 password_hash（供協力廠登入專屬隔離視角）
-- ============================================================================

ALTER TABLE staff_members
  ADD COLUMN IF NOT EXISTS password_hash TEXT,
  ADD COLUMN IF NOT EXISTS is_admin      BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE staff_members
SET is_admin = (display_name = '陳明義');

ALTER TABLE suppliers
  ADD COLUMN IF NOT EXISTS password_hash TEXT;
