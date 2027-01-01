import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";
import { getBomParentsForChild, type BomParentLinkInfo } from "@/lib/bom";

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [] });
  }

  const { searchParams } = new URL(req.url);
  const customer = (searchParams.get("customer") || "").trim();
  const mo = (searchParams.get("mo") || "").trim();
  const sku = (searchParams.get("sku") || "").trim();
  const pickupOnly = searchParams.get("pickupOnly") === "true";
  const shippedPickupOnly = searchParams.get("shippedPickupOnly") === "true";
  const monthParam = (searchParams.get("month") || "").trim();
  const monthMatch = /^(\d{4})-(\d{2})$/.exec(monthParam);
  const borrowLinksFor = (searchParams.get("borrowLinksFor") || "").trim();

  try {
    const supabase = getSupabaseServerClient();

    // 雙向借調關聯查詢：傳入排程單 IDs，同時回傳「衍生的借調補還單 repayItems」與「綁定的原被借調客戶單 sourceItems」
    if (borrowLinksFor) {
      const targetIds = Array.from(
        new Set(
          borrowLinksFor
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        )
      ).slice(0, 30);

      if (targetIds.length === 0) {
        return NextResponse.json({ repayItems: [], sourceItems: [] });
      }

      const [{ data: selfRows }, { data: repayData, error: repayErr }] = await Promise.all([
        supabase
          .from("production_schedules")
          .select("id, borrowed_from_schedule_id")
          .in("id", targetIds),
        supabase
          .from("production_schedules")
          .select("*")
          .in("borrowed_from_schedule_id", targetIds)
          .order("created_at", { ascending: false }),
      ]);

      if (repayErr && repayErr.message.includes("borrowed_from_schedule_id")) {
        return NextResponse.json({ repayItems: [], sourceItems: [] });
      }

      const parentIds = Array.from(
        new Set(
          (selfRows ?? [])
            .map((r) => String(r.borrowed_from_schedule_id || "").trim())
            .filter(Boolean)
        )
      );

      let sourceData: Array<Record<string, unknown>> = [];
      if (parentIds.length > 0) {
        const { data: pRows } = await supabase
          .from("production_schedules")
          .select("*")
          .in("id", parentIds);
        sourceData = (pRows as Array<Record<string, unknown>>) ?? [];
      }

      const repayRows = ((repayData as Array<Record<string, unknown>>) ?? []);
      const allLinkRows = [...repayRows, ...sourceData];
      const linkSkus = Array.from(
        new Set(allLinkRows.map((r) => String(r.sku || "").trim()).filter(Boolean))
      );
      const linkCatMap = new Map<
        string,
        { spec_summary: string; unit: string; nature: string; attribute: string }
      >();
      if (linkSkus.length > 0) {
        const { data: cats } = await supabase
          .from("product_catalog")
          .select("sku, spec_summary, unit, nature, attribute")
          .in("sku", linkSkus);
        for (const c of cats ?? []) {
          linkCatMap.set(c.sku, {
            spec_summary: c.spec_summary || "",
            unit: c.unit || "支",
            nature: c.nature || "",
            attribute: c.attribute || "",
          });
        }
      }

      const enrichLinkRow = (r: Record<string, unknown>) => {
        const skuKey = String(r.sku || "").trim();
        const cat = skuKey ? linkCatMap.get(skuKey) : undefined;
        return {
          ...r,
          delivery_method: r.delivery_method || "公司送貨",
          sku: skuKey,
          spec_summary: cat?.spec_summary || "",
          unit: cat?.unit || "支",
          nature: cat?.nature || "",
          attribute: cat?.attribute || "",
        };
      };

      return NextResponse.json({
        repayItems: repayRows.map(enrichLinkRow),
        sourceItems: sourceData.map(enrichLinkRow),
      });
    }

    let query = supabase
      .from("production_schedules")
      .select("*")
      .eq("is_voided", false)
      .order(shippedPickupOnly ? "shipped_at" : "ship_date", {
        ascending: !shippedPickupOnly,
        ...(shippedPickupOnly ? { nullsFirst: false } : {}),
      })
      .limit(shippedPickupOnly && monthMatch ? 500 : pickupOnly || shippedPickupOnly ? 300 : 80);

    let parentMap = new Map<string, BomParentLinkInfo>();
    if (shippedPickupOnly) {
      // 已出貨結單之客戶自取排程（支援 ?month=YYYY-MM 查詢任意歷史月份；預設取最新 300 筆）
      query = query
        .eq("delivery_method", "客戶自取")
        .eq("shipping_status", "shipped");
      if (monthMatch) {
        const y = Number(monthMatch[1]);
        const m = Number(monthMatch[2]);
        const lastDay = new Date(y, m, 0).getDate();
        const startD = `${monthMatch[1]}-${monthMatch[2]}-01`;
        const endD = `${monthMatch[1]}-${monthMatch[2]}-${String(lastDay).padStart(2, "0")}`;
        query = query.or(
          `and(shipped_at.gte.${startD}T00:00:00+08:00,shipped_at.lte.${endD}T23:59:59+08:00),and(shipped_at.is.null,ship_date.gte.${startD},ship_date.lte.${endD})`
        );
      }
    } else if (pickupOnly) {
      // 全部「已製作完成」且尚未出貨結單之客戶自取排程（不限天數，避免客人延期取貨而遺漏；NULL 安全）
      query = query
        .eq("delivery_method", "客戶自取")
        .eq("status", "已完成")
        .or("shipping_status.is.null,and(shipping_status.neq.shipped,shipping_status.neq.closed_restock)");
    } else if (sku) {
      // 若查詢的是線槽單體（B 槽體 / C 蓋板），一併反查所屬母套件 A 的未完工排程並標記同套單體
      const parentLinks = await getBomParentsForChild(supabase, sku);
      parentMap = new Map(parentLinks.map((p) => [p.parent_sku, p]));
      const querySkus = Array.from(new Set([sku, ...parentLinks.map((p) => p.parent_sku)]));
      query = query.in("sku", querySkus).neq("status", "已完成");
    } else {
      query = query.neq("status", "已完成");
      if (mo) {
        query = query.ilike("shanghua_mo_no", `%${mo}%`);
      } else if (customer) {
        query = query.ilike("customer_name", `%${customer}%`);
      } else {
        return NextResponse.json({ items: [] });
      }
    }

    const { data, error } = await query;

    if (error) {
      return NextResponse.json({ error: error.message, items: [] }, { status: 500 });
    }

    const rows = data ?? [];
    const skus = Array.from(
      new Set(rows.map((r) => String(r.sku || "").trim()).filter(Boolean))
    );
    const catMap = new Map<string, { spec_summary: string; unit: string }>();
    if (skus.length > 0) {
      const { data: cats } = await supabase
        .from("product_catalog")
        .select("sku, spec_summary, unit")
        .in("sku", skus);
      for (const c of cats ?? []) {
        catMap.set(c.sku, { spec_summary: c.spec_summary || "", unit: c.unit || "支" });
      }
    }

    const enriched = rows.map((r) => {
      const skuKey = String(r.sku || "").trim();
      const cat = skuKey ? catMap.get(skuKey) : undefined;
      const parentLink = parentMap.get(skuKey);
      return {
        ...r,
        delivery_method: r.delivery_method || "公司送貨",
        sku: skuKey,
        spec_summary: cat?.spec_summary || "",
        unit: cat?.unit || "支",
        ...(parentLink
          ? {
              bom_kit_sku: parentLink.parent_sku,
              bom_kit_spec: parentLink.parent_spec_summary || cat?.spec_summary || parentLink.parent_sku,
              bom_sibling_skus: parentLink.sibling_skus,
            }
          : {}),
      };
    });

    return NextResponse.json({ items: enriched });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "查詢排程失敗", items: [] },
      { status: 500 }
    );
  }
}
