import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ schedules: [], reservations: [] });
  }

  const { searchParams } = new URL(req.url);
  const mo = (searchParams.get("mo") || "").trim();
  const excludeReservationId = (searchParams.get("excludeResId") || "").trim();

  if (!mo || mo.length < 2) {
    return NextResponse.json({ schedules: [], reservations: [] });
  }

  try {
    const supabase = getSupabaseServerClient();

    const [schedRes, resRes] = await Promise.all([
      supabase
        .from("production_schedules")
        .select("id, factory_code, ship_date, customer_name, shanghua_mo_no, main_qty, part_qty, status")
        .eq("is_voided", false)
        .eq("shanghua_mo_no", mo)
        .limit(10),
      supabase
        .from("reservations")
        .select("id, sku, site_code, customer_project, mo_no, original_qty, remaining_qty, due_date, status")
        .eq("is_voided", false)
        .eq("mo_no", mo)
        .limit(10),
    ]);

    const schedules = schedRes.error ? [] : (schedRes.data ?? []);
    let reservations = resRes.error ? [] : (resRes.data ?? []);

    if (excludeReservationId) {
      reservations = reservations.filter((r) => r.id !== excludeReservationId);
    }

    return NextResponse.json({
      exists: schedules.length > 0 || reservations.length > 0,
      schedules,
      reservations,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "單號檢查失敗",
        exists: false,
        schedules: [],
        reservations: [],
      },
      { status: 500 }
    );
  }
}
