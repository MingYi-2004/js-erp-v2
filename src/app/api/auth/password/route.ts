import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  hashPassword,
  MASTER_UNTRUSTED_IDLE_SECONDS,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  signSessionToken,
  TRUSTED_DEVICE_MAX_AGE_SECONDS,
  verifyPassword,
} from "@/lib/auth";
import { isMasterAdminName } from "@/lib/totp";
import { validateStrongPassword } from "@/lib/passwordPolicy";
import { requireAnySession } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";

export async function POST(req: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  const auth = await requireAnySession(req);
  if (!auth.ok) return auth.response;
  const session = auth.session;

  try {
    const body = (await req.json()) as {
      mode?: "self" | "admin_reset";
      target_kind?: "staff" | "supplier" | "supplier_contact";
      target_id?: string;
      current_password?: string;
      new_password?: string;
      clear_password?: boolean;
    };

    const supabase = getSupabaseServerClient();

    // 管理者重設他人或協力廠人員密碼
    if (body.mode === "admin_reset") {
      if (!session.is_admin) {
        return NextResponse.json({ error: "僅管理者可重設密碼" }, { status: 403 });
      }
      const targetId = (body.target_id || "").trim();
      if (!targetId) {
        return NextResponse.json({ error: "缺少目標帳號 ID" }, { status: 400 });
      }

      const adminNewPwd = body.new_password?.trim() || "";
      if (!body.clear_password && adminNewPwd) {
        const policyErr = validateStrongPassword(adminNewPwd);
        if (policyErr) {
          return NextResponse.json({ error: policyErr }, { status: 400 });
        }
      }

      const nextHash = body.clear_password
        ? null
        : adminNewPwd
        ? hashPassword(adminNewPwd)
        : null;

      if (body.target_kind === "supplier_contact") {
        const { data: contactRow, error: findErr } = await supabase
          .from("supplier_contacts")
          .select("id, supplier_id, contact_name")
          .eq("id", targetId)
          .maybeSingle();

        if (!findErr && contactRow) {
          const { data: parentSup } = await supabase
            .from("suppliers")
            .select("name")
            .eq("id", contactRow.supplier_id)
            .maybeSingle();
          const { error: updErr } = await supabase
            .from("supplier_contacts")
            .update({ password_hash: nextHash })
            .eq("id", targetId);
          if (updErr) {
            return NextResponse.json({ error: updErr.message }, { status: 500 });
          }
          const label = parentSup?.name
            ? `${parentSup.name} · ${contactRow.contact_name}`
            : String(contactRow.contact_name || targetId);
          await recordAuditLog(supabase, {
            ref_type: "system",
            ref_id: targetId,
            action_label: body.clear_password || !nextHash ? "管理者清除密碼" : "管理者重設密碼",
            detail_text: `協力廠人員「${label}」登入密碼已由管理者${
              body.clear_password || !nextHash ? "清除（免密登入）" : "重設"
            }`,
            operator_name: session.display_name,
          });
          return NextResponse.json({ ok: true });
        }
        // 若尚未建立 supplier_contacts 表，降級回寫 suppliers
      }

      const table =
        body.target_kind === "supplier" || body.target_kind === "supplier_contact"
          ? "suppliers"
          : "staff_members";
      const nameCol = table === "suppliers" ? "name" : "display_name";
      const { data: targetRow } = await supabase
        .from(table)
        .select(`id, ${nameCol}`)
        .eq("id", targetId)
        .maybeSingle();
      const targetRecord = targetRow as Record<string, unknown> | null;
      const targetLabel = String(targetRecord?.[nameCol] || targetId);

      const { error } = await supabase
        .from(table)
        .update({ password_hash: nextHash })
        .eq("id", targetId);

      if (error) {
        if (error.message.includes("password_hash")) {
          return NextResponse.json(
            { error: "請先於 Supabase 執行 005_auth_passwords.sql" },
            { status: 400 }
          );
        }
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: targetId,
        action_label: body.clear_password || !nextHash ? "管理者清除密碼" : "管理者重設密碼",
        detail_text: `${table === "suppliers" ? "協力廠" : "同事"}「${targetLabel}」登入密碼已由管理者${
          body.clear_password || !nextHash ? "清除（免密登入）" : "重設"
        }`,
        operator_name: session.display_name,
      });

      return NextResponse.json({ ok: true });
    }

    // 個人修改自己的密碼（公用平板帳號「靖聖金屬」後端強制鎖定，禁止一般現場人員自行設定或修改密碼）
    if (session.display_name.trim() === "靖聖金屬") {
      return NextResponse.json(
        { error: "公用帳號「靖聖金屬」已鎖定密碼設定，僅限最高管理者於權限管理後台操作" },
        { status: 403 }
      );
    }

    let table: "staff_members" | "suppliers" | "supplier_contacts" =
      session.kind === "supplier" ? "supplier_contacts" : "staff_members";
    let row: { id: string; password_hash: string | null } | null = null;
    let fetchErr: { message: string } | null = null;

    if (session.kind === "supplier") {
      const cRes = await supabase
        .from("supplier_contacts")
        .select("id, password_hash")
        .eq("id", session.id)
        .maybeSingle();
      if (!cRes.error && cRes.data) {
        table = "supplier_contacts";
        row = cRes.data as { id: string; password_hash: string | null };
      } else {
        table = "suppliers";
        const sRes = await supabase
          .from("suppliers")
          .select("id, password_hash")
          .eq("id", session.id)
          .single();
        row = (sRes.data as { id: string; password_hash: string | null } | null) ?? null;
        fetchErr = sRes.error;
      }
    } else {
      const mRes = await supabase
        .from("staff_members")
        .select("id, password_hash")
        .eq("id", session.id)
        .single();
      row = (mRes.data as { id: string; password_hash: string | null } | null) ?? null;
      fetchErr = mRes.error;
    }

    if (fetchErr || !row) {
      return NextResponse.json(
        {
          error: fetchErr?.message?.includes("password_hash")
            ? "請先於 Supabase 執行 005_auth_passwords.sql"
            : "讀取帳號失敗",
        },
        { status: 400 }
      );
    }

    // 方案 B：員工設定密碼後禁止自行清除回免密登入（僅管理者陳明義可由 admin_reset 清除或重設）
    const trimmedNewPassword = String(body.new_password ?? "").trim();
    if (body.clear_password || !trimmedNewPassword) {
      return NextResponse.json(
        { error: "密碼設定後無法自行清除，如需清除或重設請聯繫管理者陳明義" },
        { status: 403 }
      );
    }

    const policyErr = validateStrongPassword(trimmedNewPassword);
    if (policyErr) {
      return NextResponse.json({ error: policyErr }, { status: 400 });
    }

    if (row.password_hash && !verifyPassword(String(body.current_password ?? ""), row.password_hash)) {
      return NextResponse.json({ error: "目前密碼不正確" }, { status: 401 });
    }

    const nextHash = hashPassword(trimmedNewPassword);

    const { error: updErr } = await supabase
      .from(table)
      .update({ password_hash: nextHash })
      .eq("id", session.id);

    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 500 });
    }

    await recordAuditLog(supabase, {
      ref_type: "system",
      ref_id: session.id,
      action_label: "個人更新密碼",
      detail_text: `${session.kind === "supplier" ? "協力廠" : "同事"}「${session.display_name}」自行更新登入密碼`,
      operator_name: session.display_name,
    });

    // 設好密碼後立即續簽 Cookie：最高管理者維持私人信任 365 天／一般電腦 3 天未活動規則，其餘同仁升級 30 天
    const nowMs = Date.now();
    const isMaster = session.kind === "staff" && isMasterAdminName(session.display_name);
    const nextMaxAge = isMaster
      ? session.trusted_device
        ? TRUSTED_DEVICE_MAX_AGE_SECONDS
        : MASTER_UNTRUSTED_IDLE_SECONDS
      : SESSION_MAX_AGE_SECONDS;
    const upgradedToken = signSessionToken({
      ...session,
      iat: nowMs,
      exp: nowMs + nextMaxAge * 1000,
    });
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE_NAME, upgradedToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: nextMaxAge,
    });
    return res;
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "密碼更新失敗" },
      { status: 500 }
    );
  }
}
