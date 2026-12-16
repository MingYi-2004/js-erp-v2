import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaffPerm } from "@/lib/serverAuth";

export async function PATCH(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => s.can_manage_catalog,
    "無型錄維護權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      current_sku?: string;
      new_sku?: string;
      unit?: string;
      spec_summary?: string;
      default_supplier?: string | null;
      is_disabled?: boolean;
    };

    const currentSku = (body.current_sku || "").trim();
    if (!currentSku) {
      return NextResponse.json({ error: "請輸入原產品編號" }, { status: 400 });
    }

    const patch: Record<string, unknown> = {};
    const newSku = (body.new_sku || "").trim();
    if (newSku && newSku !== currentSku) {
      patch.sku = newSku;
    }
    if (body.unit !== undefined && body.unit.trim()) {
      patch.unit = body.unit.trim();
    }
    if (body.spec_summary !== undefined && body.spec_summary.trim()) {
      patch.spec_summary = body.spec_summary.trim();
    }
    if (body.default_supplier !== undefined) {
      patch.default_supplier = body.default_supplier ? body.default_supplier.trim() : null;
    }
    if (body.is_disabled !== undefined) {
      patch.is_disabled = Boolean(body.is_disabled);
    }

    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ error: "未提供任何修改欄位" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const { data, error } = await supabase
      .from("product_catalog")
      .update(patch)
      .eq("sku", currentSku)
      .select("id, sku, spec_summary, unit, default_supplier, is_disabled")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    // 同步連動未設 FK 的 production_schedules.sku（其餘表皆有 ON UPDATE CASCADE）
    if (newSku && newSku !== currentSku) {
      await supabase
        .from("production_schedules")
        .update({ sku: newSku })
        .eq("sku", currentSku);
    }

    return NextResponse.json({ ok: true, item: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "修改產品編號失敗" },
      { status: 500 }
    );
  }
}
