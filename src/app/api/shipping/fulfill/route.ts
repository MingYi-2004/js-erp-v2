import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { getActiveSiteSets, requireStaffPerm } from "@/lib/serverAuth";
import { getBomComponents } from "@/lib/bom";
import { recordAuditLog } from "@/lib/auditLog";

type AdjMode = "none" | "stock_add" | "new_schedule" | "borrow_customer" | "notify_planner";

function getTaiwanTodayIso(): string {
  const tw = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return tw.toISOString().slice(0, 10);
}

async function getSkuSiteAvailable(
  supabase: SupabaseClient,
  sku: string,
  siteCode: string
): Promise<number> {
  if (!sku) return 0;
  const bom = await getBomComponents(supabase, sku);
  const checkSkus = bom.length > 0 ? bom.map((c) => c.child_sku) : [sku];
  const [balRes, resvRes] = await Promise.all([
    supabase
      .from("inventory_balances")
      .select("sku, on_hand_qty")
      .in("sku", checkSkus)
      .eq("site_code", siteCode),
    supabase
      .from("reservations")
      .select("sku, remaining_qty")
      .in("sku", checkSkus)
      .eq("site_code", siteCode)
      .eq("is_voided", false)
      .gt("remaining_qty", 0),
  ]);
  const onHandMap = new Map<string, number>();
  for (const b of balRes.data ?? []) {
    onHandMap.set(b.sku, (onHandMap.get(b.sku) ?? 0) + Number(b.on_hand_qty ?? 0));
  }
  const resMap = new Map<string, number>();
  for (const r of resvRes.data ?? []) {
    resMap.set(r.sku, (resMap.get(r.sku) ?? 0) + Number(r.remaining_qty ?? 0));
  }
  if (bom.length > 0) {
    return Math.min(
      ...bom.map((c) => {
        const av = (onHandMap.get(c.child_sku) ?? 0) - (resMap.get(c.child_sku) ?? 0);
        return Math.floor(av / Math.max(1, c.qty_per_unit));
      })
    );
  }
  return (onHandMap.get(sku) ?? 0) - (resMap.get(sku) ?? 0);
}

async function execBomAwareStock(params: {
  supabase: SupabaseClient;
  sku: string;
  siteCode: string;
  action: "入庫" | "出貨";
  qty: number;
  operatorName: string;
  refType: "SCHEDULE" | "RESERVATION" | "MANUAL";
  refId: string | null;
  note: string;
}) {
  const { supabase, sku, siteCode, action, qty, operatorName, refType, refId, note } = params;
  if (!sku || qty <= 0) return;

  const bom = await getBomComponents(supabase, sku);
  const deltaSign = action === "入庫" ? 1 : -1;
  const targets =
    bom.length > 0
      ? bom.map((c) => ({ sku: c.child_sku, delta: deltaSign * qty * c.qty_per_unit }))
      : [{ sku, delta: deltaSign * qty }];

  for (const t of targets) {
    const res = await supabase.rpc("exec_stock_movement", {
      p_sku: t.sku,
      p_site_code: siteCode,
      p_action: action,
      p_delta_qty: t.delta,
      p_operator_name: operatorName,
      p_stock_condition: "成品",
      p_color_code: "無",
      p_ref_type: refType,
      p_ref_id: refId,
      p_note: note,
      p_idempotency_key: null,
    });
    if (res.error) throw new Error(res.error.message);
  }
}

/**
 * 統一出貨結單 API（共用：客戶自取 pickup / 外務配送 driver）
 * 完整支援流程圖 4 種現場追加減分支：
 *   1. none            — 否（正常出貨結單；排程減量可選擇自動入回廠房庫存）
 *   2. stock_add       — 是（有庫存，追加並扣庫存）
 *   3. new_schedule    — 是（無庫存，自動開排程製單；可選原單先結單）
 *   4. borrow_customer — 是（無庫存，借調其他客戶貨並同時自動開補製單＋原客戶單掛黃標）
 * 亦支援 action: "switch_to_driver"（自取排程虛線改轉外務配送）
 */
