import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  getSessionFromRequest,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  signSessionToken,
  verifyPassword,
  type SessionPayload,
} from "@/lib/auth";

export async function GET(req: NextRequest) {
  const session = getSessionFromRequest(req);

  if (!isSupabaseConfigured()) {
    return NextResponse.json({
      authenticated: Boolean(session),
      user: session,
      staffOptions: [],
      supplierOptions: [],
      migrationRequired: false,
    });
  }

  try {
    const supabase = getSupabaseServerClient();
    const [deptRes, staffRes, supRes] = await Promise.all([
      supabase.from("departments").select("id, name, sort_order").order("sort_order", { ascending: true }),
      supabase
        .from("staff_members")
        .select("*")
        .eq("is_active", true)
        .order("display_name", { ascending: true }),
      supabase
        .from("suppliers")
        .select("id, name, supplier_type, is_active, password_hash")
        .eq("is_active", true)
        .order("name", { ascending: true }),
    ]);

    const deptMap = new Map<string, string>();
    for (const d of deptRes.data ?? []) deptMap.set(d.id, d.name);

    // 若尚未執行 005_auth_passwords.sql（suppliers.password_hash 不存在），相容回退
    let supList: Array<{ id: string; name: string; supplier_type: string; password_hash?: string | null }> =
      supRes.data ?? [];
    let migrationRequired = false;

    if (supRes.error?.message?.includes("password_hash")) {
      migrationRequired = true;
      const fbSup = await supabase
        .from("suppliers")
        .select("id, name, supplier_type, is_active")
        .eq("is_active", true)
        .order("name", { ascending: true });
      supList = fbSup.data ?? [];
    }

    const staffRows = staffRes.data ?? [];
    if (staffRows.length > 0 && !("password_hash" in staffRows[0])) {
      migrationRequired = true;
    }

    // 若已登入為內部同仁，即時刷新資料庫最新權限
    let refreshedUser: SessionPayload | null = session;
    if (session && session.kind === "staff") {
      const liveMember = staffRows.find((s) => s.id === session.id);
      if (liveMember) {
        const isAdmin = Boolean(
          liveMember.is_admin || String(liveMember.display_name || "").trim() === "陳明義"
        );
        refreshedUser = {
          ...session,
          display_name: liveMember.display_name,
          is_admin: isAdmin,
          department_name: liveMember.department_id
            ? deptMap.get(liveMember.department_id) || "未分配"
            : "未分配",
          job_title: liveMember.job_title || "行政",
          factory_scope: liveMember.factory_scope || "ALL",
          line_scope: liveMember.line_scope || "ALL",
          can_schedule: isAdmin || Boolean(liveMember.can_schedule),
          can_confirm_mo: isAdmin || Boolean(liveMember.can_confirm_mo),
          can_order_supplier: isAdmin || Boolean(liveMember.can_order_supplier),
          can_approve_audit: isAdmin || Boolean(liveMember.can_approve_audit),
          can_reverse_tx: isAdmin || Boolean(liveMember.can_reverse_tx),
          can_void_docs: isAdmin || Boolean(liveMember.can_void_docs),
          can_manage_catalog: isAdmin || Boolean(liveMember.can_manage_catalog),
        };
      }
    }

    return NextResponse.json({
      authenticated: Boolean(refreshedUser),
      user: refreshedUser,
      migrationRequired,
      staffOptions: staffRows.map((s) => ({
        id: s.id,
        display_name: s.display_name,
        department_name: s.department_id ? deptMap.get(s.department_id) || "未分配" : "未分配",
        job_title: s.job_title || "行政",
        has_password: Boolean(s.password_hash),
      })),
      supplierOptions: supList.map((s) => ({
        id: s.id,
        name: s.name,
        supplier_type: s.supplier_type,
        has_password: Boolean(s.password_hash),
      })),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "讀取登入狀態失敗",
        authenticated: false,
        user: null,
        staffOptions: [],
        supplierOptions: [],
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      kind?: "staff" | "supplier";
      id?: string;
      password?: string;
      remember?: boolean;
    };

    const kind = body.kind === "supplier" ? "supplier" : "staff";
    const id = (body.id || "").trim();
    const password = String(body.password ?? "");
    const remember = body.remember !== false;

    if (!id) {
      return NextResponse.json({ error: "請選擇登入帳號" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const exp = Date.now() + (remember ? SESSION_MAX_AGE_SECONDS : 12 * 60 * 60) * 1000;
    let payload: SessionPayload;

    if (kind === "supplier") {
      const { data: sup, error } = await supabase
        .from("suppliers")
        .select("*")
        .eq("id", id)
        .eq("is_active", true)
        .single();

      if (error || !sup) {
        return NextResponse.json({ error: "找不到該協力廠帳號" }, { status: 404 });
      }

      if (!verifyPassword(password, sup.password_hash)) {
        return NextResponse.json({ error: "密碼錯誤，請重新輸入" }, { status: 401 });
      }

      payload = {
        kind: "supplier",
        id: sup.id,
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
        exp,
      };
    } else {
      const { data: member, error } = await supabase
        .from("staff_members")
        .select("*")
        .eq("id", id)
        .eq("is_active", true)
        .single();

      if (error || !member) {
        return NextResponse.json({ error: "找不到該同仁帳號" }, { status: 404 });
      }

      if (!verifyPassword(password, member.password_hash)) {
        return NextResponse.json({ error: "密碼錯誤，請重新輸入" }, { status: 401 });
      }

      let deptName = "未分配";
      if (member.department_id) {
        const { data: dept } = await supabase
          .from("departments")
          .select("name")
          .eq("id", member.department_id)
          .maybeSingle();
        if (dept?.name) deptName = dept.name;
      }

      const isAdmin = Boolean(
        member.is_admin || String(member.display_name || "").trim() === "陳明義"
      );

      payload = {
        kind: "staff",
        id: member.id,
        display_name: member.display_name,
        is_admin: isAdmin,
        department_name: deptName,
        job_title: member.job_title || "行政",
        factory_scope: member.factory_scope || "ALL",
        line_scope: member.line_scope || "ALL",
        can_schedule: isAdmin || Boolean(member.can_schedule),
        can_confirm_mo: isAdmin || Boolean(member.can_confirm_mo),
        can_order_supplier: isAdmin || Boolean(member.can_order_supplier),
        can_approve_audit: isAdmin || Boolean(member.can_approve_audit),
        can_reverse_tx: isAdmin || Boolean(member.can_reverse_tx),
        can_void_docs: isAdmin || Boolean(member.can_void_docs),
        can_manage_catalog: isAdmin || Boolean(member.can_manage_catalog),
        exp,
      };
    }

    const token = signSessionToken(payload);
    const res = NextResponse.json({ ok: true, user: payload });
    res.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: remember ? SESSION_MAX_AGE_SECONDS : 12 * 60 * 60,
    });
    return res;
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "登入失敗" },
      { status: 500 }
    );
  }
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return res;
}
