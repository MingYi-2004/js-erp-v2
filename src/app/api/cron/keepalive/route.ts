import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { resolveLiveSession } from "@/lib/serverAuth";

export const dynamic = "force-dynamic";

const PING_COOLDOWN_MS = 5 * 60 * 1000;
let lastPingAtMs = 0;

/**
 * Supabase 免費方案防休眠自動保活端點（搭配 vercel.json Cron：每 6 天台灣時間凌晨 03:00 執行）
 * - 僅執行極輕量單列讀取查詢（不回傳任何 ERP 資料、不寫入資料）
 * - 若設定 CRON_SECRET 則強制驗證 Bearer token；未設定時僅允許 Vercel Cron 或已登入管理者呼叫
 * - 內建 5 分鐘節流保護，避免外部惡意頻繁呼叫
 */
export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim() || "";
  const authHeader = req.headers.get("authorization") || "";
  const userAgent = (req.headers.get("user-agent") || "").toLowerCase();

  let authorized = false;
  let isAdminCaller = false;
  if (cronSecret) {
    if (authHeader === `Bearer ${cronSecret}`) {
      authorized = true;
    }
  } else if (userAgent.startsWith("vercel-cron/")) {
    authorized = true;
  }

  if (!authorized) {
    const session = await resolveLiveSession(req);
    if (session?.is_admin) {
      authorized = true;
      isAdminCaller = true;
    }
  }

  if (!authorized) {
    return NextResponse.json({ ok: false, error: "未授權存取" }, { status: 401 });
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ ok: false, error: "尚未設定 Supabase" }, { status: 503 });
  }

  const now = Date.now();
  const force = isAdminCaller && req.nextUrl.searchParams.get("force") === "1";
  if (!force && lastPingAtMs > 0 && now - lastPingAtMs < PING_COOLDOWN_MS) {
    return NextResponse.json({
      ok: true,
      cached: true,
      pingedAt: new Date(lastPingAtMs).toISOString(),
    });
  }

  try {
    const supabase = getSupabaseServerClient();
    const { error } = await supabase.from("sites").select("code").limit(1);
    if (error) {
      return NextResponse.json(
        { ok: false, error: error.message },
        { status: 500 }
      );
    }

    lastPingAtMs = now;
    return NextResponse.json({
      ok: true,
      cached: false,
      pingedAt: new Date(now).toISOString(),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "保活連線失敗" },
      { status: 500 }
    );
  }
}
