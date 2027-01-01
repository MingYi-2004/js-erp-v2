import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

const WINDOW_MS = 5 * 60 * 1000; // 5 分鐘計算視窗
const LOCK_DURATION_MS = 10 * 60 * 1000; // 連續錯 5 次鎖定 10 分鐘
const MAX_ATTEMPTS = 5;
const STALE_ROW_MS = 24 * 60 * 60 * 1000; // 24 小時前舊紀錄自動定期清理

interface AttemptRecord {
  failures: number[];
  lockedUntil: number;
}

// 單實例記憶體備援（當尚未執行 024_login_rate_limits.sql 或資料庫短暫不可用時無縫降級）
const buckets = new Map<string, AttemptRecord>();

function pruneMemoryBuckets(now: number) {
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

function checkMemoryLock(keys: string[], now: number): number {
  pruneMemoryBuckets(now);
  let maxUntil = 0;
  for (const key of keys) {
    const rec = buckets.get(key);
    if (rec && rec.lockedUntil > now && rec.lockedUntil > maxUntil) {
      maxUntil = rec.lockedUntil;
    }
  }
  return maxUntil;
}

function recordMemoryFailure(
  keys: string[],
  now: number
): { newlyLocked: boolean; maxUntil: number } {
  let newlyLocked = false;
  let maxUntil = 0;
  for (const key of keys) {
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
  return { newlyLocked, maxUntil };
}

export async function checkLoginLock(
  supabase: SupabaseClient | null,
  ip: string,
  accountName: string
): Promise<{ locked: boolean; retryAfterSec: number }> {
  const now = Date.now();
  const keys = getBucketKeys(ip, accountName);
  let maxUntil = checkMemoryLock(keys, now);

  if (supabase) {
    try {
      const { data, error } = await supabase
        .from("login_rate_limits")
        .select("bucket_key, locked_until")
        .in("bucket_key", keys);
      if (!error && Array.isArray(data)) {
        for (const row of data) {
          const lu = Number(row.locked_until || 0);
          if (lu > now && lu > maxUntil) {
            maxUntil = lu;
          }
        }
      }
    } catch {
      // 尚未建立 login_rate_limits 表時靜默沿用記憶體鎖定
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

export async function recordLoginFailure(
  supabase: SupabaseClient | null,
  ip: string,
  accountName: string
): Promise<{ newlyLocked: boolean; retryAfterSec: number }> {
  const now = Date.now();
  const keys = getBucketKeys(ip, accountName);
  const mem = recordMemoryFailure(keys, now);
  let newlyLocked = mem.newlyLocked;
  let maxUntil = mem.maxUntil;

  if (supabase) {
    try {
      const { data, error } = await supabase
        .from("login_rate_limits")
        .select("bucket_key, failures, locked_until")
        .in("bucket_key", keys);

      if (!error) {
        const existingMap = new Map<string, { failures: number[]; lockedUntil: number }>();
        for (const row of data ?? []) {
          const rawF = Array.isArray(row.failures)
            ? row.failures.map((x: unknown) => Number(x)).filter((n: number) => Number.isFinite(n))
            : [];
          existingMap.set(String(row.bucket_key), {
            failures: rawF,
            lockedUntil: Number(row.locked_until || 0),
          });
        }

        const nowIso = new Date(now).toISOString();
        const upserts = keys.map((key) => {
          const limit = key.startsWith("ip_global:") ? MAX_ATTEMPTS * 3 : MAX_ATTEMPTS;
          const prev = existingMap.get(key) ?? { failures: [], lockedUntil: 0 };
          const recent = prev.failures.filter((ts) => now - ts <= WINDOW_MS);
          recent.push(now);
          let nextLocked = prev.lockedUntil;
          if (recent.length >= limit && prev.lockedUntil <= now) {
            nextLocked = now + LOCK_DURATION_MS;
            newlyLocked = true;
          }
          if (nextLocked > maxUntil) maxUntil = nextLocked;
          return {
            bucket_key: key,
            failures: recent,
            locked_until: nextLocked,
            updated_at: nowIso,
          };
        });

        await supabase
          .from("login_rate_limits")
          .upsert(upserts, { onConflict: "bucket_key" });

        // 偶爾清理 24 小時以前過期鎖定紀錄，維持資料表極輕量
        if (Math.random() < 0.08) {
          const cutoffIso = new Date(now - STALE_ROW_MS).toISOString();
          void supabase
            .from("login_rate_limits")
            .delete()
            .lt("updated_at", cutoffIso);
        }
      }
    } catch {
      // 靜默降級至記憶體結果
    }
  }

  return {
    newlyLocked,
    retryAfterSec: maxUntil > now ? Math.max(1, Math.ceil((maxUntil - now) / 1000)) : 0,
  };
}

export async function clearLoginFailures(
  supabase: SupabaseClient | null,
  ip: string,
  accountName: string
): Promise<void> {
  const normName = accountName.trim().toLowerCase();
  const clearKeys = [`acct:${normName}`];
  buckets.delete(`acct:${normName}`);
  if (ip && ip !== "unknown") {
    clearKeys.push(`ip_acct:${ip}:${normName}`);
    buckets.delete(`ip_acct:${ip}:${normName}`);
  }

  if (supabase) {
    try {
      await supabase
        .from("login_rate_limits")
        .delete()
        .in("bucket_key", clearKeys);
    } catch {
      // 靜默容錯
    }
  }
}
