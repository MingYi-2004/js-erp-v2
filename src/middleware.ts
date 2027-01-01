import { NextRequest, NextResponse } from "next/server";

const SESSION_COOKIE_NAME = "js_erp_v2_session";
const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

function getSigningSecret(): string {
  const configured =
    process.env.SESSION_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new Error("正式環境缺少 SESSION_SECRET / SUPABASE_SERVICE_ROLE_KEY 簽章金鑰設定");
  }
  return "jingsheng-erp-v2-local-dev-secret";
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToUtf8(input: string): string {
  const padded =
    input.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

async function verifyEdgeSessionToken(
  token: string | undefined
): Promise<{ is_admin?: boolean; kind?: string; exp?: number } | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;

  try {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(getSigningSecret()),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(encoded));
    const expectedSig = bytesToBase64Url(new Uint8Array(sigBuf));
    if (sig.length !== expectedSig.length) return null;
    let diff = 0;
    for (let i = 0; i < sig.length; i++) {
      diff |= sig.charCodeAt(i) ^ expectedSig.charCodeAt(i);
    }
    if (diff !== 0) return null;

    const payload = JSON.parse(base64UrlToUtf8(encoded)) as {
      is_admin?: boolean;
      kind?: string;
      exp?: number;
    };
    if (!payload || typeof payload.exp !== "number" || Date.now() > payload.exp) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function attachSecurityHeaders(res: NextResponse): NextResponse {
  // SAMEORIGIN + frame-ancestors 'self' 同時阻擋外部釣魚網頁惡意嵌框，並保留內部 /mobile-preview 同源預覽
  res.headers.set("X-Frame-Options", "SAMEORIGIN");
  res.headers.set("Content-Security-Policy", "frame-ancestors 'self'");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("Permissions-Policy", "geolocation=(), microphone=()");
  return res;
}

function isSameOriginMutation(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const reqHost = (
      req.headers.get("x-forwarded-host") ||
      req.headers.get("host") ||
      req.nextUrl.host
    )
      .split(",")[0]
      .trim()
      .toLowerCase();
    return Boolean(originHost && reqHost && originHost === reqHost);
  } catch {
    return false;
  }
}

function isSupplierAllowedApi(pathname: string): boolean {
  if (pathname === "/api/auth/session" || pathname === "/api/auth/password") {
    return true;
  }
  if (pathname === "/api/purchase-orders" || pathname.startsWith("/api/purchase-orders/")) {
    return true;
  }
  if (pathname === "/api/supplier-materials" || pathname.startsWith("/api/supplier-materials/")) {
    return true;
  }
  return false;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // 寫入型 API 防跨站偽造請求（CSRF Origin 同源驗證）
  if (pathname.startsWith("/api/") && MUTATING_METHODS.has(req.method.toUpperCase())) {
    if (!isSameOriginMutation(req)) {
      return attachSecurityHeaders(
        NextResponse.json({ error: "跨站請求來源驗證失敗" }, { status: 403 })
      );
    }
  }

  // 登入／登出／檢查登入狀態 API 允許未登入存取
  if (pathname === "/api/auth/session") {
    return attachSecurityHeaders(NextResponse.next());
  }

  // Vercel Cron 自動保活端點（僅允許 GET，由路由內部驗證 CRON_SECRET／Vercel Cron 標頭與頻率節流）
  if (pathname === "/api/cron/keepalive" && req.method.toUpperCase() === "GET") {
    return attachSecurityHeaders(NextResponse.next());
  }

  const token = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  const session = await verifyEdgeSessionToken(token);

  // 所有其餘後端 API 一律強制驗證登入 ＋ 協力廠雙層硬隔離閘門
  if (pathname.startsWith("/api/")) {
    if (!session) {
      return attachSecurityHeaders(
        NextResponse.json({ error: "請先登入" }, { status: 401 })
      );
    }
    if (session.kind === "supplier" && !isSupplierAllowedApi(pathname)) {
      return attachSecurityHeaders(
        NextResponse.json({ error: "協力廠帳號無權存取內部系統資料" }, { status: 403 })
      );
    }
    return attachSecurityHeaders(NextResponse.next());
  }

  // 手機預覽頁僅限已登入管理者存取，未登入或非管理者直接導回登入頁
  if (pathname.startsWith("/mobile-preview")) {
    if (!session || !session.is_admin) {
      return attachSecurityHeaders(NextResponse.redirect(new URL("/", req.url)));
    }
    return attachSecurityHeaders(NextResponse.next());
  }

  return attachSecurityHeaders(NextResponse.next());
}

export const config = {
  matcher: ["/", "/api/:path*", "/mobile-preview/:path*"],
};
