import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { canSessionViewTab, requireStaff } from "@/lib/serverAuth";
import { getTaiwanDateParts } from "@/lib/taiwanTime";

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;
  const session = auth.session;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ schedules: [], reservations: [], purchaseOrders: [] });
  }

  const { searchParams } = new URL(req.url);
  const month = searchParams.get("month") || ""; // YYYY-MM
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  const tw = getTaiwanDateParts();
  const year = match ? Number(match[1]) : Number(tw.year);
  const mon = match ? Number(match[2]) : Number(tw.month);

  const startDate = `${year}-${String(mon).padStart(2, "0")}-01`;
  const lastDay = new Date(year, mon, 0).getDate();
  const endDate = `${year}-${String(mon).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;

  const allowSchedules = canSessionViewTab(session, "schedules");
  const allowReservations =
    canSessionViewTab(session, "reservations") || canSessionViewTab(session, "kiosk");
  const allowSuppliers = canSessionViewTab(session, "suppliers");

  try {
    const supabase = getSupabaseServerClient();

    const [schedRes, resvRes, poRes] = await Promise.all([
      allowSchedules
        ? supabase
            .from("production_schedules")
            .select("*")
            .eq("is_voided", false)
            .gte("ship_date", startDate)
            .lte("ship_date", endDate)
            .order("ship_date", { ascending: true })
        : Promise.resolve({ data: [] }),
      allowReservations
        ? supabase
            .from("reservations")
            .select("*")
            .eq("is_voided", false)
            .gte("due_date", startDate)
            .lte("due_date", endDate)
            .order("due_date", { ascending: true })
        : Promise.resolve({ data: [] }),
      allowSuppliers
        ? supabase
            .from("purchase_orders")
            .select("*")
            .eq("is_voided", false)
            .gte("due_date", startDate)
            .lte("due_date", endDate)
            .order("due_date", { ascending: true })
        : Promise.resolve({ data: [] }),
    ]);

    const schedules = schedRes.data ?? [];
    const reservations = resvRes.data ?? [];
    const purchaseOrders = poRes.data ?? [];

    // 補齊產品規格與單位
    const skus = Array.from(
      new Set([
        ...schedules.map((s) => s.sku).filter(Boolean),
        ...reservations.map((r) => r.sku).filter(Boolean),
        ...purchaseOrders.map((p) => p.sku).filter(Boolean),
      ])
    );

    const catMap = new Map<string, { spec_summary: string; unit: string }>();
    if (skus.length > 0) {
      const { data: cats } = await supabase
        .from("product_catalog")
        .select("sku, spec_summary, unit")
        .in("sku", skus);
      for (const c of cats ?? []) {
        catMap.set(c.sku, { spec_summary: c.spec_summary, unit: c.unit });
      }
    }

    return NextResponse.json({
      month: `${year}-${String(mon).padStart(2, "0")}`,
      schedules: schedules.map((s) => ({
        ...s,
        spec_summary: catMap.get(s.sku)?.spec_summary || "",
        unit: catMap.get(s.sku)?.unit || "支",
      })),
      reservations: reservations.map((r) => ({
        ...r,
        spec_summary: catMap.get(r.sku)?.spec_summary || "",
        unit: catMap.get(r.sku)?.unit || "支",
      })),
      purchaseOrders: purchaseOrders.map((p) => ({
        ...p,
        remaining_qty: Math.max(0, (p.ordered_qty ?? 0) - (p.received_qty ?? 0)),
        spec_summary: catMap.get(p.sku)?.spec_summary || "",
        unit: catMap.get(p.sku)?.unit || "支",
      })),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "讀取月曆資料失敗",
        schedules: [],
        reservations: [],
        purchaseOrders: [],
      },
      { status: 500 }
    );
  }
}
