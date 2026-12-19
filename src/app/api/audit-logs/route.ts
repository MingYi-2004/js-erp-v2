import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";

/**
 * GET /api/audit-logs?refType=schedule&refIds=id1,id2&limit=30
 * 供 PC/平板右側詳情欄與手機浮窗呈現「操作異動歷史」
 */
export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [] });
  }

  const { searchParams } = new URL(req.url);
  const refType = (searchParams.get("refType") || "").trim();
  const refIdsRaw = (searchParams.get("refIds") || searchParams.get("refId") || "").trim();
  const limit = Math.min(80, Math.max(5, parseInt(searchParams.get("limit") || "30", 10) || 30));

  if (!refType || !["schedule", "reservation", "po", "system"].includes(refType)) {
    return NextResponse.json({ items: [] });
  }
  if (refType === "system" && !auth.session.is_admin) {
    return NextResponse.json({ error: "僅最高管理者可查閱系統稽核紀錄" }, { status: 403 });
  }

  const refIds = refIdsRaw
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

  try {
    const supabase = getSupabaseServerClient();
    let query = supabase
      .from("document_audit_logs")
      .select("*")
      .eq("ref_type", refType)
      .order("created_at", { ascending: false })
      .limit(limit);

    if (refType !== "system") {
      if (refIds.length === 0) return NextResponse.json({ items: [] });
      query = query.in("ref_id", refIds);
    }

    const { data, error } = await query;
    if (error) {
      // 尚未執行 011 migration 時靜默回空陣列，避免影響詳情頁載入
      return NextResponse.json({ items: [], migrationRequired: true });
    }

    return NextResponse.json({ items: data ?? [] });
  } catch {
    return NextResponse.json({ items: [] });
  }
}
