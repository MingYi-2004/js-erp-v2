import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  getSessionFromRequest,
  MASTER_UNTRUSTED_IDLE_SECONDS,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  signSessionToken,
  signShortToken,
  TRUSTED_DEVICE_MAX_AGE_SECONDS,
  verifyPassword,
  verifyShortToken,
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
import {
  ADMIN_LOCK_DURATION_MS,
  consumeRecoveryCode,
  decryptTotpSecret,
  DEVICE_COOKIE_MAX_AGE_SECONDS,
  DEVICE_COOKIE_NAME,
  generateDeviceToken,
  isMasterAdminName,
  isMissing2faSchemaError,
  MASTER_ADMIN_NAME,
  parseDeviceLabel,
  verifyTotpCode,
} from "@/lib/totp";

function formatTwUntil(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const tw = new Date(d.getTime() + 8 * 60 * 60 * 1000);
  const m = String(tw.getUTCMonth() + 1).padStart(2, "0");
  const day = String(tw.getUTCDate()).padStart(2, "0");
  const hh = String(tw.getUTCHours()).padStart(2, "0");
  const mm = String(tw.getUTCMinutes()).padStart(2, "0");
  return `${m}/${day} ${hh}:${mm}`;
}

function setDeviceCookie(res: NextResponse, deviceToken: string) {
  res.cookies.set(DEVICE_COOKIE_NAME, deviceToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: DEVICE_COOKIE_MAX_AGE_SECONDS,
  });
}

async function isTrustedActiveDevice(
  supabase: SupabaseClient,
  staffId: string,
  deviceToken: string
): Promise<boolean> {
  if (!deviceToken) return false;
  const { data, error } = await supabase
    .from("admin_trusted_devices")
    .select("id, is_revoked")
    .eq("staff_id", staffId)
    .eq("device_token", deviceToken)
    .eq("is_revoked", false)
    .maybeSingle();
  if (error) return false;
  return Boolean(data?.id);
}

/**
 * 檢查此電腦／裝置是否處於「最高管理者登入失敗 1 日鎖定」中：
 * - 依 device_token（該台電腦瀏覽器）：鎖定全站登入 1 天
 * - 依 IP（防止清 Cookie 繞過）：鎖定嘗試登入最高管理者帳號 1 天（已驗證的私人信任裝置不因同網段他機誤觸而被鎖）
 */
