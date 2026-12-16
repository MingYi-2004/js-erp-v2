-- 008_dynamic_sites.sql
-- 1. 建立動態廠房／倉別主檔表 sites（區分「生產廠區 factory」與「純倉庫 warehouse」）
-- 2. 預置現有 JS1、JSH、W3(倉庫)
-- 3. 自動掃描 public schema 下所有資料表，移除舊有寫死 ('JS1','JSH','W3') / ('JS1','JSH') 的 CHECK 約束

CREATE TABLE IF NOT EXISTS sites (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  site_type TEXT NOT NULL CHECK (site_type IN ('factory', 'warehouse')) DEFAULT 'warehouse',
  color_theme TEXT NOT NULL DEFAULT 'stone',
  sort_order INT NOT NULL DEFAULT 10,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO sites (code, name, site_type, color_theme, sort_order, is_active)
VALUES
  ('JS1', 'JS1', 'factory', 'blue', 10, TRUE),
  ('JSH', 'JSH', 'factory', 'green', 20, TRUE),
  ('W3',  '倉庫', 'warehouse', 'stone', 30, TRUE)
ON CONFLICT (code) DO NOTHING;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_namespace ns ON ns.oid = cl.relnamespace
    WHERE c.contype = 'c'
      AND ns.nspname = 'public'
      AND cl.relname <> 'sites'
      AND (
        pg_get_constraintdef(c.oid) ILIKE '%site_code%'
        OR pg_get_constraintdef(c.oid) ILIKE '%factory_code%'
      )
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', r.tbl, r.conname);
  END LOOP;
END $$;
