import type { SupabaseClient } from "@supabase/supabase-js";

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 以樂觀鎖 (CAS + 自動重試) 累加協力廠採購單 received_qty，
 * 避免多人同時分批點收同一張採購單時發生覆蓋少算 (Lost Update)。
 */
export async function incrementPoReceivedQtyCas(
  supabase: SupabaseClient,
  params: {
    purchaseOrderId: string;
    addQty: number;
    siteCode: string;
    operatorName: string;
    maxAttempts?: number;
  }
): Promise<Record<string, unknown> | null> {
  const { purchaseOrderId, addQty, siteCode, operatorName, maxAttempts = 6 } = params;
  if (!purchaseOrderId || addQty <= 0) return null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const { data: poRow, error: readErr } = await supabase
      .from("purchase_orders")
      .select("id, ordered_qty, received_qty, is_voided")
      .eq("id", purchaseOrderId)
      .eq("is_voided", false)
      .maybeSingle();

    if (readErr || !poRow) return null;

    const rawPrev = poRow.received_qty;
    const prevReceived = Number(rawPrev ?? 0);
    const nextReceived = prevReceived + addQty;
    const isClosed = nextReceived >= Number(poRow.ordered_qty ?? 0);

    let updQuery = supabase
      .from("purchase_orders")
      .update({
        received_qty: nextReceived,
        is_closed: isClosed,
        last_received_info: {
          qty: addQty,
          site_code: siteCode,
          operator_name: operatorName,
          received_at: new Date().toISOString(),
        },
      })
      .eq("id", purchaseOrderId)
      .eq("is_voided", false);

    updQuery =
      rawPrev === null || rawPrev === undefined
        ? updQuery.is("received_qty", null)
        : updQuery.eq("received_qty", prevReceived);

    const { data: updatedRows, error: updErr } = await updQuery.select();
    if (!updErr && Array.isArray(updatedRows) && updatedRows.length > 0) {
      return updatedRows[0] as Record<string, unknown>;
    }

    await sleepMs(20 * (attempt + 1));
  }

  return null;
}

export interface DeductReservationCasResult {
  updated: Record<string, unknown> | null;
  deducted: number;
  nextRemaining: number;
  alreadyEmpty: boolean;
  notFound: boolean;
}

/**
 * 以樂觀鎖 (CAS + 自動重試) 扣減客戶預扣單 remaining_qty，
 * 避免多人同時對同一張預扣單扣庫／取貨結單時覆蓋剩餘量或重複扣庫。
 */
export async function deductReservationRemainingQtyCas(
  supabase: SupabaseClient,
  params: {
    reservationId: string;
    deductQty: number;
    claimAllRemaining?: boolean;
    maxAttempts?: number;
  }
): Promise<DeductReservationCasResult> {
  const {
    reservationId,
    deductQty,
    claimAllRemaining = false,
    maxAttempts = 6,
  } = params;

  if (!reservationId || (!claimAllRemaining && deductQty <= 0)) {
    return { updated: null, deducted: 0, nextRemaining: 0, alreadyEmpty: false, notFound: true };
  }

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const { data: resRow, error: readErr } = await supabase
      .from("reservations")
      .select("id, remaining_qty, status, is_voided")
      .eq("id", reservationId)
      .eq("is_voided", false)
      .maybeSingle();

    if (readErr || !resRow) {
      return { updated: null, deducted: 0, nextRemaining: 0, alreadyEmpty: false, notFound: true };
    }

    const rawPrev = resRow.remaining_qty;
    const prevRem = Math.max(0, Number(rawPrev ?? 0));
    if (prevRem <= 0 || resRow.status === "已出完") {
      return { updated: null, deducted: 0, nextRemaining: 0, alreadyEmpty: true, notFound: false };
    }

    const actualDeduct = claimAllRemaining ? prevRem : Math.min(prevRem, Math.max(0, deductQty));
    const nextRem = Math.max(0, prevRem - actualDeduct);

    let updQuery = supabase
      .from("reservations")
      .update({
        remaining_qty: nextRem,
        status: nextRem === 0 ? "已出完" : "進行中",
      })
      .eq("id", reservationId)
      .eq("is_voided", false);

    updQuery =
      rawPrev === null || rawPrev === undefined
        ? updQuery.is("remaining_qty", null)
        : updQuery.eq("remaining_qty", Number(rawPrev));

    const { data: updatedRows, error: updErr } = await updQuery.select();
    if (!updErr && Array.isArray(updatedRows) && updatedRows.length > 0) {
      return {
        updated: updatedRows[0] as Record<string, unknown>,
        deducted: actualDeduct,
        nextRemaining: nextRem,
        alreadyEmpty: false,
        notFound: false,
      };
    }

    await sleepMs(20 * (attempt + 1));
  }

  return { updated: null, deducted: 0, nextRemaining: 0, alreadyEmpty: false, notFound: false };
}

/**
 * 當先以 CAS 扣減預扣單後若後續扣庫失敗，用於補償還原 remaining_qty。
 */
export async function restoreReservationRemainingQtyCas(
  supabase: SupabaseClient,
  reservationId: string,
  restoreQty: number
): Promise<void> {
  if (!reservationId || restoreQty <= 0) return;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const { data: resRow } = await supabase
      .from("reservations")
      .select("id, original_qty, remaining_qty, is_voided")
      .eq("id", reservationId)
      .maybeSingle();
    if (!resRow || resRow.is_voided) return;
    const rawPrev = resRow.remaining_qty;
    const prevRem = Math.max(0, Number(rawPrev ?? 0));
    const maxCap = Math.max(prevRem + restoreQty, Number(resRow.original_qty ?? 0));
    const nextRem = Math.min(maxCap, prevRem + restoreQty);

    let q = supabase
      .from("reservations")
      .update({
        remaining_qty: nextRem,
        status: nextRem === 0 ? "已出完" : "進行中",
      })
      .eq("id", reservationId);
    q =
      rawPrev === null || rawPrev === undefined
        ? q.is("remaining_qty", null)
        : q.eq("remaining_qty", Number(rawPrev));

    const { data: rows, error } = await q.select("id");
    if (!error && Array.isArray(rows) && rows.length > 0) return;
    await sleepMs(20 * (attempt + 1));
  }
}
