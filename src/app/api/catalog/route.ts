import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";
import { getAllBomParentSkuSet } from "@/lib/bom";
import type { CatalogItem, CatalogSearchResponse } from "@/types/erp";

const SELECT_COLUMNS =
  "id, sku, nature, attribute, material, product_category, w1_label, w1_mm, w2_label, w2_mm, w3_label, w3_mm, h_label, h_mm, form_type, body_structure, cover_option, rung_spacing, body_thickness, body_thickness_mm, attachment, attach_thickness, attach_thick_mm, surface_treatment, spec_summary, is_stockable, is_disabled, default_supplier, unit";

const ALL_NATURES_FALLBACK = ["通用", "線槽", "線架", "燈槽", "原料", "地板插座", "其他"];
const RAW_MATERIAL_OR_FILTER = "nature.eq.原料,attribute.in.(原料,鋁擠料,鋁擠原料,板料,邊片)";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyNatureFilter(query: any, nature: string) {
  if (nature === "原料") {
    return query.or(RAW_MATERIAL_OR_FILTER);
  }
  return query.eq("nature", nature);
}

function getSurfacePriority(
  item: Pick<CatalogItem, "surface_treatment" | "spec_summary">
): number {
  const s = `${item.surface_treatment || ""} ${item.spec_summary || ""}`;
  if (s.includes("粉體") || s.includes("烤漆")) return 2;
  if (s.includes("陽極") || s.includes("原色")) return 0;
  return 1;
}

function compareCatalogBySurface(a: CatalogItem, b: CatalogItem): number {
  const pa = getSurfacePriority(a);
  const pb = getSurfacePriority(b);
  if (pa !== pb) return pa - pb;
  return a.sku.localeCompare(b.sku);
}

/**
 * 4 層產編精準錨定權重（僅於搜尋詞為產編格式如 AX1008A / DB1 時啟用）：
 * 0 = 產編完全相符（精準錨定第 1 筆）
 * 1 = 產編前綴開頭相符（如 AX1008A-1）
 * 2 = 產編中段／尾端包含（如 AAX1008A）
 * 3 = 僅品名規格文字命中
 */
function getCodeMatchTier(sku: string, upperCode: string): number {
  const u = (sku || "").toUpperCase();
  if (u === upperCode) return 0;
  if (u.startsWith(upperCode)) return 1;
  if (u.includes(upperCode)) return 2;
  return 3;
}

