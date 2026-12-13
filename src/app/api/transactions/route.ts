import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";

export async function GET(req: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [] });
  }
  const { searchParams } = new URL(req.url);
  const sku = (searchParams.get("sku") || "").trim();
  const refId = (searchParams.get("refId") || "").trim();
  const actionFilter = (searchParams.get("action") || "").trim();
  const limit = Math.min(200, Math.max(10, Number(searchParams.get("limit") || "50") || 50));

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

/** 帳務沖銷：寫入反向異動，不硬刪原紀錄，並自動回滾關聯預扣單 */
export async function POST(req: NextRequest) {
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
    const operator = (body.operator_name || "靖聖 / 管理者(我)").trim();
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

    // 若原單為關聯預扣單的出貨，沖銷時自動回補預扣剩餘量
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
    }

    return NextResponse.json({ ok: true, reversedTxId: newTxId });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "沖銷失敗" },
      { status: 500 }
    );
  }
}
