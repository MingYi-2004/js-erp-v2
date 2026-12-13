-- ============================================================================
-- 靖聖 V2 輔助型 ERP — Supabase PostgreSQL 完整初始化 Schema (001)
-- 設計重點：
--   1. 承載 56,784+ 筆標準產品型錄（B-Tree 複合索引 + pg_trgm 毫秒模糊搜尋）
--   2. 三廠統一帳本（JS1 一廠 / JSH 二廠 / W3 三廠倉庫）＋ 狀態／色號／儲位
--   3. 實體庫存與客戶預扣分離、Append-only 流水帳、ACID 交易鎖定防併發錯帳
--   4. 生管雙廠週排程（shanghua_mo_no 非唯一，支援同單號拆兩廠／分多天）
--   5. 軟刪除作廢槓掉機制（is_voided / voided_at / voided_by / void_reason）
--   6. 細粒度權力下放（RBAC + RLS）＋ 個人私密備忘錄 ＋ 即時同事通聯
--   7. 預留外車貨運打包拍照表（shipment_photos）
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 通用 updated_at 觸發函式
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ============================================================================
-- 1. 使用者與細粒度權力下放表 (user_profiles)
-- ============================================================================
CREATE TABLE IF NOT EXISTS user_profiles (
  id                  UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email               TEXT NOT NULL UNIQUE,
  company_name        TEXT NOT NULL DEFAULT '靖聖',
  display_name        TEXT NOT NULL,
  role                TEXT NOT NULL DEFAULT 'staff'
                        CHECK (role IN ('admin', 'staff', 'kiosk', 'supplier')),
  supplier_name       TEXT,                       -- 僅 supplier 角色填寫（例：昌龍）
  factory_scope       TEXT NOT NULL DEFAULT 'ALL'
                        CHECK (factory_scope IN ('ALL', 'JS1', 'JSH', 'W3')),
  kiosk_pin           TEXT,                       -- 選填 4 碼個人 PIN（共用平板快速選操作員用）
  -- 細粒度下放動作開關（管理者可隨時勾選開啟/收回）
  can_schedule        BOOLEAN NOT NULL DEFAULT FALSE,  -- 安排/修改生管製單
  can_confirm_mo      BOOLEAN NOT NULL DEFAULT FALSE,  -- 現場組長確認接單與填報表
  can_order_supplier  BOOLEAN NOT NULL DEFAULT FALSE,  -- 對協力廠下單（如昌龍）
  can_approve_audit   BOOLEAN NOT NULL DEFAULT FALSE,  -- 核准盤點修正
  can_reverse_tx      BOOLEAN NOT NULL DEFAULT FALSE,  -- 帳務沖銷
  can_void_docs       BOOLEAN NOT NULL DEFAULT FALSE,  -- 作廢/刪除單據（槓掉留底）
  can_manage_catalog  BOOLEAN NOT NULL DEFAULT FALSE,  -- 維護產品編號型錄
  module_permissions  JSONB NOT NULL DEFAULT '{
    "calendar": true,
    "catalog": true,
    "inventory": true,
    "reservations": true,
    "schedules": true,
    "suppliers": false,
    "comms": true
  }'::jsonb,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_user_profiles_updated
  BEFORE UPDATE ON user_profiles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================================
