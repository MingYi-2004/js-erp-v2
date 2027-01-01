import type { SupabaseClient } from "@supabase/supabase-js";
import type { BomComponentInfo } from "@/types/erp";

/**
 * 查詢單一產編是否為組合套件（例如線槽 A / A- → 槽體 B/B- ＋ 蓋板 C）
 * 若尚未建立 sku_bom_components 表或非套件，優雅回傳空陣列
 */
export async function getBomComponents(
  supabase: SupabaseClient,
  parentSku: string
): Promise<BomComponentInfo[]> {
  const sku = (parentSku || "").trim();
  if (!sku) return [];

  const { data: bomRows, error } = await supabase
    .from("sku_bom_components")
    .select("child_sku, qty_per_unit, component_role")
    .eq("parent_sku", sku)
    .order("component_role", { ascending: true });

  if (error || !Array.isArray(bomRows) || bomRows.length === 0) {
    return [];
  }

  const childSkus = bomRows.map((r) => String(r.child_sku));
  const { data: cats } = await supabase
    .from("product_catalog")
    .select("sku, spec_summary, unit, body_structure, cover_option")
    .in("sku", childSkus);

  const catMap = new Map<
    string,
    { spec_summary: string; unit: string; body_structure: string; cover_option: string }
  >();
  for (const c of cats ?? []) {
    catMap.set(c.sku, {
      spec_summary: c.spec_summary || "",
      unit: c.unit || "支",
      body_structure: c.body_structure || "",
      cover_option: c.cover_option || "",
    });
  }

  const roleOrder: Record<string, number> = { body: 1, cover: 2, bottom: 3, part: 4 };
  return bomRows
    .map((r) => {
      const cat = catMap.get(r.child_sku);
      return {
        child_sku: String(r.child_sku),
        qty_per_unit: Number(r.qty_per_unit) || 1,
        component_role: (r.component_role as BomComponentInfo["component_role"]) || "body",
        spec_summary: cat?.spec_summary || r.child_sku,
        unit: cat?.unit || "支",
        body_structure: cat?.body_structure || "",
        cover_option: cat?.cover_option || "",
      };
    })
    .sort((a, b) => (roleOrder[a.component_role] ?? 9) - (roleOrder[b.component_role] ?? 9));
}

/** 批次查詢多筆產編的 BOM 展開清單（供預扣建單／批次作業使用） */
export async function getBomMap(
  supabase: SupabaseClient,
  parentSkus: string[]
): Promise<Map<string, BomComponentInfo[]>> {
  const result = new Map<string, BomComponentInfo[]>();
  const uniqueSkus = Array.from(new Set(parentSkus.map((s) => s.trim()).filter(Boolean)));
  if (uniqueSkus.length === 0) return result;

  const { data: bomRows, error } = await supabase
    .from("sku_bom_components")
    .select("parent_sku, child_sku, qty_per_unit, component_role")
    .in("parent_sku", uniqueSkus);

  if (error || !Array.isArray(bomRows) || bomRows.length === 0) {
    return result;
  }

  const childSkus = Array.from(new Set(bomRows.map((r) => String(r.child_sku))));
  const { data: cats } = await supabase
    .from("product_catalog")
    .select("sku, spec_summary, unit, body_structure, cover_option")
    .in("sku", childSkus);

  const catMap = new Map<
    string,
    { spec_summary: string; unit: string; body_structure: string; cover_option: string }
  >();
  for (const c of cats ?? []) {
    catMap.set(c.sku, {
      spec_summary: c.spec_summary || "",
      unit: c.unit || "支",
      body_structure: c.body_structure || "",
      cover_option: c.cover_option || "",
    });
  }

  const roleOrder: Record<string, number> = { body: 1, cover: 2, bottom: 3, part: 4 };
  for (const r of bomRows) {
    const pSku = String(r.parent_sku);
    const cat = catMap.get(r.child_sku);
    const arr = result.get(pSku) ?? [];
    arr.push({
      child_sku: String(r.child_sku),
      qty_per_unit: Number(r.qty_per_unit) || 1,
      component_role: (r.component_role as BomComponentInfo["component_role"]) || "body",
      spec_summary: cat?.spec_summary || r.child_sku,
      unit: cat?.unit || "支",
      body_structure: cat?.body_structure || "",
      cover_option: cat?.cover_option || "",
    });
    result.set(pSku, arr);
  }

  for (const [k, list] of result.entries()) {
    list.sort((a, b) => (roleOrder[a.component_role] ?? 9) - (roleOrder[b.component_role] ?? 9));
    result.set(k, list);
  }
  return result;
}

const BOM_PARENT_CACHE_TTL_MS = 5 * 60 * 1000;
let bomParentCache: { set: Set<string>; expiresAt: number } | null = null;

/** 修改或改碼 SKU 後立即清除伺服器端 BOM 母產編快取 */
export function invalidateBomParentCache(): void {
  bomParentCache = null;
}

/** 取得全部組合套件母產編集合（附 5 分鐘快取，供盤點搜尋／匯出排除套件僅列單體用） */
export async function getAllBomParentSkuSet(
  supabase: SupabaseClient
): Promise<Set<string>> {
  const now = Date.now();
  if (bomParentCache && bomParentCache.expiresAt > now) {
    return bomParentCache.set;
  }
  const set = new Set<string>();
  const pageSize = 1000;
  for (let offset = 0; offset < 100000; offset += pageSize) {
    const { data, error } = await supabase
      .from("sku_bom_components")
      .select("parent_sku")
      .order("parent_sku", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error || !Array.isArray(data)) break;
    for (const row of data) {
      const p = String(row.parent_sku || "").trim();
      if (p) set.add(p);
    }
    if (data.length < pageSize) break;
  }
  bomParentCache = { set, expiresAt: now + BOM_PARENT_CACHE_TTL_MS };
  return set;
}

