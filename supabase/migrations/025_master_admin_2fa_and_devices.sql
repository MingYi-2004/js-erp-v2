-- ============================================================
-- 靖聖輔助型 ERP V2 - 最高管理者（陳明義）2FA 兩步驟驗證、私人信任裝置與 1 日異常鎖定
-- 請於 Supabase SQL Editor 執行本檔案
-- ============================================================

-- 1. 最高管理者 Google Authenticator (TOTP) 欄位
ALTER TABLE staff_members
  ADD COLUMN IF NOT EXISTS totp_secret_enc TEXT,
  ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS totp_enabled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS totp_recovery_hashes TEXT[] NOT NULL DEFAULT '{}'::text[];

-- 2. 最高管理者私人信任裝置表（家機 PC／個人手機：365 天滑動續期，免 30 天重登，可隨時遠端撤銷）
CREATE TABLE IF NOT EXISTS admin_trusted_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id UUID NOT NULL REFERENCES staff_members(id) ON DELETE CASCADE,
  device_token TEXT NOT NULL UNIQUE,
  device_name TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  last_ip TEXT NOT NULL DEFAULT '',
  is_revoked BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_admin_trusted_devices_staff
  ON admin_trusted_devices (staff_id, is_revoked, last_seen_at DESC);

ALTER TABLE admin_trusted_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE admin_trusted_devices FROM anon, authenticated;

-- 3. 最高管理者帳號登入失敗 1 日鎖定表（可由手機／家機遠端解鎖，解鎖後仍須重新輸入帳密）
CREATE TABLE IF NOT EXISTS admin_login_locks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target_name TEXT NOT NULL DEFAULT '陳明義',
  device_token TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  device_label TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '密碼錯誤',
  locked_until TIMESTAMPTZ NOT NULL,
  unlocked_at TIMESTAMPTZ,
  unlocked_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_login_locks_active
  ON admin_login_locks (locked_until DESC)
  WHERE unlocked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_admin_login_locks_device
  ON admin_login_locks (device_token)
  WHERE unlocked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_admin_login_locks_ip
  ON admin_login_locks (ip_address)
  WHERE unlocked_at IS NULL;

ALTER TABLE admin_login_locks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE admin_login_locks FROM anon, authenticated;
