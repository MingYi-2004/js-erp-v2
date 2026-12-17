import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";
import type { CatalogItem, CatalogSearchResponse } from "@/types/erp";

const SELECT_COLUMNS =
  "id, sku, nature, attribute, material, product_category, w1_label, w1_mm, w2_label, w2_mm, w3_label, w3_mm, h_label, h_mm, form_type, body_structure, cover_option, rung_spacing, body_thickness, body_thickness_mm, attachment, attach_thickness, attach_thick_mm, surface_treatment, spec_summary, is_stockable, is_disabled, default_supplier, unit";

const ALL_NATURES_FALLBACK = ["通用", "線槽", "線架", "燈槽", "原料", "地板插座", "其他"];

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  const startedAt = Date.now();
  const { searchParams } = new URL(req.url);

  const q = (searchParams.get("q") || "").trim();
  const smartPrefix = searchParams.get("smartPrefix") === "true";
  const nature = (searchParams.get("nature") || "").trim();
  const natureOrderRaw = (searchParams.get("natureOrder") || "").trim();
  const hiddenNaturesRaw = (searchParams.get("hiddenNatures") || "").trim();
  const hiddenSet = new Set(
    hiddenNaturesRaw ? hiddenNaturesRaw.split(",").map((s) => s.trim()).filter(Boolean) : []
  );

  const attribute = (searchParams.get("attribute") || "").trim();
  const material = (searchParams.get("material") || "").trim();
  const w1 = (searchParams.get("w1") || "").trim();
  const h = (searchParams.get("h") || "").trim();
  const bodyThickness = (searchParams.get("bodyThickness") || "").trim();
  const formType = (searchParams.get("formType") || "").trim();
  const bodyStructure = (searchParams.get("bodyStructure") || "").trim();
  const coverOption = (searchParams.get("coverOption") || "").trim();
  const surface = (searchParams.get("surface") || "").trim();
  const rungSpacing = (searchParams.get("rungSpacing") || "").trim();
  const stockableOnly = searchParams.get("stockableOnly") !== "false";

  const page = Math.max(1, Number(searchParams.get("page") || "1") || 1);
  const pageSize = Math.min(100, Math.max(10, Number(searchParams.get("pageSize") || "50") || 50));

  if (!isSupabaseConfigured()) {
    return NextResponse.json({
      configured: false,
      items: [],
      total: 0,
      page,
      pageSize,
      elapsedMs: Date.now() - startedAt,
    } satisfies CatalogSearchResponse);
  }

  try {
    const supabase = getSupabaseServerClient();

    // 智慧前綴模式（供預扣單／入出庫品項下拉搜尋）：先撈編號開頭完全相符的料號，再補模糊結果
    if (smartPrefix && q) {
      const firstToken = q.split(/\s+/)[0] || "";
      const isCodeLike = /^[A-Za-z0-9\-+]+$/.test(firstToken);
      const merged: CatalogItem[] = [];
      const seen = new Set<string>();

      if (isCodeLike) {
        let prefixQ = supabase
          .from("product_catalog")
          .select(SELECT_COLUMNS)
          .eq("is_disabled", false)
          .ilike("sku", `${firstToken}%`)
          .order("sku", { ascending: true })
          .limit(pageSize);

        if (stockableOnly) prefixQ = prefixQ.eq("is_stockable", true);
        if (nature && nature !== "ALL") prefixQ = prefixQ.eq("nature", nature);
        if (attribute && attribute !== "ALL") prefixQ = prefixQ.eq("attribute", attribute);

        const extraTokens = q.split(/\s+/).slice(1).filter(Boolean);
        for (const tok of extraTokens) {
          prefixQ = prefixQ.ilike("search_text", `%${tok}%`);
        }

        const { data: prefixRows } = await prefixQ;
        for (const row of (prefixRows ?? []) as CatalogItem[]) {
          if (!seen.has(row.sku)) {
            seen.add(row.sku);
            merged.push(row);
          }
        }
      }

      if (merged.length < pageSize) {
        let fuzzyQ = supabase
          .from("product_catalog")
          .select(SELECT_COLUMNS)
          .eq("is_disabled", false)
          .order("sku", { ascending: true })
          .limit(pageSize);

        if (stockableOnly) fuzzyQ = fuzzyQ.eq("is_stockable", true);
        if (nature && nature !== "ALL") fuzzyQ = fuzzyQ.eq("nature", nature);
        if (attribute && attribute !== "ALL") fuzzyQ = fuzzyQ.eq("attribute", attribute);
        for (const tok of q.split(/\s+/).filter(Boolean)) {
          fuzzyQ = fuzzyQ.ilike("search_text", `%${tok}%`);
        }

        const { data: fuzzyRows } = await fuzzyQ;
        for (const row of (fuzzyRows ?? []) as CatalogItem[]) {
          if (!seen.has(row.sku) && merged.length < pageSize) {
            seen.add(row.sku);
            merged.push(row);
          }
        }
      }

      return NextResponse.json({
        configured: true,
        items: merged,
        total: merged.length,
        page: 1,
        pageSize,
        elapsedMs: Date.now() - startedAt,
      } satisfies CatalogSearchResponse);
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const applyCommonFilters = (base: any) => {
      let query = base.eq("is_disabled", false);
      if (stockableOnly) query = query.eq("is_stockable", true);

      if (attribute === "-") query = query.eq("attribute", "");
      else if (attribute) query = query.eq("attribute", attribute);

      if (material === "-") {
        query = query.eq("material", "");
      } else if (material === "鐵製") {
        // 黑鐵製 = 鐵製
        query = query.in("material", ["鐵製", "黑鐵製"]);
      } else if (material === "其他") {
        // 其他不包含黑鐵製（僅 PVC / GRP / PP製 等）
        query = query
          .neq("material", "")
          .not("material", "in", '("鋁製","鐵製","黑鐵製","鍍鋅製","不鏽鋼製","銅製")');
      } else if (material) {
        query = query.eq("material", material);
      }

      if (w1 === "-") query = query.eq("w1_label", "");
      else if (w1) query = query.eq("w1_label", w1);

      if (h === "-") query = query.eq("h_label", "");
      else if (h) query = query.eq("h_label", h);

      if (bodyThickness === "-") query = query.eq("body_thickness", "");
      else if (bodyThickness) query = query.eq("body_thickness", bodyThickness);

      if (formType === "-") query = query.eq("form_type", "");
      else if (formType) query = query.eq("form_type", formType);

      if (bodyStructure === "-") query = query.eq("body_structure", "");
      else if (bodyStructure) query = query.eq("body_structure", bodyStructure);

      if (coverOption === "-") query = query.eq("cover_option", "");
      else if (coverOption) query = query.eq("cover_option", coverOption);

      if (surface === "-") query = query.in("surface_treatment", ["-", ""]);
      else if (surface) query = query.eq("surface_treatment", surface);

      if (rungSpacing === "-") query = query.eq("rung_spacing", "");
      else if (rungSpacing) query = query.eq("rung_spacing", rungSpacing);

      if (q) {
        const tokens = q.split(/\s+/).filter(Boolean).slice(0, 6);
        for (const token of tokens) {
          const escaped = token.replace(/[%_]/g, "\\$&");
          query = query.ilike("search_text", `%${escaped}%`);
        }
      }
      return query;
    };

    if (nature) {
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;
      const { data, count, error } = await applyCommonFilters(
        supabase.from("product_catalog").select(SELECT_COLUMNS, { count: "exact" })
      )
        .eq("nature", nature)
        .order("sku", { ascending: true })
        .range(from, to);

      if (error) {
        return NextResponse.json(
          {
            configured: true,
            items: [],
            total: 0,
            page,
            pageSize,
            elapsedMs: Date.now() - startedAt,
            error: error.message,
          } satisfies CatalogSearchResponse,
          { status: 500 }
        );
      }

      return NextResponse.json({
        configured: true,
        items: (data ?? []) as CatalogItem[],
        total: count ?? 0,
        page,
        pageSize,
        elapsedMs: Date.now() - startedAt,
      } satisfies CatalogSearchResponse);
    }

    const requestedOrder = natureOrderRaw
      ? natureOrderRaw.split(",").map((s) => s.trim()).filter(Boolean)
      : ["通用", "線槽", "線架", "燈槽"];
    const orderedNatures = Array.from(
      new Set([...requestedOrder, ...ALL_NATURES_FALLBACK])
    ).filter((n) => !hiddenSet.has(n));

    const countResults = await Promise.all(
      orderedNatures.map(async (nat) => {
        const { count, error } = await applyCommonFilters(
          supabase.from("product_catalog").select("id", { count: "exact", head: true })
        ).eq("nature", nat);
        if (error) throw error;
        return { nature: nat, count: count ?? 0 };
      })
    );

    const total = countResults.reduce((acc, c) => acc + c.count, 0);
    const globalOffset = (page - 1) * pageSize;
    let remainingToTake = pageSize;
    let cursor = 0;

    const sliceTasks: Array<{ nature: string; from: number; to: number }> = [];
    for (const bucket of countResults) {
      if (bucket.count === 0) continue;
      const bucketStart = cursor;
      const bucketEnd = cursor + bucket.count;
      cursor = bucketEnd;

      if (bucketEnd <= globalOffset || remainingToTake <= 0) continue;
      const localStart = Math.max(0, globalOffset - bucketStart);
      const canTake = Math.min(remainingToTake, bucket.count - localStart);
      sliceTasks.push({
        nature: bucket.nature,
        from: localStart,
        to: localStart + canTake - 1,
      });
      remainingToTake -= canTake;
    }

    const sliceResults = await Promise.all(
      sliceTasks.map(async (task) => {
        const { data, error } = await applyCommonFilters(
          supabase.from("product_catalog").select(SELECT_COLUMNS)
        )
          .eq("nature", task.nature)
          .order("sku", { ascending: true })
          .range(task.from, task.to);
        if (error) throw error;
        return (data ?? []) as CatalogItem[];
      })
    );

    return NextResponse.json({
      configured: true,
      items: sliceResults.flat(),
      total,
      page,
      pageSize,
      elapsedMs: Date.now() - startedAt,
    } satisfies CatalogSearchResponse);
  } catch (err) {
    return NextResponse.json(
      {
        configured: true,
        items: [],
        total: 0,
        page,
        pageSize,
        elapsedMs: Date.now() - startedAt,
        error: err instanceof Error ? err.message : "查詢失敗",
      } satisfies CatalogSearchResponse,
      { status: 500 }
    );
  }
}
