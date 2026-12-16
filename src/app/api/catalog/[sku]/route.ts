import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaffPerm } from "@/lib/serverAuth";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ sku: string }> }
) {
  const auth = await requireStaffPerm(
    req,
    (s) => s.can_manage_catalog,
    "您的帳號無型錄維護權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase 連線" }, { status: 503 });
  }

  try {
    const { sku: rawSku } = await context.params;
    const sku = decodeURIComponent(rawSku).trim();
    if (!sku) {
      return NextResponse.json({ error: "無效的產品編號" }, { status: 400 });
    }

    const body = (await req.json()) as {
      default_supplier?: string | null;
    };

    const nextSupplier =
      body.default_supplier && body.default_supplier.trim()
        ? body.default_supplier.trim()
        : null;

    const supabase = getSupabaseServerClient();
    const { data, error } = await supabase
      .from("product_catalog")
      .update({ default_supplier: nextSupplier })
      .eq("sku", sku)
      .select(
        "id, sku, nature, attribute, material, product_category, w1_label, w1_mm, w2_label, w2_mm, w3_label, w3_mm, h_label, h_mm, form_type, body_thickness, body_thickness_mm, attachment, attach_thickness, attach_thick_mm, surface_treatment, spec_summary, is_stockable, is_disabled, default_supplier, unit"
      )
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ ok: true, item: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新失敗" },
      { status: 500 }
    );
  }
}
