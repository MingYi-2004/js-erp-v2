import type { NextRequest } from "next/server";

const WINDOW_MS = 5 * 60 * 1000; // 5 分鐘計算視窗
const LOCK_DURATION_MS = 10 * 60 * 1000; // 連續錯 5 次鎖定 10 分鐘
const MAX_ATTEMPTS = 5;

interface AttemptRecord {
  failures: number[];
  lockedUntil: number;
}

const buckets = new Map<string, AttemptRecord>();

function pruneBuckets(now: number) {
  if (buckets.size < 500) return;
  for (const [k, rec] of buckets.entries()) {
    if (rec.lockedUntil <= now && rec.failures.every((ts) => now - ts > WINDOW_MS)) {
      buckets.delete(k);
    }
  }
}

export function getClientIp(req: NextRequest): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  return realIp || "unknown";
}

function getBucketKeys(ip: string, accountName: string): string[] {
  const normName = accountName.trim().toLowerCase();
  const keys = [`acct:${normName}`];
  if (ip && ip !== "unknown") {
    keys.push(`ip_acct:${ip}:${normName}`);
    keys.push(`ip_global:${ip}`);
  }
  return keys;
}

export function checkLoginLock(
  ip: string,
  accountName: string
): { locked: boolean; retryAfterSec: number } {
  const now = Date.now();
  pruneBuckets(now);
  let maxUntil = 0;
  for (const key of getBucketKeys(ip, accountName)) {
    const rec = buckets.get(key);
    if (rec && rec.lockedUntil > now) {
      if (rec.lockedUntil > maxUntil) maxUntil = rec.lockedUntil;
    }
  }
  if (maxUntil > now) {
    return {
      locked: true,
      retryAfterSec: Math.max(1, Math.ceil((maxUntil - now) / 1000)),
    };
  }
  return { locked: false, retryAfterSec: 0 };
}

export function recordLoginFailure(
  ip: string,
  accountName: string
): { newlyLocked: boolean; retryAfterSec: number } {
  const now = Date.now();
  let newlyLocked = false;
  let maxUntil = 0;

  for (const key of getBucketKeys(ip, accountName)) {
    const limit = key.startsWith("ip_global:") ? MAX_ATTEMPTS * 3 : MAX_ATTEMPTS;
    const rec = buckets.get(key) ?? { failures: [], lockedUntil: 0 };
    const recent = rec.failures.filter((ts) => now - ts <= WINDOW_MS);
    recent.push(now);
    rec.failures = recent;
    if (recent.length >= limit && rec.lockedUntil <= now) {
      rec.lockedUntil = now + LOCK_DURATION_MS;
      newlyLocked = true;
    }
    if (rec.lockedUntil > maxUntil) maxUntil = rec.lockedUntil;
    buckets.set(key, rec);
  }

  return {
    newlyLocked,
    retryAfterSec: maxUntil > now ? Math.max(1, Math.ceil((maxUntil - now) / 1000)) : 0,
  };
}

export function clearLoginFailures(ip: string, accountName: string): void {
  const normName = accountName.trim().toLowerCase();
  buckets.delete(`acct:${normName}`);
  if (ip && ip !== "unknown") {
    buckets.delete(`ip_acct:${ip}:${normName}`);
  }
}
