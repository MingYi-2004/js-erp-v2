import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import type { SiteCode, StockCondition } from "@/types/erp";

const VALID_SITES = new Set<SiteCode>(["JS1", "JSH", "W3"]);

export async function POST(req: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      sku?: string;
      action?: "入庫" | "出貨" | "調撥" | "盤點";
      site_code?: SiteCode;
      target_site_code?: SiteCode;
      qty?: number;
      stock_condition?: StockCondition;
      color_code?: string;
      storage_location?: string;
      reservation_id?: string | null;
      purchase_order_id?: string | null;
      operator_name?: string;
      note?: string;
      is_admin?: boolean;
      idempotency_key?: string;
    };

    const sku = (body.sku || "").trim();
    const action = body.action;
    const site = body.site_code;
    const qty = Number(body.qty);
    const cond = body.stock_condition || "成品";
    const color = (body.color_code || "無").trim() || "無";
    const operator = (body.operator_name || "靖聖 / 管理者(我)").trim();
    const note = (body.note || "").trim();
    const idempotencyKey = body.idempotency_key?.trim() || null;

    if (!sku || !action || !site || !VALID_SITES.has(site)) {
      return NextResponse.json({ error: "請選擇料號、動作與廠區" }, { status: 400 });
    }
    if (!Number.isInteger(qty) || (action !== "盤點" && qty <= 0) || (action === "盤點" && qty < 0)) {
      return NextResponse.json({ error: "請輸入有效數量" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();

    // 調撥：一步直轉（來源廠扣帳 + 目標廠入帳）
    if (action === "調撥") {
      const targetSite = body.target_site_code;
      if (!targetSite || !VALID_SITES.has(targetSite) || targetSite === site) {
        return NextResponse.json({ error: "請選擇不同的目標廠區" }, { status: 400 });
      }

      const outRes = await supabase.rpc("exec_stock_movement", {
        p_sku: sku,
        p_site_code: site,
        p_action: "調撥",
        p_delta_qty: -qty,
        p_operator_name: operator,
        p_stock_condition: cond,
        p_color_code: color,
        p_ref_type: "MANUAL",
        p_ref_id: null,
        p_note: `調撥至 ${targetSite}${note ? `｜${note}` : ""}`,
        p_idempotency_key: idempotencyKey ? `${idempotencyKey}_out` : null,
      });
      if (outRes.error) {
        return NextResponse.json({ error: outRes.error.message }, { status: 500 });
      }

      const inRes = await supabase.rpc("exec_stock_movement", {
        p_sku: sku,
        p_site_code: targetSite,
        p_action: "調撥",
        p_delta_qty: qty,
        p_operator_name: operator,
        p_stock_condition: cond,
        p_color_code: color,
        p_ref_type: "MANUAL",
        p_ref_id: null,
        p_note: `由 ${site} 調入${note ? `｜${note}` : ""}`,
        p_idempotency_key: idempotencyKey ? `${idempotencyKey}_in` : null,
      });
      if (inRes.error) {
        return NextResponse.json({ error: inRes.error.message }, { status: 500 });
      }

      return NextResponse.json({
        ok: true,
        action: "調撥",
        from: outRes.data?.[0] ?? null,
        to: inRes.data?.[0] ?? null,
      });
    }

    // 盤點修正：管理者直接生效；非管理者送進待審核表
    if (action === "盤點") {
      const { data: balRow } = await supabase
        .from("inventory_balances")
        .select("on_hand_qty")
        .eq("sku", sku)
        .eq("site_code", site)
        .eq("stock_condition", cond)
        .eq("color_code", color)
        .maybeSingle();

      const currentQty = balRow?.on_hand_qty ?? 0;

      if (body.is_admin === false) {
        const { data: auditRow, error: auditErr } = await supabase
          .from("pending_audits")
          .insert({
            sku,
            site_code: site,
            stock_condition: cond,
            color_code: color,
            original_qty: currentQty,
            requested_qty: qty,
            note,
            submitted_by: operator,
          })
          .select()
          .single();

        if (auditErr) return NextResponse.json({ error: auditErr.message }, { status: 500 });
        return NextResponse.json({ ok: true, pendingAudit: auditRow });
      }

      const delta = qty - currentQty;
      const rpcRes = await supabase.rpc("exec_stock_movement", {
        p_sku: sku,
        p_site_code: site,
        p_action: "盤點",
        p_delta_qty: delta,
        p_operator_name: operator,
        p_stock_condition: cond,
        p_color_code: color,
        p_ref_type: "AUDIT",
        p_ref_id: null,
        p_note: note || `盤點調整 ${currentQty} → ${qty}`,
        p_idempotency_key: idempotencyKey,
      });
      if (rpcRes.error) return NextResponse.json({ error: rpcRes.error.message }, { status: 500 });
      return NextResponse.json({ ok: true, result: rpcRes.data?.[0] ?? null });
    }

    // 入庫 / 出貨
    const delta = action === "入庫" ? qty : -qty;
    const reservationId = action === "出貨" && body.reservation_id ? body.reservation_id : null;
    const purchaseOrderId = action === "入庫" && body.purchase_order_id ? body.purchase_order_id : null;

    const rpcRes = await supabase.rpc("exec_stock_movement", {
      p_sku: sku,
      p_site_code: site,
      p_action: action,
      p_delta_qty: delta,
      p_operator_name: operator,
      p_stock_condition: cond,
      p_color_code: color,
      p_ref_type: reservationId ? "RESERVATION" : purchaseOrderId ? "PO" : "MANUAL",
      p_ref_id: reservationId || purchaseOrderId,
      p_note: note,
      p_idempotency_key: idempotencyKey,
    });

    if (rpcRes.error) {
      return NextResponse.json({ error: rpcRes.error.message }, { status: 500 });
    }

    // 若填了儲位，順手更新至該庫存列
    if (body.storage_location && body.storage_location.trim()) {
      await supabase
        .from("inventory_balances")
        .update({ storage_location: body.storage_location.trim() })
        .eq("sku", sku)
        .eq("site_code", site)
        .eq("stock_condition", cond)
        .eq("color_code", color);
    }

    // 若入庫有綁定協力廠訂單，自動累計到貨量（支援分批交貨）
    let updatedPo = null;
    if (purchaseOrderId) {
      const { data: poRow } = await supabase
        .from("purchase_orders")
        .select("id, ordered_qty, received_qty")
        .eq("id", purchaseOrderId)
        .eq("is_voided", false)
        .maybeSingle();

      if (poRow) {
        const nextReceived = (poRow.received_qty ?? 0) + qty;
        const isClosed = nextReceived >= poRow.ordered_qty;
        const { data: updPo } = await supabase
          .from("purchase_orders")
          .update({
            received_qty: nextReceived,
            is_closed: isClosed,
            last_received_info: {
              qty,
              site_code: site,
              operator_name: operator,
              received_at: new Date().toISOString(),
            },
          })
          .eq("id", purchaseOrderId)
          .select()
          .single();
        updatedPo = updPo;
      }
    }

    // 若出貨有綁定客戶預扣單，自動扣除預扣剩餘量（支援分批自取）
    let updatedReservation = null;
    if (reservationId) {
      const { data: resRow } = await supabase
        .from("reservations")
        .select("id, remaining_qty")
        .eq("id", reservationId)
        .eq("is_voided", false)
        .maybeSingle();

      if (resRow) {
        const nextRem = Math.max(0, resRow.remaining_qty - qty);
        const { data: upd } = await supabase
          .from("reservations")
          .update({
            remaining_qty: nextRem,
            status: nextRem === 0 ? "已出完" : "進行中",
          })
          .eq("id", reservationId)
          .select()
          .single();
        updatedReservation = upd;
      }
    }

    return NextResponse.json({
      ok: true,
      result: rpcRes.data?.[0] ?? null,
      reservation: updatedReservation,
      purchaseOrder: updatedPo,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "庫存異動失敗" },
      { status: 500 }
    );
  }
}
