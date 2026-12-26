import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";
import { getTaiwanDateOffsetIso } from "@/lib/taiwanTime";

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
      })
      .limit(pickupOnly || shippedPickupOnly ? 200 : 80);

    if (shippedPickupOnly) {
      // 近期已出貨結單之客戶自取排程（供取貨紀錄檢視與撤銷出貨）
      query = query
        .eq("delivery_method", "客戶自取")
        .eq("shipping_status", "shipped")
        .gte("ship_date", getTaiwanDateOffsetIso(-90));
    } else if (pickupOnly) {
      // 僅顯示「已製作完成」且尚未出貨結單之客戶自取排程（近 60 天與未來；NULL 安全避免漏單）
      query = query
        .eq("delivery_method", "客戶自取")
        .eq("status", "已完成")
        .or("shipping_status.is.null,and(shipping_status.neq.shipped,shipping_status.neq.closed_restock)")
        .gte("ship_date", getTaiwanDateOffsetIso(-60));
    } else if (sku) {
      query = query.eq("sku", sku).neq("status", "已完成");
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
      // 若尚未執行 003 migration（無 delivery_method 或 sku 欄位），優雅降級查詢基礎欄位
      if (error.message.includes("delivery_method") || error.message.includes("sku")) {
        if (pickupOnly || shippedPickupOnly || sku) {
          return NextResponse.json({ items: [], needsMigration003: true });
        }
        let fb = supabase
          .from("production_schedules")
          .select(
            "id, factory_code, ship_date, customer_name, shanghua_mo_no, main_qty, part_qty, spec_note, status"
          )
          .eq("is_voided", false)
          .neq("status", "已完成")
          .order("ship_date", { ascending: true })
          .limit(30);
        if (mo) fb = fb.ilike("shanghua_mo_no", `%${mo}%`);
        else if (customer) fb = fb.ilike("customer_name", `%${customer}%`);
        const fbRes = await fb;
        return NextResponse.json({
          items: (fbRes.data ?? []).map((r) => ({
            ...r,
            delivery_method: "公司送貨",
            sku: "",
          })),
        });
      }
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
      return {
        ...r,
        delivery_method: r.delivery_method || "公司送貨",
        sku: skuKey,
        spec_summary: cat?.spec_summary || "",
        unit: cat?.unit || "支",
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
