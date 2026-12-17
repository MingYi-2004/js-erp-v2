import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireAdmin, setStaffForceLogoutAt } from "@/lib/serverAuth";

/**
 * 最高管理者一鍵將所有同事與協力廠強制踢回登入畫面（不含管理者本人）
 */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const supabase = getSupabaseServerClient();
    const revokedAt = Date.now();
    await setStaffForceLogoutAt(supabase, revokedAt);
    return NextResponse.json({ ok: true, revokedAt });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "執行全員登出失敗" },
      { status: 500 }
    );
  }
}
