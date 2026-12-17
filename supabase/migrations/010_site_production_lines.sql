-- 010_site_production_lines.sql
-- 為 sites 資料表新增「廠區製作內容（產線）」欄位，支援未來各廠分工（例：JS1/JSH 專做線槽、新廠專做線架）

ALTER TABLE sites
  ADD COLUMN IF NOT EXISTS production_lines TEXT[] NOT NULL DEFAULT ARRAY['線架', '線槽', '燈槽', '配件'];

UPDATE sites
SET production_lines = ARRAY[]::TEXT[]
WHERE site_type = 'warehouse' AND array_length(production_lines, 1) IS NOT NULL;