-- 2. 產品規格型錄主檔 (product_catalog — 56,784+ 筆)
-- ============================================================================
CREATE TABLE IF NOT EXISTS product_catalog (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku                 TEXT NOT NULL UNIQUE,       -- 嚴格純文字，保留前導零(00001)與 + / -
  nature              TEXT NOT NULL,              -- 性質：線槽/線架/燈槽/通用/原料/地板插座/其他
  attribute           TEXT NOT NULL DEFAULT '',   -- 屬性：主體/另件/配件/其他
  material            TEXT NOT NULL DEFAULT '',   -- 材質：鋁製/鍍鋅製/不鏽鋼製/鐵製/GRP/PVC...
  product_category    TEXT NOT NULL DEFAULT '',   -- 產品類別
  w1_label            TEXT NOT NULL DEFAULT '',   -- 原始寬度1：100W / N=100
  w1_mm               NUMERIC(8,2),               -- 數值化寬度1（精準排序與過濾）
  w2_label            TEXT NOT NULL DEFAULT '',
  w2_mm               NUMERIC(8,2),
  w3_label            TEXT NOT NULL DEFAULT '',
  w3_mm               NUMERIC(8,2),
  h_label             TEXT NOT NULL DEFAULT '',   -- 原始高度：100H / 100/150H
  h_mm                NUMERIC(8,2),
  form_type           TEXT NOT NULL DEFAULT '',   -- 產品型式
  body_thickness      TEXT NOT NULL DEFAULT '',   -- 原始主體厚度：2.0t
  body_thickness_mm   NUMERIC(5,2),
  attachment          TEXT NOT NULL DEFAULT '',   -- 另件：附 沖孔底板 / 附 密閉底板
  attach_thickness    TEXT NOT NULL DEFAULT '',   -- 另件厚度：1.6t / 2.0t
  attach_thick_mm     NUMERIC(5,2),
  surface_treatment   TEXT NOT NULL DEFAULT '-',  -- 表面處理：粉體烤漆 / 陽極處理 / 熱浸鍍鋅 / -
  spec_summary        TEXT NOT NULL,              -- 自動組合完整規格顯示字串
  search_text         TEXT NOT NULL,              -- 編號 + 規格組合（供 pg_trgm 毫秒模糊搜尋）
  is_stockable        BOOLEAN NOT NULL DEFAULT TRUE,   -- 報價用虛擬／費用碼為 FALSE
  is_disabled         BOOLEAN NOT NULL DEFAULT FALSE,  -- 停用旗標（不硬刪）
  default_supplier    TEXT,                       -- 預設協力廠（如配件預設 昌龍）
  unit                TEXT NOT NULL DEFAULT '支',
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_product_catalog_updated
  BEFORE UPDATE ON product_catalog
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 級聯規格篩選複合索引 + Trigram 毫秒模糊搜尋索引
CREATE INDEX IF NOT EXISTS idx_catalog_cascade
  ON product_catalog (is_stockable, is_disabled, nature, material, attribute, form_type, w1_mm, h_mm);
CREATE INDEX IF NOT EXISTS idx_catalog_nature_mat_thick
  ON product_catalog (nature, material, body_thickness_mm, w1_mm);
CREATE INDEX IF NOT EXISTS idx_catalog_sku_trgm
  ON product_catalog USING gin (sku gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_catalog_search_trgm
  ON product_catalog USING gin (search_text gin_trgm_ops);

-- ============================================================================
-- 3. 三廠活躍庫存餘額表 (inventory_balances)
--    只有實際有庫存、曾異動或設安全庫存的品項才建立紀錄，維持極輕量
-- ============================================================================
CREATE TABLE IF NOT EXISTS inventory_balances (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku                 TEXT NOT NULL REFERENCES product_catalog(sku) ON UPDATE CASCADE,
  site_code           TEXT NOT NULL CHECK (site_code IN ('JS1', 'JSH', 'W3')),
  stock_condition     TEXT NOT NULL DEFAULT '成品'
                        CHECK (stock_condition IN ('成品', '毛料', '未沖半成品', '客戶待出')),
  color_code          TEXT NOT NULL DEFAULT '無', -- 三廠粉體色號：無 / 大立光白 / #36 / 5Y7-1 / 米白
  storage_location    TEXT NOT NULL DEFAULT '',   -- 儲位/區域（例：三廠A區3架）
  on_hand_qty         INTEGER NOT NULL DEFAULT 0, -- 實體庫存量
  safety_stock        INTEGER NOT NULL DEFAULT 0, -- 安全庫存（紅黃燈預警依據）
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (sku, site_code, stock_condition, color_code)
);

CREATE TRIGGER trg_inventory_balances_updated
  BEFORE UPDATE ON inventory_balances
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_inv_site_sku ON inventory_balances (site_code, sku);
CREATE INDEX IF NOT EXISTS idx_inv_nonzero ON inventory_balances (site_code) WHERE on_hand_qty <> 0 OR safety_stock > 0;

-- ============================================================================
-- 4. 客戶預扣庫存單 (reservations — 取代手寫「99餘75」)
-- ============================================================================
CREATE TABLE IF NOT EXISTS reservations (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku                 TEXT NOT NULL REFERENCES product_catalog(sku) ON UPDATE CASCADE,
  site_code           TEXT NOT NULL CHECK (site_code IN ('JS1', 'JSH', 'W3')),
  stock_condition     TEXT NOT NULL DEFAULT '成品',
  color_code          TEXT NOT NULL DEFAULT '無',
  customer_project    TEXT NOT NULL,              -- 客戶名 / 案名工地
  original_qty        INTEGER NOT NULL CHECK (original_qty > 0),
  remaining_qty       INTEGER NOT NULL CHECK (remaining_qty >= 0),
  due_date            DATE NOT NULL,
  note                TEXT NOT NULL DEFAULT '',
  status              TEXT NOT NULL DEFAULT '進行中'
                        CHECK (status IN ('進行中', '已出完', '已作廢')),
  -- 軟刪除作廢欄位（槓掉留底）
  is_voided           BOOLEAN NOT NULL DEFAULT FALSE,
  voided_at           TIMESTAMPTZ,
  voided_by           TEXT,
  void_reason         TEXT,
  created_by          TEXT NOT NULL,
  idempotency_key     TEXT UNIQUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_reservations_updated
  BEFORE UPDATE ON reservations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_res_active ON reservations (sku, site_code, due_date) WHERE NOT is_voided AND remaining_qty > 0;
CREATE INDEX IF NOT EXISTS idx_res_due_date ON reservations (due_date);

-- ============================================================================
-- 5. 生管雙廠週排程進度表 (production_schedules — 取代進度表(槽).xlsx)
--    注意：shanghua_mo_no 刻意不設 UNIQUE，支援同製造單號拆 JS1/JSH 或分多天
-- ============================================================================
CREATE TABLE IF NOT EXISTS production_schedules (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  factory_code        TEXT NOT NULL CHECK (factory_code IN ('JS1', 'JSH')),
  ship_date           DATE NOT NULL,              -- 安排出貨日
  original_ship_date  DATE,                       -- 改期前原日期（改期自動記錄）
  customer_name       TEXT NOT NULL,              -- 客戶公司名
  shanghua_mo_no      TEXT NOT NULL DEFAULT '',   -- 上華 ERP 7 碼製造單號（空字串 = 待補單號）
  main_qty            INTEGER NOT NULL DEFAULT 0, -- 主體產出支數
  part_qty            INTEGER NOT NULL DEFAULT 0, -- 另件/蓋板支數
  spec_note           TEXT NOT NULL DEFAULT '',   -- 規格備註（例：底板/沖底/燈100/粉體/陽極）
  status              TEXT NOT NULL DEFAULT '待排'
                        CHECK (status IN ('待排', '已確認接單', '裁板完成待沖孔', '部分完成', '交期確定', '日期有更動', '已完成')),
  confirmed_by        TEXT,                       -- 現場組長確認接單人
  confirmed_at        TIMESTAMPTZ,
  produced_main_qty   INTEGER NOT NULL DEFAULT 0, -- 現場回報當日實產主體
  produced_part_qty   INTEGER NOT NULL DEFAULT 0, -- 現場回報當日實產另件
  has_issue           BOOLEAN NOT NULL DEFAULT FALSE, -- 組長 1 鍵異常回報旗標
  issue_note          TEXT NOT NULL DEFAULT '',
  -- 軟刪除作廢欄位（槓掉留底）
  is_voided           BOOLEAN NOT NULL DEFAULT FALSE,
  voided_at           TIMESTAMPTZ,
  voided_by           TEXT,
  void_reason         TEXT,
  created_by          TEXT NOT NULL,
  idempotency_key     TEXT UNIQUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_prod_sched_updated
  BEFORE UPDATE ON production_schedules
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_sched_week ON production_schedules (ship_date, factory_code);
CREATE INDEX IF NOT EXISTS idx_sched_pending_mo ON production_schedules (ship_date) WHERE shanghua_mo_no = '' AND NOT is_voided;
CREATE INDEX IF NOT EXISTS idx_sched_mo_lookup ON production_schedules (shanghua_mo_no) WHERE shanghua_mo_no <> '';

-- ============================================================================
-- 6. 協力廠主檔 (suppliers — 首期預置主力配件廠「昌龍」)
-- ============================================================================
CREATE TABLE IF NOT EXISTS suppliers (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                TEXT NOT NULL UNIQUE,
  supplier_type       TEXT NOT NULL DEFAULT '配件廠'
                        CHECK (supplier_type IN ('配件廠', '板料商', '鋁擠料商', '表面處理廠', '其他')),
  contact_name        TEXT NOT NULL DEFAULT '',
  phone               TEXT NOT NULL DEFAULT '',
  note                TEXT NOT NULL DEFAULT '',
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_suppliers_updated
  BEFORE UPDATE ON suppliers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 預設種子：主力配件協力廠「昌龍」
INSERT INTO suppliers (name, supplier_type, note)
VALUES ('昌龍', '配件廠', '本公司主力配件協力廠')
ON CONFLICT (name) DO NOTHING;

-- ============================================================================
-- 7. 協力廠外發訂單 (purchase_orders)
-- ============================================================================
CREATE TABLE IF NOT EXISTS purchase_orders (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  po_no               TEXT NOT NULL UNIQUE,
  supplier_id         UUID NOT NULL REFERENCES suppliers(id),
  supplier_name       TEXT NOT NULL,              -- 冗餘存名稱，加速 RLS 與清單查詢
  sku                 TEXT NOT NULL REFERENCES product_catalog(sku) ON UPDATE CASCADE,
  order_type          TEXT NOT NULL DEFAULT '一般庫存下訂'
                        CHECK (order_type IN ('一般庫存下訂', '急件下訂')),
  ordered_qty         INTEGER NOT NULL CHECK (ordered_qty > 0),
  received_qty        INTEGER NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  order_date          DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date            DATE NOT NULL,
  is_confirmed        BOOLEAN NOT NULL DEFAULT FALSE,  -- 協力廠點擊「接單確認」
  confirmed_at        TIMESTAMPTZ,
  is_closed           BOOLEAN NOT NULL DEFAULT FALSE,  -- 全數交貨結案
  last_received_info  JSONB,                           -- 最近一次入庫時間/數量/廠區/操作人
  supplier_note       TEXT NOT NULL DEFAULT '',        -- 給協力廠看的備註
  internal_note       TEXT NOT NULL DEFAULT '',        -- 我方內部備註（對協力廠隱藏）
  -- 軟刪除作廢欄位（槓掉留底）
  is_voided           BOOLEAN NOT NULL DEFAULT FALSE,
  voided_at           TIMESTAMPTZ,
  voided_by           TEXT,
  void_reason         TEXT,
  created_by          TEXT NOT NULL,
  idempotency_key     TEXT UNIQUE,                     -- 杜絕幽靈單與連點重複下單
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_purchase_orders_updated
  BEFORE UPDATE ON purchase_orders
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_po_supplier ON purchase_orders (supplier_name, order_date DESC);
CREATE INDEX IF NOT EXISTS idx_po_open ON purchase_orders (due_date) WHERE NOT is_closed AND NOT is_voided;

-- 協力廠專用檢視表（資料庫層級剝除 internal_note）
CREATE OR REPLACE VIEW supplier_purchase_orders_view AS
SELECT
  id, po_no, supplier_id, supplier_name, sku, order_type,
  ordered_qty, received_qty, order_date, due_date,
  is_confirmed, confirmed_at, is_closed, supplier_note,
  is_voided, voided_at, created_at
FROM purchase_orders;

-- ============================================================================
-- 8. 庫存異動流水帳 (transactions — Append-only，絕不硬刪)
-- ============================================================================
CREATE TABLE IF NOT EXISTS transactions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku                 TEXT NOT NULL REFERENCES product_catalog(sku) ON UPDATE CASCADE,
  site_code           TEXT NOT NULL CHECK (site_code IN ('JS1', 'JSH', 'W3')),
  target_site_code    TEXT CHECK (target_site_code IN ('JS1', 'JSH', 'W3')),
  stock_condition     TEXT NOT NULL DEFAULT '成品',
  color_code          TEXT NOT NULL DEFAULT '無',
  action              TEXT NOT NULL CHECK (action IN ('入庫', '出貨', '調撥', '盤點', '沖銷')),
  delta_qty           INTEGER NOT NULL,
  before_qty          INTEGER NOT NULL,
  after_qty           INTEGER NOT NULL,
  ref_type            TEXT CHECK (ref_type IN ('PO', 'RESERVATION', 'SCHEDULE', 'AUDIT', 'MANUAL')),
  ref_id              UUID,
  is_reversed         BOOLEAN NOT NULL DEFAULT FALSE,
  reversed_by_tx_id   UUID REFERENCES transactions(id),
  operator_name       TEXT NOT NULL,              -- 格式：公司別 / 名字（共用平板亦須填真實人員）
  note                TEXT NOT NULL DEFAULT '',
  idempotency_key     TEXT UNIQUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tx_sku_time ON transactions (sku, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tx_time ON transactions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tx_ref ON transactions (ref_type, ref_id) WHERE ref_id IS NOT NULL;

-- ============================================================================
-- 9. 盤點修正待審核 (pending_audits)
-- ============================================================================
CREATE TABLE IF NOT EXISTS pending_audits (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku                 TEXT NOT NULL REFERENCES product_catalog(sku) ON UPDATE CASCADE,
  site_code           TEXT NOT NULL CHECK (site_code IN ('JS1', 'JSH', 'W3')),
  stock_condition     TEXT NOT NULL DEFAULT '成品',
  color_code          TEXT NOT NULL DEFAULT '無',
  original_qty        INTEGER NOT NULL,
  requested_qty       INTEGER NOT NULL,
  note                TEXT NOT NULL DEFAULT '',
  submitted_by        TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT '待審核'
                        CHECK (status IN ('待審核', '已核准', '已退回')),
  reviewed_by         TEXT,
  reviewed_at         TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audits_pending ON pending_audits (created_at DESC) WHERE status = '待審核';

-- ============================================================================
-- 10. 個人私密備忘錄 (personal_notes) & 同事即時通聯 (internal_messages)
-- ============================================================================
CREATE TABLE IF NOT EXISTS personal_notes (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title               TEXT NOT NULL DEFAULT '',
  content             TEXT NOT NULL,
  is_pinned           BOOLEAN NOT NULL DEFAULT FALSE,
  is_done             BOOLEAN NOT NULL DEFAULT FALSE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_personal_notes_updated
  BEFORE UPDATE ON personal_notes
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS internal_messages (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id           UUID REFERENCES auth.users(id),
  sender_name         TEXT NOT NULL,
  recipient_id        UUID REFERENCES auth.users(id), -- NULL 表示全體內部公告
  recipient_name      TEXT NOT NULL DEFAULT '全體同事',
  content             TEXT NOT NULL,
  ref_type            TEXT CHECK (ref_type IN ('SCHEDULE', 'RESERVATION', 'PO', 'SKU')),
  ref_id              TEXT,                           -- 點擊通知可直達該單據或料號
  ref_label           TEXT,
  is_read             BOOLEAN NOT NULL DEFAULT FALSE,
  is_done             BOOLEAN NOT NULL DEFAULT FALSE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_msg_recipient ON internal_messages (recipient_id, is_done, created_at DESC);

-- ============================================================================
-- 11. 未來擴充預留：外車貨運打包拍照紀錄 (shipment_photos)
-- ============================================================================
CREATE TABLE IF NOT EXISTS shipment_photos (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ref_type            TEXT NOT NULL CHECK (ref_type IN ('TX', 'SCHEDULE', 'RESERVATION')),
  ref_id              UUID NOT NULL,
  storage_path        TEXT NOT NULL,              -- Supabase Storage / R2 WebP 圖片路徑
  file_size_kb        INTEGER,
  truck_plate         TEXT NOT NULL DEFAULT '',
  note                TEXT NOT NULL DEFAULT '',
  uploaded_by         TEXT NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 12. 核心 ACID 庫存異動 RPC（單筆原子鎖定 ＋ 冪等防重複）
-- ============================================================================
CREATE OR REPLACE FUNCTION exec_stock_movement(
  p_sku             TEXT,
  p_site_code       TEXT,
  p_action          TEXT,
  p_delta_qty       INTEGER,
  p_operator_name   TEXT,
  p_stock_condition TEXT DEFAULT '成品',
  p_color_code      TEXT DEFAULT '無',
  p_ref_type        TEXT DEFAULT 'MANUAL',
  p_ref_id          UUID DEFAULT NULL,
  p_note            TEXT DEFAULT '',
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS TABLE (
  tx_id      UUID,
  before_qty INTEGER,
  after_qty  INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_existing_tx transactions%ROWTYPE;
  v_bal_id      UUID;
  v_before      INTEGER;
  v_after       INTEGER;
  v_new_tx_id   UUID;
BEGIN
  -- 冪等檢查：同一送出序號不重複扣帳
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing_tx FROM transactions WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
      RETURN QUERY SELECT v_existing_tx.id, v_existing_tx.before_qty, v_existing_tx.after_qty;
      RETURN;
    END IF;
  END IF;

  -- 確保庫存列存在並以 FOR UPDATE 鎖定該列（杜絕多人同時扣帳互蓋）
  INSERT INTO inventory_balances (sku, site_code, stock_condition, color_code, on_hand_qty)
  VALUES (p_sku, p_site_code, p_stock_condition, p_color_code, 0)
  ON CONFLICT (sku, site_code, stock_condition, color_code) DO NOTHING;

  SELECT id, on_hand_qty INTO v_bal_id, v_before
  FROM inventory_balances
  WHERE sku = p_sku
    AND site_code = p_site_code
    AND stock_condition = p_stock_condition
    AND color_code = p_color_code
  FOR UPDATE;

  v_after := v_before + p_delta_qty;

  UPDATE inventory_balances
  SET on_hand_qty = v_after, updated_at = now()
  WHERE id = v_bal_id;

  INSERT INTO transactions (
    sku, site_code, stock_condition, color_code, action,
    delta_qty, before_qty, after_qty, ref_type, ref_id,
    operator_name, note, idempotency_key
  ) VALUES (
    p_sku, p_site_code, p_stock_condition, p_color_code, p_action,
    p_delta_qty, v_before, v_after, p_ref_type, p_ref_id,
    p_operator_name, p_note, p_idempotency_key
  ) RETURNING id INTO v_new_tx_id;

  RETURN QUERY SELECT v_new_tx_id, v_before, v_after;
END;
$$;

-- ============================================================================
-- 13. RLS 資料列級安全性規則 (Row Level Security)
-- ============================================================================
ALTER TABLE user_profiles        ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_catalog      ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_balances   ENABLE ROW LEVEL SECURITY;
ALTER TABLE reservations         ENABLE ROW LEVEL SECURITY;
ALTER TABLE production_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers            ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders      ENABLE ROW LEVEL SECURITY;
ALTER TABLE transactions         ENABLE ROW LEVEL SECURITY;
ALTER TABLE pending_audits       ENABLE ROW LEVEL SECURITY;
ALTER TABLE personal_notes       ENABLE ROW LEVEL SECURITY;
ALTER TABLE internal_messages    ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipment_photos      ENABLE ROW LEVEL SECURITY;

-- 輔助函式：取得目前登入者角色
CREATE OR REPLACE FUNCTION current_user_role()
RETURNS TEXT AS $$
  SELECT role FROM user_profiles WHERE id = auth.uid() AND is_active = TRUE;
$$ LANGUAGE sql STABLE SECURITY DEFINER;

-- 個人私密備忘錄：100% 只有本人可讀寫
CREATE POLICY "personal_notes_owner_only" ON personal_notes
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 產品型錄：所有登入者可查，管理者或具授權者可改
CREATE POLICY "catalog_read_authenticated" ON product_catalog
  FOR SELECT USING (auth.role() = 'authenticated');

CREATE POLICY "catalog_write_authorized" ON product_catalog
  FOR ALL USING (
    EXISTS (
      SELECT 1 FROM user_profiles
      WHERE id = auth.uid() AND is_active = TRUE AND (role = 'admin' OR can_manage_catalog = TRUE)
    )
  );

-- 內部人員（admin/staff/kiosk）可讀寫庫存、預扣、排程、流水帳（細部動作由後端 API + 權限開關把關）
CREATE POLICY "internal_inventory_access" ON inventory_balances
  FOR ALL USING (current_user_role() IN ('admin', 'staff', 'kiosk'));

CREATE POLICY "internal_reservations_access" ON reservations
  FOR ALL USING (current_user_role() IN ('admin', 'staff', 'kiosk'));

CREATE POLICY "internal_schedules_access" ON production_schedules
  FOR ALL USING (current_user_role() IN ('admin', 'staff'));

CREATE POLICY "internal_transactions_access" ON transactions
  FOR ALL USING (current_user_role() IN ('admin', 'staff', 'kiosk'));

CREATE POLICY "internal_audits_access" ON pending_audits
  FOR ALL USING (current_user_role() IN ('admin', 'staff'));

CREATE POLICY "internal_suppliers_access" ON suppliers
  FOR ALL USING (current_user_role() IN ('admin', 'staff'));

CREATE POLICY "internal_messages_access" ON internal_messages
  FOR ALL USING (current_user_role() IN ('admin', 'staff'));

CREATE POLICY "internal_photos_access" ON shipment_photos
  FOR ALL USING (current_user_role() IN ('admin', 'staff', 'kiosk'));

-- 協力廠訂單：內部人員看全部；協力廠帳號（如昌龍）嚴格只能看自家訂單
CREATE POLICY "po_internal_all" ON purchase_orders
  FOR ALL USING (current_user_role() IN ('admin', 'staff'));

CREATE POLICY "po_supplier_own_only" ON purchase_orders
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM user_profiles
      WHERE id = auth.uid()
        AND is_active = TRUE
        AND role = 'supplier'
        AND supplier_name = purchase_orders.supplier_name
    )
  );

-- 使用者資料：本人可讀自己，管理者可管理全部
CREATE POLICY "profiles_self_read" ON user_profiles
  FOR SELECT USING (auth.uid() = id OR current_user_role() = 'admin');

CREATE POLICY "profiles_admin_all" ON user_profiles
  FOR ALL USING (current_user_role() = 'admin');
