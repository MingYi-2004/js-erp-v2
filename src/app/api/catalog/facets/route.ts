import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";

const MATERIAL_ORDER = ["鋁製", "鐵製", "鍍鋅製", "不鏽鋼製", "銅製", "其他", "-"];
const ATTR_ORDER = ["主體", "另件", "配件", "其他", "-"];

interface FacetTuple {
  nature: string;
  attr: string;
  mat: string;
  w1: string;
  h: string;
  thick: string;
  stockable: boolean;
}

// 伺服器端輕量級快取（若尚未在 Supabase 執行 002 RPC，仍能 100% 即時動態交叉篩選！）
let cachedTuples: FacetTuple[] | null = null;
let cacheLoadedAt = 0;
const CACHE_TTL_MS = 10 * 60 * 1000;

function normalizeMaterialGroup(raw: string): string {
  const m = raw.trim();
  if (!m) return "-";
  if (m === "鐵製" || m === "黑鐵製") return "鐵製";
  if (m === "鋁製" || m === "鍍鋅製" || m === "不鏽鋼製" || m === "銅製") return m;
  return "其他";
}

function sortByFixedOrder(arr: string[], order: string[]): string[] {
  return [...arr].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b, "zh-Hant");
  });
}

function sortNumericLabels(arr: string[]): string[] {
  const extractNum = (s: string): number | null => {
    if (s === "-") return -1;
    const m = s.match(/^(?:N=)?(\d+(?:\.\d+)?)/i);
    return m ? Number(m[1]) : null;
  };
  return [...arr].sort((a, b) => {
    const na = extractNum(a);
    const nb = extractNum(b);
    if (na !== null && nb !== null && na !== nb) return na - nb;
    if (na !== null && nb === null) return -1;
    if (na === null && nb !== null) return 1;
    return a.localeCompare(b, "zh-Hant");
  });
}

