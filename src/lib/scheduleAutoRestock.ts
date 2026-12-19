import type { SupabaseClient } from "@supabase/supabase-js";
import { getBomComponents } from "@/lib/bom";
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
    const { data: bal } = await supabase
      .from("inventory_balances")
      .select("id, on_hand_qty")
      .eq("sku", t.sku)
      .eq("site_code", site)
      .eq("stock_condition", "成品")
      .eq("color_code", "無")
      .maybeSingle();

    const beforeQty = bal?.on_hand_qty ?? 0;
    const afterQty = beforeQty + t.qty;

    if (bal?.id) {
      await supabase
        .from("inventory_balances")
        .update({ on_hand_qty: afterQty })
        .eq("id", bal.id);
    } else {
      await supabase.from("inventory_balances").insert({
        sku: t.sku,
        site_code: site,
        stock_condition: "成品",
        color_code: "無",
        storage_location: "",
        on_hand_qty: afterQty,
        safety_stock: 0,
      });
    }

    const { data: txRow } = await supabase
      .from("inventory_transactions")
      .insert({
        sku: t.sku,
        site_code: site,
        target_site_code: null,
        stock_condition: "成品",
        color_code: "無",
        action: "入庫",
        delta_qty: t.qty,
        before_qty: beforeQty,
        after_qty: afterQty,
        ref_type: "SCHEDULE",
        ref_id: schedule.id,
        operator_name: operatorName,
        note: noteText,
      })
      .select("id")
      .single();

    if (txRow?.id) createdTxIds.push(String(txRow.id));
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
    .from("inventory_transactions")
    .select("*")
    .in("id", txIds)
    .eq("is_reversed", false);

  let reversedCount = 0;
  for (const tx of txRows ?? []) {
    const reverseDelta = -Number(tx.delta_qty || 0);
    if (reverseDelta === 0) continue;

    const { data: bal } = await supabase
      .from("inventory_balances")
      .select("id, on_hand_qty")
      .eq("sku", tx.sku)
      .eq("site_code", tx.site_code)
      .eq("stock_condition", tx.stock_condition || "成品")
      .eq("color_code", tx.color_code || "無")
      .maybeSingle();

    const beforeQty = bal?.on_hand_qty ?? 0;
    const afterQty = beforeQty + reverseDelta;

    if (bal?.id) {
      await supabase
        .from("inventory_balances")
        .update({ on_hand_qty: afterQty })
        .eq("id", bal.id);
    }

    await supabase
      .from("inventory_transactions")
      .update({ is_reversed: true })
      .eq("id", tx.id);

    await supabase.from("inventory_transactions").insert({
      sku: tx.sku,
      site_code: tx.site_code,
      target_site_code: null,
      stock_condition: tx.stock_condition || "成品",
      color_code: tx.color_code || "無",
      action: "沖銷",
      delta_qty: reverseDelta,
      before_qty: beforeQty,
      after_qty: afterQty,
      ref_type: "SCHEDULE",
      ref_id: schedule.id,
      operator_name: operatorName,
      note: `${reason}（原入庫沖銷）`,
    });

    reversedCount += 1;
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
