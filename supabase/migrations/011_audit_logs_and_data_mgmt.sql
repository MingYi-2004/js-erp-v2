-- 011_audit_logs_and_data_mgmt.sql
-- 建立全站單據與系統操作異動歷史表（document_audit_logs）
-- 供右側詳情欄（PC/平板）與詳情浮窗（手機）顯示「操作異動歷史」，及權限管理 → 資料管理查核使用

CREATE TABLE IF NOT EXISTS document_audit_logs (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ref_type       TEXT NOT NULL,          -- 'schedule' | 'reservation' | 'po' | 'system'
  ref_id         TEXT NOT NULL,          -- 對應單據 UUID 或系統類別代號（例：'staff' / 'sites' / 'sku_batch'）
  action_label   TEXT NOT NULL,          -- 精簡動作標題（例：建立排程、改期、進度調整、退回狀態、作廢、異常回報）
  detail_text    TEXT NOT NULL DEFAULT '',-- 異動前後摘要說明
  operator_name  TEXT NOT NULL DEFAULT '',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_doc_audit_ref
  ON document_audit_logs (ref_type, ref_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_doc_audit_created
  ON document_audit_logs (created_at DESC);

ALTER TABLE document_audit_logs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'document_audit_logs'
      AND policyname = 'doc_audit_authenticated_read'
  ) THEN
    CREATE POLICY "doc_audit_authenticated_read"
      ON document_audit_logs
      FOR SELECT
      USING (auth.role() = 'authenticated');
  END IF;
END $$;
