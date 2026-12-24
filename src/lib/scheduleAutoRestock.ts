import type { SupabaseClient } from "@supabase/supabase-js";
import { getBomComponents } from "@/lib/bom";
import { recordAuditLog } from "@/lib/auditLog";
import {
  normalizeDeliveryMethod,
  type DeliveryMethod,
  type OrderPurpose,
  type ScheduleStatus,
  type ShippingStatus,
} from "@/types/erp";

export interface ScheduleRestockRow {
  id: string;
  factory_code: string;
  customer_name: string;
  shanghua_mo_no?: string;
  sku: string;
  main_qty: number;
  part_qty: number;
  delivery_method?: string;
  order_purpose?: string;
  shipping_status?: string;
  borrowed_from_schedule_id?: string | null;
  auto_restock_tx_ids?: unknown;
}

export function isRestockSchedule(row: {
  order_purpose?: string | null;
  delivery_method?: string | null;
  borrowed_from_schedule_id?: string | null;
}): boolean {
  if (row.order_purpose === "restock") return true;
  if (row.order_purpose === "repay_customer") return false;
  return row.delivery_method === "補單製作" && !row.borrowed_from_schedule_id;
}

export function isRepayCustomerSchedule(row: {
  order_purpose?: string | null;
  borrowed_from_schedule_id?: string | null;
}): boolean {
  return row.order_purpose === "repay_customer" || Boolean(row.borrowed_from_schedule_id);
}

export function computeShippingStatusForSchedule(params: {
  status: ScheduleStatus | string;
  deliveryMethod?: DeliveryMethod | string | null;
  orderPurpose?: OrderPurpose | string | null;
  borrowedFromScheduleId?: string | null;
  existingShippingStatus?: ShippingStatus | string | null;
}): ShippingStatus {
  if (params.status !== "已完成") return "pending_prod";
  if (
    params.orderPurpose === "restock" ||
    params.orderPurpose === "repay_customer" ||
    params.deliveryMethod === "補單製作" ||
    Boolean(params.borrowedFromScheduleId)
  ) {
    return "closed_restock";
  }
  if (params.existingShippingStatus === "shipped") return "shipped";
  const method = normalizeDeliveryMethod(params.deliveryMethod);
  if (method === "客戶自取") return "ready_pickup";
  if (method === "外車配送") return "ready_carrier";
  if (params.existingShippingStatus === "dispatched") return "dispatched";
  return "ready_dispatch";
}

function parseTxIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => String(x || "").trim()).filter(Boolean);
}

/**
 * 補回庫存／備庫排程完工時：自動入庫該廠區成品庫存（若是線槽組合套件 A/A- 自動展開落地至槽體＋蓋板）
 * 具冪等保護：若 auto_restock_tx_ids 已有紀錄則不重複入庫
 */
export async function applyAutoRestockForSchedule(
  supabase: SupabaseClient,
  schedule: ScheduleRestockRow,
  operatorName: string
): Promise<{ txIds: string[]; summaryText: string }> {
  const existingTxIds = parseTxIds(schedule.auto_restock_tx_ids);
  if (existingTxIds.length > 0) {
    return { txIds: existingTxIds, summaryText: "" };
  }

  const sku = (schedule.sku || "").trim();
  const qty = Math.max(0, (schedule.main_qty ?? 0) + (schedule.part_qty ?? 0));
  const site = (schedule.factory_code || "").trim().toUpperCase();
  if (!sku || qty <= 0 || !site) {
    return { txIds: [], summaryText: "" };
  }

  const bomComponents = await getBomComponents(supabase, sku);
  const targets =
    bomComponents.length > 0
      ? bomComponents.map((c) => ({
          sku: c.child_sku,
          qty: qty * c.qty_per_unit,
          label: `${c.child_sku}(+${qty * c.qty_per_unit})`,
        }))
      : [{ sku, qty, label: `${sku}(+${qty})` }];

  const createdTxIds: string[] = [];
  const noteText = `補單／備庫完工自動入庫（${schedule.customer_name || "廠內備庫"}${
    schedule.shanghua_mo_no ? ` · ${schedule.shanghua_mo_no}` : ""
  }）`;

  for (const t of targets) {
    const rpcRes = await supabase.rpc("exec_stock_movement", {
      p_sku: t.sku,
      p_site_code: site,
      p_action: "入庫",
      p_delta_qty: t.qty,
      p_operator_name: operatorName,
      p_stock_condition: "成品",
      p_color_code: "無",
      p_ref_type: "SCHEDULE",
      p_ref_id: schedule.id,
      p_note: noteText,
      p_idempotency_key: null,
    });

    if (!rpcRes.error) {
      const txId = Array.isArray(rpcRes.data) ? rpcRes.data[0]?.tx_id : rpcRes.data?.tx_id;
      if (txId) createdTxIds.push(String(txId));
    }
  }

  return {
    txIds: createdTxIds,
    summaryText: `自動入庫 ${site}：${targets.map((t) => t.label).join(" + ")}`,
  };
}

/**
 * 誤按完工退回（或作廢已完工備庫單）時：自動精準沖銷先前的自動入庫紀錄，杜絕重複加帳
 */
