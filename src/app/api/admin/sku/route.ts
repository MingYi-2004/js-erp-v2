import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaffPerm } from "@/lib/serverAuth";
import { invalidateBomParentCache } from "@/lib/bom";
import { recordAuditLog } from "@/lib/auditLog";

function parseNullableInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = /(\d+)/.exec(raw.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) ? n : null;
}

function parseNullableFloat(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = /(\d+(?:\.\d+)?)/.exec(raw.trim());
  if (!m) return null;
  const n = Number.parseFloat(m[1]);
  return Number.isFinite(n) ? n : null;
}

export async function POST(req: NextRequest) {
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
      sku?: string;
      nature?: string;
      attribute?: string;
      material?: string;
      product_category?: string;
      form_type?: string;
      body_structure?: string;
      cover_option?: string;
      rung_spacing?: string;
      w1_label?: string;
      w2_label?: string;
      w3_label?: string;
      h_label?: string;
      body_thickness?: string;
      attachment?: string;
      attach_thickness?: string;
      surface_treatment?: string;
      spec_summary?: string;
      unit?: string;
      default_supplier?: string | null;
      is_stockable?: boolean;
    };

    const sku = (body.sku || "").trim();
    const specSummary = (body.spec_summary || "").trim();
    if (!sku) {
      return NextResponse.json({ error: "請填寫產品編號" }, { status: 400 });
    }
    if (!specSummary) {
      return NextResponse.json({ error: "請填寫規格組合名稱" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const { data: dup } = await supabase
      .from("product_catalog")
      .select("sku")
      .eq("sku", sku)
      .maybeSingle();
    if (dup) {
      return NextResponse.json({ error: `產品編號「${sku}」已存在，無法重複新增` }, { status: 409 });
    }

    const nature = (body.nature || "其他").trim() || "其他";
    const attribute = (body.attribute || "其他").trim() || "其他";
    const material = (body.material || "").trim();
    const productCategory = (body.product_category || "").trim() || nature;
    const formType = (body.form_type || "").trim();
    const bodyStructure = (body.body_structure || "").trim();
    const coverOption = (body.cover_option || "").trim();
    const rungSpacing = (body.rung_spacing || "").trim();
    const w1Label = (body.w1_label || "").trim();
    const w2Label = (body.w2_label || "").trim();
    const w3Label = (body.w3_label || "").trim();
    const hLabel = (body.h_label || "").trim();
    const bodyThickness = (body.body_thickness || "").trim();
    const attachment = (body.attachment || "").trim();
    const attachThickness = (body.attach_thickness || "").trim();
    const surfaceTreatment = (body.surface_treatment || "-").trim() || "-";
    const unit = (body.unit || "支").trim() || "支";
    const defaultSupplier = (body.default_supplier || "").trim() || null;

    const searchText = [
      sku,
      specSummary,
      formType,
      bodyStructure,
      coverOption,
      surfaceTreatment === "-" ? "" : surfaceTreatment,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    const { data, error } = await supabase
      .from("product_catalog")
      .insert({
        sku,
        nature,
        attribute,
        material,
        product_category: productCategory,
        w1_label: w1Label,
        w1_mm: parseNullableInt(w1Label),
        w2_label: w2Label,
        w2_mm: parseNullableInt(w2Label),
        w3_label: w3Label,
        w3_mm: parseNullableInt(w3Label),
        h_label: hLabel,
        h_mm: parseNullableInt(hLabel),
        form_type: formType,
        body_thickness: bodyThickness,
        body_thickness_mm: parseNullableFloat(bodyThickness),
        attachment,
        attach_thickness: attachThickness,
        attach_thick_mm: parseNullableFloat(attachThickness),
        surface_treatment: surfaceTreatment,
        spec_summary: specSummary,
        search_text: searchText,
        is_stockable: body.is_stockable !== false,
        is_disabled: false,
        default_supplier: defaultSupplier,
        unit,
        body_structure: bodyStructure,
        cover_option: coverOption,
        rung_spacing: rungSpacing,
      })
      .select(
        "id, sku, nature, attribute, material, form_type, body_structure, cover_option, rung_spacing, w1_label, h_label, body_thickness, surface_treatment, spec_summary, unit, default_supplier, is_disabled"
      )
      .single();

    if (error) {
      if (error.code === "23505") {
        return NextResponse.json({ error: `產品編號「${sku}」已存在` }, { status: 409 });
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    await recordAuditLog(supabase, {
      ref_type: "system",
      ref_id: "sku_add",
      action_label: "新增單筆產編",
      detail_text: `${sku}｜${specSummary}（${nature}／${attribute}／${unit}${
        defaultSupplier ? `／預設協力廠：${defaultSupplier}` : ""
      }）`,
      operator_name: auth.session.display_name,
    });

    return NextResponse.json({ ok: true, item: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "新增產品編號失敗" },
      { status: 500 }
    );
  }
}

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
