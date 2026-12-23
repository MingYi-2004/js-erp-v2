import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSessionFromRequest, type SessionPayload } from "@/lib/auth";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";

export type AuthResult =
  | { ok: true; session: SessionPayload }
  | { ok: false; response: NextResponse };

export const DEFAULT_STAFF_VISIBLE_TABS = ["catalog", "calendar", "comms"] as const;

const SYSTEM_CONFIG_OWNER = "__SYSTEM_CONFIG__";
const FORCE_LOGOUT_TITLE = "staff_force_logout_at";

/** 讀取最後一次「全員強制登出」時間戳（毫秒）；0 代表尚未觸發過 */
export async function getStaffForceLogoutAt(supabase: SupabaseClient): Promise<number> {
  try {
    const { data } = await supabase
      .from("team_memos")
      .select("content")
      .eq("owner_name", SYSTEM_CONFIG_OWNER)
      .eq("title", FORCE_LOGOUT_TITLE)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const parsed = Number(data?.content || 0);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

/** 寫入「全員強制登出」時間戳（毫秒），立即作廢所有同事既有登入狀態 */
export async function setStaffForceLogoutAt(
  supabase: SupabaseClient,
  timestampMs: number
): Promise<void> {
  const { data: existing } = await supabase
    .from("team_memos")
    .select("id")
    .eq("owner_name", SYSTEM_CONFIG_OWNER)
    .eq("title", FORCE_LOGOUT_TITLE)
    .limit(1)
    .maybeSingle();

  if (existing?.id) {
    const { error } = await supabase
      .from("team_memos")
      .update({ content: String(timestampMs), is_done: true })
      .eq("id", existing.id);
    if (error) throw new Error(error.message);
  } else {
    const { error } = await supabase.from("team_memos").insert({
      owner_name: SYSTEM_CONFIG_OWNER,
      title: FORCE_LOGOUT_TITLE,
      content: String(timestampMs),
      is_pinned: false,
      is_done: true,
    });
    if (error) throw new Error(error.message);
  }
}

/**
 * 即時驗證登入 Cookie 並回查資料庫確認帳號仍啟用與最新權限
 * - 已停用帳號立即被拒絕存取 API
 * - 確保權限異動不需等待 30 天 Cookie 過期才生效
 */
export async function resolveLiveSession(req: NextRequest): Promise<SessionPayload | null> {
  const cookieSession = getSessionFromRequest(req);
  if (!cookieSession) return null;

  if (!isSupabaseConfigured()) {
    return cookieSession;
  }

  try {
    const supabase = getSupabaseServerClient();

    if (cookieSession.kind === "supplier") {
      const { data: sup } = await supabase
        .from("suppliers")
        .select("id, name, is_active")
        .eq("id", cookieSession.id)
        .maybeSingle();

      if (!sup || !sup.is_active) return null;

      // 若管理者執行過「全員強制登出」，一併踢除所有協力廠既有登入狀態
      const revokedAt = await getStaffForceLogoutAt(supabase);
      if (revokedAt > 0 && (cookieSession.iat ?? 0) < revokedAt) {
        return null;
      }

      return {
        ...cookieSession,
        kind: "supplier",
        display_name: sup.name,
        supplier_name: sup.name,
        is_admin: false,
        can_schedule: false,
        can_confirm_mo: false,
        can_order_supplier: false,
        can_approve_audit: false,
        can_reverse_tx: false,
        can_void_docs: false,
        can_manage_catalog: false,
        can_stock_tx: false,
        can_transfer: false,
        can_stock_plan: false,
        can_dispatch: false,
        can_driver: false,
        can_external_carrier: false,
        can_reserve: false,
        can_ship_kiosk: false,
        can_unship: false,
        visible_tabs: null,
      };
    }

    const { data: member } = await supabase
      .from("staff_members")
      .select("*")
      .eq("id", cookieSession.id)
      .maybeSingle();

    if (!member || !member.is_active) return null;

    const isAdmin = Boolean(
      member.is_admin || String(member.display_name || "").trim() === "陳明義"
    );

    // 若管理者執行過「全員強制登出」，踢除所有在該時間點之前登入的非管理者同事
    if (!isAdmin) {
      const revokedAt = await getStaffForceLogoutAt(supabase);
      if (revokedAt > 0 && (cookieSession.iat ?? 0) < revokedAt) {
        return null;
      }
    }

    const visibleTabs = isAdmin
      ? null
      : Array.isArray(member.visible_tabs)
      ? member.visible_tabs
      : [...DEFAULT_STAFF_VISIBLE_TABS];

    return {
      ...cookieSession,
      kind: "staff",
      display_name: member.display_name,
      is_admin: isAdmin,
      job_title: typeof member.job_title === "string" ? member.job_title.trim() : "",
      factory_scope: member.factory_scope || "ALL",
      line_scope: member.line_scope || "ALL",
      can_schedule: isAdmin || Boolean(member.can_schedule),
      can_confirm_mo: Boolean(member.can_confirm_mo),
      can_order_supplier: isAdmin || Boolean(member.can_order_supplier),
      can_approve_audit: isAdmin || Boolean(member.can_approve_audit),
      can_reverse_tx: isAdmin || Boolean(member.can_reverse_tx),
      can_void_docs: isAdmin || Boolean(member.can_void_docs),
      can_manage_catalog: isAdmin || Boolean(member.can_manage_catalog),
      can_stock_tx: isAdmin || Boolean(member.can_stock_tx),
      can_transfer: isAdmin || Boolean(member.can_transfer),
      can_stock_plan: isAdmin || Boolean(member.can_stock_plan),
      can_dispatch: isAdmin || Boolean(member.can_dispatch),
      can_driver: isAdmin || Boolean(member.can_driver),
      can_external_carrier: isAdmin || Boolean(member.can_external_carrier),
      can_reserve: isAdmin || Boolean(member.can_reserve),
      can_ship_kiosk: isAdmin || Boolean(member.can_ship_kiosk),
      can_unship: isAdmin || Boolean(member.can_unship),
      visible_tabs: visibleTabs,
    };
  } catch {
    return null;
  }
}

export async function requireAnySession(req: NextRequest): Promise<AuthResult> {
  const session = await resolveLiveSession(req);
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json({ error: "登入狀態已失效，請重新登入" }, { status: 401 }),
    };
  }
  return { ok: true, session };
}

