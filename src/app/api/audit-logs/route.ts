import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";

/**
 * GET /api/audit-logs
 * - mode=all : 供管理者與獲授「稽核紀錄」頁籤之管理職查閱全站操作紀錄（支援依同事／類型／日期／關鍵字篩選，純唯讀）
 * - refType + refIds : 供單據詳情欄顯示該筆操作異動歷史
 */
export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [] });
  }

  const { searchParams } = new URL(req.url);
  const mode = (searchParams.get("mode") || "").trim();
  const refType = (searchParams.get("refType") || "").trim();
  const refIdsRaw = (searchParams.get("refIds") || searchParams.get("refId") || "").trim();

  // 全站稽核紀錄檢視（管理者或獲授「稽核紀錄」頁籤權限之管理職）
  if (mode === "all") {
    const canViewAuditPage =
      Boolean(auth.session.is_admin) ||
      (Array.isArray(auth.session.visible_tabs) &&
        auth.session.visible_tabs.includes("audit_logs"));
    if (!canViewAuditPage) {
      return NextResponse.json({ error: "您的帳號無查閱全站稽核紀錄權限" }, { status: 403 });
    }

    const operator = (searchParams.get("operator") || "").trim();
    const fromDate = (searchParams.get("from") || "").trim();
    const toDate = (searchParams.get("to") || "").trim();
    const q = (searchParams.get("q") || "").trim().toLowerCase();
    const limit = Math.min(300, Math.max(20, parseInt(searchParams.get("limit") || "150", 10) || 150));

    try {
      const supabase = getSupabaseServerClient();
      let query = supabase
        .from("document_audit_logs")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(limit);

      if (refType && refType !== "all") {
        query = query.eq("ref_type", refType);
      }
      if (operator) {
        query = query.eq("operator_name", operator);
      }
      if (fromDate) {
        query = query.gte("created_at", `${fromDate}T00:00:00+08:00`);
      }
      if (toDate) {
        query = query.lte("created_at", `${toDate}T23:59:59+08:00`);
      }

      const { data, error } = await query;
      if (error) {
        return NextResponse.json({ items: [], migrationRequired: true });
      }

      let rows = (data ?? []) as Array<{
        id: string;
        ref_type: string;
        ref_id: string;
        action_label: string;
        detail_text: string;
        operator_name: string;
        created_at: string;
      }>;

      if (q) {
        const tokens = q.split(/\s+/).filter(Boolean);
        rows = rows.filter((r) => {
          const hay = `${r.operator_name} ${r.action_label} ${r.detail_text} ${r.ref_type}`.toLowerCase();
          return tokens.every((t) => hay.includes(t));
        });
      }

      return NextResponse.json({ items: rows });
    } catch {
      return NextResponse.json({ items: [] });
    }
  }

  const limit = Math.min(80, Math.max(5, parseInt(searchParams.get("limit") || "30", 10) || 30));
  if (!refType || !["schedule", "reservation", "po", "inventory", "system"].includes(refType)) {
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
      return NextResponse.json({ items: [], migrationRequired: true });
    }

    return NextResponse.json({ items: data ?? [] });
  } catch {
    return NextResponse.json({ items: [] });
  }
}