export interface BomParentLinkInfo {
  parent_sku: string;
  parent_spec_summary: string;
  parent_unit: string;
  qty_per_unit: number;
  component_role: string;
  sibling_skus: string[];
}

/**
 * 反向查詢：傳入單體產編（例：槽體 B 或蓋板 C），找出所有包含此單體的母套件 A 清單，
 * 並附上每個母套件 A 底下的全部配對單體（sibling_skus = [B, C]），供庫存排程／預扣聯動同框使用。
 */
export async function getBomParentsForChild(
  supabase: SupabaseClient,
  childSku: string
): Promise<BomParentLinkInfo[]> {
  const sku = (childSku || "").trim();
  if (!sku) return [];

  const { data: parentRows, error } = await supabase
    .from("sku_bom_components")
    .select("parent_sku, qty_per_unit, component_role")
    .eq("child_sku", sku);

  if (error || !Array.isArray(parentRows) || parentRows.length === 0) {
    return [];
  }

  const parentSkus = Array.from(
    new Set(parentRows.map((r) => String(r.parent_sku || "").trim()).filter(Boolean))
  );
  if (parentSkus.length === 0) return [];

  const [siblingsRes, catsRes] = await Promise.all([
    supabase
      .from("sku_bom_components")
      .select("parent_sku, child_sku, component_role")
      .in("parent_sku", parentSkus),
    supabase
      .from("product_catalog")
      .select("sku, spec_summary, unit")
      .in("sku", parentSkus),
  ]);

  const roleOrder: Record<string, number> = { body: 1, cover: 2, bottom: 3, part: 4 };
  const siblingsByParent = new Map<string, Array<{ sku: string; role: string }>>();
  for (const r of siblingsRes.data ?? []) {
    const p = String(r.parent_sku || "").trim();
    const c = String(r.child_sku || "").trim();
    if (!p || !c) continue;
    const list = siblingsByParent.get(p) ?? [];
    list.push({ sku: c, role: String(r.component_role || "body") });
    siblingsByParent.set(p, list);
  }

  const catMap = new Map<string, { spec_summary: string; unit: string }>();
  for (const c of catsRes.data ?? []) {
    catMap.set(String(c.sku), {
      spec_summary: String(c.spec_summary || ""),
      unit: String(c.unit || "支"),
    });
  }

  return parentRows.map((r) => {
    const pSku = String(r.parent_sku || "").trim();
    const sibs = (siblingsByParent.get(pSku) ?? [])
      .sort((a, b) => (roleOrder[a.role] ?? 9) - (roleOrder[b.role] ?? 9))
      .map((x) => x.sku);
    const cat = catMap.get(pSku);
    return {
      parent_sku: pSku,
      parent_spec_summary: cat?.spec_summary || pSku,
      parent_unit: cat?.unit || "支",
      qty_per_unit: Number(r.qty_per_unit) || 1,
      component_role: String(r.component_role || "body"),
      sibling_skus: sibs.length > 0 ? sibs : [sku],
    };
  });
}

/**
 * 查詢單體產編中屬於「槽體 (body)」者對應的「蓋板 (cover)」單體產編清單（單向 body → cover[]）。
 * 供廠房庫存點選槽體時，同步以淡藍色標示對應共用蓋板；點選蓋板本身不反向連動槽體。
 */
export async function getBodyToCoverMap(
  supabase: SupabaseClient,
  skus: string[]
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  const uniqueSkus = Array.from(new Set(skus.map((s) => s.trim()).filter(Boolean)));
  if (uniqueSkus.length === 0) return result;

  const bodyLinks: Array<{ parent_sku: string; child_sku: string }> = [];
  for (let i = 0; i < uniqueSkus.length; i += 200) {
    const chunk = uniqueSkus.slice(i, i + 200);
    const { data, error } = await supabase
      .from("sku_bom_components")
      .select("parent_sku, child_sku")
      .in("child_sku", chunk)
      .eq("component_role", "body");
    if (error) return result;
    for (const r of data ?? []) {
      const p = String(r.parent_sku || "").trim();
      const c = String(r.child_sku || "").trim();
      if (p && c) bodyLinks.push({ parent_sku: p, child_sku: c });
    }
  }

  if (bodyLinks.length === 0) return result;

  const parentSkus = Array.from(new Set(bodyLinks.map((x) => x.parent_sku)));
  const coversByParent = new Map<string, string[]>();
  for (let i = 0; i < parentSkus.length; i += 200) {
    const chunk = parentSkus.slice(i, i + 200);
    const { data, error } = await supabase
      .from("sku_bom_components")
      .select("parent_sku, child_sku")
      .in("parent_sku", chunk)
      .eq("component_role", "cover");
    if (error) return result;
    for (const r of data ?? []) {
      const p = String(r.parent_sku || "").trim();
      const c = String(r.child_sku || "").trim();
      if (!p || !c) continue;
      const list = coversByParent.get(p) ?? [];
      if (!list.includes(c)) list.push(c);
      coversByParent.set(p, list);
    }
  }

  for (const link of bodyLinks) {
    const covers = coversByParent.get(link.parent_sku);
    if (!covers || covers.length === 0) continue;
    const existing = result.get(link.child_sku) ?? [];
    for (const cov of covers) {
      if (!existing.includes(cov)) existing.push(cov);
    }
    result.set(link.child_sku, existing);
  }

  return result;
}
