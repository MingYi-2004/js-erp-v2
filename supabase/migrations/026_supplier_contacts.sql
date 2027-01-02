-- ============================================================================
-- 靖聖輔助型 ERP V2 - 協力廠複數聯絡人帳號（一廠多人）與自訂廠商類別 (026)
-- 請於 Supabase SQL Editor 執行本檔案（可重複執行，既有資料與密碼自動無縫保留）
-- ============================================================================

-- 1. 解除 suppliers.supplier_type 舊有限定選項 CHECK 約束，允許自由手填廠商類別
DO $$
DECLARE
  con_name TEXT;
BEGIN
  FOR con_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'suppliers'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%supplier_type%'
  LOOP
    EXECUTE format('ALTER TABLE suppliers DROP CONSTRAINT IF EXISTS %I', con_name);
  END LOOP;
END $$;

-- 2. 建立協力廠人員帳號表（同一協力廠可建立多位獨立登入人員、獨立密碼與獨立權限）
CREATE TABLE IF NOT EXISTS supplier_contacts (
  id                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id                  UUID NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  contact_name                 TEXT NOT NULL,
  login_id                     TEXT NOT NULL DEFAULT '',
  phone                        TEXT NOT NULL DEFAULT '',
  can_confirm_material_pickup  BOOLEAN NOT NULL DEFAULT true,
  note                         TEXT NOT NULL DEFAULT '',
  password_hash                TEXT,
  is_active                    BOOLEAN NOT NULL DEFAULT true,
  created_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                   TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_supplier_contacts_updated ON supplier_contacts;
CREATE TRIGGER trg_supplier_contacts_updated
  BEFORE UPDATE ON supplier_contacts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_supplier_contacts_supplier
  ON supplier_contacts (supplier_id, is_active);

-- 3. 將現有 suppliers 主檔上的聯絡人（含既有密碼、電話、載料確認權限）無縫遷移至 supplier_contacts
INSERT INTO supplier_contacts (
  supplier_id,
  contact_name,
  login_id,
  phone,
  can_confirm_material_pickup,
  note,
  password_hash,
  is_active
)
SELECT
  s.id,
  COALESCE(NULLIF(TRIM(s.contact_name), ''), s.name),
  COALESCE(s.login_id, ''),
  COALESCE(s.phone, ''),
  COALESCE(s.can_confirm_material_pickup, true),
  COALESCE(s.note, ''),
  s.password_hash,
  COALESCE(s.is_active, true)
FROM suppliers s
WHERE NOT EXISTS (
  SELECT 1 FROM supplier_contacts sc WHERE sc.supplier_id = s.id
);

-- 4. 資安加固：比照全站表單啟用 RLS 並撤銷 anon / authenticated 直接存取（僅由伺服器端 Service Role 存取）
ALTER TABLE supplier_contacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE supplier_contacts FROM anon, authenticated;
