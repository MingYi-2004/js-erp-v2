import crypto from "crypto";
import { hashPassword, verifyPassword } from "@/lib/auth";

export const MASTER_ADMIN_NAME = "陳明義";
export const DEVICE_COOKIE_NAME = "js_erp_v2_did";
export const DEVICE_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60; // 400 天（瀏覽器標準上限）
export const ADMIN_LOCK_DURATION_MS = 24 * 60 * 60 * 1000; // 登入錯誤鎖定 1 天（24 小時）

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function isMasterAdminName(name?: string | null): boolean {
  return String(name || "").trim() === MASTER_ADMIN_NAME;
}

export function generateDeviceToken(): string {
  return crypto.randomBytes(24).toString("hex");
}

export function generateBase32Secret(numBytes = 20): string {
  const bytes = crypto.randomBytes(numBytes);
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function decodeBase32(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function computeHotp(secretBuf: Buffer, counter: number): string {
  const msg = Buffer.alloc(8);
  const hi = Math.floor(counter / 0x100000000);
  const lo = counter >>> 0;
  msg.writeUInt32BE(hi, 0);
  msg.writeUInt32BE(lo, 4);

  const hmac = crypto.createHmac("sha1", secretBuf).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binCode % 1_000_000).padStart(6, "0");
}

/** 驗證 RFC 6238 TOTP 6 位數動態碼（前後容許 ±1 個 30 秒視窗防手機些微時差） */
export function verifyTotpCode(
  base32Secret: string,
  rawCode: string,
  windowSteps = 1
): boolean {
  const cleaned = String(rawCode || "").replace(/[\s-]/g, "");
  if (!/^\d{6}$/.test(cleaned)) return false;

  const secretBuf = decodeBase32(base32Secret);
  if (secretBuf.length < 10) return false;

  const nowCounter = Math.floor(Date.now() / 1000 / 30);
  const actualBuf = Buffer.from(cleaned, "utf8");
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const expected = computeHotp(secretBuf, nowCounter + delta);
    const expBuf = Buffer.from(expected, "utf8");
    if (actualBuf.length === expBuf.length && crypto.timingSafeEqual(actualBuf, expBuf)) {
      return true;
    }
  }
  return false;
}

export function buildOtpAuthUri(accountLabel: string, base32Secret: string): string {
  const issuer = "靖聖ERP";
  const label = encodeURIComponent(`${issuer}:${accountLabel}`);
  return `otpauth://totp/${label}?secret=${base32Secret}&issuer=${encodeURIComponent(
    issuer
  )}&algorithm=SHA1&digits=6&period=30`;
}

function getTotpEncryptionKey(): Buffer {
  const base =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    "jingsheng-erp-v2-local-dev-totp-key";
  return crypto.createHash("sha256").update(`js-erp-totp-v1:${base}`).digest();
}

export function encryptTotpSecret(plainSecret: string): string {
  const key = getTotpEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plainSecret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${enc.toString("hex")}`;
}

export function decryptTotpSecret(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (!stored.startsWith("v1:")) {
    return stored.trim() || null;
  }
  const parts = stored.split(":");
  if (parts.length !== 4) return null;
  try {
    const key = getTotpEncryptionKey();
    const iv = Buffer.from(parts[1], "hex");
    const tag = Buffer.from(parts[2], "hex");
    const enc = Buffer.from(parts[3], "hex");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
    return plain.trim() || null;
  } catch {
    return null;
  }
}

const RECOVERY_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateRecoveryCodes(count = 8): {
  plainCodes: string[];
  hashedCodes: string[];
} {
  const plainCodes: string[] = [];
  const hashedCodes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = crypto.randomBytes(8);
    let raw = "";
    for (let j = 0; j < 8; j++) {
      raw += RECOVERY_CHARS[bytes[j] % RECOVERY_CHARS.length];
    }
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4)}`;
    plainCodes.push(formatted);
    hashedCodes.push(hashPassword(raw));
  }
  return { plainCodes, hashedCodes };
}

export function consumeRecoveryCode(
  rawInput: string,
  storedHashes: string[] | null | undefined
): { matched: boolean; remainingHashes: string[] } {
  const list = Array.isArray(storedHashes) ? storedHashes : [];
  const normalized = String(rawInput || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  if (normalized.length < 8 || list.length === 0) {
    return { matched: false, remainingHashes: list };
  }
  for (let i = 0; i < list.length; i++) {
    if (verifyPassword(normalized, list[i])) {
      return {
        matched: true,
        remainingHashes: [...list.slice(0, i), ...list.slice(i + 1)],
      };
    }
  }
  return { matched: false, remainingHashes: list };
}

export function parseDeviceLabel(userAgent: string): string {
  const ua = userAgent || "";
  let os = "電腦";
  if (/iPhone/i.test(ua)) os = "iPhone";
  else if (/iPad/i.test(ua)) os = "iPad";
  else if (/Android/i.test(ua)) os = "Android 手機";
  else if (/Windows/i.test(ua)) os = "Windows 電腦";
  else if (/Macintosh|Mac OS X/i.test(ua)) os = "Mac 電腦";
  else if (/Linux/i.test(ua)) os = "Linux 電腦";

  let browser = "";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = "Safari";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";

  return browser ? `${os} · ${browser}` : os;
}

export function isMissing2faSchemaError(msg?: string | null): boolean {
  if (!msg) return false;
  const low = msg.toLowerCase();
  return (
    low.includes("totp_enabled") ||
    low.includes("totp_secret_enc") ||
    low.includes("admin_trusted_devices") ||
    low.includes("admin_login_locks") ||
    low.includes("does not exist") ||
    low.includes("schema cache")
  );
}
