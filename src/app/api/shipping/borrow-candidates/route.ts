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
    let query = supabase
      .from("production_schedules")
      .select(
        "id, factory_code, ship_date, customer_name, shanghua_mo_no, sku, main_qty, part_qty, spec_note, status, delivery_method, order_purpose, shipping_status, borrowed_qty"
      )
      .eq("is_voided", false)
      .eq("order_purpose", "customer")
      .neq("shipping_status", "shipped")
      .neq("shipping_status", "closed_restock")
      .order("ship_date", { ascending: false })
      .limit(80);

    if (sku) {
      query = query.eq("sku", sku);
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
        const totalQty = (r.main_qty ?? 0) + (r.part_qty ?? 0);
        const alreadyBorrowed = Number(r.borrowed_qty ?? 0);
        const availableToBorrow = Math.max(0, totalQty - alreadyBorrowed);
        const cat = catMap.get(String(r.sku || "").trim());
        return {
          ...r,
          total_qty: totalQty,
          available_to_borrow: availableToBorrow,
          spec_summary: cat?.spec_summary || r.spec_note || r.sku,
          unit: cat?.unit || "支",
        };
      })
      .filter((r) => r.available_to_borrow > 0)
      .sort((a, b) => {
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