export async function reverseAutoRestockForSchedule(
  supabase: SupabaseClient,
  schedule: ScheduleRestockRow,
  operatorName: string,
  reason = "排程退回自動沖銷"
): Promise<{ reversedCount: number }> {
  const txIds = parseTxIds(schedule.auto_restock_tx_ids);
  if (txIds.length === 0) return { reversedCount: 0 };

  const { data: txRows } = await supabase
    .from("transactions")
    .select("*")
    .in("id", txIds)
    .eq("is_reversed", false);

  let reversedCount = 0;
  for (const tx of txRows ?? []) {
    const reverseDelta = -Number(tx.delta_qty || 0);
    if (reverseDelta === 0) continue;

    const revRes = await supabase.rpc("exec_stock_movement", {
      p_sku: tx.sku,
      p_site_code: tx.site_code,
      p_action: "沖銷",
      p_delta_qty: reverseDelta,
      p_operator_name: operatorName,
      p_stock_condition: tx.stock_condition || "成品",
      p_color_code: tx.color_code || "無",
      p_ref_type: "SCHEDULE",
      p_ref_id: schedule.id,
      p_note: `${reason}｜原紀錄 (+${tx.delta_qty})`,
      p_idempotency_key: `rev_sched_${tx.id}`,
    });

    if (!revRes.error) {
      const newTxId = Array.isArray(revRes.data) ? revRes.data[0]?.tx_id : revRes.data?.tx_id;
      await supabase
        .from("transactions")
        .update({ is_reversed: true, ...(newTxId ? { reversed_by_tx_id: newTxId } : {}) })
        .eq("id", tx.id);
      reversedCount += 1;
    }
  }

  return { reversedCount };
}

/**
 * 補還被借調客戶的補單完工／退回時，同步加減來源客戶單的 borrowed_qty（消除或恢復黃標）
 */
export async function adjustBorrowedScheduleOnRepay(
  supabase: SupabaseClient,
  schedule: ScheduleRestockRow,
  direction: "close" | "reopen"
): Promise<void> {
  const sourceId = schedule.borrowed_from_schedule_id;
  if (!sourceId) return;
  const qty = Math.max(0, (schedule.main_qty ?? 0) + (schedule.part_qty ?? 0));
  if (qty <= 0) return;

  const { data: src } = await supabase
    .from("production_schedules")
    .select("id, borrowed_qty")
    .eq("id", sourceId)
    .maybeSingle();
  if (!src) return;

  const curBorrowed = Math.max(0, Number(src.borrowed_qty ?? 0));
  const nextBorrowed =
    direction === "close" ? Math.max(0, curBorrowed - qty) : curBorrowed + qty;

  await supabase
    .from("production_schedules")
    .update({ borrowed_qty: nextBorrowed })
    .eq("id", sourceId);
}

/**
 * 撤銷出貨（排程或臨單自取退回）時，自動檢查當初出貨衍生開立之「追加排程 / 借調補單」：
 * - 尚未完工（status !== "已完成"）→ 自動作廢；若為借調補單並同步扣回原客戶單之 borrowed_qty（消除黃標）
 * - 已製作完成 → 保留不硬作廢，回傳提醒文字供生管／管理者手動核對
 */
export async function cleanupSpawnedSchedulesOnUnship(
  supabase: SupabaseClient,
  sourceId: string,
  operatorName: string,
  reason: string
): Promise<{ voidedCount: number; completedWarnings: string[] }> {
  const cleanSourceId = (sourceId || "").trim();
  if (!cleanSourceId) return { voidedCount: 0, completedWarnings: [] };

  const { data: spawnedRows } = await supabase
    .from("production_schedules")
    .select("*")
    .eq("is_voided", false)
    .like("idempotency_key", `spawn_%_${cleanSourceId}_%`);

  let voidedCount = 0;
  const completedWarnings: string[] = [];

  for (const row of spawnedRows ?? []) {
    const qty = Math.max(0, (row.main_qty ?? 0) + (row.part_qty ?? 0));
    const isRepay = isRepayCustomerSchedule(row);
    const kindLabel = isRepay ? "借調補單" : "追加排程";

    if (row.status === "已完成") {
      completedWarnings.push(
        `「${row.customer_name || "客戶"}」之衍生${kindLabel}（${row.sku || "-"} ×${qty}）已完工，未自動作廢，請生管手動確認`
      );
      continue;
    }

    const { error: voidErr } = await supabase
      .from("production_schedules")
      .update({
        is_voided: true,
        voided_by: operatorName,
        void_reason: `原出貨單撤銷出貨自動取消衍生${kindLabel}：${reason}`,
        updated_at: new Date().toISOString(),
      })
      .eq("id", row.id);

    if (!voidErr) {
      if (isRepay) {
        await adjustBorrowedScheduleOnRepay(supabase, row as ScheduleRestockRow, "close");
      }
      await recordAuditLog(supabase, {
        ref_type: "schedule",
        ref_id: String(row.id),
        action_label: `連動取消${kindLabel}`,
        detail_text: `因原出貨單撤銷出貨自動作廢（${row.customer_name || "-"} · ${row.sku || "-"} ×${qty}）｜原因：${reason}`,
        operator_name: operatorName,
      });
      voidedCount += 1;
    }
  }

  return { voidedCount, completedWarnings };
}