async function findActiveAdminLock(
  supabase: SupabaseClient,
  deviceToken: string,
  ipAddress: string,
  isTargetMaster: boolean
): Promise<{ locked: boolean; lockedUntil?: string; reason?: string }> {
  const nowIso = new Date().toISOString();
  try {
    if (deviceToken) {
      const { data: devLock, error: devErr } = await supabase
        .from("admin_login_locks")
        .select("id, locked_until, reason")
        .eq("device_token", deviceToken)
        .is("unlocked_at", null)
        .gt("locked_until", nowIso)
        .order("locked_until", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (devErr) {
        if (isMissing2faSchemaError(devErr.message)) return { locked: false };
      } else if (devLock) {
        return {
          locked: true,
          lockedUntil: String(devLock.locked_until),
          reason: String(devLock.reason || "登入失敗"),
        };
      }
    }

    if (isTargetMaster && ipAddress && ipAddress !== "unknown") {
      // 若本身已持有未撤銷的私人信任裝置憑證，不受同網段其他電腦誤觸的 IP 鎖定波及
      if (deviceToken) {
        const { data: trustedHit } = await supabase
          .from("admin_trusted_devices")
          .select("id")
          .eq("device_token", deviceToken)
          .eq("is_revoked", false)
          .maybeSingle();
        if (trustedHit?.id) {
          return { locked: false };
        }
      }

      const { data: ipLock, error: ipErr } = await supabase
        .from("admin_login_locks")
        .select("id, locked_until, reason")
        .eq("ip_address", ipAddress)
        .is("unlocked_at", null)
        .gt("locked_until", nowIso)
        .order("locked_until", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!ipErr && ipLock) {
        return {
          locked: true,
          lockedUntil: String(ipLock.locked_until),
          reason: String(ipLock.reason || "登入失敗"),
        };
      }
    }
  } catch {
    // 尚未執行 025 SQL 時靜默降級
  }
  return { locked: false };
}

async function createAdminOneDayLock(
  supabase: SupabaseClient,
  opts: {
    deviceToken: string;
    ipAddress: string;
    deviceLabel: string;
    userAgent: string;
    reason: string;
  }
): Promise<string> {
  const lockedUntilIso = new Date(Date.now() + ADMIN_LOCK_DURATION_MS).toISOString();
  try {
    await supabase.from("admin_login_locks").insert({
      target_name: MASTER_ADMIN_NAME,
      device_token: opts.deviceToken,
      ip_address: opts.ipAddress,
      device_label: opts.deviceLabel,
      user_agent: opts.userAgent.slice(0, 300),
      reason: opts.reason,
      locked_until: lockedUntilIso,
    });
  } catch {
    // 尚未執行 025 SQL 時靜默略過
  }
  await recordAuditLog(supabase, {
    ref_type: "system",
    ref_id: "master_admin_lock",
    action_label: "最高管理者異常登入鎖定 1 天",
    detail_text: `嘗試登入「${MASTER_ADMIN_NAME}」失敗（${opts.reason}）｜裝置：${opts.deviceLabel}｜來源 IP：${opts.ipAddress}｜已鎖定至 ${formatTwUntil(lockedUntilIso)}`,
    operator_name: "系統資安防護",
  });
  return lockedUntilIso;
}

async function buildStaffPayload(
  supabase: SupabaseClient,
  member: Record<string, unknown>,
  nowMs: number,
  exp: number,
  extra?: { trusted_device?: boolean; device_token?: string }
): Promise<SessionPayload> {
  let deptName = "未分配";
  if (member.department_id) {
    const { data: dept } = await supabase
      .from("departments")
      .select("name")
      .eq("id", member.department_id)
      .maybeSingle();
    if (dept?.name) deptName = dept.name;
  }

  const displayName = String(member.display_name || "");
  const isAdmin = Boolean(member.is_admin || isMasterAdminName(displayName));

  return {
    kind: "staff",
    id: String(member.id),
    display_name: displayName,
    is_admin: isAdmin,
    trusted_device: Boolean(extra?.trusted_device),
    device_token: extra?.device_token,
    department_name: deptName,
    job_title: typeof member.job_title === "string" ? member.job_title.trim() : "",
    factory_scope: String(member.factory_scope || "ALL"),
    line_scope: (member.line_scope as SessionPayload["line_scope"]) || "ALL",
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
      ? (member.visible_tabs as string[])
      : ["catalog", "calendar", "comms"],
    iat: nowMs,
    exp,
  };
}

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
      // 優先查詢 supplier_contacts（026 一廠多人帳號表），無紀錄或未遷移時自動降級相容舊 suppliers.id
      let resolvedSup: {
        displayName: string;
        supplierName: string;
        canConfirmPickup: boolean;
        hasPassword: boolean;
        isActive: boolean;
      } | null = null;

      const contactRes = await supabase
        .from("supplier_contacts")
        .select("id, supplier_id, contact_name, login_id, can_confirm_material_pickup, is_active, password_hash")
        .eq("id", session.id)
        .maybeSingle();

      if (!contactRes.error && contactRes.data) {
        const { data: parentSup } = await supabase
          .from("suppliers")
          .select("id, name, is_active")
          .eq("id", contactRes.data.supplier_id)
          .maybeSingle();
        if (parentSup) {
          resolvedSup = {
            displayName: String(contactRes.data.contact_name || "").trim() || parentSup.name,
            supplierName: String(parentSup.name || ""),
            canConfirmPickup: contactRes.data.can_confirm_material_pickup !== false,
            hasPassword: Boolean(contactRes.data.password_hash),
            isActive: Boolean(contactRes.data.is_active && parentSup.is_active),
          };
        }
      }

      if (!resolvedSup) {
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
        if (sup) {
          resolvedSup = {
            displayName: String(sup.contact_name || "").trim() || sup.name,
            supplierName: sup.name,
            canConfirmPickup: sup.can_confirm_material_pickup !== false,
            hasPassword: Boolean(sup.password_hash),
            isActive: Boolean(sup.is_active),
          };
        }
      }

      if (!resolvedSup || !resolvedSup.isActive) {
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

      const supplierHasPassword = resolvedSup.hasPassword;
      const supplierUser: SessionPayload = {
        ...session,
        display_name: resolvedSup.displayName,
        supplier_name: resolvedSup.supplierName,
        can_confirm_material_pickup: resolvedSup.canConfirmPickup,
      };
      const res = NextResponse.json({
        authenticated: true,
        user: supplierUser,
        hasPassword: supplierHasPassword,
      });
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

    const isMasterAdmin = isMasterAdminName(liveMember.display_name);
    const isAdmin = Boolean(liveMember.is_admin || isMasterAdmin);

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

    // 最高管理者私人信任裝置撤銷檢查：若已於其他裝置撤銷信任，立即登出
    if (isMasterAdmin && session.trusted_device && session.device_token) {
      const { data: devRow, error: devErr } = await supabase
        .from("admin_trusted_devices")
        .select("id, is_revoked")
        .eq("staff_id", liveMember.id)
        .eq("device_token", session.device_token)
        .maybeSingle();
      if (!devErr && (!devRow || devRow.is_revoked)) {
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

    const nowMs = Date.now();
    const refreshedUser = await buildStaffPayload(
      supabase,
      liveMember as Record<string, unknown>,
      session.iat ?? nowMs,
      session.exp,
      {
        trusted_device: Boolean(session.trusted_device),
        device_token: session.device_token,
      }
    );

    const staffHasPassword = Boolean(liveMember.password_hash);
    const isPublicKiosk = String(liveMember.display_name || "").trim() === "靖聖金屬";
    const needsDowngradeSessionOnly =
      !staffHasPassword &&
      !isPublicKiosk &&
      session.exp - (session.iat ?? 0) > 14 * 60 * 60 * 1000;

    // 僅針對最高管理者統計「目前被鎖定 1 天的異常裝置數」，供側邊欄即時顯示紅點警示
    let activeAdminLockCount = 0;
    if (isMasterAdmin) {
      try {
        const { count, error: lockCntErr } = await supabase
          .from("admin_login_locks")
          .select("id", { count: "exact", head: true })
          .is("unlocked_at", null)
          .gt("locked_until", new Date(nowMs).toISOString());
        if (!lockCntErr && typeof count === "number") {
          activeAdminLockCount = count;
        }
      } catch {
        // ignore
      }
    }

    const res = NextResponse.json({
      authenticated: true,
      user: refreshedUser,
      hasPassword: staffHasPassword,
      isMasterAdmin,
      totpEnabled: Boolean(liveMember.totp_enabled),
      trustedDevice: Boolean(session.trusted_device),
      activeAdminLockCount,
    });

    if (needsDowngradeSessionOnly) {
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
    } else if (isMasterAdmin && staffHasPassword) {
      const elapsedSinceIat = nowMs - (session.iat ?? 0);
      if (session.trusted_device) {
        // 私人信任裝置（手機／家機 PC）：每逾 12 小時自動滑動續簽 365 天，免除 30 天重登
        if (elapsedSinceIat > 12 * 60 * 60 * 1000) {
          const nextExp = nowMs + TRUSTED_DEVICE_MAX_AGE_SECONDS * 1000;
          res.cookies.set(
            SESSION_COOKIE_NAME,
            signSessionToken({ ...refreshedUser, iat: nowMs, exp: nextExp }),
            {
              httpOnly: true,
              sameSite: "lax",
              secure: process.env.NODE_ENV === "production",
              path: "/",
              maxAge: TRUSTED_DEVICE_MAX_AGE_SECONDS,
            }
          );
          if (session.device_token) {
            void supabase
              .from("admin_trusted_devices")
              .update({
                last_seen_at: new Date(nowMs).toISOString(),
                last_ip: getClientIp(req),
              })
              .eq("staff_id", liveMember.id)
              .eq("device_token", session.device_token);
          }
        }
      } else {
        // 未勾選私人信任之電腦（如公司 PC）：嚴格採「連續 3 天未活動即到期」滑動視窗
        const remainingMs = session.exp - nowMs;
        if (
          remainingMs > (MASTER_UNTRUSTED_IDLE_SECONDS + 3600) * 1000 ||
          elapsedSinceIat > 30 * 60 * 1000
        ) {
          const nextExp = nowMs + MASTER_UNTRUSTED_IDLE_SECONDS * 1000;
          res.cookies.set(
            SESSION_COOKIE_NAME,
            signSessionToken({ ...refreshedUser, iat: nowMs, exp: nextExp }),
            {
              httpOnly: true,
              sameSite: "lax",
              secure: process.env.NODE_ENV === "production",
              path: "/",
              maxAge: MASTER_UNTRUSTED_IDLE_SECONDS,
            }
          );
        }
      }
    } else if (Boolean(session.is_admin) !== isAdmin) {
      const remainingSec = Math.max(60, Math.floor((session.exp - nowMs) / 1000));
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
      // 最高管理者 2FA 第二步欄位
      challengeToken?: string;
      totpCode?: string;
      trustDevice?: boolean;
      deviceName?: string;
    };

    const supabase = getSupabaseServerClient();
    const clientIp = getClientIp(req);
    const userAgent = req.headers.get("user-agent") || "";
    const deviceLabel = parseDeviceLabel(userAgent);
    const existingDeviceToken = req.cookies.get(DEVICE_COOKIE_NAME)?.value?.trim() || "";
    const deviceToken = existingDeviceToken || generateDeviceToken();

    // =========================================================================
    // 分支 A：最高管理者 2FA 第二步（驗證 6 位數 Google Authenticator 動態碼／復原碼）
    // =========================================================================
    if (body.challengeToken) {
      const challenge = verifyShortToken(body.challengeToken, "totp_challenge");
      if (!challenge || !isMasterAdminName(challenge.display_name)) {
        return NextResponse.json(
          { error: "二次驗證階段已逾時，請重新輸入帳號與密碼" },
          { status: 401 }
        );
      }

      const lockStatus = await findActiveAdminLock(supabase, deviceToken, clientIp, true);
      if (lockStatus.locked) {
        const res = NextResponse.json(
          {
            error: `此電腦／裝置因登入最高管理者帳號失敗，已鎖定至 ${formatTwUntil(
              lockStatus.lockedUntil || ""
            )}（鎖定 1 天）。如為本人操作，請由已登入之個人手機或家裡電腦於安全設定解鎖後再重新輸入帳密。`,
            locked: true,
          },
          { status: 423 }
        );
        setDeviceCookie(res, deviceToken);
        return res;
      }

      // 若此裝置在本次 challenge 簽發後曾觸發鎖定（即便之後已被遠端解鎖），仍強制要求重新輸入帳號與密碼
      const challengeIssuedIso = new Date(challenge.exp - 5 * 60 * 1000).toISOString();
      try {
        const { data: recentLock } = await supabase
          .from("admin_login_locks")
          .select("id")
          .eq("device_token", deviceToken)
          .gt("created_at", challengeIssuedIso)
          .limit(1)
          .maybeSingle();
        if (recentLock?.id) {
          return NextResponse.json(
            { error: "此電腦剛解除安全鎖定，請重新輸入帳號與密碼後再驗證" },
            { status: 401 }
          );
        }
      } catch {
        // ignore if migration not applied
      }

      const { data: member } = await supabase
        .from("staff_members")
        .select("*")
        .eq("id", challenge.staff_id)
        .eq("is_active", true)
        .maybeSingle();

      if (!member || !isMasterAdminName(member.display_name)) {
        return NextResponse.json({ error: "帳號狀態異常，請重新登入" }, { status: 401 });
      }

      const rawCode = String(body.totpCode || "").trim();
      const plainSecret = decryptTotpSecret(member.totp_secret_enc);
      let verified = false;
      let usedRecovery = false;

      if (plainSecret && verifyTotpCode(plainSecret, rawCode, 1)) {
        verified = true;
      } else {
        const rec = consumeRecoveryCode(rawCode, member.totp_recovery_hashes);
        if (rec.matched) {
          verified = true;
          usedRecovery = true;
          await supabase
            .from("staff_members")
            .update({ totp_recovery_hashes: rec.remainingHashes })
            .eq("id", member.id);
        }
      }

      if (!verified) {
        const lockedUntilIso = await createAdminOneDayLock(supabase, {
          deviceToken,
          ipAddress: clientIp,
          deviceLabel,
          userAgent,
          reason: "動態驗證碼錯誤",
        });
        const res = NextResponse.json(
          {
            error: `動態驗證碼錯誤！此電腦／裝置已安全鎖定 1 天（至 ${formatTwUntil(
              lockedUntilIso
            )}）。如為本人操作，請由已登入之個人手機或家裡電腦於安全設定解除鎖定後再重新登入。`,
            locked: true,
          },
          { status: 423 }
        );
        setDeviceCookie(res, deviceToken);
        return res;
      }

      await clearLoginFailures(supabase, clientIp, member.display_name);

      const nowMs = Date.now();
      const trustDevice = Boolean(body.trustDevice);
      if (trustDevice) {
        const customName = (body.deviceName || "").trim() || deviceLabel;
        await supabase.from("admin_trusted_devices").upsert(
          {
            staff_id: member.id,
            device_token: deviceToken,
            device_name: customName.slice(0, 40),
            user_agent: userAgent.slice(0, 300),
            last_ip: clientIp,
            is_revoked: false,
            last_seen_at: new Date(nowMs).toISOString(),
            revoked_at: null,
          },
          { onConflict: "device_token" }
        );
      }

      const maxAgeSec = trustDevice
        ? TRUSTED_DEVICE_MAX_AGE_SECONDS
        : MASTER_UNTRUSTED_IDLE_SECONDS;
      const payload = await buildStaffPayload(
        supabase,
        member as Record<string, unknown>,
        nowMs,
        nowMs + maxAgeSec * 1000,
        {
          trusted_device: trustDevice,
          device_token: deviceToken,
        }
      );

      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: member.id,
        action_label: usedRecovery ? "最高管理者以備用復原碼登入" : "最高管理者通過 2FA 登入",
        detail_text: `${trustDevice ? `已設為私人信任裝置（${(body.deviceName || "").trim() || deviceLabel}）` : `一般裝置（3 天未登入自動登出・${deviceLabel}）`}｜來源 IP：${clientIp}`,
        operator_name: member.display_name,
      });

      const res = NextResponse.json({
        ok: true,
        user: payload,
        hasPassword: Boolean(member.password_hash),
        trustedDevice: trustDevice,
      });
      res.cookies.set(SESSION_COOKIE_NAME, signSessionToken(payload), {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: maxAgeSec,
      });
      setDeviceCookie(res, deviceToken);
      return res;
    }

    // =========================================================================
    // 分支 B：一般登入第一步（姓名＋密碼）
    // =========================================================================
    const name = (body.name || "").trim();
    const password = String(body.password ?? "");
    const remember = body.remember !== false;

    if (!name) {
      return NextResponse.json({ error: "請輸入姓名或帳號" }, { status: 400 });
    }

    const isTargetMaster = isMasterAdminName(name);

    // 優先檢查是否處於「最高管理者 1 日裝置鎖定」（針對該電腦鎖全站、針對該 IP 鎖最高管理者帳號）
    const adminLock = await findActiveAdminLock(supabase, deviceToken, clientIp, isTargetMaster);
    if (adminLock.locked) {
      const res = NextResponse.json(
        {
          error: `此電腦／裝置因登入最高管理者帳號失敗，已安全鎖定 1 天（至 ${formatTwUntil(
            adminLock.lockedUntil || ""
          )}）。如為本人操作，請由已登入之個人手機或家裡電腦解除鎖定後，再重新輸入帳號密碼。`,
          locked: true,
        },
        { status: 423 }
      );
      setDeviceCookie(res, deviceToken);
      return res;
    }

    if (!isTargetMaster) {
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
    }

    const nowMs = Date.now();
    let payload: SessionPayload | null = null;
    let accountHasPassword = false;

    const [{ data: member }, supRowsRes, contactsRes] = await Promise.all([
      supabase
        .from("staff_members")
        .select("*")
        .eq("display_name", name)
        .eq("is_active", true)
        .maybeSingle(),
      supabase.from("suppliers").select("*").eq("is_active", true),
      supabase.from("supplier_contacts").select("*").eq("is_active", true),
    ]);

    const activeSuppliers = (supRowsRes.data ?? []) as Array<Record<string, unknown>>;
    const activeSupById = new Map<string, Record<string, unknown>>(
      activeSuppliers.map((s) => [String(s.id), s])
    );

    // 優先比對 026 supplier_contacts（同一協力廠多位獨立登入帳號），未遷移時自動降級比對舊 suppliers
    let supLoginMatch: {
      id: string;
      displayName: string;
      supplierName: string;
      canConfirmPickup: boolean;
      passwordHash: string | null;
    } | null = null;

    if (!contactsRes.error && Array.isArray(contactsRes.data)) {
      const activeContacts = (contactsRes.data as Array<Record<string, unknown>>).filter((c) =>
        activeSupById.has(String(c.supplier_id))
      );
      const hitContact =
        activeContacts.find((c) => String(c.login_id || "").trim() === name) ??
        activeContacts.find(
          (c) => !String(c.login_id || "").trim() && String(c.contact_name || "").trim() === name
        ) ??
        null;
      if (hitContact) {
        const parentSup = activeSupById.get(String(hitContact.supplier_id));
        const supName = String(parentSup?.name || "");
        const contactName = String(hitContact.contact_name || "").trim();
        supLoginMatch = {
          id: String(hitContact.id),
          displayName: contactName || supName,
          supplierName: supName,
          canConfirmPickup: hitContact.can_confirm_material_pickup !== false,
          passwordHash: (hitContact.password_hash as string | null | undefined) ?? null,
        };
      }
    } else {
      const legacySup =
        activeSuppliers.find((s) => String(s.login_id || "").trim() === name) ??
        activeSuppliers.find(
          (s) => !String(s.login_id || "").trim() && String(s.contact_name || "").trim() === name
        ) ??
        null;
      if (legacySup) {
        const supName = String(legacySup.name || "");
        const supContact = String(legacySup.contact_name || "").trim();
        supLoginMatch = {
          id: String(legacySup.id),
          displayName: supContact || supName,
          supplierName: supName,
          canConfirmPickup: legacySup.can_confirm_material_pickup !== false,
          passwordHash: (legacySup.password_hash as string | null | undefined) ?? null,
        };
      }
    }

    // 最高管理者（陳明義）專屬流程：密碼錯誤立刻鎖定該電腦 1 天；正確且已啟用 2FA 則進入第二步動態碼驗證
    if (isTargetMaster) {
      if (!member || !verifyPassword(password, member.password_hash)) {
        const lockedUntilIso = await createAdminOneDayLock(supabase, {
          deviceToken,
          ipAddress: clientIp,
          deviceLabel,
          userAgent,
          reason: "密碼錯誤",
        });
        const res = NextResponse.json(
          {
            error: `密碼錯誤！為保護最高管理者帳號，此電腦／裝置已鎖定 1 天（至 ${formatTwUntil(
              lockedUntilIso
            )}）無法登入。如為本人操作，請由個人手機或家裡電腦解除鎖定後再重新輸入帳密。`,
            locked: true,
          },
          { status: 423 }
        );
        setDeviceCookie(res, deviceToken);
        return res;
      }

      if (Boolean(member.totp_enabled && member.totp_secret_enc)) {
        const challengeToken = signShortToken({
          purpose: "totp_challenge",
          staff_id: member.id,
          display_name: member.display_name,
          exp: nowMs + 5 * 60 * 1000,
        });
        const alreadyTrusted = await isTrustedActiveDevice(supabase, member.id, deviceToken);
        const res = NextResponse.json({
          ok: false,
          requires2fa: true,
          challengeToken,
          suggestedDeviceLabel: deviceLabel,
          alreadyTrusted,
        });
        setDeviceCookie(res, deviceToken);
        return res;
      }

      // 尚未開啟 2FA 時登入陳明義：若為已信任裝置給 365 天，否則依 3 天未活動失效規則
      accountHasPassword = Boolean(member.password_hash);
      const isTrusted = await isTrustedActiveDevice(supabase, member.id, deviceToken);
      const maxAgeSec = !accountHasPassword
        ? undefined
        : isTrusted
        ? TRUSTED_DEVICE_MAX_AGE_SECONDS
        : MASTER_UNTRUSTED_IDLE_SECONDS;
      const exp = nowMs + (maxAgeSec ? maxAgeSec * 1000 : 12 * 60 * 60 * 1000);
      payload = await buildStaffPayload(
        supabase,
        member as Record<string, unknown>,
        nowMs,
        exp,
        { trusted_device: isTrusted, device_token: deviceToken }
      );
      await clearLoginFailures(supabase, clientIp, name);

      const res = NextResponse.json({
        ok: true,
        user: payload,
        hasPassword: accountHasPassword,
        trustedDevice: isTrusted,
      });
      res.cookies.set(SESSION_COOKIE_NAME, signSessionToken(payload), {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        ...(maxAgeSec ? { maxAge: maxAgeSec } : {}),
      });
      setDeviceCookie(res, deviceToken);
      return res;
    }

    // 一般內部同事與協力廠登入流程
    if (member && verifyPassword(password, member.password_hash)) {
      accountHasPassword = Boolean(member.password_hash);
      const isPublicKiosk = String(member.display_name || "").trim() === "靖聖金屬";
      const canPersist30d = remember && (accountHasPassword || isPublicKiosk);
      const exp = nowMs + (canPersist30d ? SESSION_MAX_AGE_SECONDS : 12 * 60 * 60) * 1000;
      payload = await buildStaffPayload(supabase, member as Record<string, unknown>, nowMs, exp);
    } else if (supLoginMatch && verifyPassword(password, supLoginMatch.passwordHash)) {
      accountHasPassword = Boolean(supLoginMatch.passwordHash);
      const canPersist30d = remember && accountHasPassword;
      const exp = nowMs + (canPersist30d ? SESSION_MAX_AGE_SECONDS : 12 * 60 * 60) * 1000;
      payload = {
        kind: "supplier",
        id: supLoginMatch.id,
        display_name: supLoginMatch.displayName,
        supplier_name: supLoginMatch.supplierName,
        can_confirm_material_pickup: supLoginMatch.canConfirmPickup,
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
