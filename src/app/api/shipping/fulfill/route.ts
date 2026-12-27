import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { getActiveSiteSets, requireStaffPerm } from "@/lib/serverAuth";
import { getBomComponents } from "@/lib/bom";
import { recordAuditLog } from "@/lib/auditLog";
import {
  deductReservationRemainingQtyCas,
  restoreReservationRemainingQtyCas,
} from "@/lib/casUpdates";
import { stripActualShippedTag } from "@/lib/orderGrouping";
import { cleanupSpawnedSchedulesOnUnship } from "@/lib/scheduleAutoRestock";
import { getTaiwanDateIso } from "@/lib/taiwanTime";

type AdjMode = "none" | "stock_add" | "new_schedule" | "borrow_customer" | "notify_planner";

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
}): Promise<string[]> {
  const { supabase, sku, siteCode, action, qty, operatorName, refType, refId, note } = params;
  if (!sku || qty <= 0) return [];

  const bom = await getBomComponents(supabase, sku);
  const deltaSign = action === "入庫" ? 1 : -1;
  const targets =
    bom.length > 0
      ? bom.map((c) => ({ sku: c.child_sku, delta: deltaSign * qty * c.qty_per_unit }))
      : [{ sku, delta: deltaSign * qty }];

  const createdTxIds: string[] = [];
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
    const txId = Array.isArray(res.data) ? res.data[0]?.tx_id : res.data?.tx_id;
    if (txId) createdTxIds.push(String(txId));
  }
  return createdTxIds;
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
      action?:
        | "fulfill"
        | "fulfill_batch"
        | "switch_to_driver"
        | "unship"
        | "convert_reservation_delivery";
      channel?: "pickup" | "driver" | "carrier";
      source_type?: "schedule" | "reservation";
      source_id?: string;
      source_ids?: string[];
      items?: Array<{
        source_type: "schedule" | "reservation";
        source_id: string;
        actual_qty?: number;
        note?: string;
        label?: string;
      }>;
      target_method?: "外務配送" | "外車配送";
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
    const isPublicKiosk = auth.session.display_name.trim() === "靖聖金屬";
    const operator =
      isPublicKiosk && body.operator_name?.trim()
        ? body.operator_name.trim()
        : auth.session.display_name;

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
      let voidedSpawnedCount = 0;
      const completedSpawnedWarnings: string[] = [];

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

        const cleanedDispatchNote = stripActualShippedTag(sched.dispatch_note);
        const { error: updErr } = await supabase
          .from("production_schedules")
          .update({
            shipping_status: nextShippingStatus,
            shipped_at: null,
            shipped_by: "",
            carrier_batch_id: "",
            dispatch_note: cleanedDispatchNote,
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

        // 若當初出貨同時開立了「追加排程／借調補單」，未完工者一併自動作廢並還原借調黃標
        const spawnClean = await cleanupSpawnedSchedulesOnUnship(
          supabase,
          String(sched.id),
          operator,
          reason
        );
        voidedSpawnedCount += spawnClean.voidedCount;
        completedSpawnedWarnings.push(...spawnClean.completedWarnings);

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
          }」｜原因：${reason}${
            spawnClean.voidedCount > 0 ? `｜連動取消衍生單 ${spawnClean.voidedCount} 筆` : ""
          }`,
          operator_name: operator,
        });
      }

      return NextResponse.json({
        ok: true,
        count: shippedRows.length,
        reversedTxCount,
        voidedSpawnedCount,
        spawnedWarning: completedSpawnedWarnings.join("；"),
      });
    }

    // 臨單自取（客戶預扣）臨時改轉「外務配送」或「外車配送」：扣庫備貨並直接轉入對應配送清單
    if (body.action === "convert_reservation_delivery") {
      if (!auth.session.is_admin && !auth.session.can_ship_kiosk && !auth.session.can_dispatch) {
        return NextResponse.json({ error: "您的帳號無臨單改轉配送權限" }, { status: 403 });
      }
      const targetMethod = body.target_method;
      if (targetMethod !== "外務配送" && targetMethod !== "外車配送") {
        return NextResponse.json(
          { error: "轉派目標僅支援「外務配送」或「外車配送」" },
          { status: 400 }
        );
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
        return NextResponse.json({ error: "請至少勾選一筆臨單自取項目" }, { status: 400 });
      }

      const { data: resvRows, error: resvErr } = await supabase
        .from("reservations")
        .select("*")
        .in("id", targetIds);
      if (resvErr) return NextResponse.json({ error: resvErr.message }, { status: 500 });

      const activeResvs = (resvRows ?? []).filter(
        (r) => !r.is_voided && Number(r.remaining_qty ?? 0) > 0 && r.status !== "已出完"
      );
      if (activeResvs.length === 0) {
        return NextResponse.json(
          { error: "找不到可轉派的有效臨單自取項目（可能已結單或作廢）" },
          { status: 400 }
        );
      }

      const { allActive: validSites, factories: validFactories } = await getActiveSiteSets(supabase);
      const defaultFactory = Array.from(validFactories)[0] || "JS1";
      const skus = Array.from(
        new Set(activeResvs.map((r) => String(r.sku || "").trim()).filter(Boolean))
      );
      const catMap = new Map<string, { attribute: string; spec_summary: string }>();
      if (skus.length > 0) {
        const { data: cats } = await supabase
          .from("product_catalog")
          .select("sku, attribute, spec_summary")
          .in("sku", skus);
        for (const c of cats ?? []) {
          catMap.set(c.sku, { attribute: c.attribute || "", spec_summary: c.spec_summary || c.sku });
        }
      }

      const batchKey = `res2del_${Date.now()}`;
      const extraNote = (body.note || "").trim();
      const targetShippingStatus =
        targetMethod === "外車配送" ? "ready_carrier" : "ready_dispatch";

      let convertedCount = 0;
      for (let i = 0; i < activeResvs.length; i += 1) {
        const r = activeResvs[i];
        // 1. 先以 CAS 樂觀鎖鎖定並結清預扣剩餘量，防止兩人同時點擊改轉造成重複扣庫與重複建單
        const claim = await deductReservationRemainingQtyCas(supabase, {
          reservationId: String(r.id),
          deductQty: Math.max(1, Math.floor(Number(r.remaining_qty ?? 0))),
          claimAllRemaining: true,
        });
        if (claim.alreadyEmpty || claim.notFound || claim.deducted <= 0) {
          continue;
        }
        const qty = claim.deducted;
        const sku = String(r.sku || "").trim();
        const siteCode = validSites.has(String(r.site_code || "").toUpperCase())
          ? String(r.site_code).toUpperCase()
          : defaultFactory;
        const cat = catMap.get(sku);
        const isPart = cat?.attribute === "配件";
        const specText = cat?.spec_summary || sku;

        // 2. 立即自廠房／倉庫扣庫備貨（若失敗則自動還原預扣單剩餘量；保存 txIds 供作廢時自動回補庫存）
        let deductedTxIds: string[] = [];
        try {
          deductedTxIds = await execBomAwareStock({
            supabase,
            sku,
            siteCode,
            action: "出貨",
            qty,
            operatorName: operator,
            refType: "RESERVATION",
            refId: r.id,
            note: `臨單自取改轉${targetMethod}扣庫備貨 · ${r.customer_project}${
              extraNote ? `｜${extraNote}` : ""
            }`,
          });
        } catch (stockErr) {
          await restoreReservationRemainingQtyCas(supabase, String(r.id), qty);
          throw stockErr;
        }

        // 3. 建立已完工待派／待裝車之配送單據（綁定原預扣單 ID 與扣庫流水帳 ID，作廢或沖銷雙向連動）
        const { data: createdSched, error: insErr } = await supabase
          .from("production_schedules")
          .insert({
            factory_code: siteCode,
            ship_date: r.due_date || getTaiwanDateIso(),
            customer_name: r.customer_project || "臨單客戶",
            shanghua_mo_no: r.mo_no || r.sales_order_no || "",
            main_qty: isPart ? 0 : qty,
            part_qty: isPart ? qty : 0,
            spec_note: `${specText}｜臨單轉${targetMethod}（已由 ${siteCode} 扣庫備貨）${
              extraNote ? `｜${extraNote}` : ""
            }`,
            delivery_method: targetMethod,
            order_purpose: "customer",
            shipping_status: targetShippingStatus,
            status: "已完成",
            confirmed_by: operator,
            created_by: operator,
            sku,
            auto_restock_tx_ids: deductedTxIds,
            idempotency_key: `res2del_${r.id}_${batchKey}_${i}`,
          })
          .select("id")
          .single();

        if (insErr) {
          // 步驟 3 建立配送單失敗 → 立即補償沖銷剛扣掉的實體庫存並還原預扣剩餘量，杜絕帳物憑空消失
          if (deductedTxIds.length > 0) {
            const { data: txRows } = await supabase
              .from("transactions")
              .select("*")
              .in("id", deductedTxIds)
              .eq("is_reversed", false);
            for (const tx of txRows ?? []) {
              const revDelta = -Number(tx.delta_qty || 0);
              if (revDelta === 0) continue;
              const revRes = await supabase.rpc("exec_stock_movement", {
                p_sku: tx.sku,
                p_site_code: tx.site_code,
                p_action: "沖銷",
                p_delta_qty: revDelta,
                p_operator_name: operator,
                p_stock_condition: tx.stock_condition || "成品",
                p_color_code: tx.color_code || "無",
                p_ref_type: "RESERVATION",
                p_ref_id: r.id,
                p_note: `臨單改轉${targetMethod}建單失敗自動回滾`,
                p_idempotency_key: `rb_res2del_${tx.id}`,
              });
              if (!revRes.error) {
                const newTxId = Array.isArray(revRes.data)
                  ? revRes.data[0]?.tx_id
                  : revRes.data?.tx_id;
                await supabase
                  .from("transactions")
                  .update({
                    is_reversed: true,
                    ...(newTxId ? { reversed_by_tx_id: newTxId } : {}),
                  })
                  .eq("id", tx.id);
              }
            }
          }
          await restoreReservationRemainingQtyCas(supabase, String(r.id), qty);
          return NextResponse.json(
            { error: `轉派建單失敗（已自動回滾庫存與預扣）：${insErr.message}` },
            { status: 500 }
          );
        }

        await recordAuditLog(supabase, {
          ref_type: "reservation",
          ref_id: r.id,
          action_label: `臨單改轉${targetMethod}`,
          detail_text: `${r.customer_project} · ${sku} ×${qty} 已由 ${siteCode} 扣庫並轉入${targetMethod}`,
          operator_name: operator,
        });
        if (createdSched?.id) {
          await recordAuditLog(supabase, {
            ref_type: "schedule",
            ref_id: String(createdSched.id),
            action_label: `由臨單自取轉入${targetMethod}`,
            detail_text: `${r.customer_project} · ${sku} ×${qty}（已由 ${siteCode} 扣庫備貨）`,
            operator_name: operator,
          });
        }
        convertedCount += 1;
      }

      if (convertedCount === 0) {
        return NextResponse.json(
          { error: "此臨單自取項目剛剛已由其他同仁轉派或結單完成，請重新確認清單" },
          { status: 409 }
        );
      }

      return NextResponse.json({
        ok: true,
        count: convertedCount,
        target_method: targetMethod,
      });
    }

    // 批次單次請求結單（客戶自取／外務配送整單勾選＋關聯配件一次送出，免前端串列輪打多次 API）
    if (body.action === "fulfill_batch") {
      const batchChannel =
        body.channel === "driver"
          ? "driver"
          : body.channel === "carrier"
          ? "carrier"
          : "pickup";
      const batchChannelLabel =
        batchChannel === "driver"
          ? "外務配送"
          : batchChannel === "carrier"
          ? "外車配送"
          : "客戶自取";

      if (!auth.session.is_admin) {
        if (batchChannel === "pickup" && !auth.session.can_ship_kiosk) {
          return NextResponse.json({ error: "您的帳號無客戶取貨結單權限" }, { status: 403 });
        }
        if (
          batchChannel === "driver" &&
          !auth.session.can_driver &&
          !auth.session.can_dispatch
        ) {
          return NextResponse.json({ error: "您的帳號無外務配送結單權限" }, { status: 403 });
        }
        if (
          batchChannel === "carrier" &&
          !auth.session.can_external_carrier &&
          !auth.session.can_ship_kiosk
        ) {
          return NextResponse.json({ error: "您的帳號無外車配送結單權限" }, { status: 403 });
        }
      }

      const batchItems = Array.isArray(body.items) ? body.items : [];
      if (batchItems.length === 0) {
        return NextResponse.json({ error: "請至少勾選一項要結單的貨品" }, { status: 400 });
      }

      const { factories: validFactories } = await getActiveSiteSets(supabase);
      const defaultFactory = Array.from(validFactories)[0] || "JS1";
      const sharedNote = (body.note || "").trim();

      let okCount = 0;
      const errors: string[] = [];

      for (const item of batchItems) {
        const sType = item.source_type;
        const sId = String(item.source_id || "").trim();
        const itemLabel = (item.label || sId).trim();
        const itemNote = (item.note !== undefined ? item.note : sharedNote).trim();
        if (!sId || (sType !== "schedule" && sType !== "reservation")) {
          errors.push(`${itemLabel}: 單據參數不完整`);
          continue;
        }

        try {
          if (sType === "schedule") {
            const { data: sched } = await supabase
              .from("production_schedules")
              .select("*")
              .eq("id", sId)
              .maybeSingle();

            if (!sched || sched.is_voided) {
              errors.push(`${itemLabel}: 找不到有效排程單`);
              continue;
            }
            if (sched.status !== "已完成") {
              errors.push(`${itemLabel}: 尚未製作完成`);
              continue;
            }
            if (
              sched.shipping_status === "shipped" ||
              sched.shipping_status === "closed_restock"
            ) {
              errors.push(`${itemLabel}: 此單已結單`);
              continue;
            }

            const orderedQty = Math.max(0, (sched.main_qty ?? 0) + (sched.part_qty ?? 0));
            const actualQty =
              typeof item.actual_qty === "number" && item.actual_qty >= 0
                ? Math.floor(item.actual_qty)
                : orderedQty;

            let updQuery = supabase
              .from("production_schedules")
              .update({
                shipping_status: "shipped",
                shipped_at: new Date().toISOString(),
                shipped_by: operator,
                delivery_issue: "",
              })
              .eq("id", sId)
              .eq("is_voided", false);

            updQuery =
              sched.shipping_status === null || sched.shipping_status === undefined
                ? updQuery.is("shipping_status", null)
                : updQuery.eq("shipping_status", sched.shipping_status);

            const { data: claimedRows, error: updErr } = await updQuery.select("id");
            if (updErr) {
              errors.push(`${itemLabel}: ${updErr.message}`);
              continue;
            }
            if (!Array.isArray(claimedRows) || claimedRows.length === 0) {
              errors.push(`${itemLabel}: 剛剛已由其他同仁結單`);
              continue;
            }

            await recordAuditLog(supabase, {
              ref_type: "schedule",
              ref_id: sId,
              action_label: `${batchChannelLabel}出貨`,
              detail_text: `${batchChannelLabel}出貨結單（實出 ${actualQty}）${
                itemNote ? `｜備註：${itemNote}` : ""
              }`,
              operator_name: operator,
            });
            okCount += 1;
          } else {
            const { data: resv } = await supabase
              .from("reservations")
              .select("*")
              .eq("id", sId)
              .maybeSingle();

            if (!resv || resv.is_voided) {
              errors.push(`${itemLabel}: 找不到有效預扣單`);
              continue;
            }
            if (resv.remaining_qty <= 0 || resv.status === "已出完") {
              errors.push(`${itemLabel}: 此預扣單已出完結單`);
              continue;
            }

            const shipQty =
              typeof item.actual_qty === "number" && item.actual_qty > 0
                ? Math.floor(item.actual_qty)
                : resv.remaining_qty;

            const claim = await deductReservationRemainingQtyCas(supabase, {
              reservationId: sId,
              deductQty: shipQty,
            });
            if (claim.alreadyEmpty) {
              errors.push(`${itemLabel}: 剛剛已由其他同仁出完結單`);
              continue;
            }
            if (claim.notFound || !claim.updated) {
              errors.push(`${itemLabel}: 預扣單狀態同步衝突`);
              continue;
            }

            const resvSku = (resv.sku || "").trim();
            const resvSite = resv.site_code || defaultFactory;
            const resvCustomer = resv.customer_project || "";
            try {
              await execBomAwareStock({
                supabase,
                sku: resvSku,
                siteCode: resvSite,
                action: "出貨",
                qty: shipQty,
                operatorName: operator,
                refType: "RESERVATION",
                refId: sId,
                note: `${batchChannelLabel} · ${resvCustomer}${itemNote ? `｜${itemNote}` : ""}`,
              });
            } catch (stockErr) {
              await restoreReservationRemainingQtyCas(supabase, sId, claim.deducted);
              errors.push(
                `${itemLabel}: ${stockErr instanceof Error ? stockErr.message : "扣庫失敗"}`
              );
              continue;
            }

            await recordAuditLog(supabase, {
              ref_type: "reservation",
              ref_id: sId,
              action_label: `${batchChannelLabel}出貨`,
              detail_text: `${batchChannelLabel}扣庫出貨 ${shipQty}（剩餘 ${claim.nextRemaining}）${
                itemNote ? `｜備註：${itemNote}` : ""
              }`,
              operator_name: operator,
            });
            okCount += 1;
          }
        } catch (itemErr) {
          errors.push(
            `${itemLabel}: ${itemErr instanceof Error ? itemErr.message : "結單失敗"}`
          );
        }
      }

      return NextResponse.json({
        ok: errors.length === 0,
        okCount,
        errors,
      });
    }

    // 虛線轉單：客戶自取排程 → 臨時改轉外務配送（支援單筆與批次 source_ids）
    if (body.action === "switch_to_driver") {
      if (!auth.session.is_admin && !auth.session.can_ship_kiosk && !auth.session.can_dispatch) {
        return NextResponse.json({ error: "您的帳號無客戶自取改轉外務權限" }, { status: 403 });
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
        return NextResponse.json({ error: "缺少排程單 ID" }, { status: 400 });
      }
      const { data: schedRows } = await supabase
        .from("production_schedules")
        .select("id, status, shipping_status, delivery_method")
        .in("id", targetIds)
        .eq("is_voided", false);
      if (!schedRows || schedRows.length === 0) {
        return NextResponse.json({ error: "找不到該排程單" }, { status: 404 });
      }

      const completedIds = schedRows.filter((s) => s.status === "已完成").map((s) => s.id);
      const pendingIds = schedRows.filter((s) => s.status !== "已完成").map((s) => s.id);
      const updatedItems: Array<Record<string, unknown>> = [];

      if (completedIds.length > 0) {
        const { data, error } = await supabase
          .from("production_schedules")
          .update({ delivery_method: "外務配送", shipping_status: "ready_dispatch" })
          .in("id", completedIds)
          .or("shipping_status.is.null,shipping_status.neq.shipped")
          .select();
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        if (data) updatedItems.push(...(data as Array<Record<string, unknown>>));
      }
      if (pendingIds.length > 0) {
        const { data, error } = await supabase
          .from("production_schedules")
          .update({ delivery_method: "外務配送", shipping_status: "pending_prod" })
          .in("id", pendingIds)
          .select();
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        if (data) updatedItems.push(...(data as Array<Record<string, unknown>>));
      }

      for (const sid of targetIds) {
        await recordAuditLog(supabase, {
          ref_type: "schedule",
          ref_id: sid,
          action_label: "改轉外務配送",
          detail_text: "客戶自取 → 外務配送（待派單）",
          operator_name: operator,
        });
      }
      return NextResponse.json({
        ok: true,
        item: updatedItems[0] ?? null,
        items: updatedItems,
        count: updatedItems.length,
      });
    }

    const channel =
      body.channel === "driver"
        ? "driver"
        : body.channel === "carrier"
        ? "carrier"
        : "pickup";

    // 依各出貨通路強制二次核對細部權限（避免僅持單一權限跨打其他通路結單 API）
    if (!auth.session.is_admin) {
      if (channel === "pickup" && !auth.session.can_ship_kiosk) {
        return NextResponse.json({ error: "您的帳號無客戶取貨結單權限" }, { status: 403 });
      }
      if (channel === "driver" && !auth.session.can_driver && !auth.session.can_dispatch) {
        return NextResponse.json({ error: "您的帳號無外務配送結單權限" }, { status: 403 });
      }
      if (
        channel === "carrier" &&
        !auth.session.can_external_carrier &&
        !auth.session.can_ship_kiosk
      ) {
        return NextResponse.json({ error: "您的帳號無外車配送結單權限" }, { status: 403 });
      }
    }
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

    // 若選擇借調其他客戶單，先於結單原單前驗證來源單有效（未作廢、未出貨、屬客戶單）且未超借（防呆）
    let preloadedBorrowSrc: {
      id: string;
      factory_code: string;
      ship_date: string;
      customer_name: string;
      shanghua_mo_no: string | null;
      sku: string | null;
      main_qty: number | null;
      part_qty: number | null;
      spec_note: string | null;
      borrowed_qty: number | null;
      order_purpose: string | null;
      shipping_status: string | null;
      is_voided: boolean;
    } | null = null;
    if (adjMode === "borrow_customer") {
      const preBorrowId = (body.borrow_from_schedule_id || "").trim();
      const preBorrowQty = Math.max(0, Math.floor(Number(body.adj_qty || 0)));
      if (!preBorrowId || preBorrowQty <= 0) {
        return NextResponse.json(
          { error: "請選擇被借調的客戶製單並填寫大於 0 的借調數量" },
          { status: 400 }
        );
      }
      const { data: borrowSrc } = await supabase
        .from("production_schedules")
        .select(
          "id, factory_code, ship_date, customer_name, shanghua_mo_no, sku, main_qty, part_qty, spec_note, borrowed_qty, order_purpose, shipping_status, is_voided"
        )
        .eq("id", preBorrowId)
        .maybeSingle();

      if (!borrowSrc || borrowSrc.is_voided) {
        return NextResponse.json({ error: "找不到被借調的來源客戶製單" }, { status: 404 });
      }
      if (
        borrowSrc.order_purpose !== "customer" ||
        borrowSrc.shipping_status === "shipped" ||
        borrowSrc.shipping_status === "closed_restock"
      ) {
        return NextResponse.json(
          { error: `「${borrowSrc.customer_name}」此單已出貨結單或非客戶製單，不可借調，請重新選取其他客戶單` },
          { status: 409 }
        );
      }
      const totalQty = Math.max(0, (borrowSrc.main_qty ?? 0) + (borrowSrc.part_qty ?? 0));
      const alreadyBorrowed = Math.max(0, Number(borrowSrc.borrowed_qty ?? 0));
      const maxBorrowable = Math.max(0, totalQty - alreadyBorrowed);
      if (preBorrowQty > maxBorrowable) {
        return NextResponse.json(
          {
            error: `借調數量（${preBorrowQty}）超過「${borrowSrc.customer_name}」目前可借餘額（${maxBorrowable}），請調降數量或改選其他客戶單`,
          },
          { status: 400 }
        );
      }
      preloadedBorrowSrc = borrowSrc;
    }

    let customerName = "";
    let primarySku = "";
    let primarySite = defaultFactory;
    let primaryMoNo = "";
    let primaryShipDate = getTaiwanDateIso();
    const summaryParts: string[] = [];
    let negativeStockAlert: {
      sku: string;
      spec_summary: string;
      unit: string;
      nature?: string;
      attribute?: string;
      material?: string;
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
        const cleanExistingDispatchNote = stripActualShippedTag(sched.dispatch_note);
        const qtyTag = actualQty !== orderedQty ? `[實出:${actualQty}/${orderedQty}]` : "";
        const nextDispatchNote = [cleanExistingDispatchNote, qtyTag].filter(Boolean).join("｜");

        let schedUpdQuery = supabase
          .from("production_schedules")
          .update({
            shipping_status: "shipped",
            shipped_at: new Date().toISOString(),
            shipped_by: operator,
            delivery_issue: "",
            ...(qtyTag ? { dispatch_note: nextDispatchNote } : {}),
          })
          .eq("id", sourceId)
          .eq("is_voided", false);

        schedUpdQuery =
          sched.shipping_status === null || sched.shipping_status === undefined
            ? schedUpdQuery.is("shipping_status", null)
            : schedUpdQuery.eq("shipping_status", sched.shipping_status);

        const { data: claimedRows, error: updErr } = await schedUpdQuery.select("id");
        if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });
        if (!Array.isArray(claimedRows) || claimedRows.length === 0) {
          return NextResponse.json(
            { error: "此製單剛剛已由其他同仁完成結單或變更狀態，請重新確認清單" },
            { status: 409 }
          );
        }

        summaryParts.push(
          actualQty !== orderedQty
            ? `${channelLabel}出貨結單（實出 ${actualQty}／原訂 ${orderedQty}）`
            : `${channelLabel}出貨結單（實出 ${actualQty}）`
        );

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
        const claim = await deductReservationRemainingQtyCas(supabase, {
          reservationId: sourceId,
          deductQty: shipQty,
        });
        if (claim.alreadyEmpty) {
          return NextResponse.json(
            { error: "此預扣單剛剛已由其他同仁出完結單" },
            { status: 409 }
          );
        }
        if (claim.notFound || !claim.updated) {
          return NextResponse.json(
            { error: "預扣單狀態同步衝突或已作廢，請重新操作" },
            { status: 409 }
          );
        }

        try {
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
        } catch (stockErr) {
          await restoreReservationRemainingQtyCas(supabase, sourceId, claim.deducted);
          throw stockErr;
        }

        summaryParts.push(`${channelLabel}扣庫出貨 ${shipQty}（剩餘 ${claim.nextRemaining}）`);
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
            .select("spec_summary, unit, nature, attribute, material")
            .eq("sku", adjSku)
            .maybeSingle();
          negativeStockAlert = {
            sku: adjSku,
            spec_summary: catInfo?.spec_summary || adjSku,
            unit: catInfo?.unit || "支",
            nature: catInfo?.nature || "",
            attribute: catInfo?.attribute || "",
            material: catInfo?.material || "",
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
      const todayTw = getTaiwanDateIso();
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
          idempotency_key: `spawn_add_${sourceId}_${Date.now()}`,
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
      const borrowSrc = preloadedBorrowSrc;
      if (!borrowSrc || adjQty <= 0) {
        return NextResponse.json(
          { error: "請選擇被借調的客戶製單並填寫借調數量" },
          { status: 400 }
        );
      }

      const srcSku = (borrowSrc.sku || "").trim();
      let repaySku = srcSku || adjSku;
      let crossBomNote = "";
      if (srcSku && adjSku && srcSku !== adjSku) {
        const srcBom = await getBomComponents(supabase, srcSku);
        if (srcBom.some((c) => c.child_sku === adjSku)) {
          // 從套件（A/A-）中拆借單體（B 槽體 / C 蓋板）：僅需補製該單體，無須重做整套
          repaySku = adjSku;
          crossBomNote = `（自套件 ${srcSku} 拆借單體 ${adjSku}）`;
        } else {
          repaySku = srcSku;
          crossBomNote = `（跨規格借調 ${srcSku}）`;
        }
      }

      const { data: cat } = repaySku
        ? await supabase
            .from("product_catalog")
            .select("attribute, spec_summary")
            .eq("sku", repaySku)
            .maybeSingle()
        : { data: null };
      const isPart = cat?.attribute === "配件";
      const specText = cat?.spec_summary || borrowSrc.spec_note || repaySku;

      // (A) 以樂觀鎖 CAS 原子累加來源客戶單「已被借調 X 件」追蹤黃標，杜絕兩人同時借同一單互蓋超借
      let borrowClaimed = false;
      let latestMaxBorrowable = 0;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const { data: freshSrc } = await supabase
          .from("production_schedules")
          .select("id, main_qty, part_qty, borrowed_qty, shipping_status, is_voided")
          .eq("id", borrowSrc.id)
          .maybeSingle();
        if (
          !freshSrc ||
          freshSrc.is_voided ||
          freshSrc.shipping_status === "shipped" ||
          freshSrc.shipping_status === "closed_restock"
        ) {
          return NextResponse.json(
            { error: `「${borrowSrc.customer_name}」此單剛剛已出貨或作廢，無法完成借調` },
            { status: 409 }
          );
        }
        const rawPrevBorrowed = freshSrc.borrowed_qty;
        const curBorrowed = Math.max(0, Number(rawPrevBorrowed ?? 0));
        const totalSrcQty = Math.max(0, (freshSrc.main_qty ?? 0) + (freshSrc.part_qty ?? 0));
        latestMaxBorrowable = Math.max(0, totalSrcQty - curBorrowed);
        if (adjQty > latestMaxBorrowable) {
          return NextResponse.json(
            {
              error: `「${borrowSrc.customer_name}」剛剛已被其他同仁借調，目前僅剩可借 ${latestMaxBorrowable} 件，請調整借調數量`,
            },
            { status: 409 }
          );
        }
        let casQuery = supabase
          .from("production_schedules")
          .update({ borrowed_qty: curBorrowed + adjQty })
          .eq("id", borrowSrc.id)
          .eq("is_voided", false)
          .or("shipping_status.is.null,and(shipping_status.neq.shipped,shipping_status.neq.closed_restock)");
        casQuery =
          rawPrevBorrowed === null || rawPrevBorrowed === undefined
            ? casQuery.is("borrowed_qty", null)
            : casQuery.eq("borrowed_qty", Number(rawPrevBorrowed));
        const { data: casRows, error: casErr } = await casQuery.select("id");
        if (!casErr && Array.isArray(casRows) && casRows.length > 0) {
          borrowClaimed = true;
          break;
        }
      }
      if (!borrowClaimed) {
        return NextResponse.json(
          { error: "來源客戶單借調餘額同步衝突，請重新送出" },
          { status: 409 }
        );
      }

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
          spec_note: `${specText}｜借調補單（被 ${customerName} 現場借調 ${adjQty}${crossBomNote}）${
            note ? `｜${note}` : ""
          }`,
          delivery_method: "補單製作",
          order_purpose: "repay_customer",
          shipping_status: "pending_prod",
          borrowed_from_schedule_id: borrowSrc.id,
          sku: repaySku,
          status: "待排",
          created_by: operator,
          idempotency_key: `spawn_borrow_${sourceId}_${Date.now()}`,
        })
        .select()
        .single();

      if (repayErr) {
        // 補單建立失敗時退回剛累加的 borrowed_qty 黃標，避免假欠貨
        const { data: rbSrc } = await supabase
          .from("production_schedules")
          .select("borrowed_qty")
          .eq("id", borrowSrc.id)
          .maybeSingle();
        if (rbSrc) {
          await supabase
            .from("production_schedules")
            .update({ borrowed_qty: Math.max(0, Number(rbSrc.borrowed_qty ?? 0) - adjQty) })
            .eq("id", borrowSrc.id);
        }
        return NextResponse.json({ error: repayErr.message }, { status: 500 });
      }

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
