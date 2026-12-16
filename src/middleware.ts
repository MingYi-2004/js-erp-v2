import { NextRequest, NextResponse } from "next/server";

const SESSION_COOKIE_NAME = "js_erp_v2_session";

function getSigningSecret(): string {
  return (
    process.env.SESSION_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    "jingsheng-erp-v2-local-dev-secret"
  );
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToUtf8(input: string): string {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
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

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // 登入／登出／檢查登入狀態 API 允許未登入存取
  if (pathname === "/api/auth/session") {
    return NextResponse.next();
  }

  const token = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  const session = await verifyEdgeSessionToken(token);

  // 所有其餘後端 API 一律強制驗證登入
  if (pathname.startsWith("/api/")) {
    if (!session) {
      return NextResponse.json({ error: "請先登入" }, { status: 401 });
    }
    return NextResponse.next();
  }

  // 手機預覽頁僅限已登入管理者存取，未登入或非管理者直接導回登入頁
  if (pathname.startsWith("/mobile-preview")) {
    if (!session || !session.is_admin) {
      return NextResponse.redirect(new URL("/", req.url));
    }
    return NextResponse.next();
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/api/:path*", "/mobile-preview/:path*"],
};
