-- ============================================================
-- 靖聖輔助型 ERP V2 - 協力廠聯絡人登入識別、待載原料管理與雙向權限
-- 請於 Supabase SQL Editor 執行本檔案
-- ============================================================

-- 1. 協力廠防撞名登入識別帳號 + 載料確認權限
ALTER TABLE suppliers
  ADD COLUMN IF NOT EXISTS login_id TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS can_confirm_material_pickup BOOLEAN NOT NULL DEFAULT true;

-- 2. 我司同事待載原料「備料完成 / 退回」操作權限
ALTER TABLE staff_members
  ADD COLUMN IF NOT EXISTS can_prepare_material BOOLEAN NOT NULL DEFAULT false;

-- 3. 協力廠待載原料單據表（含板料 W×L×數量、非板料扣庫存追蹤、連動成品訂單單號）
CREATE TABLE IF NOT EXISTS supplier_material_pickups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pickup_no TEXT NOT NULL UNIQUE,
  supplier_id UUID REFERENCES suppliers(id) ON DELETE SET NULL,
  supplier_name TEXT NOT NULL,
  site_code TEXT NOT NULL DEFAULT 'JS1',
  due_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT '備料中' CHECK (status IN ('備料中', '已備妥待載', '已載走結案')),
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  linked_po_no TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  internal_note TEXT NOT NULL DEFAULT '',
  prepared_at TIMESTAMPTZ,
  prepared_by TEXT,
  picked_up_at TIMESTAMPTZ,
  picked_up_by TEXT,
  is_voided BOOLEAN NOT NULL DEFAULT false,
  voided_at TIMESTAMPTZ,
  voided_by TEXT,
  void_reason TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  idempotency_key TEXT UNIQUE
);

CREATE INDEX IF NOT EXISTS idx_supplier_material_pickups_supplier
  ON supplier_material_pickups (supplier_name, status, due_date DESC);

CREATE INDEX IF NOT EXISTS idx_supplier_material_pickups_active
  ON supplier_material_pickups (is_voided, status, due_date ASC);

-- 強化資安：比照全站表單啟用 RLS 並撤銷 anon / authenticated 直接存取（僅由伺服器端 Service Role 存取）
ALTER TABLE supplier_material_pickups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE supplier_material_pickups FROM anon, authenticated;
