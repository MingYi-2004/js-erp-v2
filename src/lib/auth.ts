import crypto from "crypto";
import type { NextRequest } from "next/server";

export const SESSION_COOKIE_NAME = "js_erp_v2_session";
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 天（一般同仁）
export const MASTER_UNTRUSTED_IDLE_SECONDS = 3 * 24 * 60 * 60; // 3 天（最高管理者非信任電腦連續 3 天未登入自動失效）
export const TRUSTED_DEVICE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60; // 365 天滑動續期（最高管理者私人手機／家機 PC）

export interface SessionPayload {
  kind: "staff" | "supplier";
  id: string;
  display_name: string;
  is_admin: boolean;
  trusted_device?: boolean;
  device_token?: string;
  department_name?: string;
  job_title?: string;
  factory_scope?: string;
  line_scope?: "ALL" | "線槽" | "線架" | "燈槽" | "配件";
  supplier_name?: string;
  can_confirm_material_pickup?: boolean;
  can_schedule: boolean;
  can_confirm_mo: boolean;
  can_order_supplier: boolean;
  can_prepare_material?: boolean;
  can_approve_audit: boolean;
  can_reverse_tx: boolean;
  can_void_docs: boolean;
  can_manage_catalog: boolean;
  can_stock_tx?: boolean;
  can_transfer?: boolean;
  can_stock_plan?: boolean;
  can_dispatch?: boolean;
  can_driver?: boolean;
  can_external_carrier?: boolean;
  can_view_carriers?: boolean;
  can_manage_carriers?: boolean;
  can_export_carrier_photos?: boolean;
  can_export_stocktake?: boolean;
  can_reserve?: boolean;
  can_ship_kiosk?: boolean;
  can_unship?: boolean;
  can_announce?: boolean;
  visible_tabs?: string[] | null;
  iat?: number;
  exp: number;
}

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

export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(plain, salt, 32).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(plain: string, storedHash: string | null | undefined): boolean {
  if (!storedHash) {
    // 帳號未設密碼 → 允許空白直接登入
    return true;
  }
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const actualBuf = crypto.scryptSync(plain, salt, 32);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function signSessionToken(payload: SessionPayload): string {
  const json = JSON.stringify(payload);
  const encoded = Buffer.from(json, "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string | undefined | null): SessionPayload | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(encoded)
    .digest("base64url");

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SessionPayload;
    if (!parsed || typeof parsed.exp !== "number" || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getSessionFromRequest(req: NextRequest): SessionPayload | null {
  const cookie = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  return verifySessionToken(cookie);
}

export interface SignedShortTokenPayload {
  purpose: "totp_challenge" | "totp_setup";
  staff_id: string;
  display_name: string;
  secret?: string;
  exp: number;
}

export function signShortToken(payload: SignedShortTokenPayload): string {
  const json = JSON.stringify(payload);
  const encoded = Buffer.from(json, "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(`short:${encoded}`)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyShortToken(
  token: string | undefined | null,
  expectedPurpose: SignedShortTokenPayload["purpose"]
): SignedShortTokenPayload | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(`short:${encoded}`)
    .digest("base64url");

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as SignedShortTokenPayload;
    if (
      !parsed ||
      parsed.purpose !== expectedPurpose ||
      typeof parsed.exp !== "number" ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
