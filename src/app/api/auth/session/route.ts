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
import { getStaffForceLogoutAt } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";
import {
  checkLoginLock,
  clearLoginFailures,
  getClientIp,
  recordLoginFailure,
} from "@/lib/loginRateLimit";

export async function GET(req: NextRequest) {
  const session = getSessionFromRequest(req);

  // 未登入時不回傳任何員工或協力廠名單，避免公開網址外洩組織資訊
  if (!session) {
    return NextResponse.json({
      authenticated: false,
      user: null,
      hasPassword: false,
    });
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json({
      authenticated: true,
      user: session,
      hasPassword: false,
    });
  }

  try {
    const supabase = getSupabaseServerClient();

    if (session.kind === "supplier") {
      let supRes = await supabase
        .from("suppliers")
        .select("id, name, contact_name, login_id, can_confirm_material_pickup, is_active, password_hash")
        .eq("id", session.id)
        .maybeSingle();
      if (
        supRes.error &&
        (supRes.error.message.includes("login_id") ||
          supRes.error.message.includes("can_confirm_material_pickup"))
      ) {
        const fb = await supabase
          .from("suppliers")
          .select("id, name, contact_name, is_active, password_hash")
          .eq("id", session.id)
          .maybeSingle();
        supRes = {
          ...fb,
          data: fb.data
            ? { ...fb.data, login_id: "", can_confirm_material_pickup: true }
            : null,
        } as typeof supRes;
      }
      const sup = supRes.data;

      if (!sup || !sup.is_active) {
        const res = NextResponse.json({ authenticated: false, user: null, hasPassword: false });
        res.cookies.set(SESSION_COOKIE_NAME, "", {
          httpOnly: true,
          sameSite: "lax",
          secure: process.env.NODE_ENV === "production",
          path: "/",
          maxAge: 0,
        });
        return res;
      }

      const revokedAt = await getStaffForceLogoutAt(supabase);
      if (revokedAt > 0 && (session.iat ?? 0) < revokedAt) {
        const res = NextResponse.json({ authenticated: false, user: null, hasPassword: false });
        res.cookies.set(SESSION_COOKIE_NAME, "", {
          httpOnly: true,
          sameSite: "lax",
          secure: process.env.NODE_ENV === "production",
          path: "/",
          maxAge: 0,
        });
        return res;
      }

      const supplierHasPassword = Boolean(sup.password_hash);
      const supplierUser: SessionPayload = {
        ...session,
        display_name: String(sup.contact_name || "").trim() || sup.name,
        supplier_name: sup.name,
        can_confirm_material_pickup: sup.can_confirm_material_pickup !== false,
      };
      const res = NextResponse.json({
        authenticated: true,
        user: supplierUser,
        hasPassword: supplierHasPassword,
      });
      // 若協力廠尚未設密碼卻持有舊版 30 天長效 Cookie，立即降級為單次工作階段 Cookie
      if (!supplierHasPassword && session.exp - (session.iat ?? 0) > 14 * 60 * 60 * 1000) {
        const nowMs = Date.now();
        res.cookies.set(
          SESSION_COOKIE_NAME,
          signSessionToken({ ...supplierUser, iat: nowMs, exp: nowMs + 12 * 60 * 60 * 1000 }),
          {
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.NODE_ENV === "production",
            path: "/",
          }
        );
      }
      return res;
    }

    const { data: liveMember } = await supabase
      .from("staff_members")
      .select("*")
      .eq("id", session.id)
      .maybeSingle();

    if (!liveMember || !liveMember.is_active) {
      const res = NextResponse.json({ authenticated: false, user: null, hasPassword: false });
      res.cookies.set(SESSION_COOKIE_NAME, "", {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 0,
      });
      return res;
    }

    let deptName = session.department_name || "未分配";
    if (liveMember.department_id) {
      const { data: dept } = await supabase
        .from("departments")
        .select("name")
        .eq("id", liveMember.department_id)
        .maybeSingle();
      if (dept?.name) deptName = dept.name;
    }

    const isAdmin = Boolean(
      liveMember.is_admin || String(liveMember.display_name || "").trim() === "陳明義"
    );

    if (!isAdmin) {
      const revokedAt = await getStaffForceLogoutAt(supabase);
      if (revokedAt > 0 && (session.iat ?? 0) < revokedAt) {
        const res = NextResponse.json({ authenticated: false, user: null, hasPassword: false });
        res.cookies.set(SESSION_COOKIE_NAME, "", {
          httpOnly: true,
          sameSite: "lax",
          secure: process.env.NODE_ENV === "production",
          path: "/",
          maxAge: 0,
        });
        return res;
      }
    }

    const refreshedUser: SessionPayload = {
      ...session,
      display_name: liveMember.display_name,
      is_admin: isAdmin,
      department_name: deptName,
      job_title: typeof liveMember.job_title === "string" ? liveMember.job_title.trim() : "",
      factory_scope: liveMember.factory_scope || "ALL",
      line_scope: liveMember.line_scope || "ALL",
      can_schedule: isAdmin || Boolean(liveMember.can_schedule),
      can_confirm_mo: Boolean(liveMember.can_confirm_mo),
      can_order_supplier: isAdmin || Boolean(liveMember.can_order_supplier),
      can_prepare_material: isAdmin || Boolean(liveMember.can_prepare_material),
      can_approve_audit: isAdmin || Boolean(liveMember.can_approve_audit),
      can_reverse_tx: isAdmin || Boolean(liveMember.can_reverse_tx),
      can_void_docs: isAdmin || Boolean(liveMember.can_void_docs),
      can_manage_catalog: isAdmin || Boolean(liveMember.can_manage_catalog),
      can_stock_tx: isAdmin || Boolean(liveMember.can_stock_tx),
      can_transfer: isAdmin || Boolean(liveMember.can_transfer),
      can_stock_plan: isAdmin || Boolean(liveMember.can_stock_plan),
      can_dispatch: isAdmin || Boolean(liveMember.can_dispatch),
      can_driver: isAdmin || Boolean(liveMember.can_driver),
      can_external_carrier: isAdmin || Boolean(liveMember.can_external_carrier),
      can_view_carriers:
        isAdmin || Boolean(liveMember.can_view_carriers) || Boolean(liveMember.can_manage_carriers),
      can_manage_carriers: isAdmin || Boolean(liveMember.can_manage_carriers),
      can_export_carrier_photos: isAdmin || Boolean(liveMember.can_export_carrier_photos),
      can_export_stocktake: isAdmin || Boolean(liveMember.can_export_stocktake),
      can_reserve: isAdmin || Boolean(liveMember.can_reserve),
      can_ship_kiosk: isAdmin || Boolean(liveMember.can_ship_kiosk),
      can_unship: isAdmin || Boolean(liveMember.can_unship),
      can_announce: isAdmin || Boolean(liveMember.can_announce),
      visible_tabs: isAdmin
        ? null
        : Array.isArray(liveMember.visible_tabs)
        ? liveMember.visible_tabs
        : ["catalog", "calendar", "comms"],
    };

    const staffHasPassword = Boolean(liveMember.password_hash);
    const isPublicKiosk = String(liveMember.display_name || "").trim() === "靖聖金屬";
    const needsDowngradeSessionOnly =
      !staffHasPassword &&
      !isPublicKiosk &&
      session.exp - (session.iat ?? 0) > 14 * 60 * 60 * 1000;

    const res = NextResponse.json({
      authenticated: true,
      user: refreshedUser,
      hasPassword: staffHasPassword,
    });
    // 若尚未設密碼卻持有舊版 30 天長效 Cookie，立即降級為單次工作階段 Cookie（下次重開須重登）
    if (needsDowngradeSessionOnly) {
      const nowMs = Date.now();
      res.cookies.set(
        SESSION_COOKIE_NAME,
        signSessionToken({ ...refreshedUser, iat: nowMs, exp: nowMs + 12 * 60 * 60 * 1000 }),
        {
          httpOnly: true,
          sameSite: "lax",
          secure: process.env.NODE_ENV === "production",
          path: "/",
        }
      );
    } else if (Boolean(session.is_admin) !== isAdmin) {
      // 若 is_admin 狀態與舊 Cookie 不同，自動同步最新簽章 Cookie
      const remainingSec = Math.max(60, Math.floor((session.exp - Date.now()) / 1000));
      res.cookies.set(SESSION_COOKIE_NAME, signSessionToken(refreshedUser), {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        ...(staffHasPassword || isPublicKiosk ? { maxAge: remainingSec } : {}),
      });
    }
    return res;
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "讀取登入狀態失敗",
        authenticated: false,
        user: null,
        hasPassword: false,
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
      name?: string;
      password?: string;
      remember?: boolean;
    };

    const name = (body.name || "").trim();
    const password = String(body.password ?? "");
    const remember = body.remember !== false;

    if (!name) {
      return NextResponse.json({ error: "請輸入姓名或帳號" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const clientIp = getClientIp(req);
    const lockCheck = await checkLoginLock(supabase, clientIp, name);
    if (lockCheck.locked) {
      const mins = Math.max(1, Math.ceil(lockCheck.retryAfterSec / 60));
      return NextResponse.json(
        { error: `密碼錯誤次數過多，系統已自動保護鎖定，請於約 ${mins} 分鐘後再試` },
        {
          status: 429,
          headers: { "Retry-After": String(lockCheck.retryAfterSec) },
        }
      );
    }

    const nowMs = Date.now();
    let payload: SessionPayload | null = null;
    let accountHasPassword = false;

    // 單一入口自動判別：
    // 1. 優先比對內部同仁 display_name
    // 2. 未命中再比對協力廠「登入識別帳號 login_id」或（未填 login_id 時的）「聯絡人姓名 contact_name」
    //    不再以協力廠公司名稱登入，兼顧識別與資安
    const [{ data: member }, supRowsRes] = await Promise.all([
      supabase
        .from("staff_members")
        .select("*")
        .eq("display_name", name)
        .eq("is_active", true)
        .maybeSingle(),
      supabase
        .from("suppliers")
        .select("*")
        .eq("is_active", true),
    ]);

    const activeSuppliers = (supRowsRes.data ?? []) as Array<Record<string, unknown>>;
    const sup =
      activeSuppliers.find((s) => String(s.login_id || "").trim() === name) ??
      activeSuppliers.find(
        (s) => !String(s.login_id || "").trim() && String(s.contact_name || "").trim() === name
      ) ??
      null;

    if (member && verifyPassword(password, member.password_hash)) {
      accountHasPassword = Boolean(member.password_hash);
      const isPublicKiosk = String(member.display_name || "").trim() === "靖聖金屬";
      const canPersist30d = remember && (accountHasPassword || isPublicKiosk);
      const exp = nowMs + (canPersist30d ? SESSION_MAX_AGE_SECONDS : 12 * 60 * 60) * 1000;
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
        job_title: typeof member.job_title === "string" ? member.job_title.trim() : "",
        factory_scope: member.factory_scope || "ALL",
        line_scope: member.line_scope || "ALL",
        can_schedule: isAdmin || Boolean(member.can_schedule),
        can_confirm_mo: Boolean(member.can_confirm_mo),
        can_order_supplier: isAdmin || Boolean(member.can_order_supplier),
        can_prepare_material: isAdmin || Boolean(member.can_prepare_material),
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
        can_view_carriers:
          isAdmin || Boolean(member.can_view_carriers) || Boolean(member.can_manage_carriers),
        can_manage_carriers: isAdmin || Boolean(member.can_manage_carriers),
        can_export_carrier_photos: isAdmin || Boolean(member.can_export_carrier_photos),
        can_export_stocktake: isAdmin || Boolean(member.can_export_stocktake),
        can_reserve: isAdmin || Boolean(member.can_reserve),
        can_ship_kiosk: isAdmin || Boolean(member.can_ship_kiosk),
        can_unship: isAdmin || Boolean(member.can_unship),
        can_announce: isAdmin || Boolean(member.can_announce),
        visible_tabs: isAdmin
          ? null
          : Array.isArray(member.visible_tabs)
          ? member.visible_tabs
          : ["catalog", "calendar", "comms"],
        iat: nowMs,
        exp,
      };
    } else if (sup && verifyPassword(password, (sup.password_hash as string | null | undefined) ?? null)) {
      accountHasPassword = Boolean(sup.password_hash);
      const canPersist30d = remember && accountHasPassword;
      const exp = nowMs + (canPersist30d ? SESSION_MAX_AGE_SECONDS : 12 * 60 * 60) * 1000;
      const supName = String(sup.name || "");
      const supContact = String(sup.contact_name || "").trim();
      payload = {
        kind: "supplier",
        id: String(sup.id),
        display_name: supContact || supName,
        supplier_name: supName,
        can_confirm_material_pickup: sup.can_confirm_material_pickup !== false,
        is_admin: false,
        can_schedule: false,
        can_confirm_mo: false,
        can_order_supplier: false,
        can_prepare_material: false,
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
        can_view_carriers: false,
        can_manage_carriers: false,
        can_export_carrier_photos: false,
        can_export_stocktake: false,
        can_reserve: false,
        can_ship_kiosk: false,
        can_unship: false,
        can_announce: false,
        visible_tabs: null,
        iat: nowMs,
        exp,
      };
    }

    if (!payload) {
      const fail = await recordLoginFailure(supabase, clientIp, name);
      if (fail.newlyLocked) {
        await recordAuditLog(supabase, {
          ref_type: "system",
          ref_id: `auth_lock_${name}`,
          action_label: "登入異常鎖定",
          detail_text: `帳號「${name}」於 5 分鐘內連續登入失敗達上限（來源 IP：${clientIp}），已自動鎖定 10 分鐘`,
          operator_name: "系統資安防護",
        });
        const mins = Math.max(1, Math.ceil(fail.retryAfterSec / 60));
        return NextResponse.json(
          { error: `連續輸入錯誤達 5 次，已暫時鎖定保護帳號，請於 ${mins} 分鐘後再試` },
          { status: 429, headers: { "Retry-After": String(fail.retryAfterSec) } }
        );
      }
      return NextResponse.json({ error: "帳號或密碼錯誤" }, { status: 401 });
    }

    await clearLoginFailures(supabase, clientIp, name);

    const isPublicKiosk = payload.display_name.trim() === "靖聖金屬";
    // 尚未設定個人密碼的帳號不予寫入 30 天持久 Cookie，改發瀏覽器工作階段 Cookie（關閉 APP／瀏覽器後下次重開自動跳回登入畫面）
    const shouldPersist = remember && (accountHasPassword || isPublicKiosk);

    const token = signSessionToken(payload);
    const res = NextResponse.json({
      ok: true,
      user: payload,
      hasPassword: accountHasPassword,
    });
    res.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      ...(shouldPersist ? { maxAge: SESSION_MAX_AGE_SECONDS } : {}),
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
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return res;
}
