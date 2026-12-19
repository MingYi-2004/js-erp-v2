import type { SupabaseClient } from "@supabase/supabase-js";

export type AuditRefType = "schedule" | "reservation" | "po" | "system";

export interface DocumentAuditLogItem {
  id: string;
  ref_type: AuditRefType;
  ref_id: string;
  action_label: string;
  detail_text: string;
  operator_name: string;
  created_at: string;
}

/**
 * 輕量寫入單據／系統操作異動紀錄。
 * 刻意設計為靜默容錯（若 011 migration 尚未執行也不阻斷主流程），確保業務操作 100% 穩定。
 */
export async function recordAuditLog(
  supabase: SupabaseClient,
  entry: {
    ref_type: AuditRefType;
    ref_id: string;
    action_label: string;
    detail_text?: string;
    operator_name: string;
  }
): Promise<void> {
  try {
    if (!entry.ref_id || !entry.action_label) return;
    await supabase.from("document_audit_logs").insert({
      ref_type: entry.ref_type,
      ref_id: entry.ref_id,
      action_label: entry.action_label.trim(),
      detail_text: (entry.detail_text || "").trim(),
      operator_name: (entry.operator_name || "").trim() || "系統",
    });
  } catch {
    // 若資料表尚未建立，不中斷主業務流程
  }
}

export async function recordAuditLogsBatch(
  supabase: SupabaseClient,
  entries: Array<{
    ref_type: AuditRefType;
    ref_id: string;
    action_label: string;
    detail_text?: string;
    operator_name: string;
  }>
): Promise<void> {
  if (entries.length === 0) return;
  try {
    await supabase.from("document_audit_logs").insert(
      entries.map((e) => ({
        ref_type: e.ref_type,
        ref_id: e.ref_id,
        action_label: e.action_label.trim(),
        detail_text: (e.detail_text || "").trim(),
        operator_name: (e.operator_name || "").trim() || "系統",
      }))
    );
  } catch {
    // 靜默容錯
  }
}
