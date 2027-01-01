import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  DEFAULT_STAFF_VISIBLE_TABS,
  invalidateLiveSessionCache,
  requireAdmin,
  requireStaff,
} from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";

function replaceNameInArray(list: unknown, oldName: string, nextName: string): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const val = String(raw ?? "").trim();
    if (!val) continue;
    const mapped = val === oldName ? nextName : val;
    if (!seen.has(mapped)) {
      seen.add(mapped);
      out.push(mapped);
    }
  }
  return out;
}

async function cascadeStaffRename(
  supabase: SupabaseClient,
  oldName: string,
  nextName: string
): Promise<void> {
  if (!oldName || !nextName || oldName === nextName) return;

  await Promise.allSettled([
    // 1. 外務派單與未結案排程接單人
    supabase
      .from("production_schedules")
      .update({ assigned_driver: nextName })
      .eq("assigned_driver", oldName)
      .or("shipping_status.is.null,shipping_status.neq.shipped"),
    supabase
      .from("production_schedules")
      .update({ confirmed_by: nextName })
      .eq("confirmed_by", oldName)
      .eq("is_voided", false)
      .or("shipping_status.is.null,shipping_status.neq.shipped"),

    // 2. 產線接單指派 (dispatch_assignments.staff_names)
    (async () => {
      const { data: rows } = await supabase
        .from("dispatch_assignments")
        .select("factory_code, line_type, staff_names");
      const matched = (rows ?? []).filter(
        (r) => Array.isArray(r.staff_names) && r.staff_names.includes(oldName)
      );
      if (matched.length === 0) return;
      await Promise.all(
        matched.map((r) =>
          supabase
            .from("dispatch_assignments")
            .update({
              staff_names: replaceNameInArray(r.staff_names, oldName, nextName),
              updated_at: new Date().toISOString(),
            })
            .eq("factory_code", r.factory_code)
            .eq("line_type", r.line_type)
        )
      );
    })(),

    // 3. 半年度盤點（僅同步尚未併入正式庫存結案之活躍批次，保留已結案歷史快照）
    (async () => {
      const { data: sessions } = await supabase
        .from("stocktake_sessions")
        .select("id")
        .neq("status", "applied");
      const activeSessionIds = (sessions ?? []).map((s) => String(s.id)).filter(Boolean);
      if (activeSessionIds.length === 0) return;

      const { data: groups } = await supabase
        .from("stocktake_groups")
        .select("id, member_names, leader_names, confirmed_by")
        .in("session_id", activeSessionIds);

      const groupUpdates = (groups ?? [])
        .filter(
          (g) =>
            (Array.isArray(g.member_names) && g.member_names.includes(oldName)) ||
            (Array.isArray(g.leader_names) && g.leader_names.includes(oldName)) ||
            g.confirmed_by === oldName
        )
        .map((g) => {
          const gPatch: Record<string, unknown> = {};
          if (Array.isArray(g.member_names) && g.member_names.includes(oldName)) {
            gPatch.member_names = replaceNameInArray(g.member_names, oldName, nextName);
          }
          if (Array.isArray(g.leader_names) && g.leader_names.includes(oldName)) {
            gPatch.leader_names = replaceNameInArray(g.leader_names, oldName, nextName);
          }
          if (g.confirmed_by === oldName) {
            gPatch.confirmed_by = nextName;
          }
          return supabase.from("stocktake_groups").update(gPatch).eq("id", g.id);
        });

      await Promise.all([
        ...groupUpdates,
        supabase
          .from("stocktake_entries")
          .update({ counted_by: nextName })
          .in("session_id", activeSessionIds)
          .eq("counted_by", oldName),
        supabase
          .from("stocktake_entries")
          .update({ updated_by: nextName })
          .in("session_id", activeSessionIds)
          .eq("updated_by", oldName),
        supabase
          .from("stocktake_entries")
          .update({ checked_by: nextName })
          .in("session_id", activeSessionIds)
          .eq("checked_by", oldName),
      ]);
    })(),

    // 4. 個人備忘錄擁有者 (team_memos.owner_name)
    supabase.from("team_memos").update({ owner_name: nextName }).eq("owner_name", oldName),

    // 5. 同事通聯發件人與收件對象 (internal_messages)
    (async () => {
      await supabase
        .from("internal_messages")
        .update({ sender_name: nextName })
        .eq("sender_name", oldName);

      const [byArrRes, byStrRes] = await Promise.all([
        supabase
          .from("internal_messages")
          .select("id, recipient_name, recipient_names")
          .contains("recipient_names", [oldName]),
        supabase
          .from("internal_messages")
          .select("id, recipient_name, recipient_names")
          .ilike("recipient_name", `%${oldName}%`),
      ]);

      const msgMap = new Map<
        string,
        { id: string; recipient_name: string | null; recipient_names: unknown }
      >();
      for (const row of [...(byArrRes.data ?? []), ...(byStrRes.data ?? [])]) {
        if (row?.id) msgMap.set(String(row.id), row);
      }
      if (msgMap.size === 0) return;

      const updates: PromiseLike<unknown>[] = [];
      for (const m of msgMap.values()) {
        const rawList = Array.isArray(m.recipient_names)
          ? (m.recipient_names as string[])
          : m.recipient_name
          ? String(m.recipient_name)
              .split("、")
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
        const hasExactInList = rawList.includes(oldName);
        const nameTokens = String(m.recipient_name || "")
          .split("、")
          .map((s) => s.trim())
          .filter(Boolean);
        const hasExactInStr = nameTokens.includes(oldName);
        if (!hasExactInList && !hasExactInStr) continue;

        const nextList = hasExactInList
          ? replaceNameInArray(rawList, oldName, nextName)
          : rawList;
        const isBroadcast =
          m.recipient_name === "全體公告" ||
          m.recipient_name === "全體同事" ||
          nextList.includes("@all");
        const nextRecipientName = isBroadcast
          ? m.recipient_name
          : replaceNameInArray(
              nameTokens.length > 0 ? nameTokens : nextList,
              oldName,
              nextName
            ).join("、");

        updates.push(
          supabase
            .from("internal_messages")
            .update({
              ...(Array.isArray(m.recipient_names) ? { recipient_names: nextList } : {}),
              recipient_name: nextRecipientName,
            })
            .eq("id", m.id)
        );
      }
      if (updates.length > 0) {
        await Promise.all(updates);
      }
    })(),
  ]);
}

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;
  const isAdmin = auth.session.is_admin;

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      {
        error: "尚未設定 Supabase",
        departments: [],
        jobTitles: [],
        staff: [],
        dispatchAssignments: [],
        migrationRequired: false,
      },
      { status: 503 }
    );
  }

  try {
    const supabase = getSupabaseServerClient();
    const [deptRes, titleRes, staffRes, dispatchRes] = await Promise.all([
      supabase
        .from("departments")
        .select("*")
        .order("sort_order", { ascending: true })
        .order("name", { ascending: true }),
      supabase
        .from("job_titles")
        .select("*")
        .order("sort_order", { ascending: true })
        .order("name", { ascending: true }),
      supabase
        .from("staff_members")
        .select("*")
        .order("is_active", { ascending: false })
        .order("display_name", { ascending: true }),
      supabase.from("dispatch_assignments").select("factory_code, line_type, staff_names"),
    ]);

    if (deptRes.error || staffRes.error) {
      const errMsg = deptRes.error?.message || staffRes.error?.message || "讀取人員與單位資料失敗";
      const missingTable =
        errMsg.includes("does not exist") ||
        errMsg.includes("schema cache") ||
        errMsg.includes("departments") ||
        errMsg.includes("staff_members");
      return NextResponse.json(
        {
          error: errMsg,
          departments: [],
          jobTitles: [],
          staff: [],
          dispatchAssignments: [],
          migrationRequired: missingTable,
        },
        { status: 500 }
      );
    }

    const deptMap = new Map<string, string>();
    for (const d of deptRes.data ?? []) {
      deptMap.set(d.id, d.name);
    }

    const staff = (staffRes.data ?? [])
      .map((s, idx) => {
        const { password_hash, ...safeStaff } = s;
        const deptName = s.department_id ? deptMap.get(s.department_id) || "未分配" : "未分配";
        const sortOrder = typeof s.sort_order === "number" ? s.sort_order : (idx + 1) * 10;
        if (!isAdmin) {
          return {
            id: safeStaff.id,
            display_name: safeStaff.display_name,
            department_id: safeStaff.department_id,
            department_name: deptName,
            job_title: typeof s.job_title === "string" ? s.job_title.trim() : "",
            sort_order: sortOrder,
            is_active: Boolean(safeStaff.is_active),
          };
        }
        return {
          ...safeStaff,
          has_password: Boolean(password_hash),
          sort_order: sortOrder,
          can_stock_tx: Boolean(s.can_stock_tx),
          can_reserve: Boolean(s.can_reserve),
          can_ship_kiosk: Boolean(s.can_ship_kiosk),
          can_unship: Boolean(s.can_unship),
          can_announce: Boolean(s.can_announce),
          job_title: typeof s.job_title === "string" ? s.job_title.trim() : "",
          department_name: deptName,
        };
      })
      .sort((a, b) => {
        if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
        if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
        return String(a.display_name).localeCompare(String(b.display_name), "zh-Hant");
      });

    const dispatchAssignments = !dispatchRes.error && Array.isArray(dispatchRes.data)
      ? dispatchRes.data.map((row) => ({
          factory_code: row.factory_code,
          line_type: row.line_type,
          staff_names: Array.isArray(row.staff_names) ? row.staff_names : [],
        }))
      : [];

    return NextResponse.json({
      departments: deptRes.data ?? [],
      jobTitles: titleRes.data ?? [],
      staff,
      dispatchAssignments,
      migrationRequired: false,
      migration007Required: Boolean(dispatchRes.error),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "讀取人員與單位資料失敗",
        departments: [],
        jobTitles: [],
        staff: [],
        dispatchAssignments: [],
        migrationRequired: false,
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      target?: "department" | "job_title" | "staff";
      name?: string;
      sort_order?: number;
      display_name?: string;
      department_id?: string | null;
      job_title?: string;
      factory_scope?: string;
      line_scope?: string;
      supplier_name?: string | null;
      can_schedule?: boolean;
      can_confirm_mo?: boolean;
      can_order_supplier?: boolean;
      can_prepare_material?: boolean;
      can_approve_audit?: boolean;
      can_reverse_tx?: boolean;
      can_void_docs?: boolean;
      can_manage_catalog?: boolean;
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
    };

    const supabase = getSupabaseServerClient();

    if (body.target === "department" || body.target === "job_title") {
      const name = (body.name || "").trim();
      if (!name) {
        return NextResponse.json(
          { error: body.target === "department" ? "請填寫單位名稱" : "請填寫職位名稱" },
          { status: 400 }
        );
      }
      const table = body.target === "department" ? "departments" : "job_titles";
      const { data, error } = await supabase
        .from(table)
        .insert({
          name,
          sort_order: Number.isFinite(body.sort_order) ? Number(body.sort_order) : 10,
          is_active: true,
        })
        .select()
        .single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: String(data?.id || name),
        action_label: body.target === "department" ? "新增單位" : "新增職位",
        detail_text: `新增${body.target === "department" ? "所屬單位" : "所屬職位"}「${name}」`,
        operator_name: auth.session.display_name,
      });
      return NextResponse.json({ ok: true, item: data });
    }

    const displayName = (body.display_name || "").trim();
    if (!displayName) return NextResponse.json({ error: "請填寫同事姓名" }, { status: 400 });

    const [{ data: dupStaff }, supLookupRes] = await Promise.all([
      supabase.from("staff_members").select("id").eq("display_name", displayName).maybeSingle(),
      supabase.from("suppliers").select("id, name, contact_name, login_id"),
    ]);
    const allSups = supLookupRes.error
      ? (await supabase.from("suppliers").select("id, name, contact_name")).data ?? []
      : supLookupRes.data ?? [];
    if (dupStaff) {
      return NextResponse.json({ error: `同事姓名「${displayName}」已存在` }, { status: 409 });
    }
    const conflictSup = allSups.find((s) => {
      const supLogin =
        String((s as { login_id?: string }).login_id || "").trim() ||
        String(s.contact_name || "").trim();
      return supLogin === displayName;
    });
    if (conflictSup) {
      return NextResponse.json(
        {
          error: `「${displayName}」與協力廠「${conflictSup.name}」登入聯絡人同名，請先至協力廠名單為該廠設定防撞名登入帳號`,
        },
        { status: 409 }
      );
    }

    const insertRow: Record<string, unknown> = {
      display_name: displayName,
      department_id: body.department_id || null,
      job_title: (body.job_title || "").trim(),
      factory_scope: body.factory_scope || "ALL",
      line_scope: body.line_scope || "ALL",
      supplier_name: body.supplier_name || null,
      can_schedule: Boolean(body.can_schedule),
      can_confirm_mo: Boolean(body.can_confirm_mo),
      can_order_supplier: Boolean(body.can_order_supplier),
      can_prepare_material: Boolean(body.can_prepare_material),
      can_approve_audit: Boolean(body.can_approve_audit),
      can_reverse_tx: Boolean(body.can_reverse_tx),
      can_void_docs: Boolean(body.can_void_docs),
      can_manage_catalog: Boolean(body.can_manage_catalog),
      can_stock_tx: Boolean(body.can_stock_tx),
      can_transfer: Boolean(body.can_transfer),
      can_stock_plan: Boolean(body.can_stock_plan),
      can_dispatch: Boolean(body.can_dispatch),
      can_driver: Boolean(body.can_driver),
      can_external_carrier: Boolean(body.can_external_carrier),
      can_view_carriers: Boolean(body.can_view_carriers) || Boolean(body.can_manage_carriers),
      can_manage_carriers: Boolean(body.can_manage_carriers),
      can_export_carrier_photos: Boolean(body.can_export_carrier_photos),
      can_export_stocktake: Boolean(body.can_export_stocktake),
      can_reserve: Boolean(body.can_reserve),
      can_ship_kiosk: Boolean(body.can_ship_kiosk),
      can_unship: Boolean(body.can_unship),
      can_announce: Boolean(body.can_announce),
      ...(Number.isFinite(body.sort_order) ? { sort_order: Number(body.sort_order) } : {}),
      visible_tabs: Array.isArray(body.visible_tabs)
        ? body.visible_tabs
        : [...DEFAULT_STAFF_VISIBLE_TABS],
      is_active: true,
    };

    let { data, error } = await supabase
      .from("staff_members")
      .insert(insertRow)
      .select()
      .single();

    if (
      error &&
      (error.message.includes("can_transfer") ||
        error.message.includes("can_stock_plan") ||
        error.message.includes("can_dispatch") ||
        error.message.includes("can_driver") ||
        error.message.includes("can_external_carrier") ||
        error.message.includes("can_view_carriers") ||
        error.message.includes("can_manage_carriers") ||
        error.message.includes("can_export_carrier_photos") ||
        error.message.includes("can_export_stocktake") ||
        error.message.includes("can_prepare_material") ||
        error.message.includes("can_unship") ||
        error.message.includes("can_announce"))
    ) {
      if (error.message.includes("can_prepare_material")) {
        delete insertRow.can_prepare_material;
      } else if (error.message.includes("can_export_stocktake")) {
        delete insertRow.can_export_stocktake;
      } else if (error.message.includes("can_announce")) {
        delete insertRow.can_announce;
      } else if (error.message.includes("can_export_carrier_photos")) {
        delete insertRow.can_export_carrier_photos;
      } else if (
        error.message.includes("can_view_carriers") ||
        error.message.includes("can_manage_carriers")
      ) {
        delete insertRow.can_view_carriers;
        delete insertRow.can_manage_carriers;
        delete insertRow.can_export_carrier_photos;
      } else if (error.message.includes("can_unship")) {
        delete insertRow.can_unship;
      } else {
        delete insertRow.can_transfer;
        delete insertRow.can_stock_plan;
        delete insertRow.can_dispatch;
        delete insertRow.can_driver;
        delete insertRow.can_external_carrier;
        delete insertRow.can_view_carriers;
        delete insertRow.can_manage_carriers;
        delete insertRow.can_export_carrier_photos;
        delete insertRow.can_unship;
      }
      const retry = await supabase.from("staff_members").insert(insertRow).select().single();
      data = retry.data;
      error = retry.error;
    }

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await recordAuditLog(supabase, {
      ref_type: "system",
      ref_id: String(data?.id || displayName),
      action_label: "新增同事帳號",
      detail_text: `新增同事「${displayName}」（廠房：${insertRow.factory_scope}・職位：${
        insertRow.job_title || "未填"
      }）`,
      operator_name: auth.session.display_name,
    });
    const { password_hash: _ph, ...safeMember } = data;
    return NextResponse.json({ ok: true, member: { ...safeMember, has_password: Boolean(_ph) } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "新增失敗" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      target?:
        | "department"
        | "job_title"
        | "staff"
        | "staff_reorder"
        | "staff_factory_batch"
        | "dispatch_assignment";
      id?: string;
      ids?: string[];
      orderedIds?: string[];
      factory_code?: string;
      line_type?: "線槽" | "線架" | "燈槽" | "配件";
      staff_names?: string[];
      name?: string;
      sort_order?: number;
      is_active?: boolean;
      display_name?: string;
      department_id?: string | null;
      job_title?: string;
      factory_scope?: string;
      line_scope?: string;
      supplier_name?: string | null;
      can_schedule?: boolean;
      can_confirm_mo?: boolean;
      can_order_supplier?: boolean;
      can_prepare_material?: boolean;
      can_approve_audit?: boolean;
      can_reverse_tx?: boolean;
      can_void_docs?: boolean;
      can_manage_catalog?: boolean;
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
    };

    const supabase = getSupabaseServerClient();

    if (body.target === "staff_reorder") {
      const ids = Array.isArray(body.orderedIds) ? body.orderedIds.filter(Boolean) : [];
      if (ids.length === 0) return NextResponse.json({ error: "缺少排序名單" }, { status: 400 });
      const results = await Promise.all(
        ids.map((staffId, idx) =>
          supabase
            .from("staff_members")
            .update({ sort_order: (idx + 1) * 10 })
            .eq("id", staffId)
        )
      );
      const firstErr = results.find((r) => r.error)?.error;
      if (firstErr) return NextResponse.json({ error: firstErr.message }, { status: 500 });
      return NextResponse.json({ ok: true });
    }

    if (body.target === "staff_factory_batch") {
      const ids = Array.isArray(body.ids) ? body.ids.filter(Boolean) : [];
      const targetScope = (body.factory_scope || "ALL").trim() || "ALL";
      if (ids.length === 0) {
        return NextResponse.json({ error: "請至少勾選一位同事" }, { status: 400 });
      }
      const { error } = await supabase
        .from("staff_members")
        .update({ factory_scope: targetScope })
        .in("id", ids);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: `factory_batch_${targetScope}`,
        action_label: "批次移入廠房",
        detail_text: `將 ${ids.length} 位同事所屬廠房批次移入「${
          targetScope === "ALL" ? "未指定廠房" : targetScope
        }」`,
        operator_name: auth.session.display_name,
      });
      return NextResponse.json({ ok: true, count: ids.length });
    }

    if (body.target === "dispatch_assignment") {
      if (!body.factory_code || !body.line_type) {
        return NextResponse.json({ error: "缺少廠區或產線" }, { status: 400 });
      }
      const staffNames = Array.isArray(body.staff_names)
        ? body.staff_names.map((s) => String(s).trim()).filter(Boolean)
        : [];
      const { error } = await supabase
        .from("dispatch_assignments")
        .upsert(
          {
            factory_code: body.factory_code,
            line_type: body.line_type,
            staff_names: staffNames,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "factory_code,line_type" }
        );
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: `${body.factory_code}_${body.line_type}`,
        action_label: "更新產線接單指派",
        detail_text: `${body.factory_code} · ${body.line_type} 指派組長：${
          staffNames.length > 0 ? staffNames.join("、") : "清空（未指派）"
        }`,
        operator_name: auth.session.display_name,
      });
      return NextResponse.json({ ok: true });
    }

    if (!body.id) return NextResponse.json({ error: "缺少 ID" }, { status: 400 });

    if (body.target === "department" || body.target === "job_title") {
      const table = body.target === "department" ? "departments" : "job_titles";
      const patch: Record<string, unknown> = {};
      if (body.name !== undefined) patch.name = body.name.trim();
      if (body.sort_order !== undefined) patch.sort_order = Number(body.sort_order);
      if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active);
      const { data, error } = await supabase
        .from(table)
        .update(patch)
        .eq("id", body.id)
        .select()
        .single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      if (body.name !== undefined || body.is_active !== undefined) {
        await recordAuditLog(supabase, {
          ref_type: "system",
          ref_id: body.id,
          action_label: body.target === "department" ? "修改單位設定" : "修改職位設定",
          detail_text: `更新${body.target === "department" ? "單位" : "職位"}「${
            data?.name || body.id
          }」`,
          operator_name: auth.session.display_name,
        });
      }
      return NextResponse.json({ ok: true, item: data });
    }

    const { data: prevStaff } = await supabase
      .from("staff_members")
      .select("id, display_name")
      .eq("id", body.id)
      .maybeSingle();
    const prevDisplayName = typeof prevStaff?.display_name === "string" ? prevStaff.display_name.trim() : "";

    const patch: Record<string, unknown> = {};
    if (body.display_name !== undefined) {
      const nextName = body.display_name.trim();
      if (!nextName) return NextResponse.json({ error: "同事姓名不可為空" }, { status: 400 });
      const [{ data: dupStaff }, supLookupRes] = await Promise.all([
        supabase
          .from("staff_members")
          .select("id")
          .eq("display_name", nextName)
          .neq("id", body.id)
          .maybeSingle(),
        supabase.from("suppliers").select("id, name, contact_name, login_id"),
      ]);
      const allSups = supLookupRes.error
        ? (await supabase.from("suppliers").select("id, name, contact_name")).data ?? []
        : supLookupRes.data ?? [];
      if (dupStaff) {
        return NextResponse.json({ error: `同事姓名「${nextName}」已存在` }, { status: 409 });
      }
      const conflictSup = allSups.find((s) => {
        const supLogin =
          String((s as { login_id?: string }).login_id || "").trim() ||
          String(s.contact_name || "").trim();
        return supLogin === nextName;
      });
      if (conflictSup) {
        return NextResponse.json(
          {
            error: `「${nextName}」與協力廠「${conflictSup.name}」登入聯絡人同名，請先至協力廠名單為該廠設定防撞名登入帳號`,
          },
          { status: 409 }
        );
      }
      patch.display_name = nextName;
    }
    if (body.department_id !== undefined) patch.department_id = body.department_id || null;
    if (body.job_title !== undefined) patch.job_title = body.job_title.trim();
    if (body.factory_scope !== undefined) patch.factory_scope = body.factory_scope;
    if (body.line_scope !== undefined) patch.line_scope = body.line_scope;
    if (body.supplier_name !== undefined) patch.supplier_name = body.supplier_name || null;
    if (body.can_schedule !== undefined) patch.can_schedule = Boolean(body.can_schedule);
    if (body.can_confirm_mo !== undefined) patch.can_confirm_mo = Boolean(body.can_confirm_mo);
    if (body.can_order_supplier !== undefined) patch.can_order_supplier = Boolean(body.can_order_supplier);
    if (body.can_prepare_material !== undefined) patch.can_prepare_material = Boolean(body.can_prepare_material);
    if (body.can_approve_audit !== undefined) patch.can_approve_audit = Boolean(body.can_approve_audit);
    if (body.can_reverse_tx !== undefined) patch.can_reverse_tx = Boolean(body.can_reverse_tx);
    if (body.can_void_docs !== undefined) patch.can_void_docs = Boolean(body.can_void_docs);
    if (body.can_manage_catalog !== undefined) patch.can_manage_catalog = Boolean(body.can_manage_catalog);
    if (body.can_stock_tx !== undefined) patch.can_stock_tx = Boolean(body.can_stock_tx);
    if (body.can_transfer !== undefined) patch.can_transfer = Boolean(body.can_transfer);
    if (body.can_stock_plan !== undefined) patch.can_stock_plan = Boolean(body.can_stock_plan);
    if (body.can_dispatch !== undefined) patch.can_dispatch = Boolean(body.can_dispatch);
    if (body.can_driver !== undefined) patch.can_driver = Boolean(body.can_driver);
    if (body.can_external_carrier !== undefined) patch.can_external_carrier = Boolean(body.can_external_carrier);
    if (body.can_view_carriers !== undefined || body.can_manage_carriers !== undefined) {
      const manageVal =
        body.can_manage_carriers !== undefined ? Boolean(body.can_manage_carriers) : undefined;
      const viewVal =
        body.can_view_carriers !== undefined ? Boolean(body.can_view_carriers) : undefined;
      if (manageVal !== undefined) patch.can_manage_carriers = manageVal;
      if (viewVal !== undefined || manageVal === true) {
        patch.can_view_carriers = Boolean(viewVal || manageVal);
      }
    }
    if (body.can_export_carrier_photos !== undefined) {
      patch.can_export_carrier_photos = Boolean(body.can_export_carrier_photos);
    }
    if (body.can_export_stocktake !== undefined) {
      patch.can_export_stocktake = Boolean(body.can_export_stocktake);
    }
    if (body.can_reserve !== undefined) patch.can_reserve = Boolean(body.can_reserve);
    if (body.can_ship_kiosk !== undefined) patch.can_ship_kiosk = Boolean(body.can_ship_kiosk);
    if (body.can_unship !== undefined) patch.can_unship = Boolean(body.can_unship);
    if (body.can_announce !== undefined) patch.can_announce = Boolean(body.can_announce);
    if (body.sort_order !== undefined) patch.sort_order = Number(body.sort_order);
    if (body.visible_tabs !== undefined) patch.visible_tabs = body.visible_tabs;
    if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active);

    let { data, error } = await supabase
      .from("staff_members")
      .update(patch)
      .eq("id", body.id)
      .select()
      .single();

    if (
      error &&
      (error.message.includes("can_transfer") ||
        error.message.includes("can_stock_plan") ||
        error.message.includes("can_dispatch") ||
        error.message.includes("can_driver") ||
        error.message.includes("can_external_carrier") ||
        error.message.includes("can_view_carriers") ||
        error.message.includes("can_manage_carriers") ||
        error.message.includes("can_export_carrier_photos") ||
        error.message.includes("can_export_stocktake") ||
        error.message.includes("can_prepare_material") ||
        error.message.includes("can_unship") ||
        error.message.includes("can_announce"))
    ) {
      if (error.message.includes("can_prepare_material")) {
        delete patch.can_prepare_material;
      } else if (error.message.includes("can_export_stocktake")) {
        delete patch.can_export_stocktake;
      } else if (error.message.includes("can_announce")) {
        delete patch.can_announce;
      } else if (error.message.includes("can_export_carrier_photos")) {
        delete patch.can_export_carrier_photos;
      } else if (
        error.message.includes("can_view_carriers") ||
        error.message.includes("can_manage_carriers")
      ) {
        delete patch.can_view_carriers;
        delete patch.can_manage_carriers;
        delete patch.can_export_carrier_photos;
      } else if (error.message.includes("can_unship")) {
        delete patch.can_unship;
      } else {
        delete patch.can_transfer;
        delete patch.can_stock_plan;
        delete patch.can_dispatch;
        delete patch.can_driver;
        delete patch.can_external_carrier;
        delete patch.can_view_carriers;
        delete patch.can_manage_carriers;
        delete patch.can_export_carrier_photos;
        delete patch.can_unship;
      }
      const retry = await supabase
        .from("staff_members")
        .update(patch)
        .eq("id", body.id)
        .select()
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    invalidateLiveSessionCache(body.id);

    const updatedDisplayName =
      typeof data?.display_name === "string" ? data.display_name.trim() : "";
    const renamed =
      Boolean(prevDisplayName) &&
      Boolean(updatedDisplayName) &&
      prevDisplayName !== updatedDisplayName;
    if (renamed) {
      await cascadeStaffRename(supabase, prevDisplayName, updatedDisplayName);
    }

    if (!(Object.keys(patch).length === 1 && patch.sort_order !== undefined)) {
      const actionLabel =
        body.is_active !== undefined && Object.keys(patch).length === 1
          ? body.is_active
            ? "啟用同事帳號"
            : "停用同事帳號"
          : renamed
          ? "修改同事姓名與權限"
          : "修改同事與權限";
      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: body.id,
        action_label: actionLabel,
        detail_text: `${actionLabel}：${
          renamed ? `${prevDisplayName} → ${updatedDisplayName}（已自動同步派單／產線／盤點／通聯／備忘）` : data?.display_name || body.id
        }（廠房：${data?.factory_scope || "ALL"}・職位：${data?.job_title || "未填"}）`,
        operator_name: auth.session.display_name,
      });
    }
    const { password_hash: _ph, ...safeMember } = data;
    return NextResponse.json({ ok: true, member: { ...safeMember, has_password: Boolean(_ph) } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新失敗" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      target?: "department" | "job_title" | "staff";
      id?: string;
    };
    if (
      !body.id ||
      (body.target !== "department" && body.target !== "job_title" && body.target !== "staff")
    ) {
      return NextResponse.json({ error: "缺少刪除目標或 ID" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();

    if (body.target === "staff") {
      const { data: targetStaff } = await supabase
        .from("staff_members")
        .select("id, display_name, is_admin")
        .eq("id", body.id)
        .maybeSingle();
      if (!targetStaff) {
        return NextResponse.json({ error: "找不到該同事帳號" }, { status: 404 });
      }
      if (
        targetStaff.is_admin ||
        targetStaff.display_name === "陳明義" ||
        targetStaff.id === auth.session.id
      ) {
        return NextResponse.json(
          { error: "最高權限管理者或本人帳號無法刪除" },
          { status: 400 }
        );
      }
      const { error } = await supabase.from("staff_members").delete().eq("id", body.id);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      invalidateLiveSessionCache(body.id);
      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: body.id,
        action_label: "刪除同事帳號",
        detail_text: `永久刪除同事帳號「${targetStaff.display_name}」`,
        operator_name: auth.session.display_name,
      });
      return NextResponse.json({ ok: true, deletedName: targetStaff.display_name });
    }

    const table = body.target === "department" ? "departments" : "job_titles";
    const { data: dictRow } = await supabase
      .from(table)
      .select("name")
      .eq("id", body.id)
      .maybeSingle();
    const { error } = await supabase.from(table).delete().eq("id", body.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await recordAuditLog(supabase, {
      ref_type: "system",
      ref_id: body.id,
      action_label: body.target === "department" ? "刪除單位" : "刪除職位",
      detail_text: `刪除${body.target === "department" ? "所屬單位" : "所屬職位"}「${
        dictRow?.name || body.id
      }」`,
      operator_name: auth.session.display_name,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "刪除失敗" },
      { status: 500 }
    );
  }
}
