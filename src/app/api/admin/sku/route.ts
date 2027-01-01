import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaffPerm } from "@/lib/serverAuth";
import { invalidateBomParentCache } from "@/lib/bom";
import { recordAuditLog } from "@/lib/auditLog";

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
      nature?: string;
      attribute?: string;
      unit?: string;
      spec_summary?: string;
      default_supplier?: string | null;
      is_disabled?: boolean;
    };

    const currentSku = (body.current_sku || "").trim();
    if (!currentSku) {
      return NextResponse.json({ error: "請輸入原產品編號" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const { data: existing, error: findErr } = await supabase
      .from("product_catalog")
      .select("sku, nature, attribute, spec_summary, unit, default_supplier, is_disabled")
      .eq("sku", currentSku)
      .maybeSingle();

    if (findErr || !existing) {
      return NextResponse.json({ error: `找不到原產品編號「${currentSku}」` }, { status: 404 });
    }

    const patch: Record<string, unknown> = {};
    const changes: string[] = [];
    const newSku = (body.new_sku || "").trim();
    const isRenaming = Boolean(newSku && newSku !== currentSku);
    if (isRenaming) {
      const { data: dup } = await supabase
        .from("product_catalog")
        .select("sku")
        .eq("sku", newSku)
        .maybeSingle();
      if (dup) {
        return NextResponse.json({ error: `目標產編「${newSku}」已存在` }, { status: 409 });
      }
      patch.sku = newSku;
      changes.push(`產編 ${currentSku}→${newSku}`);
    }
    if (body.nature !== undefined && body.nature.trim()) {
      patch.nature = body.nature.trim();
      if (patch.nature !== existing.nature) {
        changes.push(`性質 ${existing.nature || "-"}→${patch.nature}`);
      }
    }
    if (body.attribute !== undefined && body.attribute.trim()) {
      patch.attribute = body.attribute.trim();
      if (patch.attribute !== existing.attribute) {
        changes.push(`屬性 ${existing.attribute || "-"}→${patch.attribute}`);
      }
    }
    if (body.unit !== undefined && body.unit.trim()) {
      patch.unit = body.unit.trim();
      if (patch.unit !== existing.unit) changes.push(`單位 ${existing.unit}→${patch.unit}`);
    }
    if (body.spec_summary !== undefined && body.spec_summary.trim()) {
      patch.spec_summary = body.spec_summary.trim();
      if (patch.spec_summary !== existing.spec_summary) changes.push("更新規格摘要");
    }
    if (body.default_supplier !== undefined) {
      patch.default_supplier = body.default_supplier ? body.default_supplier.trim() : null;
      if ((patch.default_supplier ?? null) !== (existing.default_supplier ?? null)) {
        changes.push(`預設協力廠→${patch.default_supplier || "無"}`);
      }
    }
    if (body.is_disabled !== undefined) {
      patch.is_disabled = Boolean(body.is_disabled);
      if (patch.is_disabled !== existing.is_disabled) {
        changes.push(patch.is_disabled ? "停用" : "恢復啟用");
      }
    }

    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ error: "未提供任何修改欄位" }, { status: 400 });
    }

    // 同步重建 search_text，確保改碼或改規格後全站搜尋立刻找得到新編號／新規格
    if (patch.sku !== undefined || patch.spec_summary !== undefined) {
      const effectiveSku = (patch.sku as string) || existing.sku;
      const effectiveSpec = (patch.spec_summary as string) || existing.spec_summary || "";
      patch.search_text = `${effectiveSku} ${effectiveSpec}`.trim();
    }

    const { data, error } = await supabase
      .from("product_catalog")
      .update(patch)
      .eq("sku", currentSku)
      .select("id, sku, nature, attribute, spec_summary, unit, default_supplier, is_disabled")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    // 同步連動未設 FK 的資料表（production_schedules、stocktake_entries；其餘皆有 ON UPDATE CASCADE）
    if (isRenaming) {
      await Promise.all([
        supabase.from("production_schedules").update({ sku: newSku }).eq("sku", currentSku),
        supabase.from("stocktake_entries").update({ sku: newSku }).eq("sku", currentSku),
      ]);
      invalidateBomParentCache();
    }

    await recordAuditLog(supabase, {
      ref_type: "system",
      ref_id: "sku_edit",
      action_label: "修改產編型錄",
      detail_text: `${currentSku}${changes.length > 0 ? `｜${changes.join("、")}` : ""}`,
      operator_name: auth.session.display_name,
    });

    return NextResponse.json({ ok: true, item: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "修改產品編號失敗" },
      { status: 500 }
    );
  }
}
