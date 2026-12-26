-- ============================================================================
-- 018_revoke_anon_and_harden_public.sql
-- 1. 封鎖 supplier_purchase_orders_view 檢視表之匿名直連讀取（改為 security_invoker 並撤銷 anon/authenticated）
-- 2. 全面撤銷 public schema 下所有 Table / View / Sequence / 自訂 RPC 函式（含 exec_stock_movement）
--    對 PUBLIC / anon / authenticated 的外部直連權限（本系統 100% 透過 Next.js 後端 service_role 存取）
-- 3. 設定預設權限（ALTER DEFAULT PRIVILEGES），確保未來新建資料表與函式亦自動封鎖外部直連
-- ============================================================================

-- 1. 將檢視表改為呼叫者權限模式（不再以擁有者身分繞過底層 RLS）
ALTER VIEW IF EXISTS public.supplier_purchase_orders_view SET (security_invoker = true);

-- 2. 撤銷 public schema 現有所有 Table、View 與 Sequence 對外部匿名／前端角色的直接權限
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;

-- 3. 撤銷所有非擴充套件（如 exec_stock_movement、current_user_role 等自訂函式）對 PUBLIC/anon/authenticated 的執行權限
DO $$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.objid = p.oid AND d.deptype = 'e'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO postgres, service_role', fn.sig);
  END LOOP;
END $$;

-- 4. 確保後端 service_role 與 postgres 擁有完整存取權限
GRANT USAGE ON SCHEMA public TO postgres, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO postgres, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO postgres, service_role;

-- 5. 未來新建 Table / View / Sequence / Function 自動套用相同封鎖規則
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL ON TABLES TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL ON SEQUENCES TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO postgres, service_role;