export async function POST(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) =>
      Boolean(
        s.can_ship_kiosk ||
          s.can_driver ||
          s.can_dispatch ||
          s.can_external_carrier ||
          s.can_unship
      ),
    "您的帳號無出貨／取貨操作權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      action?: "fulfill" | "switch_to_driver" | "unship";
      channel?: "pickup" | "driver" | "carrier";
      source_type?: "schedule" | "reservation";
      source_id?: string;
      source_ids?: string[];
      reason?: string;
      operator_name?: string;
      note?: string;
      actual_qty?: number;
      restock_reduced_qty?: boolean;
      adj_mode?: AdjMode;
      adj_sku?: string;
      adj_qty?: number;
      adj_site_code?: string;
      adj_ship_date?: string;
      adj_ship_original_now?: boolean;
      borrow_from_schedule_id?: string;
    };

    const supabase = getSupabaseServerClient();
    const operator = (body.operator_name || "").trim() || auth.session.display_name;

    // 撤銷已出貨結單（退回待取貨／已派單／待裝車，並自動沖銷出貨當下產生之減量回庫或追加扣庫帳務）
    if (body.action === "unship") {
      if (!auth.session.is_admin && !auth.session.can_unship) {
        return NextResponse.json({ error: "您的帳號無「撤銷出貨」權限" }, { status: 403 });
      }
      const reason = (body.reason || "").trim();
      if (!reason) {
        return NextResponse.json({ error: "請填寫撤銷出貨原因" }, { status: 400 });
      }
      const targetIds = Array.from(
        new Set(
          [
            ...(Array.isArray(body.source_ids) ? body.source_ids : []),
            ...(body.source_id ? [body.source_id] : []),
          ]
            .map((x) => String(x || "").trim())
            .filter(Boolean)
        )
      );
      if (targetIds.length === 0) {
        return NextResponse.json({ error: "缺少要撤銷出貨的單據 ID" }, { status: 400 });
      }

      const { data: schedRows, error: schedFetchErr } = await supabase
        .from("production_schedules")
        .select("*")
        .in("id", targetIds);

      if (schedFetchErr) {
        return NextResponse.json({ error: schedFetchErr.message }, { status: 500 });
      }

      const shippedRows = (schedRows ?? []).filter((r) => r.shipping_status === "shipped");
      if (shippedRows.length === 0) {
        return NextResponse.json(
          { error: "找不到可撤銷的已出貨單據（可能已被退回）" },
          { status: 400 }
        );
      }

      let reversedTxCount = 0;
      for (const sched of shippedRows) {
        const method = String(sched.delivery_method || "");
        const nextShippingStatus =
          method === "客戶自取"
            ? "ready_pickup"
            : method === "外車配送"
            ? "ready_carrier"
            : sched.assigned_driver
            ? "dispatched"
            : "ready_dispatch";

        const { error: updErr } = await supabase
          .from("production_schedules")
          .update({
            shipping_status: nextShippingStatus,
            shipped_at: null,
            shipped_by: "",
            carrier_batch_id: "",
            updated_at: new Date().toISOString(),
          })
          .eq("id", sched.id);

        if (updErr) {
          return NextResponse.json({ error: updErr.message }, { status: 500 });
        }

        // 若出貨結單時有產生 SCHEDULE 關聯庫存異動（例如減量入回庫存或追加扣庫），自動反向沖銷
        const { data: linkedTxs } = await supabase
          .from("transactions")
          .select("*")
          .eq("ref_type", "SCHEDULE")
          .eq("ref_id", sched.id)
          .eq("is_reversed", false)
          .neq("action", "沖銷");

        for (const orig of linkedTxs ?? []) {
          const revRes = await supabase.rpc("exec_stock_movement", {
            p_sku: orig.sku,
            p_site_code: orig.site_code,
            p_action: "沖銷",
            p_delta_qty: -orig.delta_qty,
            p_operator_name: operator,
            p_stock_condition: orig.stock_condition || "成品",
            p_color_code: orig.color_code || "無",
            p_ref_type: "SCHEDULE",
            p_ref_id: sched.id,
            p_note: `撤銷出貨沖銷：${reason}｜原紀錄 (${orig.action} ${
              orig.delta_qty > 0 ? "+" : ""
            }${orig.delta_qty})`,
            p_idempotency_key: null,
          });
          if (!revRes.error) {
            const newTxId = revRes.data?.[0]?.tx_id ?? null;
            await supabase
              .from("transactions")
              .update({ is_reversed: true, reversed_by_tx_id: newTxId })
              .eq("id", orig.id);
            reversedTxCount += 1;
          }
        }

        await recordAuditLog(supabase, {
          ref_type: "schedule",
          ref_id: sched.id,
          action_label: "撤銷出貨",
          detail_text: `${sched.customer_name || "客戶"}${
            sched.shanghua_mo_no ? `（${sched.shanghua_mo_no}）` : ""
          } 退回「${
            nextShippingStatus === "ready_pickup"
              ? "待取貨"
              : nextShippingStatus === "ready_carrier"
              ? "待裝車"
              : nextShippingStatus === "dispatched"
              ? "已派單"
              : "待派單"
          }」｜原因：${reason}`,
          operator_name: operator,
        });
      }

      return NextResponse.json({
        ok: true,
        count: shippedRows.length,
        reversedTxCount,
      });
    }

    // 虛線轉單：客戶自取排程 → 臨時改轉外務配送
    if (body.action === "switch_to_driver") {
      if (!body.source_id) {
        return NextResponse.json({ error: "缺少排程單 ID" }, { status: 400 });
      }
      const { data: sched } = await supabase
        .from("production_schedules")
        .select("id, status, shipping_status, delivery_method")
        .eq("id", body.source_id)
        .maybeSingle();
      if (!sched) {
        return NextResponse.json({ error: "找不到該排程單" }, { status: 404 });
      }
      const nextShipping = sched.status === "已完成" ? "ready_dispatch" : "pending_prod";
      const { data, error } = await supabase
        .from("production_schedules")
        .update({
          delivery_method: "外務配送",
          shipping_status: nextShipping,
        })
        .eq("id", body.source_id)
        .select()
        .single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      await recordAuditLog(supabase, {
        ref_type: "schedule",
        ref_id: body.source_id,
        action_label: "改轉外務配送",
        detail_text: "客戶自取 → 外務配送（待派單）",
        operator_name: operator,
      });
      return NextResponse.json({ ok: true, item: data });
    }

    const channel =
      body.channel === "driver"
        ? "driver"
        : body.channel === "carrier"
        ? "carrier"
        : "pickup";
    const sourceType = body.source_type;
    const sourceId = (body.source_id || "").trim();
    const adjMode: AdjMode = body.adj_mode || "none";
    const note = (body.note || "").trim();
    const channelLabel =
      channel === "driver"
        ? "外務配送"
        : channel === "carrier"
        ? "外車配送"
        : "客戶自取";

    if (!sourceType || !sourceId) {
      return NextResponse.json({ error: "缺少來源單據資訊" }, { status: 400 });
    }

    if (channel === "carrier" && (adjMode === "new_schedule" || adjMode === "borrow_customer")) {
      return NextResponse.json(
        { error: "外車配送不開放直接建立排程，請改選「庫存不足，通聯通知生管課長」" },
        { status: 400 }
      );
    }

    const { allActive: validSites, factories: validFactories } = await getActiveSiteSets(supabase);
    const defaultFactory = Array.from(validFactories)[0] || "JS1";

    // 若外車配送選擇通知生管課長，先確認已有設定職位為「生管課長」的同仁（未設定前不預設人名，亦不先結單原單）
    let plannerRecipients: string[] = [];
    if (adjMode === "notify_planner") {
      const { data: planners, error: plannerErr } = await supabase
        .from("staff_members")
        .select("display_name")
        .eq("is_active", true)
        .eq("job_title", "生管課長");
      if (plannerErr) {
        return NextResponse.json({ error: plannerErr.message }, { status: 500 });
      }
      plannerRecipients = (planners ?? [])
        .map((p) => String(p.display_name || "").trim())
        .filter(Boolean);
      if (plannerRecipients.length === 0) {
        return NextResponse.json(
          {
            error:
              "尚未於「權限管理」設定所屬職位為「生管課長」的同仁，請先設定完成後再發送庫存不足通知",
          },
          { status: 400 }
        );
      }
    }

    // 若外車配送選擇有庫存追加，先行檢查該廠區可用淨量是否足夠，不足則不扣帳並引導通知生管
    if (channel === "carrier" && adjMode === "stock_add") {
      const preAdjSku = (body.adj_sku || "").trim();
      const preAdjQty = Math.max(0, Math.floor(Number(body.adj_qty || 0)));
      const preAdjSite = (body.adj_site_code || "").trim().toUpperCase();
      if (preAdjSku && preAdjQty > 0) {
        const checkSite = validSites.has(preAdjSite) ? preAdjSite : defaultFactory;
        const siteAvail = await getSkuSiteAvailable(supabase, preAdjSku, checkSite);
        if (siteAvail < preAdjQty) {
          return NextResponse.json(
            {
              error: `${checkSite} 目前可用庫存為 ${siteAvail}，不足追加 ${preAdjQty}，請改選「庫存不足，通聯通知生管課長」`,
            },
            { status: 400 }
          );
        }
      }
    }

    let customerName = "";
    let primarySku = "";
    let primarySite = defaultFactory;
    let primaryMoNo = "";
    let primaryShipDate = new Date().toISOString().slice(0, 10);
    const summaryParts: string[] = [];
    let negativeStockAlert: {
      sku: string;
      spec_summary: string;
      unit: string;
      nature?: string;
      attribute?: string;
      site_code: string;
      current_qty: number;
      shortage_qty: number;
      customer_name: string;
      mo_no: string;
    } | null = null;

    const shipOriginalNow =
      (adjMode !== "new_schedule" && adjMode !== "notify_planner") ||
      body.adj_ship_original_now !== false;

    // 1. 處理原單（排程單 or 臨時預扣單）
    if (sourceType === "schedule") {
      const { data: sched } = await supabase
        .from("production_schedules")
        .select("*")
        .eq("id", sourceId)
        .maybeSingle();

      if (!sched || sched.is_voided) {
        return NextResponse.json({ error: "找不到有效排程單" }, { status: 404 });
      }
      if (sched.status !== "已完成") {
        return NextResponse.json(
          { error: "此製單尚未製作完成，須待組長點選「製作完成」後才能出貨結單" },
          { status: 400 }
        );
      }
      if (sched.shipping_status === "shipped" || sched.shipping_status === "closed_restock") {
        return NextResponse.json({ error: "此單已結單" }, { status: 400 });
      }

      customerName = sched.customer_name || "";
      primarySku = (sched.sku || "").trim();
      primarySite = sched.factory_code || defaultFactory;
      primaryMoNo = sched.shanghua_mo_no || "";
      primaryShipDate = sched.ship_date || primaryShipDate;

      const orderedQty = Math.max(0, (sched.main_qty ?? 0) + (sched.part_qty ?? 0));
      const actualQty =
        typeof body.actual_qty === "number" && body.actual_qty >= 0
          ? Math.floor(body.actual_qty)
          : orderedQty;

      if (shipOriginalNow) {
        const { error: updErr } = await supabase
          .from("production_schedules")
          .update({
            shipping_status: "shipped",
            shipped_at: new Date().toISOString(),
            shipped_by: operator,
            delivery_issue: "",
          })
          .eq("id", sourceId);
        if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

        summaryParts.push(`${channelLabel}出貨結單（實出 ${actualQty}）`);

        // 排程成品現場減量 → 多出來的自動入回廠房庫存
        const reducedDiff = orderedQty - actualQty;
        if (reducedDiff > 0 && body.restock_reduced_qty !== false && primarySku) {
          await execBomAwareStock({
            supabase,
            sku: primarySku,
            siteCode: primarySite,
            action: "入庫",
            qty: reducedDiff,
            operatorName: operator,
            refType: "SCHEDULE",
            refId: sourceId,
            note: `${channelLabel}減量入回庫存（${customerName}｜原訂 ${orderedQty}・實取 ${actualQty}）`,
          });
          summaryParts.push(`減量 ${reducedDiff} 已自動入回 ${primarySite} 庫存`);
        }
      }
    } else {
      // source_type === "reservation"（臨時訂單有庫存預扣）
      const { data: resv } = await supabase
        .from("reservations")
        .select("*")
        .eq("id", sourceId)
        .maybeSingle();

      if (!resv || resv.is_voided) {
        return NextResponse.json({ error: "找不到有效預扣單" }, { status: 404 });
      }
      if (resv.remaining_qty <= 0 || resv.status === "已出完") {
        return NextResponse.json({ error: "此預扣單已出完結單" }, { status: 400 });
      }

      customerName = resv.customer_project || "";
      primarySku = (resv.sku || "").trim();
      primarySite = resv.site_code || defaultFactory;
      primaryMoNo = resv.mo_no || "";
      primaryShipDate = resv.due_date || primaryShipDate;

      const shipQty =
        typeof body.actual_qty === "number" && body.actual_qty > 0
          ? Math.floor(body.actual_qty)
          : resv.remaining_qty;

      if (shipOriginalNow && shipQty > 0) {
        const deductFromResv = Math.min(resv.remaining_qty, shipQty);
        const nextRemaining = Math.max(0, resv.remaining_qty - deductFromResv);

        await execBomAwareStock({
          supabase,
          sku: primarySku,
          siteCode: primarySite,
          action: "出貨",
          qty: shipQty,
          operatorName: operator,
          refType: "RESERVATION",
          refId: sourceId,
          note: `${channelLabel} · ${customerName}${note ? `｜${note}` : ""}`,
        });

        await supabase
          .from("reservations")
          .update({
            remaining_qty: nextRemaining,
            status: nextRemaining === 0 ? "已出完" : "進行中",
          })
          .eq("id", sourceId);

        summaryParts.push(`${channelLabel}扣庫出貨 ${shipQty}（剩餘 ${nextRemaining}）`);
      }
    }

    // 2. 處理現場追加減分支
    const adjSku = (body.adj_sku || "").trim() || primarySku;
    const adjQty = Math.max(0, Math.floor(Number(body.adj_qty || 0)));
    const adjSite = (body.adj_site_code || "").trim().toUpperCase();
    const adjShipDate = (body.adj_ship_date || "").trim() || primaryShipDate;

    if (adjMode === "stock_add") {
      if (!adjSku || adjQty <= 0) {
        return NextResponse.json({ error: "請填寫追加產品編號與大於 0 的數量" }, { status: 400 });
      }
      const deductSite = validSites.has(adjSite) ? adjSite : primarySite;
      await execBomAwareStock({
        supabase,
        sku: adjSku,
        siteCode: deductSite,
        action: "出貨",
        qty: adjQty,
        operatorName: operator,
        refType: sourceType === "schedule" ? "SCHEDULE" : "RESERVATION",
        refId: sourceId,
        note: `${channelLabel}臨時追加扣庫（${customerName}｜${adjSku} ×${adjQty}）${note ? `｜${note}` : ""}`,
      });
      summaryParts.push(`追加扣 ${deductSite} 庫存 ${adjQty}`);

      if (channel !== "carrier") {
        const afterAvail = await getSkuSiteAvailable(supabase, adjSku, deductSite);
        if (afterAvail < 0) {
          const { data: catInfo } = await supabase
            .from("product_catalog")
            .select("spec_summary, unit, nature, attribute")
            .eq("sku", adjSku)
            .maybeSingle();
          negativeStockAlert = {
            sku: adjSku,
            spec_summary: catInfo?.spec_summary || adjSku,
            unit: catInfo?.unit || "支",
            nature: catInfo?.nature || "",
            attribute: catInfo?.attribute || "",
            site_code: deductSite,
            current_qty: afterAvail,
            shortage_qty: Math.abs(afterAvail),
            customer_name: customerName,
            mo_no: primaryMoNo,
          };
        }
      }
    } else if (adjMode === "notify_planner") {
      if (!adjSku || adjQty <= 0) {
        return NextResponse.json({ error: "請填寫追加產品編號與大於 0 的數量" }, { status: 400 });
      }
      const checkSite = validSites.has(adjSite) ? adjSite : primarySite;
      const [catRes, siteAvail] = await Promise.all([
        supabase
          .from("product_catalog")
          .select("spec_summary, unit")
          .eq("sku", adjSku)
          .maybeSingle(),
        getSkuSiteAvailable(supabase, adjSku, checkSite),
      ]);
      const specText = catRes.data?.spec_summary || adjSku;
      const unitText = catRes.data?.unit || "支";
      const todayTw = getTaiwanTodayIso();
      const msgContent = [
        `【外車配送庫存不足】`,
        `客戶：${customerName || "-"}${primaryMoNo ? `（單號 ${primaryMoNo}）` : ""}`,
        `品項：${specText}（${adjSku}）`,
        `需求追加：${adjQty} ${unitText}（${checkSite} 現有可用 ${siteAvail} ${unitText}）`,
        shipOriginalNow ? "原單處理：原單已先裝車出廠" : "原單處理：原單暫緩待生管安排",
        note ? `現場備註：${note}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      const { error: msgErr } = await supabase.from("internal_messages").insert({
        sender_name: operator,
        recipient_name: plannerRecipients.join("、"),
        recipient_names: plannerRecipients,
        content: msgContent,
        ref_type: "SCHEDULE",
        ref_id: sourceId,
        ref_label: `${customerName || "外車"} · ${adjSku}`,
        due_date: todayTw,
        due_period: "不限",
        due_time: "",
        is_read: false,
        is_done: false,
      });
      if (msgErr) {
        return NextResponse.json({ error: msgErr.message }, { status: 500 });
      }
      summaryParts.push(`已自動發送通聯通知生管課長（${plannerRecipients.join("、")}）`);
    } else if (adjMode === "new_schedule") {
      if (!adjSku || adjQty <= 0) {
        return NextResponse.json({ error: "請填寫欲開排程的產品編號與數量" }, { status: 400 });
      }
      const targetFactory = validFactories.has(adjSite) ? adjSite : defaultFactory;
      const { data: cat } = await supabase
        .from("product_catalog")
        .select("attribute, spec_summary")
        .eq("sku", adjSku)
        .maybeSingle();
      const isPart = cat?.attribute === "配件";
      const specText = cat?.spec_summary || adjSku;

      const { data: createdSched, error: schedErr } = await supabase
        .from("production_schedules")
        .insert({
          factory_code: targetFactory,
          ship_date: adjShipDate,
          customer_name: customerName || "臨時追加客戶",
          shanghua_mo_no: primaryMoNo,
          main_qty: isPart ? 0 : adjQty,
          part_qty: isPart ? adjQty : 0,
          spec_note: `${specText}｜${channelLabel}臨時追加無庫存補單${note ? `｜${note}` : ""}`,
          delivery_method: channel === "driver" ? "外務配送" : "客戶自取",
          order_purpose: "customer",
          shipping_status: "pending_prod",
          sku: adjSku,
          status: "待排",
          created_by: operator,
        })
        .select()
        .single();
      if (schedErr) return NextResponse.json({ error: schedErr.message }, { status: 500 });
      if (createdSched?.id) {
        await recordAuditLog(supabase, {
          ref_type: "schedule",
          ref_id: String(createdSched.id),
          action_label: "現場追加開排程",
          detail_text: `${channelLabel}無庫存追加 ${adjQty}｜預交 ${adjShipDate}`,
          operator_name: operator,
        });
      }
      summaryParts.push(`已自動開立排程製單（${targetFactory} · ${adjQty}）`);
    } else if (adjMode === "borrow_customer") {
      const borrowId = (body.borrow_from_schedule_id || "").trim();
      if (!borrowId || adjQty <= 0) {
        return NextResponse.json(
          { error: "請選擇被借調的客戶製單並填寫借調數量" },
          { status: 400 }
        );
      }

      const { data: borrowSrc } = await supabase
        .from("production_schedules")
        .select("*")
        .eq("id", borrowId)
        .maybeSingle();

      if (!borrowSrc || borrowSrc.is_voided) {
        return NextResponse.json({ error: "找不到被借調的來源客戶製單" }, { status: 404 });
      }

      const repaySku = (borrowSrc.sku || adjSku || "").trim();
      const { data: cat } = repaySku
        ? await supabase
            .from("product_catalog")
            .select("attribute, spec_summary")
            .eq("sku", repaySku)
            .maybeSingle()
        : { data: null };
      const isPart = cat?.attribute === "配件";
      const specText = cat?.spec_summary || borrowSrc.spec_note || repaySku;

      // (A) 來源客戶單掛上「已被借調 X 件」追蹤黃標
      const nextBorrowedQty = Math.max(0, Number(borrowSrc.borrowed_qty ?? 0)) + adjQty;
      await supabase
        .from("production_schedules")
        .update({ borrowed_qty: nextBorrowedQty })
        .eq("id", borrowSrc.id);

      // (B) 自動開立「補還客戶」排程製單（預設交期對齊原客戶交期，完工自動消黃標並結單）
      const repayShipDate = (body.adj_ship_date || "").trim() || borrowSrc.ship_date;
      const { data: repayRow, error: repayErr } = await supabase
        .from("production_schedules")
        .insert({
          factory_code: borrowSrc.factory_code || defaultFactory,
          ship_date: repayShipDate,
          customer_name: borrowSrc.customer_name,
          shanghua_mo_no: borrowSrc.shanghua_mo_no || "",
          main_qty: isPart ? 0 : adjQty,
          part_qty: isPart ? adjQty : 0,
          spec_note: `${specText}｜借調補單（被 ${customerName} 現場借調 ${adjQty}）${
            note ? `｜${note}` : ""
          }`,
          delivery_method: "補單製作",
          order_purpose: "repay_customer",
          shipping_status: "pending_prod",
          borrowed_from_schedule_id: borrowSrc.id,
          sku: repaySku,
          status: "待排",
          created_by: operator,
        })
        .select()
        .single();

      if (repayErr) return NextResponse.json({ error: repayErr.message }, { status: 500 });

      await recordAuditLog(supabase, {
        ref_type: "schedule",
        ref_id: borrowSrc.id,
        action_label: "被現場借調",
        detail_text: `被「${customerName}」借調 ${adjQty}，已自動開立補單（預交 ${repayShipDate}）`,
        operator_name: operator,
      });

      if (repayRow?.id) {
        await recordAuditLog(supabase, {
          ref_type: "schedule",
          ref_id: String(repayRow.id),
          action_label: "自動建立借調補單",
          detail_text: `補還「${borrowSrc.customer_name}」${adjQty}｜原交期 ${borrowSrc.ship_date}`,
          operator_name: operator,
        });
      }

      summaryParts.push(
        `已借調「${borrowSrc.customer_name}」${adjQty} 並自動開立補單（預交 ${repayShipDate}）`
      );
    }

    // 寫入原單操作異動歷史
    await recordAuditLog(supabase, {
      ref_type: sourceType === "schedule" ? "schedule" : "reservation",
      ref_id: sourceId,
      action_label: `${channelLabel}出貨`,
      detail_text: summaryParts.join("｜") + (note ? `｜備註：${note}` : ""),
      operator_name: operator,
    });

    return NextResponse.json({
      ok: true,
      summary: summaryParts.join("；"),
      negative_stock_alert: negativeStockAlert,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "出貨結單失敗" },
      { status: 500 }
    );
  }
}
