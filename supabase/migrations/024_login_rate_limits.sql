-- ============================================================
-- 靖聖輔助型 ERP V2 - 登入防暴力破解跨實例鎖定表
-- 請於 Supabase SQL Editor 執行本檔案
-- ============================================================

CREATE TABLE IF NOT EXISTS login_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  failures BIGINT[] NOT NULL DEFAULT '{}'::bigint[],
  locked_until BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_login_rate_limits_updated_at
  ON login_rate_limits (updated_at);

-- 強化資安：僅允許伺服器端 Service Role 存取，全面禁止 anon / authenticated 直接讀寫
ALTER TABLE login_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE login_rate_limits FROM anon, authenticated;