async function loadTupleCache(): Promise<FacetTuple[]> {
  if (cachedTuples && Date.now() - cacheLoadedAt < CACHE_TTL_MS) {
    return cachedTuples;
  }
  const supabase = getSupabaseServerClient();
  const seen = new Set<string>();
  const tuples: FacetTuple[] = [];
  const PAGE = 1000;

  // 取得總筆數後平行分批讀取輕量 6 欄，去重壓縮成約 1,500 筆組合
  const { count } = await supabase
    .from("product_catalog")
    .select("id", { count: "exact", head: true })
    .eq("is_disabled", false);

  const total = count ?? 0;
  const pages = Math.ceil(total / PAGE);
  const CONCURRENCY = 8;

  for (let start = 0; start < pages; start += CONCURRENCY) {
    const batch = Array.from(
      { length: Math.min(CONCURRENCY, pages - start) },
      (_, k) => start + k
    );
    const results = await Promise.all(
      batch.map((p) =>
        supabase
          .from("product_catalog")
          .select("nature, attribute, material, w1_label, h_label, body_thickness, is_stockable")
          .eq("is_disabled", false)
          .range(p * PAGE, p * PAGE + PAGE - 1)
      )
    );
    for (const res of results) {
      for (const r of res.data ?? []) {
        const tuple: FacetTuple = {
          nature: r.nature || "其他",
          attr: r.attribute || "-",
          mat: normalizeMaterialGroup(r.material || ""),
          w1: r.w1_label || "-",
          h: r.h_label || "-",
          thick: r.body_thickness || "-",
          stockable: Boolean(r.is_stockable),
        };
        const key = `${tuple.nature}|${tuple.attr}|${tuple.mat}|${tuple.w1}|${tuple.h}|${tuple.thick}|${tuple.stockable ? 1 : 0}`;
        if (!seen.has(key)) {
          seen.add(key);
          tuples.push(tuple);
        }
      }
    }
  }

  cachedTuples = tuples;
  cacheLoadedAt = Date.now();
  return tuples;
}

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({
      dynamic: false,
      attributes: ["主體", "另件", "配件", "其他"],
      materials: ["鋁製", "鐵製", "鍍鋅製", "不鏽鋼製", "銅製", "其他"],
      w1List: [],
      hList: [],
      thickList: [],
    });
  }

  const { searchParams } = new URL(req.url);
  const nature = (searchParams.get("nature") || "").trim() || null;
  const hiddenRaw = (searchParams.get("hiddenNatures") || "").trim();
  const hiddenNatures = hiddenRaw
    ? hiddenRaw.split(",").map((s) => s.trim()).filter(Boolean)
    : [];
  const attribute = (searchParams.get("attribute") || "").trim() || null;
  const material = (searchParams.get("material") || "").trim() || null;
  const w1 = (searchParams.get("w1") || "").trim() || null;
  const h = (searchParams.get("h") || "").trim() || null;
  const bodyThickness = (searchParams.get("bodyThickness") || "").trim() || null;
  const stockableOnly = searchParams.get("stockableOnly") !== "false";

  try {
    const supabase = getSupabaseServerClient();

    // 優先使用 PostgreSQL RPC（最快 ~20ms）
    const { data, error } = await supabase.rpc("get_catalog_facets", {
      p_nature: nature,
      p_hidden_natures: hiddenNatures.length > 0 ? hiddenNatures : null,
      p_attribute: attribute,
      p_material: material,
      p_w1: w1,
      p_h: h,
      p_body_thickness: bodyThickness,
      p_stockable_only: stockableOnly,
    });

    if (!error && data) {
      const raw = data as {
        attributes?: string[];
        materials?: string[];
        w1List?: string[];
        hList?: string[];
        thickList?: string[];
      };
      return NextResponse.json({
        dynamic: true,
        attributes: sortByFixedOrder(raw.attributes ?? [], ATTR_ORDER),
        materials: sortByFixedOrder(raw.materials ?? [], MATERIAL_ORDER),
        w1List: sortNumericLabels(raw.w1List ?? []),
        hList: sortNumericLabels(raw.hList ?? []),
        thickList: sortNumericLabels(raw.thickList ?? []),
      });
    }

    // 若尚未執行 002 SQL，自動改用伺服器端壓縮快取即時交叉計算（同樣 100% 精準動態！）
    const tuples = await loadTupleCache();
    const hiddenSet = new Set(hiddenNatures);
    const base = tuples.filter((t) => {
      if (stockableOnly && !t.stockable) return false;
      if (nature) {
        if (t.nature !== nature) return false;
      } else if (hiddenSet.has(t.nature)) {
        return false;
      }
      return true;
    });

    const attrSet = new Set<string>();
    const matSet = new Set<string>();
    const w1Set = new Set<string>();
    const hSet = new Set<string>();
    const thickSet = new Set<string>();

    for (const t of base) {
      const matchAttr = !attribute || t.attr === attribute;
      const matchMat = !material || t.mat === material;
      const matchW1 = !w1 || t.w1 === w1;
      const matchH = !h || t.h === h;
      const matchThick = !bodyThickness || t.thick === bodyThickness;

      if (matchMat && matchW1 && matchH && matchThick) attrSet.add(t.attr);
      if (matchAttr && matchW1 && matchH && matchThick) matSet.add(t.mat);
      if (matchAttr && matchMat && matchH && matchThick) w1Set.add(t.w1);
      if (matchAttr && matchMat && matchW1 && matchThick) hSet.add(t.h);
      if (matchAttr && matchMat && matchW1 && matchH) thickSet.add(t.thick);
    }

    return NextResponse.json({
      dynamic: true,
      attributes: sortByFixedOrder(Array.from(attrSet), ATTR_ORDER),
      materials: sortByFixedOrder(Array.from(matSet), MATERIAL_ORDER),
      w1List: sortNumericLabels(Array.from(w1Set)),
      hList: sortNumericLabels(Array.from(hSet)),
      thickList: sortNumericLabels(Array.from(thickSet)),
    });
  } catch {
    return NextResponse.json({
      dynamic: false,
      attributes: ["主體", "另件", "配件", "其他"],
      materials: ["鋁製", "鐵製", "鍍鋅製", "不鏽鋼製", "銅製", "其他"],
      w1List: [],
      hList: [],
      thickList: [],
    });
  }
}
