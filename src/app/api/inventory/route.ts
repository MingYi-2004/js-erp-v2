import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  fetchAllSupabaseRows,
  getActiveSiteSets,
  requireStaff,
  requireStaffPerm,
} from "@/lib/serverAuth";
import { getBomComponents } from "@/lib/bom";
import type {
  ActiveInventoryItem,
  BomComponentInfo,
  CustomInventoryItem,
  InventoryBalanceRow,
  SiteCode,
} from "@/types/erp";

const ALL_NATURES_FALLBACK = ["通用", "線槽", "線架", "燈槽", "原料", "地板插座", "其他"];

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [], total: 0 });
  }

  const { searchParams } = new URL(req.url);
  const singleSku = (searchParams.get("sku") || "").trim();
  const natureOrderRaw = (searchParams.get("natureOrder") || "").trim();
  const hiddenRaw = (searchParams.get("hiddenNatures") || "").trim();
  const hiddenSet = new Set(
    hiddenRaw ? hiddenRaw.split(",").map((s) => s.trim()).filter(Boolean) : []
  );
  const q = (searchParams.get("q") || "").trim().toLowerCase();
  const siteFilter = (searchParams.get("site") || "").trim() as SiteCode | "";
  const alertOnly = searchParams.get("alertOnly") === "true";

  try {
    const supabase = getSupabaseServerClient();

    // 單筆 SKU 即時查詢（供型錄查料右側詳情卡使用；若為線槽組合套件 A/A-，自動帶出槽體與蓋板即時庫存）
    if (singleSku) {
      const bomList = await getBomComponents(supabase, singleSku);
      const isBomKit = bomList.length > 0;

      if (isBomKit) {
        const childSkus = bomList.map((b) => b.child_sku);
        const [childBalRes, childResRes, poRes, customVarRes] = await Promise.all([
          supabase.from("inventory_balances").select("*").in("sku", childSkus),
          supabase
            .from("reservations")
            .select("*")
            .in("sku", childSkus)
            .eq("is_voided", false)
            .gt("remaining_qty", 0)
            .order("due_date", { ascending: true }),
          supabase
            .from("purchase_orders")
            .select("id, po_no, supplier_name, ordered_qty, received_qty, due_date, is_confirmed")
            .in("sku", [singleSku, ...childSkus])
            .eq("is_voided", false)
            .eq("is_closed", false)
            .order("due_date", { ascending: true }),
          supabase
            .from("custom_inventory_items")
            .select("*")
            .in("base_sku", [singleSku, ...childSkus])
            .gt("total_qty", 0)
            .order("remark_label", { ascending: true }),
        ]);

        const allChildBals = (childBalRes.data ?? []) as InventoryBalanceRow[];
        const allChildRes = childResRes.data ?? [];
        const pendingPos = (poRes.data ?? []).filter(
          (p) => (p.received_qty ?? 0) < (p.ordered_qty ?? 0)
        );

        const allSiteKeys = new Set<string>(["JS1", "JSH", "W3"]);
        for (const b of allChildBals) allSiteKeys.add(b.site_code);
        for (const r of allChildRes) if (r.site_code) allSiteKeys.add(r.site_code);

        const enrichedBom: BomComponentInfo[] = bomList.map((comp) => {
          const bals = allChildBals.filter((b) => b.sku === comp.child_sku);
          const ress = allChildRes.filter((r) => r.sku === comp.child_sku);
          const siteQ: Record<string, number> = {};
          const siteResQ: Record<string, number> = {};
          let totalOh = 0;
          for (const b of bals) {
            siteQ[b.site_code] = (siteQ[b.site_code] ?? 0) + b.on_hand_qty;
            totalOh += b.on_hand_qty;
          }
          for (const r of ress) {
            if (r.site_code) {
              siteResQ[r.site_code] = (siteResQ[r.site_code] ?? 0) + (r.remaining_qty || 0);
            }
          }
          const siteAvailQ: Record<string, number> = {};
          for (const sc of allSiteKeys) {
            siteAvailQ[sc] = (siteQ[sc] ?? 0) - (siteResQ[sc] ?? 0);
          }
          const resQ = ress.reduce((s, r) => s + (r.remaining_qty || 0), 0);
          return {
            ...comp,
            site_quantities: siteQ,
            site_available_quantities: siteAvailQ,
            total_on_hand: totalOh,
            reserved_qty: resQ,
            available_qty: totalOh - resQ,
          } as BomComponentInfo & { site_available_quantities: Record<string, number> };
        });

        // 成套可配數 = min(各子件可用數 / qty_per_unit)
        const siteQuantities: Record<string, number> = {};
        const siteAvailableQuantities: Record<string, number> = {};
        for (const sc of allSiteKeys) {
          siteQuantities[sc] = Math.min(
            ...enrichedBom.map((c) => Math.floor((c.site_quantities?.[sc] ?? 0) / c.qty_per_unit))
          );
          siteAvailableQuantities[sc] = Math.min(
            ...enrichedBom.map((c) => {
              const av = (c as { site_available_quantities?: Record<string, number> })
                .site_available_quantities?.[sc] ?? 0;
              return Math.floor(av / c.qty_per_unit);
            })
          );
        }
        const totalOnHand = Math.min(
          ...enrichedBom.map((c) => Math.floor((c.total_on_hand ?? 0) / c.qty_per_unit))
        );
        const availableQty = Math.min(
          ...enrichedBom.map((c) => Math.floor((c.available_qty ?? 0) / c.qty_per_unit))
        );
        const reservedQty = Math.max(...enrichedBom.map((c) => c.reserved_qty ?? 0));
        const inTransitQty = pendingPos.reduce(
          (s, p) => s + Math.max(0, (p.ordered_qty || 0) - (p.received_qty || 0)),
          0
        );

        return NextResponse.json({
          sku: singleSku,
          is_bom_kit: true,
          bom_components: enrichedBom,
          js1_qty: siteQuantities.JS1 ?? 0,
          jsh_qty: siteQuantities.JSH ?? 0,
          w3_qty: siteQuantities.W3 ?? 0,
          site_quantities: siteQuantities,
          site_available_quantities: siteAvailableQuantities,
          total_on_hand: totalOnHand,
          safety_stock: 0,
          reserved_qty: reservedQty,
          available_qty: availableQty,
          in_transit_qty: inTransitQty,
          balances: allChildBals,
          reservations: allChildRes,
          pending_pos: pendingPos,
          custom_variants: customVarRes.error
            ? []
            : ((customVarRes.data ?? []) as CustomInventoryItem[]),
        });
      }

      const [balRes, resRes, poRes, customVarRes] = await Promise.all([
        supabase.from("inventory_balances").select("*").eq("sku", singleSku),
        supabase
          .from("reservations")
          .select("*")
          .eq("sku", singleSku)
          .eq("is_voided", false)
          .gt("remaining_qty", 0)
          .order("due_date", { ascending: true }),
        supabase
          .from("purchase_orders")
          .select("id, po_no, supplier_name, ordered_qty, received_qty, due_date, is_confirmed")
          .eq("sku", singleSku)
          .eq("is_voided", false)
          .eq("is_closed", false)
          .order("due_date", { ascending: true }),
        supabase
          .from("custom_inventory_items")
          .select("*")
          .eq("base_sku", singleSku)
          .gt("total_qty", 0)
          .order("remark_label", { ascending: true }),
      ]);

      const balances = (balRes.data ?? []) as InventoryBalanceRow[];
      const activeReservations = resRes.data ?? [];
      const pendingPos = (poRes.data ?? []).filter(
        (p) => (p.received_qty ?? 0) < (p.ordered_qty ?? 0)
      );
      const siteQuantities: Record<string, number> = {};
      const siteReservedQuantities: Record<string, number> = {};
      let safety = 0;
      let totalOnHand = 0;
      for (const b of balances) {
        siteQuantities[b.site_code] = (siteQuantities[b.site_code] ?? 0) + b.on_hand_qty;
        totalOnHand += b.on_hand_qty;
        if (b.safety_stock > safety) safety = b.safety_stock;
      }
      for (const r of activeReservations) {
        if (r.site_code) {
          siteReservedQuantities[r.site_code] =
            (siteReservedQuantities[r.site_code] ?? 0) + (r.remaining_qty || 0);
        }
      }
      const siteAvailableQuantities: Record<string, number> = {};
      const singleSiteKeys = new Set<string>([
        "JS1",
        "JSH",
        "W3",
        ...Object.keys(siteQuantities),
        ...Object.keys(siteReservedQuantities),
      ]);
      for (const sc of singleSiteKeys) {
        siteAvailableQuantities[sc] =
          (siteQuantities[sc] ?? 0) - (siteReservedQuantities[sc] ?? 0);
      }
      const js1 = siteQuantities.JS1 ?? 0;
      const jsh = siteQuantities.JSH ?? 0;
      const w3 = siteQuantities.W3 ?? 0;
      const reservedQty = activeReservations.reduce((s, r) => s + (r.remaining_qty || 0), 0);
      const inTransitQty = pendingPos.reduce(
        (s, p) => s + Math.max(0, (p.ordered_qty || 0) - (p.received_qty || 0)),
        0
      );

      return NextResponse.json({
        sku: singleSku,
        js1_qty: js1,
        jsh_qty: jsh,
        w3_qty: w3,
        site_quantities: siteQuantities,
        site_available_quantities: siteAvailableQuantities,
        total_on_hand: totalOnHand,
        safety_stock: safety,
        reserved_qty: reservedQty,
        available_qty: totalOnHand - reservedQty,
        in_transit_qty: inTransitQty,
        balances,
        reservations: activeReservations,
        pending_pos: pendingPos,
        custom_variants: customVarRes.error
          ? []
          : ((customVarRes.data ?? []) as CustomInventoryItem[]),
      });
    }

    // 活躍品項總覽：分頁完整撈取（突破 Supabase 預設 1,000 筆靜默截斷限制）
    const [balRes, resRes, poRes, schedRes] = await Promise.all([
      fetchAllSupabaseRows<InventoryBalanceRow>((from, to) =>
        supabase
          .from("inventory_balances")
          .select("*")
          .or("on_hand_qty.neq.0,safety_stock.gt.0")
          .order("id", { ascending: true })
          .range(from, to)
      ),
      fetchAllSupabaseRows<{ sku: string; site_code: string; remaining_qty: number }>((from, to) =>
        supabase
          .from("reservations")
          .select("sku, site_code, remaining_qty")
          .eq("is_voided", false)
          .gt("remaining_qty", 0)
          .order("id", { ascending: true })
          .range(from, to)
      ),
      fetchAllSupabaseRows<{ sku: string; ordered_qty: number; received_qty: number }>((from, to) =>
        supabase
          .from("purchase_orders")
          .select("sku, ordered_qty, received_qty")
          .eq("is_voided", false)
          .eq("is_closed", false)
          .order("id", { ascending: true })
          .range(from, to)
      ),
      fetchAllSupabaseRows<{
        sku: string;
        factory_code: string;
        main_qty: number;
        part_qty: number;
      }>((from, to) =>
        supabase
          .from("production_schedules")
          .select("sku, factory_code, main_qty, part_qty")
          .eq("is_voided", false)
          .neq("status", "已完成")
          .neq("sku", "")
          .order("id", { ascending: true })
          .range(from, to)
      ),
    ]);

    if (balRes.error) throw new Error(balRes.error.message);
    if (resRes.error) throw new Error(resRes.error.message);

    const balances = (balRes.data ?? []) as InventoryBalanceRow[];
    const activeReservations = resRes.data ?? [];
    const activePos = poRes.error ? [] : (poRes.data ?? []);
    // 若尚未執行 003 migration 無 sku 欄位，優雅略過
    const activeScheds = schedRes.error ? [] : (schedRes.data ?? []);

    const activeSkuSet = new Set<string>();
    for (const b of balances) activeSkuSet.add(b.sku);
    for (const r of activeReservations) activeSkuSet.add(r.sku);
    for (const p of activePos) {
      if ((p.ordered_qty ?? 0) > (p.received_qty ?? 0)) activeSkuSet.add(p.sku);
    }
    for (const s of activeScheds) {
      if (s.sku) activeSkuSet.add(s.sku);
    }

    const activeSkus = Array.from(activeSkuSet);
    if (activeSkus.length === 0) {
      return NextResponse.json({ items: [], total: 0 });
    }

    // 批次補齊型錄規格
    const catalogMap = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < activeSkus.length; i += 200) {
      const chunk = activeSkus.slice(i, i + 200);
      const { data: catRows, error: catErr } = await supabase
        .from("product_catalog")
        .select(
          "sku, nature, attribute, material, w1_label, w1_mm, h_label, form_type, body_structure, cover_option, rung_spacing, surface_treatment, body_thickness, spec_summary, unit, default_supplier"
        )
        .in("sku", chunk);
      if (catErr) throw catErr;
      for (const c of catRows ?? []) {
        catalogMap.set(c.sku, c);
      }
    }

    const balBySku = new Map<string, InventoryBalanceRow[]>();
    for (const b of balances) {
      const list = balBySku.get(b.sku) ?? [];
      list.push(b);
      balBySku.set(b.sku, list);
    }

    const resBySku = new Map<string, number>();
    const resBySkuSite = new Map<string, Record<string, number>>();
    for (const r of activeReservations) {
      const rem = r.remaining_qty || 0;
      resBySku.set(r.sku, (resBySku.get(r.sku) ?? 0) + rem);
      if (r.site_code) {
        const mapSite = resBySkuSite.get(r.sku) ?? {};
        mapSite[r.site_code] = (mapSite[r.site_code] ?? 0) + rem;
        resBySkuSite.set(r.sku, mapSite);
      }
    }

    const poBySku = new Map<string, number>();
    for (const p of activePos) {
      const rem = Math.max(0, (p.ordered_qty || 0) - (p.received_qty || 0));
      if (rem > 0) poBySku.set(p.sku, (poBySku.get(p.sku) ?? 0) + rem);
    }

    const js1SchedBySku = new Map<string, number>();
    const jshSchedBySku = new Map<string, number>();
    const schedBySkuSite = new Map<string, Record<string, number>>();
    for (const s of activeScheds) {
      if (!s.sku) continue;
      const qVal = (s.main_qty || 0) + (s.part_qty || 0);
      const fc = String(s.factory_code || "").trim().toUpperCase();
      if (fc) {
        const curMap = schedBySkuSite.get(s.sku) ?? {};
        curMap[fc] = (curMap[fc] ?? 0) + qVal;
        schedBySkuSite.set(s.sku, curMap);
      }
      if (fc === "JS1") {
        js1SchedBySku.set(s.sku, (js1SchedBySku.get(s.sku) ?? 0) + qVal);
      } else if (fc === "JSH") {
        jshSchedBySku.set(s.sku, (jshSchedBySku.get(s.sku) ?? 0) + qVal);
      }
    }

    const items: ActiveInventoryItem[] = [];
    for (const sku of activeSkus) {
      const cat = catalogMap.get(sku);
      if (!cat) continue;
      const nature = String(cat.nature || "其他");
      if (hiddenSet.has(nature)) continue;

      const skuBalances = balBySku.get(sku) ?? [];
      const siteQuantities: Record<string, number> = {};
      let safety = 0;
      let totalOnHand = 0;
      for (const b of skuBalances) {
        siteQuantities[b.site_code] = (siteQuantities[b.site_code] ?? 0) + b.on_hand_qty;
        totalOnHand += b.on_hand_qty;
        if (b.safety_stock > safety) safety = b.safety_stock;
      }
      const siteResMap = resBySkuSite.get(sku) ?? {};
      const siteAvailableQuantities: Record<string, number> = {};
      const allRowSites = new Set<string>([
        "JS1",
        "JSH",
        "W3",
        ...Object.keys(siteQuantities),
        ...Object.keys(siteResMap),
      ]);
      for (const sc of allRowSites) {
        siteAvailableQuantities[sc] = (siteQuantities[sc] ?? 0) - (siteResMap[sc] ?? 0);
      }
      const js1 = siteQuantities.JS1 ?? 0;
      const jsh = siteQuantities.JSH ?? 0;
      const w3 = siteQuantities.W3 ?? 0;

      if (
        siteFilter &&
        (siteQuantities[siteFilter] ?? 0) === 0 &&
        (siteAvailableQuantities[siteFilter] ?? 0) === 0
      ) {
        continue;
      }

      const reservedQty = resBySku.get(sku) ?? 0;
      const availableQty = totalOnHand - reservedQty;

      let alertLevel: "red" | "yellow" | "ok" = "ok";
      if (totalOnHand < 0 || (safety > 0 && totalOnHand < safety)) {
        alertLevel = "red";
      } else if (availableQty < 0 || (safety > 0 && availableQty < safety)) {
        alertLevel = "yellow";
      }

      if (alertOnly && alertLevel === "ok") continue;

      const specSummary = String(cat.spec_summary || "");
      if (q) {
        const hay = `${sku} ${specSummary} ${nature}`.toLowerCase();
        const tokens = q.split(/\s+/).filter(Boolean);
        if (!tokens.every((t) => hay.includes(t))) continue;
      }

      items.push({
        sku,
        nature,
        attribute: String(cat.attribute || ""),
        material: String(cat.material || ""),
        w1_label: String(cat.w1_label || ""),
        w1_mm: (cat.w1_mm as number | null) ?? null,
        h_label: String(cat.h_label || ""),
        form_type: String(cat.form_type || ""),
        body_structure: String(cat.body_structure || ""),
        cover_option: String(cat.cover_option || ""),
        rung_spacing: String(cat.rung_spacing || ""),
        surface_treatment: String(cat.surface_treatment || "-"),
        body_thickness: String(cat.body_thickness || ""),
        spec_summary: specSummary,
        unit: String(cat.unit || "支"),
        default_supplier: (cat.default_supplier as string | null) ?? null,
        js1_qty: js1,
        jsh_qty: jsh,
        w3_qty: w3,
        site_quantities: siteQuantities,
        site_available_quantities: siteAvailableQuantities,
        site_sched_quantities: schedBySkuSite.get(sku) ?? {},
        js1_sched_qty: js1SchedBySku.get(sku) ?? 0,
        jsh_sched_qty: jshSchedBySku.get(sku) ?? 0,
        in_transit_qty: poBySku.get(sku) ?? 0,
        total_on_hand: totalOnHand,
        safety_stock: safety,
        reserved_qty: reservedQty,
        available_qty: availableQty,
        alert_level: alertLevel,
        balances: skuBalances,
      });
    }

    // 依照個人性質順序 + 強制產品編號 0→9, A→Z 排序
    const requestedOrder = natureOrderRaw
      ? natureOrderRaw.split(",").map((s) => s.trim()).filter(Boolean)
      : ["通用", "線槽", "線架", "燈槽"];
    const orderList = Array.from(new Set([...requestedOrder, ...ALL_NATURES_FALLBACK]));

    items.sort((a, b) => {
      const ia = orderList.indexOf(a.nature);
      const ib = orderList.indexOf(b.nature);
      const ra = ia === -1 ? 999 : ia;
      const rb = ib === -1 ? 999 : ib;
      if (ra !== rb) return ra - rb;
      return a.sku.localeCompare(b.sku, "en");
    });

    return NextResponse.json({ items, total: items.length });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取庫存失敗", items: [], total: 0 },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_stock_tx),
    "您的帳號無修改安全庫存與儲位權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }
  try {
    const body = (await req.json()) as {
      sku?: string;
      site_code?: SiteCode;
      stock_condition?: string;
      color_code?: string;
      safety_stock?: number;
      storage_location?: string;
    };

    const sku = (body.sku || "").trim();
    const site = (body.site_code || "").trim().toUpperCase();
    const supabase = getSupabaseServerClient();
    const { allActive: validSites } = await getActiveSiteSets(supabase);
    if (!sku || !site || !validSites.has(site)) {
      return NextResponse.json({ error: "請提供有效料號與啟用廠區" }, { status: 400 });
    }

    const cond = (body.stock_condition || "成品").trim();
    const color = (body.color_code || "無").trim() || "無";

    const { data, error } = await supabase
      .from("inventory_balances")
      .upsert(
        {
          sku,
          site_code: site,
          stock_condition: cond,
          color_code: color,
          ...(typeof body.safety_stock === "number"
            ? { safety_stock: Math.max(0, Math.floor(body.safety_stock)) }
            : {}),
          ...(typeof body.storage_location === "string"
            ? { storage_location: body.storage_location.trim() }
            : {}),
        },
        { onConflict: "sku,site_code,stock_condition,color_code" }
      )
      .select()
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, balance: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新失敗" },
      { status: 500 }
    );
  }
}
