import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff, requireStaffPerm } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";
import { cleanupSpawnedSchedulesOnUnship } from "@/lib/scheduleAutoRestock";

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [] });
  }
  const { searchParams } = new URL(req.url);
  const sku = (searchParams.get("sku") || "").trim();
  const refId = (searchParams.get("refId") || "").trim();
  const actionFilter = (searchParams.get("action") || "").trim();
  const monthParam = (searchParams.get("month") || "").trim();
  const monthMatch = /^(\d{4})-(\d{2})$/.exec(monthParam);
  const maxLimit = monthMatch ? 400 : 200;
  const limit = Math.min(maxLimit, Math.max(10, Number(searchParams.get("limit") || "50") || 50));

  try {
    const supabase = getSupabaseServerClient();
    let query = supabase
      .from("transactions")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit);

    if (sku) query = query.eq("sku", sku);
    if (refId) query = query.eq("ref_id", refId);
    if (actionFilter) query = query.eq("action", actionFilter);
    if (monthMatch) {
      const y = Number(monthMatch[1]);
      const m = Number(monthMatch[2]);
      const lastDay = new Date(y, m, 0).getDate();
      const startIso = `${monthMatch[1]}-${monthMatch[2]}-01T00:00:00+08:00`;
      const endIso = `${monthMatch[1]}-${monthMatch[2]}-${String(lastDay).padStart(2, "0")}T23:59:59+08:00`;
      query = query.gte("created_at", startIso).lte("created_at", endIso);
    }

    const { data, error } = await query;
    if (error) throw error;

    const rows = data ?? [];
    const skus = Array.from(new Set(rows.map((r) => r.sku as string)));
    const specMap = new Map<string, string>();
    if (skus.length > 0) {
      const { data: cats } = await supabase
        .from("product_catalog")
        .select("sku, spec_summary")
        .in("sku", skus);
      for (const c of cats ?? []) {
        specMap.set(c.sku, c.spec_summary);
      }
    }

    const enriched = rows.map((r) => ({
      ...r,
      spec_summary: specMap.get(r.sku) || "",
    }));

    return NextResponse.json({ items: enriched });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取流水帳失敗", items: [] },
      { status: 500 }
    );
  }
}

