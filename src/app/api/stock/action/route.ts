import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { getActiveSiteSets, requireStaff } from "@/lib/serverAuth";
import { getBomComponents } from "@/lib/bom";
import type { SiteCode, StockCondition } from "@/types/erp";

export async function POST(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;
  const session = auth.session;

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
      idempotency_key?: string;
      bom_child_skus?: string[];
    };

    const sku = (body.sku || "").trim();
    const action = body.action;
    const site = (body.site_code || "").trim().toUpperCase();
    const qty = Number(body.qty);
    const cond = body.stock_condition || "成品";
    const color = (body.color_code || "無").trim() || "無";
    const isKioskFlow = action === "出貨" && Boolean(body.reservation_id);
    const isPoFlow = action === "入庫" && Boolean(body.purchase_order_id);

    // 細粒度權限把關：
    // - 廠間調撥（直接入庫免點收）須具備獨立「can_transfer」權限（或最高管理者）
    // - 平板出貨站允許 can_ship_kiosk，協力廠入庫允許 can_order_supplier，盤點允許 can_approve_audit，其餘須 can_stock_tx
    if (action === "調撥") {
      if (!session.is_admin && !session.can_transfer) {
        return NextResponse.json({ error: "您的帳號無廠間調撥權限" }, { status: 403 });
      }
    } else {
      const hasPerm =
        session.is_admin ||
        Boolean(session.can_stock_tx) ||
        (isKioskFlow && Boolean(session.can_ship_kiosk)) ||
        (isPoFlow && Boolean(session.can_order_supplier)) ||
        (action === "盤點" && Boolean(session.can_approve_audit));

      if (!hasPerm) {
        return NextResponse.json({ error: "您的帳號無此庫存異動權限" }, { status: 403 });
      }
    }

    // 除平板取貨站可指定實際經手同事外，其餘一律以登入 Session 姓名記錄操作人
    const operator =
      isKioskFlow && body.operator_name?.trim()
        ? body.operator_name.trim()
        : session.display_name;
    const note = (body.note || "").trim();
    const idempotencyKey = body.idempotency_key?.trim() || null;

    const supabase = getSupabaseServerClient();
    const { allActive: validSites } = await getActiveSiteSets(supabase);

    if (!sku || !action || !site || !validSites.has(site)) {
      return NextResponse.json({ error: "請選擇料號、動作與有效啟用廠區" }, { status: 400 });
    }
    if (!Number.isInteger(qty) || (action !== "盤點" && qty <= 0) || (action === "盤點" && qty < 0)) {
      return NextResponse.json({ error: "請輸入有效數量" }, { status: 400 });
    }

    // 嚴格規則：線槽組合套件（A/A-）絕不直接記帳於套件本身，自動展開落地至單體（槽體 B/B- ＋ 蓋板 C）
    const bomComponents = await getBomComponents(supabase, sku);
    if (bomComponents.length > 0) {
      if (action === "盤點") {
        return NextResponse.json(
          { error: `「${sku}」為組合套件（不直接記庫存），請改針對槽體與蓋板單體分別進行盤點` },
          { status: 400 }
        );
      }

      const selectedSet =
        Array.isArray(body.bom_child_skus) && body.bom_child_skus.length > 0
          ? new Set(body.bom_child_skus.map((s) => String(s).trim()))
          : null;
      const targetChildren = selectedSet
        ? bomComponents.filter((c) => selectedSet.has(c.child_sku))
        : bomComponents;

      if (targetChildren.length === 0) {
        return NextResponse.json({ error: "請至少勾選一項單體（槽體或蓋板）" }, { status: 400 });
      }

      const expandedNote = `由套件 ${sku} 展開${note ? `｜${note}` : ""}`;

      if (action === "調撥") {
        const targetSite = (body.target_site_code || "").trim().toUpperCase();
        if (!targetSite || !validSites.has(targetSite) || targetSite === site) {
          return NextResponse.json({ error: "請選擇不同的啟用目標廠區" }, { status: 400 });
        }
        const results = [];
        for (let idx = 0; idx < targetChildren.length; idx++) {
          const child = targetChildren[idx];
          const childQty = qty * child.qty_per_unit;
          const childKey = idempotencyKey ? `${idempotencyKey}_bom_${idx}` : null;
          const outRes = await supabase.rpc("exec_stock_movement", {
            p_sku: child.child_sku,
            p_site_code: site,
            p_action: "調撥",
            p_delta_qty: -childQty,
            p_operator_name: operator,
            p_stock_condition: cond,
            p_color_code: color,
            p_ref_type: "MANUAL",
            p_ref_id: null,
            p_note: `調撥至 ${targetSite}｜${expandedNote}`,
            p_idempotency_key: childKey ? `${childKey}_out` : null,
          });
          if (outRes.error) {
            return NextResponse.json({ error: outRes.error.message }, { status: 500 });
          }
          const inRes = await supabase.rpc("exec_stock_movement", {
            p_sku: child.child_sku,
            p_site_code: targetSite,
            p_action: "調撥",
            p_delta_qty: childQty,
            p_operator_name: operator,
            p_stock_condition: cond,
            p_color_code: color,
            p_ref_type: "MANUAL",
            p_ref_id: null,
            p_note: `由 ${site} 調入｜${expandedNote}`,
            p_idempotency_key: childKey ? `${childKey}_in` : null,
          });
          if (inRes.error) {
            await supabase.rpc("exec_stock_movement", {
              p_sku: child.child_sku,
              p_site_code: site,
              p_action: "沖銷",
              p_delta_qty: childQty,
              p_operator_name: operator,
              p_stock_condition: cond,
              p_color_code: color,
              p_ref_type: "MANUAL",
              p_ref_id: null,
              p_note: `調撥至 ${targetSite} 失敗自動回滾｜${expandedNote}`,
              p_idempotency_key: childKey ? `${childKey}_rollback` : null,
            });
            return NextResponse.json(
              { error: `調撥單體 ${child.child_sku} 失敗（已自動回滾）：${inRes.error.message}` },
              { status: 500 }
            );
          }
          results.push({ sku: child.child_sku, qty: childQty });
        }
        return NextResponse.json({
          ok: true,
          action: "調撥",
          bomExpanded: true,
          parentSku: sku,
          expanded: results,
        });
      }

      // 入庫 / 出貨：逐一落地至選取的槽體／蓋板單體
      const deltaSign = action === "入庫" ? 1 : -1;
      const purchaseOrderId = action === "入庫" && body.purchase_order_id ? body.purchase_order_id : null;
      const reservationId = action === "出貨" && body.reservation_id ? body.reservation_id : null;
      let alreadyExecuted = false;
      if (idempotencyKey) {
        const { data: dupTx } = await supabase
          .from("transactions")
          .select("id")
          .eq("idempotency_key", `${idempotencyKey}_bom_0`)
          .maybeSingle();
        if (dupTx) alreadyExecuted = true;
      }

      const results = [];
      for (let idx = 0; idx < targetChildren.length; idx++) {
        const child = targetChildren[idx];
        const childQty = qty * child.qty_per_unit;
        const rpcRes = await supabase.rpc("exec_stock_movement", {
          p_sku: child.child_sku,
          p_site_code: site,
          p_action: action,
          p_delta_qty: deltaSign * childQty,
          p_operator_name: operator,
          p_stock_condition: cond,
          p_color_code: color,
          p_ref_type: purchaseOrderId ? "PO" : reservationId ? "RESERVATION" : "MANUAL",
          p_ref_id: purchaseOrderId || reservationId,
          p_note: expandedNote,
          p_idempotency_key: idempotencyKey ? `${idempotencyKey}_bom_${idx}` : null,
        });
        if (rpcRes.error) {
          return NextResponse.json({ error: rpcRes.error.message }, { status: 500 });
        }
        if (body.storage_location && body.storage_location.trim()) {
          await supabase
            .from("inventory_balances")
            .update({ storage_location: body.storage_location.trim() })
            .eq("sku", child.child_sku)
            .eq("site_code", site)
            .eq("stock_condition", cond)
            .eq("color_code", color);
        }
        results.push({ sku: child.child_sku, qty: childQty, result: rpcRes.data?.[0] ?? null });
      }

      // 若綁定協力廠 PO 且非重送，累計該 PO 到貨量
      let updatedPo = null;
      if (purchaseOrderId && !alreadyExecuted) {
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

      // 若套件出貨有綁定客戶預扣單，同步扣減預扣剩餘量
      let updatedReservation = null;
      if (reservationId && !alreadyExecuted) {
        const { data: resRow } = await supabase
          .from("reservations")
          .select("id, remaining_qty")
          .eq("id", reservationId)
          .eq("is_voided", false)
          .maybeSingle();
        if (resRow) {
          const nextRem = Math.max(0, resRow.remaining_qty - qty);
          const { data: updRes } = await supabase
            .from("reservations")
            .update({
              remaining_qty: nextRem,
              status: nextRem === 0 ? "已出完" : "進行中",
            })
            .eq("id", reservationId)
            .select()
            .single();
          updatedReservation = updRes;
        }
      }

      return NextResponse.json({
        ok: true,
        action,
        bomExpanded: true,
        parentSku: sku,
        expanded: results,
        reservation: updatedReservation,
        purchaseOrder: updatedPo,
      });
    }

    // 調撥：一步直轉（來源廠扣帳 + 目標廠入帳；若目標廠失敗立即自動回滾來源廠）
    if (action === "調撥") {
      const targetSite = (body.target_site_code || "").trim().toUpperCase();
      if (!targetSite || !validSites.has(targetSite) || targetSite === site) {
        return NextResponse.json({ error: "請選擇不同的啟用目標廠區" }, { status: 400 });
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
        // 補償性回滾來源廠扣帳，避免庫存憑空消失
        await supabase.rpc("exec_stock_movement", {
          p_sku: sku,
          p_site_code: site,
          p_action: "沖銷",
          p_delta_qty: qty,
          p_operator_name: operator,
          p_stock_condition: cond,
          p_color_code: color,
          p_ref_type: "MANUAL",
          p_ref_id: null,
          p_note: `調撥至 ${targetSite} 失敗自動回滾`,
          p_idempotency_key: idempotencyKey ? `${idempotencyKey}_rollback` : null,
        });
        return NextResponse.json({ error: `調撥目標廠入帳失敗（已自動回滾）：${inRes.error.message}` }, { status: 500 });
      }

      return NextResponse.json({
        ok: true,
        action: "調撥",
        from: outRes.data?.[0] ?? null,
        to: inRes.data?.[0] ?? null,
      });
    }

    // 盤點修正：具「盤點核准」權限或最高管理者直接生效；其餘同仁送進 pending_audits 待審核清單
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
      const canApproveAudit = Boolean(session.is_admin || session.can_approve_audit);

      if (!canApproveAudit) {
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
            status: "待審核",
          })
          .select()
          .single();

        if (auditErr) return NextResponse.json({ error: auditErr.message }, { status: 500 });
        return NextResponse.json({ ok: true, pendingApproval: true, pendingAudit: auditRow });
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

    // 入庫 / 出貨：先檢查冪等序號是否已執行，避免網路重試造成 PO / 預扣重複加減
    let alreadyExecuted = false;
    if (idempotencyKey) {
      const { data: dupTx } = await supabase
        .from("transactions")
        .select("id")
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();
      if (dupTx) alreadyExecuted = true;
    }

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

    if (alreadyExecuted) {
      return NextResponse.json({
        ok: true,
        deduplicated: true,
        result: rpcRes.data?.[0] ?? null,
      });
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