export async function requireStaff(req: NextRequest): Promise<AuthResult> {
  const auth = await requireAnySession(req);
  if (!auth.ok) return auth;
  if (auth.session.kind !== "staff") {
    return {
      ok: false,
      response: NextResponse.json({ error: "無權限存取內部資源" }, { status: 403 }),
    };
  }
  return auth;
}

export async function requireAdmin(req: NextRequest): Promise<AuthResult> {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth;
  if (!auth.session.is_admin) {
    return {
      ok: false,
      response: NextResponse.json({ error: "僅最高管理者可執行此操作" }, { status: 403 }),
    };
  }
  return auth;
}

export async function requireStaffPerm(
  req: NextRequest,
  predicate: (session: SessionPayload) => boolean,
  errorMessage = "您的帳號無此操作權限"
): Promise<AuthResult> {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth;
  if (!auth.session.is_admin && !predicate(auth.session)) {
    return {
      ok: false,
      response: NextResponse.json({ error: errorMessage }, { status: 403 }),
    };
  }
  return auth;
}

export function canSessionViewTab(session: SessionPayload, tabId: string): boolean {
  if (session.kind !== "staff") return false;
  if (session.is_admin) return true;
  const tabs = session.visible_tabs;
  if (!Array.isArray(tabs)) {
    return (DEFAULT_STAFF_VISIBLE_TABS as readonly string[]).includes(tabId);
  }
  return tabs.includes(tabId);
}

/** 讀取動態啟用廠房代號（相容尚未執行 008 migration 的環境） */
export async function getActiveSiteSets(supabase: SupabaseClient): Promise<{
  allActive: Set<string>;
  factories: Set<string>;
}> {
  const { data, error } = await supabase
    .from("sites")
    .select("code, site_type, is_active")
    .eq("is_active", true);

  if (error || !Array.isArray(data) || data.length === 0) {
    return {
      allActive: new Set(["JS1", "JSH", "W3"]),
      factories: new Set(["JS1", "JSH"]),
    };
  }

  const allActive = new Set<string>();
  const factories = new Set<string>();
  for (const row of data) {
    const code = String(row.code || "").trim().toUpperCase();
    if (!code) continue;
    allActive.add(code);
    if (row.site_type === "factory") {
      factories.add(code);
    }
  }
  return {
    allActive: allActive.size > 0 ? allActive : new Set(["JS1", "JSH", "W3"]),
    factories: factories.size > 0 ? factories : new Set(["JS1", "JSH"]),
  };
}

/** 分頁完整撈取超過 1,000 筆的 Supabase 資料，避免靜默截斷 */
export async function fetchAllSupabaseRows<T>(
  queryFactory: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = 1000,
  maxRows = 20000
): Promise<{ data: T[]; error: { message: string } | null }> {
  const all: T[] = [];
  for (let offset = 0; offset < maxRows; offset += pageSize) {
    const { data, error } = await queryFactory(offset, offset + pageSize - 1);
    if (error) return { data: all, error };
    const rows = data ?? [];
    all.push(...rows);
    if (rows.length < pageSize) break;
  }
  return { data: all, error: null };
}
