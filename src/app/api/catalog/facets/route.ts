import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";

const MATERIAL_ORDER = ["鋁製", "黑鐵製", "鍍鋅製", "不鏽鋼製", "銅製", "其他", "-"];
const ATTR_ORDER = ["直式主體", "彎頭", "另件", "配件", "板料", "其他", "-"];
const FORM_ORDER = [
  "直式",
  "水平L型",
  "水平T型",
  "水平X型",
  "水平45°L型",
  "垂直D型",
  "垂直U型",
  "垂直45°D型",
  "垂直45°U型",
  "N型",
  "異T型",
  "偏左大小頭",
  "置中大小頭",
  "偏右大小頭",
];
const BODY_STRUCT_ORDER = [
  "槽體",
  "沖孔槽體",
  "無底板",
  "附密閉底板",
  "附沖孔底板",
  "單出密閉底板",
  "單出沖孔底板",
  "無",
  "-",
];
const COVER_ORDER = ["附蓋板", "無蓋板", "單出蓋板", "-"];
const SURFACE_ORDER = ["陽極處理", "粉體烤漆", "熱浸鍍鋅", "毛料", "-"];
const SPACING_ORDER = ["300mm", "250mm", "200mm", "-"];

interface FacetTuple {
  nature: string;
  attr: string;
  mat: string;
  w1: string;
  h: string;
  thick: string;
  form: string;
  bodyStruct: string;
  coverOpt: string;
  surface: string;
  spacing: string;
  stockable: boolean;
}

let cachedTuples: FacetTuple[] | null = null;
let cacheLoadedAt = 0;
const CACHE_TTL_MS = 10 * 60 * 1000;

