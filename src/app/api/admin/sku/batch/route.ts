import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";
import { invalidateBomParentCache } from "@/lib/bom";

export interface BatchSkuInputRow {
  rowNum?: number;
  current_sku: string;
  new_sku?: string;
  nature?: string;
  attribute?: string;
  spec_summary?: string;
  unit?: string;
  default_supplier?: string | null;
  is_disabled?: boolean;
}

export interface BatchSkuDiffItem {
  rowNum?: number;
  current_sku: string;
  new_sku: string;
  changes: string[];
  conflict?: string;
  nature?: string;
  attribute?: string;
  spec_summary?: string;
  unit?: string;
  default_supplier?: string | null;
  is_disabled?: boolean;
}

/**
 * GET /api/admin/sku/batch
 * 分頁匯出產編總表（每頁最多 5,000 筆，避免超過 Vercel 4.5MB 單次回應限制）
 */
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  const { searchParams } = new URL(req.url);
  const nature = (searchParams.get("nature") || "").trim();
  const material = (searchParams.get("material") || "").trim();
  const includeDisabled = searchParams.get("includeDisabled") === "true";
  const page = Math.max(0, parseInt(searchParams.get("page") || "0", 10) || 0);
  // Supabase PostgREST 單次查詢上限為 1,000 筆，超過會靜默截斷導致漏頁
  const pageSize = Math.min(1000, Math.max(200, parseInt(searchParams.get("pageSize") || "1000", 10) || 1000));

  try {
    const supabase = getSupabaseServerClient();
    const from = page * pageSize;
    const to = from + pageSize - 1;

    let query = supabase
      .from("product_catalog")
      .select(
        "sku, nature, attribute, material, form_type, body_structure, cover_option, rung_spacing, w1_label, h_label, body_thickness, surface_treatment, spec_summary, unit, default_supplier, is_disabled",
        { count: page === 0 ? "exact" : undefined }
      )
      .order("sku", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);

    if (!includeDisabled) query = query.eq("is_disabled", false);
    if (nature) {
      if (nature === "配件") query = query.eq("attribute", "配件");
      else if (nature === "原料") {
        query = query.or("nature.eq.原料,attribute.in.(原料,鋁擠料,鋁擠原料,板料,邊片)");
      } else query = query.eq("nature", nature);
    }
    if (material === "黑鐵製" || material === "鐵製") {
      query = query.in("material", ["鐵製", "黑鐵製"]);
    } else if (material) {
      query = query.eq("material", material);
    }

    const { data, count, error } = await query;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const rows = data ?? [];
    const totalCount = typeof count === "number" ? count : undefined;
    const hasMore =
      totalCount !== undefined ? from + rows.length < totalCount : rows.length === pageSize;
    return NextResponse.json({
      rows,
      page,
      pageSize,
      total: totalCount,
      hasMore,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "匯出產編失敗" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/sku/batch
 * - mode: "diff"   比對瀏覽器端解析出的 Excel 批次列，僅回傳真正有變更／衝突的明細
 * - mode: "apply"  將確認後的差異列寫入 Supabase，並同步連動庫存／流水帳／預扣／訂單／排程／BOM
 */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      mode?: "diff" | "apply";
      rows?: BatchSkuInputRow[];
    };

    const mode = body.mode || "diff";
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (rows.length === 0) {
      return NextResponse.json({ ok: true, diffs: [], applied: 0, errors: [] });
    }

    const supabase = getSupabaseServerClient();

    if (mode === "diff") {
      if (rows.length > 2500) {
        return NextResponse.json({ error: "單批比對上限為 2,500 筆" }, { status: 400 });
      }
      const currentSkus = Array.from(
        new Set(rows.map((r) => String(r.current_sku || "").trim()).filter(Boolean))
      );
      const renameTargets = Array.from(
        new Set(
          rows
            .map((r) => {
              const cur = String(r.current_sku || "").trim();
              const nxt = String(r.new_sku || "").trim();
              return nxt && nxt !== cur ? nxt : "";
            })
            .filter(Boolean)
        )
      );

      const existingMap = new Map<
        string,
        {
          sku: string;
          nature: string;
          attribute: string;
          spec_summary: string;
          unit: string;
          default_supplier: string | null;
          is_disabled: boolean;
        }
      >();

      // 分批查詢避免 URL / IN 上限
      for (let i = 0; i < currentSkus.length; i += 400) {
        const chunk = currentSkus.slice(i, i + 400);
        const { data } = await supabase
          .from("product_catalog")
          .select("sku, nature, attribute, spec_summary, unit, default_supplier, is_disabled")
          .in("sku", chunk);
        for (const row of data ?? []) {
          existingMap.set(row.sku, {
            sku: row.sku,
            nature: row.nature || "其他",
            attribute: row.attribute || "其他",
            spec_summary: row.spec_summary || "",
            unit: row.unit || "支",
            default_supplier: row.default_supplier || null,
            is_disabled: Boolean(row.is_disabled),
          });
        }
      }

      const conflictTargetSet = new Set<string>();
      for (let i = 0; i < renameTargets.length; i += 400) {
        const chunk = renameTargets.slice(i, i + 400);
        const { data } = await supabase
          .from("product_catalog")
          .select("sku")
          .in("sku", chunk);
        for (const row of data ?? []) conflictTargetSet.add(row.sku);
      }

      const diffs: BatchSkuDiffItem[] = [];
      for (const r of rows) {
        const cur = String(r.current_sku || "").trim();
        if (!cur) continue;
        const dbRow = existingMap.get(cur);
        if (!dbRow) {
          // 僅當使用者明顯有填更正產編時才提示找不到原始碼，避免純空白列誤報
          if (r.new_sku && r.new_sku.trim() && r.new_sku.trim() !== cur) {
            diffs.push({
              rowNum: r.rowNum,
              current_sku: cur,
              new_sku: r.new_sku.trim(),
              changes: [],
              conflict: `系統查無原始產編「${cur}」`,
            });
          }
          continue;
        }

        const nextSku = String(r.new_sku || "").trim() || cur;
        const changes: string[] = [];
        let conflict: string | undefined;

        if (nextSku !== cur) {
          changes.push(`產編 ${cur} → ${nextSku}`);
          if (conflictTargetSet.has(nextSku)) {
            conflict = `更正產編「${nextSku}」已存在`;
          }
        }
        if (r.nature !== undefined) {
          const nextNature = String(r.nature).trim();
          if (nextNature && nextNature !== dbRow.nature) {
            changes.push(`性質 ${dbRow.nature} → ${nextNature}`);
          }
        }
        if (r.attribute !== undefined) {
          const nextAttr = String(r.attribute).trim();
          if (nextAttr && nextAttr !== dbRow.attribute) {
            changes.push(`屬性 ${dbRow.attribute} → ${nextAttr}`);
          }
        }
        if (r.spec_summary !== undefined) {
          const nextSpec = String(r.spec_summary).trim();
          if (nextSpec && nextSpec !== dbRow.spec_summary) {
            changes.push("規格摘要");
          }
        }
        if (r.unit !== undefined) {
          const nextUnit = String(r.unit).trim();
          if (nextUnit && nextUnit !== dbRow.unit) {
            changes.push(`單位 ${dbRow.unit} → ${nextUnit}`);
          }
        }
        if (r.default_supplier !== undefined) {
          const nextSup = (r.default_supplier || "").trim() || null;
          if (nextSup !== (dbRow.default_supplier || null)) {
            changes.push(`協力廠 ${dbRow.default_supplier || "無"} → ${nextSup || "無"}`);
          }
        }
        if (typeof r.is_disabled === "boolean" && r.is_disabled !== dbRow.is_disabled) {
          changes.push(r.is_disabled ? "設為停用" : "恢復啟用");
        }

        if (changes.length > 0 || conflict) {
          diffs.push({
            rowNum: r.rowNum,
            current_sku: cur,
            new_sku: nextSku,
            changes,
            conflict,
            nature: r.nature !== undefined ? String(r.nature).trim() : undefined,
            attribute: r.attribute !== undefined ? String(r.attribute).trim() : undefined,
            spec_summary: r.spec_summary !== undefined ? String(r.spec_summary).trim() : undefined,
            unit: r.unit !== undefined ? String(r.unit).trim() : undefined,
            default_supplier: r.default_supplier,
            is_disabled: r.is_disabled,
          });
        }
      }

      return NextResponse.json({ ok: true, diffs });
    }

    // mode === "apply"（每批最多 60 筆確保穩定不逾時）
    if (rows.length > 60) {
      return NextResponse.json({ error: "單批寫入上限為 60 筆" }, { status: 400 });
    }

    let applied = 0;
    let renamedAny = false;
    const errors: Array<{ sku: string; error: string }> = [];
    const renamedSamples: string[] = [];

    const batchCurrentSkus = Array.from(
      new Set(rows.map((r) => String(r.current_sku || "").trim()).filter(Boolean))
    );
    const existingSpecMap = new Map<string, string>();
    if (batchCurrentSkus.length > 0) {
      const { data: existingRows } = await supabase
        .from("product_catalog")
        .select("sku, spec_summary")
        .in("sku", batchCurrentSkus);
      for (const er of existingRows ?? []) {
        existingSpecMap.set(String(er.sku), String(er.spec_summary || ""));
      }
    }

    for (const r of rows) {
      const currentSku = String(r.current_sku || "").trim();
      const newSku = String(r.new_sku || "").trim() || currentSku;
      if (!currentSku) continue;

      try {
        if (newSku !== currentSku) {
          const { data: dup } = await supabase
            .from("product_catalog")
            .select("sku")
            .eq("sku", newSku)
            .maybeSingle();
          if (dup) {
            errors.push({ sku: currentSku, error: `目標產編「${newSku}」已存在` });
            continue;
          }
        }

        const patch: Record<string, unknown> = {};
        if (newSku !== currentSku) patch.sku = newSku;
        if (r.nature !== undefined && String(r.nature).trim()) {
          patch.nature = String(r.nature).trim();
        }
        if (r.attribute !== undefined && String(r.attribute).trim()) {
          patch.attribute = String(r.attribute).trim();
        }
        if (r.spec_summary !== undefined && String(r.spec_summary).trim()) {
          patch.spec_summary = String(r.spec_summary).trim();
        }
        if (r.unit !== undefined && String(r.unit).trim()) {
          patch.unit = String(r.unit).trim();
        }
        if (r.default_supplier !== undefined) {
          patch.default_supplier = (r.default_supplier || "").trim() || null;
        }
        if (typeof r.is_disabled === "boolean") {
          patch.is_disabled = r.is_disabled;
        }

        if (Object.keys(patch).length === 0) continue;

        // 同步重建 search_text，確保改碼或改規格後全站搜尋立刻找得到新編號／新規格
        if (patch.sku !== undefined || patch.spec_summary !== undefined) {
          const effectiveSku = (patch.sku as string) || currentSku;
          const effectiveSpec =
            (patch.spec_summary as string) || existingSpecMap.get(currentSku) || "";
          patch.search_text = `${effectiveSku} ${effectiveSpec}`.trim();
        }

        const { error: upErr } = await supabase
          .from("product_catalog")
          .update(patch)
          .eq("sku", currentSku);

        if (upErr) {
          errors.push({ sku: currentSku, error: upErr.message });
          continue;
        }

        // 其餘關聯表（inventory_balances / transactions / reservations / purchase_orders / sku_bom_components 等）
        // 皆由 PostgreSQL FK ON UPDATE CASCADE 自動級聯；此處補齊未設 FK 的 production_schedules 與 stocktake_entries
        if (newSku !== currentSku) {
          await Promise.all([
            supabase.from("production_schedules").update({ sku: newSku }).eq("sku", currentSku),
            supabase.from("stocktake_entries").update({ sku: newSku }).eq("sku", currentSku),
          ]);
          renamedAny = true;
          if (renamedSamples.length < 5) renamedSamples.push(`${currentSku}→${newSku}`);
        }

        applied += 1;
      } catch (e) {
        errors.push({ sku: currentSku, error: e instanceof Error ? e.message : "更新失敗" });
      }
    }

    if (renamedAny) {
      invalidateBomParentCache();
    }

    if (applied > 0) {
      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: "sku_batch",
        action_label: "批次產編修正",
        detail_text: `成功更新 ${applied} 筆${errors.length > 0 ? `（失敗 ${errors.length} 筆）` : ""}${
          renamedSamples.length > 0 ? `｜改碼範例：${renamedSamples.join("、")}` : ""
        }`,
        operator_name: auth.session.display_name,
      });
    }

    return NextResponse.json({ ok: true, applied, errors });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "批次產編處理失敗" },
      { status: 500 }
    );
  }
}
