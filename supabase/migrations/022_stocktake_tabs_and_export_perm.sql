-- 022_stocktake_tabs_and_export_perm.sql
-- 1. 半年度盤點支援依當期分配動態設定「盤點分區／頁籤」（如 線槽 / 線架 / 配件 / 和睦廠 / 本廠 / 新廠）
--    既有 2026-12 半年度盤點的 6 個小組預設歸類至「配件」頁籤。
-- 2. 權限管理新增獨立「匯出盤點報表」開關（can_export_stocktake），開啟後可於匯出浮窗單選／複選／全選全部頁籤下載。

ALTER TABLE stocktake_groups
  ADD COLUMN IF NOT EXISTS area_tab TEXT NOT NULL DEFAULT '配件';

UPDATE stocktake_groups
  SET area_tab = '配件'
  WHERE area_tab IS NULL OR trim(area_tab) = '';

ALTER TABLE stocktake_sessions
  ADD COLUMN IF NOT EXISTS area_tabs TEXT[] NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_stocktake_groups_session_tab
  ON stocktake_groups (session_id, area_tab, sort_order);

ALTER TABLE staff_members
  ADD COLUMN IF NOT EXISTS can_export_stocktake BOOLEAN NOT NULL DEFAULT FALSE;
