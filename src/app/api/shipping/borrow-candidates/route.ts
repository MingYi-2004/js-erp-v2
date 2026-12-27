import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";

/**
 * 查詢可供「借調（挪用）」之同規格客戶製單：
 * 優先排序：已完工（已完成）優先 → 交期最晚優先（避免挪用明天急單）
 */
export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [] });
  }

  const { searchParams } = new URL(req.url);
  const sku = (searchParams.get("sku") || "").trim();
  const excludeId = (searchParams.get("excludeScheduleId") || "").trim();

  try {
    const supabase = getSupabaseServerClient();

    // 支援線槽套件（A / A-）與單體（B 槽體 / C 蓋板）跨編碼借調搜尋
    const relatedSkus = new Set<string>();
    const bomParentSkus = new Set<string>();
    const bomChildSkus = new Set<string>();
    if (sku) {
      relatedSkus.add(sku);
      const [asParentRes, asChildRes] = await Promise.all([
        supabase
          .from("sku_bom_components")
          .select("child_sku")
          .eq("parent_sku", sku),
        supabase
          .from("sku_bom_components")
          .select("parent_sku")
          .eq("child_sku", sku),
      ]);
      for (const row of asParentRes.data ?? []) {
        const child = String(row.child_sku || "").trim();
        if (child && child !== sku) {
          relatedSkus.add(child);
          bomChildSkus.add(child);
        }
      }
      for (const row of asChildRes.data ?? []) {
        const parent = String(row.parent_sku || "").trim();
        if (parent && parent !== sku) {
          relatedSkus.add(parent);
          bomParentSkus.add(parent);
        }
      }
    }

    let query = supabase
      .from("production_schedules")
      .select(
        "id, factory_code, ship_date, customer_name, shanghua_mo_no, sku, main_qty, part_qty, spec_note, status, delivery_method, order_purpose, shipping_status, borrowed_qty"
      )
      .eq("is_voided", false)
      .eq("order_purpose", "customer")
      .or("shipping_status.is.null,and(shipping_status.neq.shipped,shipping_status.neq.closed_restock)")
      .order("ship_date", { ascending: false })
      .limit(100);

    if (relatedSkus.size > 0) {
      query = query.in("sku", Array.from(relatedSkus));
    }
    if (excludeId) {
      query = query.neq("id", excludeId);
    }

    const { data, error } = await query;
    if (error) {
      return NextResponse.json({ error: error.message, items: [] }, { status: 500 });
    }

    const rows = data ?? [];
    const skus = Array.from(new Set(rows.map((r) => String(r.sku || "").trim()).filter(Boolean)));
    const catMap = new Map<string, { spec_summary: string; unit: string }>();
    if (skus.length > 0) {
      const { data: cats } = await supabase
        .from("product_catalog")
        .select("sku, spec_summary, unit")
        .in("sku", skus);
      for (const c of cats ?? []) {
        catMap.set(c.sku, { spec_summary: c.spec_summary || c.sku, unit: c.unit || "支" });
      }
    }

    const enriched = rows
      .map((r) => {
        const rowSku = String(r.sku || "").trim();
        const totalQty = (r.main_qty ?? 0) + (r.part_qty ?? 0);
        const alreadyBorrowed = Number(r.borrowed_qty ?? 0);
        const availableToBorrow = Math.max(0, totalQty - alreadyBorrowed);
        const cat = catMap.get(rowSku);
        const matchType: "exact" | "bom_parent" | "bom_child" =
          !sku || rowSku === sku
            ? "exact"
            : bomParentSkus.has(rowSku)
            ? "bom_parent"
            : "bom_child";
        const matchHint =
          matchType === "bom_parent"
            ? "套件含此單體"
            : matchType === "bom_child"
            ? "同規格單體"
            : "";
        return {
          ...r,
          total_qty: totalQty,
          available_to_borrow: availableToBorrow,
          spec_summary: cat?.spec_summary || r.spec_note || r.sku,
          unit: cat?.unit || "支",
          match_type: matchType,
          match_hint: matchHint,
        };
      })
      .filter((r) => r.available_to_borrow > 0)
      .sort((a, b) => {
        // 同料號精準比對優先於跨套件／單體
        const exactA = a.match_type === "exact" ? 0 : 1;
        const exactB = b.match_type === "exact" ? 0 : 1;
        if (exactA !== exactB) return exactA - exactB;
        const doneA = a.status === "已完成" ? 0 : 1;
        const doneB = b.status === "已完成" ? 0 : 1;
        if (doneA !== doneB) return doneA - doneB;
        // 交期越晚越優先借調，避開近期急單
        return String(b.ship_date).localeCompare(String(a.ship_date));
      });

    return NextResponse.json({ items: enriched });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "查詢可借調客戶單失敗", items: [] },
      { status: 500 }
    );
  }
}