/** 帳務沖銷：寫入反向異動，不硬刪原紀錄，並自動回滾關聯預扣單與協力廠訂單 */
export async function POST(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_reverse_tx || s.can_unship),
    "您的帳號無帳務沖銷或撤銷出貨權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      tx_id?: string;
      operator_name?: string;
      reason?: string;
    };
    const txId = (body.tx_id || "").trim();
    const isPublicKiosk = auth.session.display_name.trim() === "靖聖金屬";
    const operator =
      isPublicKiosk && body.operator_name?.trim()
        ? body.operator_name.trim()
        : auth.session.display_name;
    const reason = (body.reason || "").trim();
    if (!txId) return NextResponse.json({ error: "缺少流水帳 ID" }, { status: 400 });
    if (!reason) return NextResponse.json({ error: "請填寫沖銷／退回原因" }, { status: 400 });

    const supabase = getSupabaseServerClient();
    const { data: orig, error: fetchErr } = await supabase
      .from("transactions")
      .select("*")
      .eq("id", txId)
      .single();

    if (fetchErr || !orig) {
      return NextResponse.json({ error: "找不到該筆異動紀錄" }, { status: 404 });
    }
    if (!auth.session.is_admin && !auth.session.can_reverse_tx && orig.action !== "出貨") {
      return NextResponse.json(
        { error: "「撤銷出貨」權限僅限退回出貨紀錄，其他帳務沖銷請聯繫具帳務沖銷權限之人員" },
        { status: 403 }
      );
    }
    if (orig.is_reversed || orig.action === "沖銷") {
      return NextResponse.json({ error: "此筆紀錄已沖銷" }, { status: 400 });
    }

    const revRes = await supabase.rpc("exec_stock_movement", {
      p_sku: orig.sku,
      p_site_code: orig.site_code,
      p_action: "沖銷",
      p_delta_qty: -orig.delta_qty,
      p_operator_name: operator,
      p_stock_condition: orig.stock_condition || "成品",
      p_color_code: orig.color_code || "無",
      p_ref_type: orig.ref_type || "MANUAL",
      p_ref_id: orig.ref_id || null,
      p_note: `沖銷原因：${reason}｜原紀錄 (${orig.action} ${orig.delta_qty > 0 ? "+" : ""}${orig.delta_qty})`,
      p_idempotency_key: `rev_${txId}`,
    });

    if (revRes.error) {
      return NextResponse.json({ error: revRes.error.message }, { status: 500 });
    }

    const newTxId = revRes.data?.[0]?.tx_id ?? null;
    await supabase
      .from("transactions")
      .update({ is_reversed: true, reversed_by_tx_id: newTxId })
      .eq("id", txId);

    // 若原單為關聯預扣單的出貨，沖銷時自動回補預扣剩餘量，並檢查是否需連動取消衍生追加／借調補單
    let voidedSpawnedCount = 0;
    let spawnedWarning = "";
    if (orig.ref_type === "RESERVATION" && orig.ref_id && orig.delta_qty < 0) {
      const { data: resRow } = await supabase
        .from("reservations")
        .select("id, original_qty, remaining_qty, is_voided")
        .eq("id", orig.ref_id)
        .maybeSingle();

      if (resRow && !resRow.is_voided) {
        const restored = Math.min(resRow.original_qty, resRow.remaining_qty + Math.abs(orig.delta_qty));
        await supabase
          .from("reservations")
          .update({
            remaining_qty: restored,
            status: restored > 0 ? "進行中" : "已出完",
          })
          .eq("id", resRow.id);
      }

      if (orig.action === "出貨") {
        const spawnClean = await cleanupSpawnedSchedulesOnUnship(
          supabase,
          String(orig.ref_id),
          operator,
          reason
        );
        voidedSpawnedCount = spawnClean.voidedCount;
        const warnParts: string[] = [];
        if (spawnClean.completedWarnings.length > 0) {
          warnParts.push(...spawnClean.completedWarnings);
        }

        // 若沖銷的是「臨單自取改轉外務／外車」的備貨扣庫流水帳，同步作廢尚未送達的衍生轉派配送單，防止重複出貨
        if (String(orig.note || "").startsWith("臨單自取改轉")) {
          const { data: convScheds } = await supabase
            .from("production_schedules")
            .select("id, customer_name, sku, main_qty, part_qty, shipping_status, delivery_method")
            .eq("is_voided", false)
            .like("idempotency_key", `res2del_${orig.ref_id}_%`);
          for (const cs of convScheds ?? []) {
            if (cs.shipping_status === "shipped") {
              warnParts.push(
                `「${cs.customer_name || "客戶"}」之臨單轉派${cs.delivery_method || "配送"}單（${cs.sku || "-"}）已送達結單，請生管手動核對`
              );
              continue;
            }
            const { error: vErr } = await supabase
              .from("production_schedules")
              .update({
                is_voided: true,
                voided_at: new Date().toISOString(),
                voided_by: operator,
                void_reason: `原臨單備貨扣庫已沖銷退回，自動作廢衍生轉派配送單：${reason}`,
                auto_restock_tx_ids: [],
              })
              .eq("id", cs.id);
            if (!vErr) {
              voidedSpawnedCount += 1;
              await recordAuditLog(supabase, {
                ref_type: "schedule",
                ref_id: String(cs.id),
                action_label: "連動取消轉派配送單",
                detail_text: `因原臨單備貨扣庫沖銷自動作廢（${cs.customer_name || "-"} · ${cs.sku || "-"}）｜原因：${reason}`,
                operator_name: operator,
              });
            }
          }
        }
        spawnedWarning = warnParts.join("；");
      }
    }

    // 若原單為關聯協力廠訂單的進貨入庫，沖銷時自動扣回已到貨量並重新開啟訂單
    if (orig.ref_type === "PO" && orig.ref_id && orig.delta_qty > 0) {
      const { data: poRow } = await supabase
        .from("purchase_orders")
        .select("id, ordered_qty, received_qty, is_voided")
        .eq("id", orig.ref_id)
        .maybeSingle();

      if (poRow && !poRow.is_voided) {
        const nextReceived = Math.max(0, (poRow.received_qty ?? 0) - orig.delta_qty);
        const nextClosed = nextReceived >= poRow.ordered_qty;
        await supabase
          .from("purchase_orders")
          .update({
            received_qty: nextReceived,
            is_closed: nextClosed,
          })
          .eq("id", poRow.id);
      }
    }

    await recordAuditLog(supabase, {
      ref_type:
        orig.ref_type === "RESERVATION"
          ? "reservation"
          : orig.ref_type === "PO"
          ? "po"
          : orig.ref_type === "SCHEDULE"
          ? "schedule"
          : "inventory",
      ref_id: orig.ref_id || txId,
      action_label: orig.action === "出貨" ? "撤銷出貨退回" : "帳務沖銷",
      detail_text: `${orig.sku}（${orig.site_code}）沖銷 ${orig.action} ${orig.delta_qty}｜原因：${reason}`,
      operator_name: operator,
    });

    return NextResponse.json({
      ok: true,
      reversedTxId: newTxId,
      voidedSpawnedCount,
      spawnedWarning,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "沖銷失敗" },
      { status: 500 }
    );
  }
}
