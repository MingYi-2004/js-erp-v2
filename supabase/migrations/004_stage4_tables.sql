-- ============================================================================
-- 靖聖 V2 輔助型 ERP — 第 4 階段擴充結構 (004)
-- 內容：
--   1. departments（所屬單位主檔：可自由新增/改名/排序/刪除）
--   2. job_titles（職位別主檔：可自由新增/改名/排序/刪除）
--   3. staff_members（同事名單、職位、廠區×產線綁定、細粒度權力下放）
--   4. team_memos（個人備忘錄）
--   5. internal_messages 補齊到期日 / 時段 / 指定時間 / 多收件人欄位
-- ============================================================================

-- 1. 所屬單位主檔 (departments)
CREATE TABLE IF NOT EXISTS departments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL UNIQUE,
  sort_order  INTEGER NOT NULL DEFAULT 10,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_departments_updated ON departments;
CREATE TRIGGER trg_departments_updated
  BEFORE UPDATE ON departments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO departments (name, sort_order) VALUES
  ('管理部', 10),
  ('生管課', 20),
  ('行政課', 30),
  ('業務課', 40),
  ('JS1廠務', 50),
  ('JSH廠務', 60),
  ('倉管', 70),
  ('外務', 80)
ON CONFLICT (name) DO NOTHING;

-- 2. 職位別主檔 (job_titles)
CREATE TABLE IF NOT EXISTS job_titles (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL UNIQUE,
  sort_order  INTEGER NOT NULL DEFAULT 10,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_job_titles_updated ON job_titles;
CREATE TRIGGER trg_job_titles_updated
  BEFORE UPDATE ON job_titles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO job_titles (name, sort_order) VALUES
  ('執行長', 10),
  ('特助', 20),
  ('經理', 30),
  ('副理', 40),
  ('廠長', 50),
  ('課長', 60),
  ('組長', 70),
  ('廠務', 80),
  ('行政', 90)
ON CONFLICT (name) DO NOTHING;

-- 3. 同事名單與權力下放表 (staff_members)
CREATE TABLE IF NOT EXISTS staff_members (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name        TEXT NOT NULL UNIQUE,
  department_id       UUID REFERENCES departments(id) ON DELETE SET NULL,
  job_title           TEXT NOT NULL DEFAULT '行政',
  factory_scope       TEXT NOT NULL DEFAULT 'ALL'
                        CHECK (factory_scope IN ('ALL', 'JS1', 'JSH', 'W3')),
  line_scope          TEXT NOT NULL DEFAULT 'ALL'
                        CHECK (line_scope IN ('ALL', '線槽', '線架', '燈槽', '配件')),
  supplier_name       TEXT,
  can_schedule        BOOLEAN NOT NULL DEFAULT FALSE,
  can_confirm_mo      BOOLEAN NOT NULL DEFAULT FALSE,
  can_order_supplier  BOOLEAN NOT NULL DEFAULT FALSE,
  can_approve_audit   BOOLEAN NOT NULL DEFAULT FALSE,
  can_reverse_tx      BOOLEAN NOT NULL DEFAULT FALSE,
  can_void_docs       BOOLEAN NOT NULL DEFAULT FALSE,
  can_manage_catalog  BOOLEAN NOT NULL DEFAULT FALSE,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 若舊版已建立 staff_members，補齊 job_title 欄位
ALTER TABLE staff_members
  ADD COLUMN IF NOT EXISTS job_title TEXT NOT NULL DEFAULT '行政';

DROP TRIGGER IF EXISTS trg_staff_members_updated ON staff_members;
CREATE TRIGGER trg_staff_members_updated
  BEFORE UPDATE ON staff_members
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO staff_members (
  display_name, department_id, job_title, factory_scope, line_scope,
  can_schedule, can_confirm_mo, can_order_supplier, can_approve_audit,
  can_reverse_tx, can_void_docs, can_manage_catalog
)
SELECT
  s.display_name,
  d.id,
  s.job_title,
  s.factory_scope,
  s.line_scope,
  s.can_schedule,
  s.can_confirm_mo,
  s.can_order_supplier,
  s.can_approve_audit,
  s.can_reverse_tx,
  s.can_void_docs,
  s.can_manage_catalog
FROM (
  VALUES
    ('靖聖 / 管理者(我)', '管理部', '執行長', 'ALL', 'ALL', true,  true,  true,  true,  true,  true,  true),
    ('林課長',           '生管課', '課長',   'ALL', 'ALL', true,  false, true,  false, false, true,  false),
    ('陳助理',           '行政課', '行政',   'ALL', 'ALL', true,  false, false, false, false, false, false),
    ('王組長',           'JS1廠務', '組長',  'JS1', '線槽', false, true,  false, false, false, false, false),
    ('李組長',           'JSH廠務', '組長',  'JSH', '線架', false, true,  false, false, false, false, false),
    ('張倉管',           '倉管',   '廠務',   'W3',  'ALL', false, false, false, false, false, false, false),
    ('黃業務',           '業務課', '行政',   'ALL', 'ALL', false, false, false, false, false, false, false)
) AS s(
  display_name, dept_name, job_title, factory_scope, line_scope,
  can_schedule, can_confirm_mo, can_order_supplier, can_approve_audit,
  can_reverse_tx, can_void_docs, can_manage_catalog
)
LEFT JOIN departments d ON d.name = s.dept_name
ON CONFLICT (display_name) DO NOTHING;

-- 4. 個人備忘錄表 (team_memos)
CREATE TABLE IF NOT EXISTS team_memos (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_name  TEXT NOT NULL DEFAULT '靖聖 / 管理者(我)',
  title       TEXT NOT NULL DEFAULT '',
  content     TEXT NOT NULL,
  due_date    DATE,
  is_pinned   BOOLEAN NOT NULL DEFAULT FALSE,
  is_done     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_team_memos_updated ON team_memos;
CREATE TRIGGER trg_team_memos_updated
  BEFORE UPDATE ON team_memos
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_team_memos_owner ON team_memos (owner_name, is_done, is_pinned DESC, created_at DESC);

-- 5. internal_messages 擴充欄位（支援希望到期日、時段/指定時間、多收件人）
ALTER TABLE internal_messages
  ADD COLUMN IF NOT EXISTS due_date        DATE,
  ADD COLUMN IF NOT EXISTS due_period      TEXT NOT NULL DEFAULT '不限',
  ADD COLUMN IF NOT EXISTS due_time        TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS recipient_names TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE INDEX IF NOT EXISTS idx_msg_done_created ON internal_messages (is_done, created_at DESC);