function normalizeMaterialGroup(raw: string): string {
  const m = raw.trim();
  if (!m) return "-";
  if (m === "鐵製" || m === "黑鐵製") return "黑鐵製";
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

async function loadTupleCache(forceRefresh = false): Promise<FacetTuple[]> {
  if (!forceRefresh && cachedTuples && Date.now() - cacheLoadedAt < CACHE_TTL_MS) {
    return cachedTuples;
  }
  const supabase = getSupabaseServerClient();
  const seen = new Set<string>();
  const tuples: FacetTuple[] = [];
  const PAGE = 1000;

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
          .select(
            "nature, attribute, material, w1_label, h_label, body_thickness, form_type, body_structure, cover_option, surface_treatment, rung_spacing, is_stockable"
          )
          .eq("is_disabled", false)
          .order("id", { ascending: true })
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
          form: r.form_type || "-",
          bodyStruct: r.body_structure || "-",
          coverOpt: r.cover_option || "-",
          surface: r.surface_treatment && r.surface_treatment !== "" ? r.surface_treatment : "-",
          spacing: r.rung_spacing || "-",
          stockable: Boolean(r.is_stockable),
        };
        const key = `${tuple.nature}|${tuple.attr}|${tuple.mat}|${tuple.w1}|${tuple.h}|${tuple.thick}|${tuple.form}|${tuple.bodyStruct}|${tuple.coverOpt}|${tuple.surface}|${tuple.spacing}|${tuple.stockable ? 1 : 0}`;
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
      attributes: ["直式主體", "彎頭", "另件", "配件", "板料", "其他"],
      materials: ["鋁製", "黑鐵製", "鍍鋅製", "不鏽鋼製", "銅製", "其他"],
      w1List: [],
      hList: [],
      thickList: [],
      formTypes: [],
      bodyStructures: [],
      coverOptions: [],
      surfaces: [],
      rungSpacings: [],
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
  const formType = (searchParams.get("formType") || "").trim() || null;
  const bodyStructure = (searchParams.get("bodyStructure") || "").trim() || null;
  const coverOption = (searchParams.get("coverOption") || "").trim() || null;
  const surface = (searchParams.get("surface") || "").trim() || null;
  const rungSpacing = (searchParams.get("rungSpacing") || "").trim() || null;
  const stockableOnly = searchParams.get("stockableOnly") !== "false";
  const forceRefresh = searchParams.get("refresh") === "true";

  try {
    const tuples = await loadTupleCache(forceRefresh);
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
    const formSet = new Set<string>();
    const bodyStructSet = new Set<string>();
    const coverSet = new Set<string>();
    const surfaceSet = new Set<string>();
    const spacingSet = new Set<string>();

    for (const t of base) {
      const mAttr = !attribute || t.attr === attribute;
      const mMat = !material || t.mat === material;
      const mW1 = !w1 || t.w1 === w1;
      const mH = !h || t.h === h;
      const mThick = !bodyThickness || t.thick === bodyThickness;
      const mForm = !formType || t.form === formType;
      const mBody = !bodyStructure || t.bodyStruct === bodyStructure;
      const mCover = !coverOption || t.coverOpt === coverOption;
      const mSurf = !surface || t.surface === surface;
      const mSpace = !rungSpacing || t.spacing === rungSpacing;

      if (mMat && mW1 && mH && mThick && mForm && mBody && mCover && mSurf && mSpace) attrSet.add(t.attr);
      if (mAttr && mW1 && mH && mThick && mForm && mBody && mCover && mSurf && mSpace) matSet.add(t.mat);
      if (mAttr && mMat && mH && mThick && mForm && mBody && mCover && mSurf && mSpace) w1Set.add(t.w1);
      if (mAttr && mMat && mW1 && mThick && mForm && mBody && mCover && mSurf && mSpace) hSet.add(t.h);
      if (mAttr && mMat && mW1 && mH && mForm && mBody && mCover && mSurf && mSpace) thickSet.add(t.thick);
      if (mAttr && mMat && mW1 && mH && mThick && mBody && mCover && mSurf && mSpace && t.form !== "-") formSet.add(t.form);
      if (mAttr && mMat && mW1 && mH && mThick && mForm && mCover && mSurf && mSpace && t.bodyStruct !== "-") bodyStructSet.add(t.bodyStruct);
      if (mAttr && mMat && mW1 && mH && mThick && mForm && mBody && mSurf && mSpace && t.coverOpt !== "-") coverSet.add(t.coverOpt);
      if (mAttr && mMat && mW1 && mH && mThick && mForm && mBody && mCover && mSpace) surfaceSet.add(t.surface);
      if (mAttr && mMat && mW1 && mH && mThick && mForm && mBody && mCover && mSurf && t.spacing !== "-") spacingSet.add(t.spacing);
    }

    return NextResponse.json({
      dynamic: true,
      attributes: sortByFixedOrder(Array.from(attrSet), ATTR_ORDER),
      materials: sortByFixedOrder(Array.from(matSet), MATERIAL_ORDER),
      w1List: sortNumericLabels(Array.from(w1Set)),
      hList: sortNumericLabels(Array.from(hSet)),
      thickList: sortNumericLabels(Array.from(thickSet)),
      formTypes: sortByFixedOrder(Array.from(formSet), FORM_ORDER),
      bodyStructures: sortByFixedOrder(Array.from(bodyStructSet), BODY_STRUCT_ORDER),
      coverOptions: sortByFixedOrder(Array.from(coverSet), COVER_ORDER),
      surfaces: sortByFixedOrder(Array.from(surfaceSet), SURFACE_ORDER),
      rungSpacings: sortByFixedOrder(Array.from(spacingSet), SPACING_ORDER),
    });
  } catch {
    return NextResponse.json({
      dynamic: false,
      attributes: ["直式主體", "彎頭", "另件", "配件", "板料", "其他"],
      materials: ["鋁製", "黑鐵製", "鍍鋅製", "不鏽鋼製", "銅製", "其他"],
      w1List: [],
      hList: [],
      thickList: [],
      formTypes: [],
      bodyStructures: [],
      coverOptions: [],
      surfaces: [],
      rungSpacings: [],
    });
  }
}