function compareCatalogForQuery(
  a: CatalogItem,
  b: CatalogItem,
  upperCode: string | null,
  natureRankMap?: Map<string, number>
): number {
  if (upperCode) {
    const ta = getCodeMatchTier(a.sku, upperCode);
    const tb = getCodeMatchTier(b.sku, upperCode);
    if (ta !== tb) return ta - tb;
    if (ta === 1 && a.sku.length !== b.sku.length) {
      return a.sku.length - b.sku.length;
    }
  }
  if (natureRankMap) {
    const na = natureRankMap.get(a.nature) ?? 999;
    const nb = natureRankMap.get(b.nature) ?? 999;
    if (na !== nb) return na - nb;
  }
  return compareCatalogBySurface(a, b);
}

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
  const excludeBomKits = searchParams.get("excludeBomKits") === "true";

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
    const firstToken = q ? q.split(/\s+/)[0] || "" : "";
    const isCodeLike = Boolean(firstToken && /^[A-Za-z0-9\-+]+$/.test(firstToken));
    const upperCode = isCodeLike ? firstToken.toUpperCase() : null;
    const escapedCode = isCodeLike ? firstToken.replace(/[%_]/g, "\\$&") : "";

    // 智慧前綴模式（供預扣單／入出庫／排程／盤點／協力廠等所有下拉搜尋）：
    // 4 層精準錨定：1. 產編完全相符置頂 → 2. 產編開頭相符（短碼＋陽極優先）→ 3. 產編中段包含 → 4. 規格文字命中
    if (smartPrefix && q) {
      const bomParentSet = excludeBomKits ? await getAllBomParentSkuSet(supabase) : null;
      const fetchPool = Math.max(pageSize * 5, 250);
      const merged: CatalogItem[] = [];
      const seen = new Set<string>();

      const pushItems = (rows: CatalogItem[]) => {
        for (const row of rows) {
          if (bomParentSet?.has(row.sku)) continue;
          if (!seen.has(row.sku) && merged.length < pageSize) {
            seen.add(row.sku);
            merged.push(row);
          }
        }
      };

      if (isCodeLike) {
        const extraTokens = q.split(/\s+/).slice(1).filter(Boolean);

        // 1. 獨立精準錨定查詢（保證完全相符的產編永遠鎖定第 1 筆，不受 limit 截斷）
        let exactQ = supabase
          .from("product_catalog")
          .select(SELECT_COLUMNS)
          .eq("is_disabled", false)
          .ilike("sku", escapedCode)
          .limit(10);

        // 2. 前綴開頭命中查詢
        let prefixQ = supabase
          .from("product_catalog")
          .select(SELECT_COLUMNS)
          .eq("is_disabled", false)
          .ilike("sku", `${escapedCode}%`)
          .order("sku", { ascending: true })
          .limit(fetchPool);

        if (stockableOnly) {
          exactQ = exactQ.eq("is_stockable", true);
          prefixQ = prefixQ.eq("is_stockable", true);
        }
        if (nature && nature !== "ALL") {
          exactQ = applyNatureFilter(exactQ, nature);
          prefixQ = applyNatureFilter(prefixQ, nature);
        }
        if (attribute && attribute !== "ALL") {
          exactQ = exactQ.eq("attribute", attribute);
          prefixQ = prefixQ.eq("attribute", attribute);
        }
        for (const tok of extraTokens) {
          const escapedTok = tok.replace(/[%_]/g, "\\$&");
          exactQ = exactQ.ilike("search_text", `%${escapedTok}%`);
          prefixQ = prefixQ.ilike("search_text", `%${escapedTok}%`);
        }

        const [{ data: exactRows }, { data: prefixRows }] = await Promise.all([exactQ, prefixQ]);
        const sortedExact = [...((exactRows ?? []) as CatalogItem[])].sort(compareCatalogBySurface);
        pushItems(sortedExact);

        const sortedPrefix = [...((prefixRows ?? []) as CatalogItem[])].sort((a, b) =>
          compareCatalogForQuery(a, b, upperCode)
        );
        pushItems(sortedPrefix);
      }

      if (merged.length < pageSize) {
        let fuzzyQ = supabase
          .from("product_catalog")
          .select(SELECT_COLUMNS)
          .eq("is_disabled", false)
          .order("sku", { ascending: true })
          .limit(fetchPool);

        if (stockableOnly) fuzzyQ = fuzzyQ.eq("is_stockable", true);
        if (nature && nature !== "ALL") fuzzyQ = applyNatureFilter(fuzzyQ, nature);
        if (attribute && attribute !== "ALL") fuzzyQ = fuzzyQ.eq("attribute", attribute);
        for (const tok of q.split(/\s+/).filter(Boolean)) {
          const escapedTok = tok.replace(/[%_]/g, "\\$&");
          fuzzyQ = fuzzyQ.ilike("search_text", `%${escapedTok}%`);
        }

        const { data: fuzzyRows } = await fuzzyQ;
        const sortedFuzzy = [...((fuzzyRows ?? []) as CatalogItem[])].sort((a, b) =>
          compareCatalogForQuery(a, b, upperCode)
        );
        pushItems(sortedFuzzy);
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
      } else if (material === "黑鐵製" || material === "鐵製") {
        // 黑鐵製與鐵製雙向綁定，杜絕漏撈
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
      if (q) {
        const { count: totalCount, error: countErr } = await applyNatureFilter(
          applyCommonFilters(
            supabase.from("product_catalog").select("id", { count: "exact", head: true })
          ),
          nature
        );

        if (countErr) {
          return NextResponse.json(
            {
              configured: true,
              items: [],
              total: 0,
              page,
              pageSize,
              elapsedMs: Date.now() - startedAt,
              error: countErr.message,
            } satisfies CatalogSearchResponse,
            { status: 500 }
          );
        }

        const total = totalCount ?? 0;
        // 總筆數適中（<= 800）時全量撈出跨頁統一依表面處理排序；超過 800 筆直接資料庫分頁，避免第 11 頁起空白
        if (total > 0 && total <= 800) {
          const { data, error } = await applyNatureFilter(
            applyCommonFilters(
              supabase.from("product_catalog").select(SELECT_COLUMNS)
            ),
            nature
          )
            .order("sku", { ascending: true })
            .limit(800);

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

          const sorted = [...((data ?? []) as CatalogItem[])].sort((a, b) =>
            compareCatalogForQuery(a, b, upperCode)
          );
          return NextResponse.json({
            configured: true,
            items: sorted.slice(from, to + 1),
            total,
            page,
            pageSize,
            elapsedMs: Date.now() - startedAt,
          } satisfies CatalogSearchResponse);
        }
      }

      const { data, count, error } = await applyNatureFilter(
        applyCommonFilters(
          supabase.from("product_catalog").select(SELECT_COLUMNS, { count: "exact" })
        ),
        nature
      )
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

      let sorted = [...((data ?? []) as CatalogItem[])].sort((a, b) =>
        compareCatalogForQuery(a, b, upperCode)
      );
      if (page === 1 && upperCode) {
        const { data: exactHit } = await applyNatureFilter(
          applyCommonFilters(
            supabase.from("product_catalog").select(SELECT_COLUMNS)
          ),
          nature
        )
          .ilike("sku", escapedCode)
          .limit(5);
        if (exactHit && exactHit.length > 0) {
          const exactItems = exactHit as CatalogItem[];
          const exactSkus = new Set(exactItems.map((x) => x.sku));
          sorted = [...exactItems, ...sorted.filter((x) => !exactSkus.has(x.sku))].slice(
            0,
            pageSize
          );
        }
      }
      return NextResponse.json({
        configured: true,
        items: sorted,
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

    // 有輸入關鍵字或產編且總筆數適中時，跨頁統一排序：
    // 若輸入為產編格式（如 AX1008A），優先以 4 層精準錨定排序（完全相符 → 前綴開頭 → 中段包含 → 規格命中），
    // 同層內仍維持性質順序與表面處理（陽極／原色優先、粉體烤漆排最後）
    const natureRankMap = new Map(orderedNatures.map((n, idx) => [n, idx]));
    if (q && total > 0 && total <= 800) {
      const allBuckets = await Promise.all(
        countResults
          .filter((b) => b.count > 0)
          .map(async (b) => {
            const { data, error } = await applyCommonFilters(
              supabase.from("product_catalog").select(SELECT_COLUMNS)
            )
              .eq("nature", b.nature)
              .order("sku", { ascending: true })
              .limit(800);
            if (error) throw error;
            return [...((data ?? []) as CatalogItem[])].sort(compareCatalogBySurface);
          })
      );
      const combined = upperCode
        ? allBuckets
            .flat()
            .sort((a, b) => compareCatalogForQuery(a, b, upperCode, natureRankMap))
        : allBuckets.flat();
      return NextResponse.json({
        configured: true,
        items: combined.slice(globalOffset, globalOffset + pageSize),
        total,
        page,
        pageSize,
        elapsedMs: Date.now() - startedAt,
      } satisfies CatalogSearchResponse);
    }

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
        return [...((data ?? []) as CatalogItem[])].sort(compareCatalogBySurface);
      })
    );

    let pagedItems = sliceResults.flat();
    if (page === 1 && upperCode) {
      const { data: exactHit } = await applyCommonFilters(
        supabase.from("product_catalog").select(SELECT_COLUMNS)
      )
        .ilike("sku", escapedCode)
        .limit(5);
      const visibleExact = ((exactHit ?? []) as CatalogItem[]).filter(
        (x) => !hiddenSet.has(x.nature)
      );
      if (visibleExact.length > 0) {
        const exactSkus = new Set(visibleExact.map((x) => x.sku));
        pagedItems = [...visibleExact, ...pagedItems.filter((x) => !exactSkus.has(x.sku))].slice(
          0,
          pageSize
        );
      }
    }

    return NextResponse.json({
      configured: true,
      items: pagedItems,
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
