-- ============================================================================
-- 015_security_rls_and_unship_perm.sql
-- 1. 補齊 6 張核心表（staff_members / team_memos / departments / job_titles /
--    dispatch_assignments / sites）之 Row Level Security (RLS)，封鎖外部 anon 直連
--    （Next.js 後端 API 使用 service_role 自動略過 RLS，現有功能 100% 不受影響）
-- 2. 預建 staff_members.can_unship（撤銷出貨／退回待出貨獨立權限）供第二批使用
-- ============================================================================

-- 1. 預建獨立「撤銷出貨」權限欄位
ALTER TABLE staff_members
  ADD COLUMN IF NOT EXISTS can_unship BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. 開啟 6 張表之 RLS 並撤銷 anon 公開讀寫權限
ALTER TABLE departments          ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_titles           ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_members        ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_memos           ENABLE ROW LEVEL SECURITY;
ALTER TABLE dispatch_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE sites                ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE departments          FROM anon;
REVOKE ALL ON TABLE job_titles           FROM anon;
REVOKE ALL ON TABLE staff_members        FROM anon;
REVOKE ALL ON TABLE team_memos           FROM anon;
REVOKE ALL ON TABLE dispatch_assignments FROM anon;
REVOKE ALL ON TABLE sites                FROM anon;
