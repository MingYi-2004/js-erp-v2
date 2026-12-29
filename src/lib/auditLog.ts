import type { SupabaseClient } from "@supabase/supabase-js";
import { after } from "next/server";

export type AuditRefType = "schedule" | "reservation" | "po" | "inventory" | "system";

export interface DocumentAuditLogItem {
  id: string;
  ref_type: AuditRefType;
  ref_id: string;
  action_label: string;
  detail_text: string;
  operator_name: string;
  created_at: string;
}

function scheduleBackground(task: () => Promise<void>): Promise<void> {
  try {
    after(task);
    return Promise.resolve();
  } catch {
    return task();
  }
}

/**
 * 輕量寫入單據／系統操作異動紀錄。
 * 使用 Next.js 15 after() 非阻塞背景寫入，不拖慢主操作回應速度；靜默容錯確保業務 100% 穩定。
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
  if (!entry.ref_id || !entry.action_label) return;
  const payload = {
    ref_type: entry.ref_type,
    ref_id: entry.ref_id,
    action_label: entry.action_label.trim(),
    detail_text: (entry.detail_text || "").trim(),
    operator_name: (entry.operator_name || "").trim() || "系統",
  };
  await scheduleBackground(async () => {
    try {
      await supabase.from("document_audit_logs").insert(payload);
    } catch {
      // 若資料表尚未建立，不中斷主業務流程
    }
  });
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
  const rows = entries.map((e) => ({
    ref_type: e.ref_type,
    ref_id: e.ref_id,
    action_label: e.action_label.trim(),
    detail_text: (e.detail_text || "").trim(),
    operator_name: (e.operator_name || "").trim() || "系統",
  }));
  await scheduleBackground(async () => {
    try {
      await supabase.from("document_audit_logs").insert(rows);
    } catch {
      // 靜默容錯
    }
  });
}
