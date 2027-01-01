import { after, NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { fetchAllSupabaseRows, requireStaff } from "@/lib/serverAuth";
import { normalizeAreaTab } from "@/lib/stocktakeNote";
import type {
  StocktakeEntryItem,
  StocktakeEntryLogItem,
  StocktakeGroupItem,
  StocktakeSessionItem,
} from "@/types/erp";

function runStocktakeLogBackground(task: () => Promise<void>): Promise<void> {
  try {
    after(task);
    return Promise.resolve();
  } catch {
    return task();
  }
}

function isMissingTableError(msg?: string | null): boolean {
  if (!msg) return false;
  return (
    msg.includes("stocktake_sessions") ||
    msg.includes("stocktake_groups") ||
    msg.includes("stocktake_entries") ||
    msg.includes("does not exist")
  );
}

async function checkSessionAppliedLock(
  supabase: SupabaseClient,
  sessionId: string | null | undefined
): Promise<NextResponse | null> {
  const sid = (sessionId || "").trim();
  if (!sid) return null;
  const { data: sess } = await supabase
    .from("stocktake_sessions")
    .select("id, title, status")
    .eq("id", sid)
    .maybeSingle();
  if (sess && sess.status === "applied") {
    return NextResponse.json(
      {
        error: `盤點批次「${sess.title || ""}」已正式併入庫存結案，底稿已鎖定唯讀（如需新盤點請點「+ 新批次」）`,
      },
      { status: 400 }
    );
  }
  return null;
}

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({
      sessions: [],
      groups: [],
      entries: [],
      logs: [],
      migrationRequired: false,
    });
  }

  const { searchParams } = new URL(req.url);
  const entryId = (searchParams.get("entryId") || "").trim();
  const requestedSessionId = (searchParams.get("sessionId") || "").trim();
  const userName = auth.session.display_name;
  const isAdmin = Boolean(auth.session.is_admin);

  try {
    const supabase = getSupabaseServerClient();

    // 單筆修正歷史查詢
    if (entryId) {
      const { data: logs, error: logErr } = await supabase
        .from("stocktake_entry_logs")
        .select("*")
        .eq("entry_id", entryId)
        .order("created_at", { ascending: false })
        .limit(50);

      if (logErr) {
        if (isMissingTableError(logErr.message)) {
          return NextResponse.json({ logs: [], migrationRequired: true });
        }
        return NextResponse.json({ error: logErr.message }, { status: 500 });
      }
      return NextResponse.json({ logs: (logs ?? []) as StocktakeEntryLogItem[] });
    }

    const { data: sessionsData, error: sessErr } = await supabase
      .from("stocktake_sessions")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(30);

    if (sessErr) {
      if (isMissingTableError(sessErr.message)) {
        return NextResponse.json({
          sessions: [],
          groups: [],
          entries: [],
          migrationRequired: true,
        });
      }
      return NextResponse.json({ error: sessErr.message }, { status: 500 });
    }

    const sessions = (sessionsData ?? []) as StocktakeSessionItem[];
    const activeSession =
      sessions.find((s) => s.id === requestedSessionId) ??
      sessions.find((s) => s.status === "open") ??
      sessions[0] ??
      null;

    if (!activeSession) {
      return NextResponse.json({
        sessions: [],
        activeSessionId: null,
        groups: [],
        entries: [],
        migrationRequired: false,
      });
    }

    const [groupsRes, entriesRes] = await Promise.all([
      supabase
        .from("stocktake_groups")
        .select("*")
        .eq("session_id", activeSession.id)
        .order("sort_order", { ascending: true })
        .order("created_at", { ascending: true }),
      fetchAllSupabaseRows<StocktakeEntryItem>((from, to) =>
        supabase
          .from("stocktake_entries")
          .select("*")
          .eq("session_id", activeSession.id)
          .eq("is_deleted", false)
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to)
      ),
    ]);

    if (groupsRes.error) {
      return NextResponse.json({ error: groupsRes.error.message }, { status: 500 });
    }
    if (entriesRes.error) {
      return NextResponse.json({ error: entriesRes.error.message }, { status: 500 });
    }

    const allGroups = ((groupsRes.data ?? []) as StocktakeGroupItem[]).map((g) => ({
      ...g,
      area_tab: normalizeAreaTab(g.area_tab),
    }));
    const allEntries = (entriesRes.data ?? []) as StocktakeEntryItem[];

    const myLeaderGroupIds = new Set(
      allGroups
        .filter((g) => Array.isArray(g.leader_names) && g.leader_names.includes(userName))
        .map((g) => g.id)
    );
    const myMemberGroupIds = new Set(
      allGroups
        .filter((g) => Array.isArray(g.member_names) && g.member_names.includes(userName))
        .map((g) => g.id)
    );
    const isAnyLeader = myLeaderGroupIds.size > 0;
    const canExportStocktake = Boolean(isAdmin || auth.session.can_export_stocktake);
    const canApproveAudit = Boolean(isAdmin || auth.session.can_approve_audit);
    const canSeeAll = isAdmin || isAnyLeader || canApproveAudit || canExportStocktake;

    const visibleGroups = canSeeAll
      ? allGroups
      : allGroups.filter((g) => myMemberGroupIds.has(g.id));

    const visibleEntries = canSeeAll
      ? allEntries
      : allEntries.filter(
          (e) =>
            (e.group_id && myMemberGroupIds.has(e.group_id)) || e.counted_by === userName
        );

    return NextResponse.json({
      sessions,
      activeSessionId: activeSession.id,
      groups: visibleGroups,
      allGroupsCount: allGroups.length,
      entries: visibleEntries,
      myGroupIds: Array.from(myMemberGroupIds),
      myLeaderGroupIds: Array.from(myLeaderGroupIds),
      canSeeAll,
      canExportStocktake,
      migrationRequired: false,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取盤點資料失敗" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  const userName = auth.session.display_name;
  const isAdmin = Boolean(auth.session.is_admin);

  try {
    const body = (await req.json()) as {
      action?: "create_session" | "save_group" | "delete_group" | "add_entry";
      // create_session
      title?: string;
      scope_mode?: "accessories_light" | "all";
      area_tabs?: string[];
      // save_group / delete_group
      session_id?: string;
      group_id?: string;
      group_name?: string;
      area_tab?: string;
      default_site_code?: string;
      member_names?: string[];
      leader_names?: string[];
      sort_order?: number;
      // add_entry
      site_code?: string;
      sku?: string;
      spec_summary?: string;
      nature?: string;
      attribute?: string;
      unit?: string;
      is_unlisted?: boolean;
      qty?: number;
      note?: string;
    };

    const supabase = getSupabaseServerClient();

    if (body.action === "create_session") {
      if (!isAdmin) {
        return NextResponse.json({ error: "僅管理者可建立新盤點批次" }, { status: 403 });
      }
      const title = (body.title || "").trim();
      if (!title) {
        return NextResponse.json({ error: "請填寫盤點批次名稱" }, { status: 400 });
      }
      const cleanAreaTabs = Array.isArray(body.area_tabs)
        ? Array.from(new Set(body.area_tabs.map((t) => t.trim()).filter(Boolean)))
        : [];
      const insertSession: Record<string, unknown> = {
        title,
        status: "open",
        scope_mode: body.scope_mode === "all" ? "all" : "accessories_light",
        created_by: userName,
        ...(cleanAreaTabs.length > 0 ? { area_tabs: cleanAreaTabs } : {}),
      };
      let { data, error } = await supabase
        .from("stocktake_sessions")
        .insert(insertSession)
        .select("*")
        .single();
      if (error && error.message.includes("area_tabs")) {
        delete insertSession.area_tabs;
        const retry = await supabase
          .from("stocktake_sessions")
          .insert(insertSession)
          .select("*")
          .single();
        data = retry.data;
        error = retry.error;
      }
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true, session: data });
    }

    if (body.action === "save_group") {
      if (!isAdmin) {
        return NextResponse.json({ error: "僅管理者可設定盤點分組" }, { status: 403 });
      }
      const sessionId = (body.session_id || "").trim();
      const groupName = (body.group_name || "").trim();
      const areaTab = normalizeAreaTab(body.area_tab);
      if (!sessionId || !groupName) {
        return NextResponse.json({ error: "缺少批次或小組名稱" }, { status: 400 });
      }
      const appliedLockResp = await checkSessionAppliedLock(supabase, sessionId);
      if (appliedLockResp) return appliedLockResp;
      const basePayload: Record<string, unknown> = {
        session_id: sessionId,
        group_name: groupName,
        area_tab: areaTab,
        default_site_code: (body.default_site_code || "JS1").trim().toUpperCase(),
        member_names: Array.from(
          new Set((body.member_names ?? []).map((s) => s.trim()).filter(Boolean))
        ),
        leader_names: Array.from(
          new Set((body.leader_names ?? []).map((s) => s.trim()).filter(Boolean))
        ),
      };
      if (body.group_id) {
        // 編輯既有小組時，若未顯式傳入 sort_order，保留原排序絕不歸零
        if (typeof body.sort_order === "number" && Number.isFinite(body.sort_order)) {
          basePayload.sort_order = body.sort_order;
        }
        let { data, error } = await supabase
          .from("stocktake_groups")
          .update(basePayload)
          .eq("id", body.group_id)
          .select("*")
          .single();
        if (error && error.message.includes("area_tab")) {
          delete basePayload.area_tab;
          const retry = await supabase
            .from("stocktake_groups")
            .update(basePayload)
            .eq("id", body.group_id)
            .select("*")
            .single();
          data = retry.data;
          error = retry.error;
        }
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        // 同步更新既有盤點紀錄上的小組名稱，避免盤點總表顯示舊組名
        await supabase
          .from("stocktake_entries")
          .update({ group_name: groupName })
          .eq("group_id", body.group_id);
        return NextResponse.json({
          ok: true,
          group: { ...(data as StocktakeGroupItem), area_tab: normalizeAreaTab(data?.area_tab ?? areaTab) },
        });
      }
      const insertGroupPayload: Record<string, unknown> = {
        ...basePayload,
        sort_order:
          typeof body.sort_order === "number" && Number.isFinite(body.sort_order)
            ? body.sort_order
            : 0,
      };
      let { data, error } = await supabase
        .from("stocktake_groups")
        .insert(insertGroupPayload)
        .select("*")
        .single();
      if (error && error.message.includes("area_tab")) {
        delete insertGroupPayload.area_tab;
        const retry = await supabase
          .from("stocktake_groups")
          .insert(insertGroupPayload)
          .select("*")
          .single();
        data = retry.data;
        error = retry.error;
      }
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({
        ok: true,
        group: { ...(data as StocktakeGroupItem), area_tab: normalizeAreaTab(data?.area_tab ?? areaTab) },
      });
    }

    if (body.action === "delete_group") {
      if (!isAdmin) {
        return NextResponse.json({ error: "僅管理者可刪除盤點分組" }, { status: 403 });
      }
      if (!body.group_id) {
        return NextResponse.json({ error: "缺少小組 ID" }, { status: 400 });
      }
      const { data: delGrp } = await supabase
        .from("stocktake_groups")
        .select("session_id")
        .eq("id", body.group_id)
        .maybeSingle();
      const delLockResp = await checkSessionAppliedLock(supabase, delGrp?.session_id);
      if (delLockResp) return delLockResp;
      const { count: existingEntryCount } = await supabase
        .from("stocktake_entries")
        .select("id", { count: "exact", head: true })
        .eq("group_id", body.group_id)
        .eq("is_deleted", false);
      if ((existingEntryCount ?? 0) > 0) {
        return NextResponse.json(
          {
            error: `此小組已有 ${existingEntryCount} 筆盤點紀錄，不可直接刪除（請先刪除或調整紀錄）`,
          },
          { status: 400 }
        );
      }
      const { error } = await supabase
        .from("stocktake_groups")
        .delete()
        .eq("id", body.group_id);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true });
    }

    if (body.action === "add_entry") {
      const sessionId = (body.session_id || "").trim();
      if (!sessionId) {
        return NextResponse.json({ error: "尚未選擇盤點批次" }, { status: 400 });
      }
      const addLockResp = await checkSessionAppliedLock(supabase, sessionId);
      if (addLockResp) return addLockResp;
      const isUnlisted = Boolean(body.is_unlisted);
      const sku = (body.sku || "").trim();
      const specSummary = (body.spec_summary || "").trim();
      if (!isUnlisted && !sku) {
        return NextResponse.json({ error: "請選擇產品編號" }, { status: 400 });
      }
      if (isUnlisted && !specSummary) {
        return NextResponse.json({ error: "請填寫臨時新品品名／規格" }, { status: 400 });
      }
      const qty = Math.max(0, Math.round(Number(body.qty ?? 0)));

      // 自動解析所屬小組（非管理者須受所屬分組、未分組阻擋、固定廠區與組長確認鎖定限制）
      let targetGroup: StocktakeGroupItem | null = null;
      if (body.group_id) {
        const { data: oneGroup } = await supabase
          .from("stocktake_groups")
          .select("*")
          .eq("id", body.group_id)
          .maybeSingle();
        targetGroup = (oneGroup as StocktakeGroupItem | null) ?? null;
      }
      if (!isAdmin) {
        const { data: groupsData } = await supabase
          .from("stocktake_groups")
          .select("*")
          .eq("session_id", sessionId);
        const allSessGroups = (groupsData ?? []) as StocktakeGroupItem[];
        const myAssigned = allSessGroups.filter(
          (g) =>
            (Array.isArray(g.member_names) && g.member_names.includes(userName)) ||
            (Array.isArray(g.leader_names) && g.leader_names.includes(userName))
        );
        // 提議 A：尚未分配至任何盤點小組者，禁止以未分組身分新增盤點紀錄
        if (myAssigned.length === 0) {
          return NextResponse.json(
            { error: "您尚未被分配到盤點小組，請聯繫盤點組長／管理者設定分組後再進行盤點" },
            { status: 403 }
          );
        }
        if (targetGroup && !myAssigned.some((g) => g.id === targetGroup?.id)) {
          return NextResponse.json(
            { error: "您僅可新增自己所屬盤點小組的盤點紀錄" },
            { status: 403 }
          );
        }
        if (!targetGroup) {
          targetGroup = myAssigned.find((g) => !g.is_confirmed) ?? myAssigned[0] ?? null;
        }
      } else if (!targetGroup) {
        const { data: groupsData } = await supabase
          .from("stocktake_groups")
          .select("*")
          .eq("session_id", sessionId);
        const groups = (groupsData ?? []) as StocktakeGroupItem[];
        targetGroup =
          groups.find((g) => Array.isArray(g.member_names) && g.member_names.includes(userName)) ??
          groups.find((g) => Array.isArray(g.leader_names) && g.leader_names.includes(userName)) ??
          null;
      }

      if (targetGroup?.is_confirmed && !isAdmin) {
        return NextResponse.json(
          {
            error: `「${targetGroup.group_name}」已由組長確認鎖定，組員不可再新增、修改或刪除盤點內容`,
          },
          { status: 400 }
        );
      }

      // 一般組員（非管理者、非該組組長）強制鎖定使用該組設定的盤點廠區，不可自行更動
      const isLeaderOfTargetGroup = Boolean(
        targetGroup &&
          Array.isArray(targetGroup.leader_names) &&
          targetGroup.leader_names.includes(userName)
      );
      const siteCode = (
        !isAdmin && !isLeaderOfTargetGroup && targetGroup?.default_site_code
          ? targetGroup.default_site_code
          : body.site_code || targetGroup?.default_site_code || "JS1"
      )
        .trim()
        .toUpperCase();

      const { data: entry, error: insErr } = await supabase
        .from("stocktake_entries")
        .insert({
          session_id: sessionId,
          group_id: targetGroup?.id ?? null,
          group_name: targetGroup?.group_name || "未分組",
          site_code: siteCode,
          sku: isUnlisted ? "" : sku,
          spec_summary: specSummary || sku,
          nature: (body.nature || "").trim(),
          attribute: (body.attribute || "").trim(),
          unit: (body.unit || "只").trim() || "只",
          is_unlisted: isUnlisted,
          qty,
          original_qty: qty,
          note: (body.note || "").trim(),
          counted_by: userName,
          updated_by: userName,
        })
        .select("*")
        .single();

      if (insErr || !entry) {
        return NextResponse.json(
          { error: insErr?.message || "新增盤點紀錄失敗" },
          { status: 500 }
        );
      }

      await runStocktakeLogBackground(async () => {
        try {
          await supabase.from("stocktake_entry_logs").insert({
            session_id: sessionId,
            entry_id: entry.id,
            action: "新增",
            actor_name: userName,
            prev_qty: null,
            next_qty: qty,
            note: (body.note || "").trim(),
          });
        } catch {
          // 靜默容錯
        }
      });

      return NextResponse.json({ ok: true, entry });
    }

    return NextResponse.json({ error: "不支援的操作" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "操作失敗" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  const userName = auth.session.display_name;
  const isAdmin = Boolean(auth.session.is_admin);

  try {
    const body = (await req.json()) as {
      action?:
        | "update_entry"
        | "toggle_check"
        | "delete_entry"
        | "confirm_group"
        | "unconfirm_group"
        | "reorder_groups"
        | "reorder_tabs"
        | "update_session";
      entry_id?: string;
      group_id?: string;
      ordered_ids?: string[];
      area_tabs?: string[];
      session_id?: string;
      qty?: number;
      site_code?: string;
      note?: string;
      reason?: string;
      title?: string;
      scope_mode?: "accessories_light" | "all";
      is_unlisted?: boolean;
      sku?: string;
      spec_summary?: string;
      nature?: string;
      attribute?: string;
      unit?: string;
    };

    const supabase = getSupabaseServerClient();

    if (body.action === "update_session") {
      if (!isAdmin) return NextResponse.json({ error: "僅管理者可修改批次設定" }, { status: 403 });
      if (!body.session_id) return NextResponse.json({ error: "缺少批次 ID" }, { status: 400 });
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (body.title?.trim()) patch.title = body.title.trim();
      if (body.scope_mode === "all" || body.scope_mode === "accessories_light") {
        patch.scope_mode = body.scope_mode;
      }
      const { data, error } = await supabase
        .from("stocktake_sessions")
        .update(patch)
        .eq("id", body.session_id)
        .select("*")
        .single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true, session: data });
    }

    if (body.action === "reorder_tabs") {
      if (!isAdmin) {
        return NextResponse.json({ error: "僅管理者可調整頁籤順序" }, { status: 403 });
      }
      if (!body.session_id) {
        return NextResponse.json({ error: "缺少批次 ID" }, { status: 400 });
      }
      const tabs = Array.isArray(body.area_tabs)
        ? Array.from(new Set(body.area_tabs.map((x) => String(x || "").trim()).filter(Boolean)))
        : [];
      const { error } = await supabase
        .from("stocktake_sessions")
        .update({ area_tabs: tabs, updated_at: new Date().toISOString() })
        .eq("id", body.session_id);
      if (error && !error.message.includes("area_tabs")) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      return NextResponse.json({ ok: true, area_tabs: tabs });
    }

    if (body.action === "reorder_groups") {
      if (!isAdmin) {
        return NextResponse.json({ error: "僅管理者可調整小組順序" }, { status: 403 });
      }
      const orderedIds = Array.isArray(body.ordered_ids)
        ? body.ordered_ids.map((x) => String(x || "").trim()).filter(Boolean)
        : [];
      if (orderedIds.length === 0) {
        return NextResponse.json({ error: "缺少小組排序清單" }, { status: 400 });
      }
      const results = await Promise.all(
        orderedIds.map((gid, idx) =>
          supabase
            .from("stocktake_groups")
            .update({ sort_order: (idx + 1) * 10 })
            .eq("id", gid)
        )
      );
      const firstErr = results.find((r) => r.error)?.error;
      if (firstErr) return NextResponse.json({ error: firstErr.message }, { status: 500 });
      return NextResponse.json({ ok: true });
    }

    if (body.action === "confirm_group" || body.action === "unconfirm_group") {
      if (!body.group_id) return NextResponse.json({ error: "缺少小組 ID" }, { status: 400 });
      const { data: grp, error: grpErr } = await supabase
        .from("stocktake_groups")
        .select("*")
        .eq("id", body.group_id)
        .single();
      if (grpErr || !grp) {
        return NextResponse.json({ error: "找不到該小組" }, { status: 404 });
      }
      const groupRow = grp as StocktakeGroupItem;
      const grpLockResp = await checkSessionAppliedLock(supabase, groupRow.session_id);
      if (grpLockResp) return grpLockResp;
      const isGroupLeader =
        Array.isArray(groupRow.leader_names) && groupRow.leader_names.includes(userName);
      if (!isAdmin && !isGroupLeader) {
        return NextResponse.json(
          { error: "僅該組指派組長或管理者可執行確認／解鎖" },
          { status: 403 }
        );
      }

      const confirming = body.action === "confirm_group";
      const { data: updated, error: upErr } = await supabase
        .from("stocktake_groups")
        .update({
          is_confirmed: confirming,
          confirmed_by: confirming ? userName : "",
          confirmed_at: confirming ? new Date().toISOString() : null,
        })
        .eq("id", body.group_id)
        .select("*")
        .single();
      if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });
      return NextResponse.json({ ok: true, group: updated });
    }

    if (!body.entry_id) {
      return NextResponse.json({ error: "缺少盤點紀錄 ID" }, { status: 400 });
    }

    const { data: entryData, error: entryErr } = await supabase
      .from("stocktake_entries")
      .select("*")
      .eq("id", body.entry_id)
      .single();
    if (entryErr || !entryData) {
      return NextResponse.json({ error: "找不到該筆盤點紀錄" }, { status: 404 });
    }
    const entry = entryData as StocktakeEntryItem;
    const entryLockResp = await checkSessionAppliedLock(supabase, entry.session_id);
    if (entryLockResp) return entryLockResp;

    let groupRow: StocktakeGroupItem | null = null;
    if (entry.group_id) {
      const { data: g } = await supabase
        .from("stocktake_groups")
        .select("*")
        .eq("id", entry.group_id)
        .maybeSingle();
      groupRow = (g as StocktakeGroupItem | null) ?? null;
    }

    const isGroupMember =
      Boolean(groupRow?.member_names?.includes(userName)) || entry.counted_by === userName;
    const isGroupLeader = Boolean(groupRow?.leader_names?.includes(userName));

    if (body.action === "toggle_check") {
      if (!isAdmin && !isGroupLeader) {
        return NextResponse.json({ error: "僅指派組長或管理者可標記抽查" }, { status: 403 });
      }
      if (groupRow?.is_confirmed && !isAdmin) {
        return NextResponse.json(
          { error: `「${groupRow.group_name}」已確認鎖定，如需變更抽查狀態請先解鎖` },
          { status: 400 }
        );
      }
      const nextChecked = !entry.is_checked;
      const { data: updated, error: upErr } = await supabase
        .from("stocktake_entries")
        .update({
          is_checked: nextChecked,
          checked_by: nextChecked ? userName : "",
          checked_at: nextChecked ? new Date().toISOString() : null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", entry.id)
        .select("*")
        .single();
      if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

      await runStocktakeLogBackground(async () => {
        try {
          await supabase.from("stocktake_entry_logs").insert({
            session_id: entry.session_id,
            entry_id: entry.id,
            action: nextChecked ? "抽查確認" : "取消抽查",
            actor_name: userName,
            prev_qty: entry.qty,
            next_qty: entry.qty,
            note: (body.reason || "").trim(),
          });
        } catch {
          // 靜默容錯
        }
      });
      return NextResponse.json({ ok: true, entry: updated });
    }

    if (body.action === "update_entry") {
      if (!isAdmin && !isGroupLeader && !isGroupMember) {
        return NextResponse.json({ error: "您無權修正此筆盤點紀錄" }, { status: 403 });
      }
      if (groupRow?.is_confirmed && !isAdmin) {
        return NextResponse.json(
          { error: `「${groupRow.group_name}」已由組長確認鎖定，請先解鎖後再修正` },
          { status: 400 }
        );
      }
      const nextQty = Math.max(0, Math.round(Number(body.qty ?? entry.qty)));
      // 一般組員不可更改盤點廠區（僅管理者或該組組長可調整）
      const nextSite = (
        !isAdmin && !isGroupLeader
          ? entry.site_code
          : body.site_code || entry.site_code
      )
        .trim()
        .toUpperCase();
      const nextNote = body.note !== undefined ? body.note.trim() : entry.note;

      // 允許在組長確認鎖定前（或管理者隨時）修正品名／更換產編／切換臨時新品
      const hasProductPatch =
        body.is_unlisted !== undefined ||
        body.sku !== undefined ||
        body.spec_summary !== undefined ||
        body.unit !== undefined;

      let nextIsUnlisted = Boolean(entry.is_unlisted);
      let nextSku = (entry.sku || "").trim();
      let nextSpec = (entry.spec_summary || "").trim();
      let nextNature = (entry.nature || "").trim();
      let nextAttr = (entry.attribute || "").trim();
      let nextUnit = (entry.unit || "只").trim() || "只";

      if (hasProductPatch) {
        nextIsUnlisted =
          body.is_unlisted !== undefined ? Boolean(body.is_unlisted) : Boolean(entry.is_unlisted);
        if (!nextIsUnlisted) {
          const requestedSku = (body.sku !== undefined ? body.sku : entry.sku || "").trim();
          if (!requestedSku) {
            return NextResponse.json({ error: "請選擇有效的產品編號" }, { status: 400 });
          }
          if (requestedSku !== (entry.sku || "").trim() || Boolean(entry.is_unlisted)) {
            const [{ data: catRow, error: catErr }, { data: bomHit }] = await Promise.all([
              supabase
                .from("product_catalog")
                .select("sku, spec_summary, nature, attribute, unit")
                .eq("sku", requestedSku)
                .eq("is_disabled", false)
                .maybeSingle(),
              supabase
                .from("sku_bom_components")
                .select("parent_sku")
                .eq("parent_sku", requestedSku)
                .limit(1),
            ]);
            if (catErr) {
              return NextResponse.json({ error: catErr.message }, { status: 500 });
            }
            if (Array.isArray(bomHit) && bomHit.length > 0) {
              return NextResponse.json(
                { error: "線槽組合套件（A / A-）請分別盤點槽體與蓋板單體，不可直接選擇組合套件" },
                { status: 400 }
              );
            }
            if (!catRow) {
              return NextResponse.json(
                { error: `找不到產品編號「${requestedSku}」，請重新搜尋並點選品項` },
                { status: 400 }
              );
            }
            const c = catRow as {
              sku: string;
              spec_summary?: string | null;
              nature?: string | null;
              attribute?: string | null;
              unit?: string | null;
            };
            nextSku = c.sku.trim();
            nextSpec = (c.spec_summary || c.sku).trim();
            nextNature = (c.nature || "").trim();
            nextAttr = (c.attribute || "").trim();
            nextUnit = (c.unit || "只").trim() || "只";
          }
        } else {
          const requestedSpec = (
            body.spec_summary !== undefined ? body.spec_summary : entry.spec_summary || ""
          ).trim();
          if (!requestedSpec) {
            return NextResponse.json({ error: "請填寫臨時新品品名／規格" }, { status: 400 });
          }
          nextSku = "";
          nextSpec = requestedSpec;
          nextNature =
            body.nature !== undefined
              ? body.nature.trim()
              : entry.is_unlisted
                ? (entry.nature || "").trim()
                : "";
          nextAttr =
            body.attribute !== undefined
              ? body.attribute.trim()
              : entry.is_unlisted
                ? (entry.attribute || "").trim()
                : "";
          nextUnit = (body.unit !== undefined ? body.unit : entry.unit || "只").trim() || "只";
        }
      }

      const itemChanged =
        nextIsUnlisted !== Boolean(entry.is_unlisted) ||
        nextSku !== (entry.sku || "").trim() ||
        nextSpec !== (entry.spec_summary || "").trim() ||
        nextUnit !== ((entry.unit || "只").trim() || "只");

      const { data: updated, error: upErr } = await supabase
        .from("stocktake_entries")
        .update({
          qty: nextQty,
          site_code: nextSite,
          note: nextNote,
          is_unlisted: nextIsUnlisted,
          sku: nextSku,
          spec_summary: nextSpec,
          nature: nextNature,
          attribute: nextAttr,
          unit: nextUnit,
          updated_by: userName,
          updated_at: new Date().toISOString(),
        })
        .eq("id", entry.id)
        .select("*")
        .single();
      if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

      const changeNotes: string[] = [];
      if (itemChanged) {
        const prevLabel = entry.is_unlisted
          ? `臨時新品：${entry.spec_summary}`
          : `${entry.spec_summary} (${entry.sku})`;
        const nextLabel = nextIsUnlisted
          ? `臨時新品：${nextSpec}`
          : `${nextSpec} (${nextSku})`;
        const unitSuffix = nextUnit !== entry.unit ? `（單位 ${entry.unit}→${nextUnit}）` : "";
        changeNotes.push(`更換品項：${prevLabel} → ${nextLabel}${unitSuffix}`);
      }
      if (nextSite !== entry.site_code) changeNotes.push(`廠區 ${entry.site_code}→${nextSite}`);
      if (nextNote !== entry.note) changeNotes.push(`備註：${nextNote || "(清空)"}`);
      if (body.reason?.trim()) changeNotes.push(body.reason.trim());

      const logAction =
        itemChanged && nextQty === entry.qty
          ? "更換品項"
          : itemChanged
            ? "更換品項並修正"
            : "修正數量";

      await runStocktakeLogBackground(async () => {
        try {
          await supabase.from("stocktake_entry_logs").insert({
            session_id: entry.session_id,
            entry_id: entry.id,
            action: logAction,
            actor_name: userName,
            prev_qty: entry.qty,
            next_qty: nextQty,
            note: changeNotes.join("｜"),
          });
        } catch {
          // 靜默容錯
        }
      });

      return NextResponse.json({
        ok: true,
        entry: updated,
        log_action: logAction,
        log_note: changeNotes.join("｜"),
      });
    }

    if (body.action === "delete_entry") {
      if (!isAdmin && !isGroupLeader && !isGroupMember) {
        return NextResponse.json({ error: "您無權刪除此筆盤點紀錄" }, { status: 403 });
      }
      if (groupRow?.is_confirmed && !isAdmin) {
        return NextResponse.json(
          { error: `「${groupRow.group_name}」已由組長確認鎖定，無法刪除` },
          { status: 400 }
        );
      }
      const { error: delErr } = await supabase
        .from("stocktake_entries")
        .update({
          is_deleted: true,
          updated_by: userName,
          updated_at: new Date().toISOString(),
        })
        .eq("id", entry.id);
      if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 });

      await runStocktakeLogBackground(async () => {
        try {
          await supabase.from("stocktake_entry_logs").insert({
            session_id: entry.session_id,
            entry_id: entry.id,
            action: "刪除",
            actor_name: userName,
            prev_qty: entry.qty,
            next_qty: 0,
            note: (body.reason || "組員／抽查移除誤植").trim(),
          });
        } catch {
          // 靜默容錯
        }
      });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "不支援的操作" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新失敗" },
      { status: 500 }
    );
  }
}
