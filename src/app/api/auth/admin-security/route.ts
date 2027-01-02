import { NextRequest, NextResponse } from "next/server";
import QRCode from "qrcode";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  MASTER_UNTRUSTED_IDLE_SECONDS,
  SESSION_COOKIE_NAME,
  signSessionToken,
  signShortToken,
  TRUSTED_DEVICE_MAX_AGE_SECONDS,
  verifyPassword,
  verifyShortToken,
} from "@/lib/auth";
import { invalidateLiveSessionCache, requireAdmin } from "@/lib/serverAuth";
import { clearLoginFailures, getClientIp } from "@/lib/loginRateLimit";
import { recordAuditLog } from "@/lib/auditLog";
import {
  buildOtpAuthUri,
  consumeRecoveryCode,
  decryptTotpSecret,
  DEVICE_COOKIE_MAX_AGE_SECONDS,
  DEVICE_COOKIE_NAME,
  encryptTotpSecret,
  generateBase32Secret,
  generateDeviceToken,
  generateRecoveryCodes,
  isMasterAdminName,
  isMissing2faSchemaError,
  MASTER_ADMIN_NAME,
  parseDeviceLabel,
  verifyTotpCode,
} from "@/lib/totp";

function setDeviceCookie(res: NextResponse, deviceToken: string) {
  res.cookies.set(DEVICE_COOKIE_NAME, deviceToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: DEVICE_COOKIE_MAX_AGE_SECONDS,
  });
}

/**
 * 最高管理者（陳明義）專屬安全中心 API：
 * - GET：讀取 2FA 狀態、已信任私人裝置、與目前遭鎖定 1 天的異常裝置清單
 * - POST：
 *   - setup_totp：產生本地端 QR Code 與暫存設定 Token
 *   - enable_totp：驗證 6 位數動態碼正式啟用 2FA 並回傳 8 組一次性復原碼
 *   - disable_totp：驗證密碼＋動態碼後停用 2FA
 *   - trust_current_device：將目前登入的手機或家機設為私人信任裝置（365 天滑動續期）
 *   - revoke_trusted_device：遠端撤銷指定信任裝置（立即踢回登入頁）
 *   - unlock_device / unlock_all：解除遭鎖定 1 天的電腦（解除後仍須重新輸入帳密與驗證碼）
 */
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;
  if (!isMasterAdminName(auth.session.display_name)) {
    return NextResponse.json({ error: "僅限最高管理者陳明義使用此安全中心" }, { status: 403 });
  }
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const supabase = getSupabaseServerClient();
    const currentDeviceToken =
      req.cookies.get(DEVICE_COOKIE_NAME)?.value?.trim() || auth.session.device_token || "";
    const currentDeviceLabel = parseDeviceLabel(req.headers.get("user-agent") || "");
    const nowIso = new Date().toISOString();

    const [memberRes, devRes, lockRes] = await Promise.all([
      supabase
        .from("staff_members")
        .select("id, display_name, totp_enabled, totp_enabled_at, totp_recovery_hashes")
        .eq("id", auth.session.id)
        .maybeSingle(),
      supabase
        .from("admin_trusted_devices")
        .select("id, device_token, device_name, user_agent, last_ip, is_revoked, created_at, last_seen_at")
        .eq("staff_id", auth.session.id)
        .eq("is_revoked", false)
        .order("last_seen_at", { ascending: false }),
      supabase
        .from("admin_login_locks")
        .select("id, device_token, ip_address, device_label, reason, locked_until, unlocked_at, unlocked_by, created_at")
        .order("created_at", { ascending: false })
        .limit(30),
    ]);

    const schemaMissing =
      isMissing2faSchemaError(memberRes.error?.message) ||
      isMissing2faSchemaError(devRes.error?.message) ||
      isMissing2faSchemaError(lockRes.error?.message);

    if (schemaMissing) {
      return NextResponse.json({
        migrationRequired: true,
        totpEnabled: false,
        totpEnabledAt: null,
        recoveryCodesRemaining: 0,
        currentDeviceLabel,
        currentIsTrusted: false,
        trustedDevices: [],
        activeLocks: [],
        recentLocks: [],
      });
    }

    const trustedRaw = devRes.data ?? [];
    const trustedDevices = trustedRaw.map((d) => ({
      id: String(d.id),
      device_name: String(d.device_name || "未命名裝置"),
      device_label: parseDeviceLabel(String(d.user_agent || "")),
      last_ip: String(d.last_ip || ""),
      created_at: String(d.created_at),
      last_seen_at: String(d.last_seen_at),
      is_current: Boolean(currentDeviceToken && d.device_token === currentDeviceToken),
    }));

    const allLocks = (lockRes.data ?? []).map((l) => ({
      id: String(l.id),
      ip_address: String(l.ip_address || ""),
      device_label: String(l.device_label || "未知裝置"),
      reason: String(l.reason || "登入失敗"),
      locked_until: String(l.locked_until),
      unlocked_at: l.unlocked_at ? String(l.unlocked_at) : null,
      unlocked_by: l.unlocked_by ? String(l.unlocked_by) : null,
      created_at: String(l.created_at),
      is_active: !l.unlocked_at && String(l.locked_until) > nowIso,
    }));

    return NextResponse.json({
      migrationRequired: false,
      totpEnabled: Boolean(memberRes.data?.totp_enabled),
      totpEnabledAt: memberRes.data?.totp_enabled_at ?? null,
      recoveryCodesRemaining: Array.isArray(memberRes.data?.totp_recovery_hashes)
        ? memberRes.data.totp_recovery_hashes.length
        : 0,
      currentDeviceLabel,
      currentIsTrusted: trustedDevices.some((d) => d.is_current),
      trustedDevices,
      activeLocks: allLocks.filter((l) => l.is_active),
      recentLocks: allLocks.filter((l) => !l.is_active).slice(0, 8),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取安全設定失敗" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;
  if (!isMasterAdminName(auth.session.display_name)) {
    return NextResponse.json({ error: "僅限最高管理者陳明義操作" }, { status: 403 });
  }
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      action?:
        | "setup_totp"
        | "enable_totp"
        | "disable_totp"
        | "trust_current_device"
        | "revoke_trusted_device"
        | "unlock_device"
        | "unlock_all";
      setupToken?: string;
      totpCode?: string;
      currentPassword?: string;
      trustCurrentDevice?: boolean;
      deviceName?: string;
      deviceId?: string;
      lockId?: string;
    };

    const supabase = getSupabaseServerClient();
    const userAgent = req.headers.get("user-agent") || "";
    const deviceLabel = parseDeviceLabel(userAgent);
    const clientIp = getClientIp(req);
    const existingDeviceToken =
      req.cookies.get(DEVICE_COOKIE_NAME)?.value?.trim() || auth.session.device_token || "";
    const deviceToken = existingDeviceToken || generateDeviceToken();

    if (body.action === "setup_totp") {
      const secret = generateBase32Secret(20);
      const otpAuthUri = buildOtpAuthUri(MASTER_ADMIN_NAME, secret);
      const qrDataUrl = await QRCode.toDataURL(otpAuthUri, {
        width: 220,
        margin: 1,
        color: { dark: "#2C302E", light: "#FAF8F3" },
      });
      const setupToken = signShortToken({
        purpose: "totp_setup",
        staff_id: auth.session.id,
        display_name: auth.session.display_name,
        secret,
        exp: Date.now() + 15 * 60 * 1000,
      });

      return NextResponse.json({
        ok: true,
        secret,
        qrDataUrl,
        setupToken,
        suggestedDeviceLabel: deviceLabel,
      });
    }

    if (body.action === "enable_totp") {
      const setup = verifyShortToken(body.setupToken, "totp_setup");
      if (!setup || setup.staff_id !== auth.session.id || !setup.secret) {
        return NextResponse.json({ error: "綁定碼已過期，請重新產生 QR Code" }, { status: 400 });
      }
      if (!verifyTotpCode(setup.secret, String(body.totpCode || ""), 1)) {
        return NextResponse.json(
          { error: "6 位數動態驗證碼不正確，請確認手機 Google Authenticator 顯示的最新數字" },
          { status: 400 }
        );
      }

      const { plainCodes, hashedCodes } = generateRecoveryCodes(8);
      const encSecret = encryptTotpSecret(setup.secret);
      const nowIso = new Date().toISOString();

      const { error: upErr } = await supabase
        .from("staff_members")
        .update({
          totp_secret_enc: encSecret,
          totp_enabled: true,
          totp_enabled_at: nowIso,
          totp_recovery_hashes: hashedCodes,
        })
        .eq("id", auth.session.id);

      if (upErr) {
        if (isMissing2faSchemaError(upErr.message)) {
          return NextResponse.json(
            { error: "請先於 Supabase SQL Editor 執行 025_master_admin_2fa_and_devices.sql" },
            { status: 400 }
          );
        }
        return NextResponse.json({ error: upErr.message }, { status: 500 });
      }

      const trustNow = body.trustCurrentDevice !== false;
      const nowMs = Date.now();
      let upgradedSessionToken: string | null = null;
      if (trustNow) {
        const customName = (body.deviceName || "").trim() || deviceLabel;
        await supabase.from("admin_trusted_devices").upsert(
          {
            staff_id: auth.session.id,
            device_token: deviceToken,
            device_name: customName.slice(0, 40),
            user_agent: userAgent.slice(0, 300),
            last_ip: clientIp,
            is_revoked: false,
            last_seen_at: nowIso,
            revoked_at: null,
          },
          { onConflict: "device_token" }
        );
        upgradedSessionToken = signSessionToken({
          ...auth.session,
          trusted_device: true,
          device_token: deviceToken,
          iat: nowMs,
          exp: nowMs + TRUSTED_DEVICE_MAX_AGE_SECONDS * 1000,
        });
      }

      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: auth.session.id,
        action_label: "啟用最高管理者 2FA",
        detail_text: `已綁定 Google Authenticator 兩步驟驗證${
          trustNow ? `，並將本機設為私人信任裝置（${(body.deviceName || "").trim() || deviceLabel}）` : ""
        }`,
        operator_name: auth.session.display_name,
      });

      const res = NextResponse.json({
        ok: true,
        recoveryCodes: plainCodes,
        trustedCurrentDevice: trustNow,
      });
      if (upgradedSessionToken) {
        res.cookies.set(SESSION_COOKIE_NAME, upgradedSessionToken, {
          httpOnly: true,
          sameSite: "lax",
          secure: process.env.NODE_ENV === "production",
          path: "/",
          maxAge: TRUSTED_DEVICE_MAX_AGE_SECONDS,
        });
      }
      setDeviceCookie(res, deviceToken);
      return res;
    }

    if (body.action === "disable_totp") {
      const { data: member } = await supabase
        .from("staff_members")
        .select("id, password_hash, totp_secret_enc, totp_recovery_hashes")
        .eq("id", auth.session.id)
        .single();
      if (!member) return NextResponse.json({ error: "找不到帳號" }, { status: 404 });

      if (member.password_hash && !verifyPassword(String(body.currentPassword || ""), member.password_hash)) {
        return NextResponse.json({ error: "目前登入密碼不正確" }, { status: 401 });
      }
      const plainSecret = decryptTotpSecret(member.totp_secret_enc);
      const rawCode = String(body.totpCode || "").trim();
      const okTotp = Boolean(plainSecret && verifyTotpCode(plainSecret, rawCode, 1));
      const okRec = !okTotp && consumeRecoveryCode(rawCode, member.totp_recovery_hashes).matched;
      if (!okTotp && !okRec) {
        return NextResponse.json({ error: "請輸入正確的 6 位數動態驗證碼或備用復原碼" }, { status: 400 });
      }

      const { error: upErr } = await supabase
        .from("staff_members")
        .update({
          totp_secret_enc: null,
          totp_enabled: false,
          totp_enabled_at: null,
          totp_recovery_hashes: [],
        })
        .eq("id", auth.session.id);
      if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: auth.session.id,
        action_label: "停用最高管理者 2FA",
        detail_text: "已解除綁定 Google Authenticator 兩步驟驗證",
        operator_name: auth.session.display_name,
      });

      return NextResponse.json({ ok: true });
    }

    if (body.action === "trust_current_device") {
      const customName = (body.deviceName || "").trim() || deviceLabel;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const { error: upErr } = await supabase.from("admin_trusted_devices").upsert(
        {
          staff_id: auth.session.id,
          device_token: deviceToken,
          device_name: customName.slice(0, 40),
          user_agent: userAgent.slice(0, 300),
          last_ip: clientIp,
          is_revoked: false,
          last_seen_at: nowIso,
          revoked_at: null,
        },
        { onConflict: "device_token" }
      );
      if (upErr) {
        if (isMissing2faSchemaError(upErr.message)) {
          return NextResponse.json(
            { error: "請先於 Supabase SQL Editor 執行 025_master_admin_2fa_and_devices.sql" },
            { status: 400 }
          );
        }
        return NextResponse.json({ error: upErr.message }, { status: 500 });
      }

      const upgraded = signSessionToken({
        ...auth.session,
        trusted_device: true,
        device_token: deviceToken,
        iat: nowMs,
        exp: nowMs + TRUSTED_DEVICE_MAX_AGE_SECONDS * 1000,
      });

      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: auth.session.id,
        action_label: "新增私人信任裝置",
        detail_text: `將「${customName}」（${deviceLabel}・IP ${clientIp}）設為免 30 天重登信任裝置`,
        operator_name: auth.session.display_name,
      });

      const res = NextResponse.json({ ok: true });
      res.cookies.set(SESSION_COOKIE_NAME, upgraded, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: TRUSTED_DEVICE_MAX_AGE_SECONDS,
      });
      setDeviceCookie(res, deviceToken);
      return res;
    }

    if (body.action === "revoke_trusted_device") {
      const deviceId = (body.deviceId || "").trim();
      if (!deviceId) return NextResponse.json({ error: "缺少裝置 ID" }, { status: 400 });

      const { data: targetDev } = await supabase
        .from("admin_trusted_devices")
        .select("id, device_token, device_name")
        .eq("id", deviceId)
        .eq("staff_id", auth.session.id)
        .maybeSingle();

      if (!targetDev) return NextResponse.json({ error: "找不到該信任裝置" }, { status: 404 });

      const { error: revErr } = await supabase
        .from("admin_trusted_devices")
        .update({ is_revoked: true, revoked_at: new Date().toISOString() })
        .eq("id", deviceId)
        .eq("staff_id", auth.session.id);
      if (revErr) return NextResponse.json({ error: revErr.message }, { status: 500 });

      invalidateLiveSessionCache(auth.session.id);

      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: deviceId,
        action_label: "撤銷私人信任裝置",
        detail_text: `已撤銷信任裝置「${targetDev.device_name || deviceId}」，該裝置將立即失效須重新驗證`,
        operator_name: auth.session.display_name,
      });

      const res = NextResponse.json({ ok: true });
      if (targetDev.device_token === deviceToken) {
        const nowMs = Date.now();
        res.cookies.set(
          SESSION_COOKIE_NAME,
          signSessionToken({
            ...auth.session,
            trusted_device: false,
            iat: nowMs,
            exp: nowMs + MASTER_UNTRUSTED_IDLE_SECONDS * 1000,
          }),
          {
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.NODE_ENV === "production",
            path: "/",
            maxAge: MASTER_UNTRUSTED_IDLE_SECONDS,
          }
        );
      }
      return res;
    }

    if (body.action === "unlock_device") {
      const lockId = (body.lockId || "").trim();
      if (!lockId) return NextResponse.json({ error: "缺少鎖定紀錄 ID" }, { status: 400 });

      const { data: lockRow } = await supabase
        .from("admin_login_locks")
        .select("id, device_token, ip_address, device_label")
        .eq("id", lockId)
        .maybeSingle();

      if (!lockRow) return NextResponse.json({ error: "找不到該筆鎖定紀錄" }, { status: 404 });

      const nowIso = new Date().toISOString();
      // 同步解鎖同裝置或同 IP 下所有活躍鎖定列，避免同一台連錯兩次須重複解鎖
      const unlockUpdates: PromiseLike<unknown>[] = [
        supabase
          .from("admin_login_locks")
          .update({ unlocked_at: nowIso, unlocked_by: auth.session.display_name })
          .eq("id", lockId)
          .is("unlocked_at", null),
      ];
      if (lockRow.device_token) {
        unlockUpdates.push(
          supabase
            .from("admin_login_locks")
            .update({ unlocked_at: nowIso, unlocked_by: auth.session.display_name })
            .eq("device_token", lockRow.device_token)
            .is("unlocked_at", null)
        );
      }
      if (lockRow.ip_address && lockRow.ip_address !== "unknown") {
        unlockUpdates.push(
          supabase
            .from("admin_login_locks")
            .update({ unlocked_at: nowIso, unlocked_by: auth.session.display_name })
            .eq("ip_address", lockRow.ip_address)
            .is("unlocked_at", null)
        );
      }
      await Promise.all(unlockUpdates);
      await clearLoginFailures(supabase, String(lockRow.ip_address || ""), MASTER_ADMIN_NAME);

      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: lockId,
        action_label: "解除異常裝置鎖定",
        detail_text: `已遠端解鎖裝置「${lockRow.device_label || "未知裝置"}」（IP：${lockRow.ip_address || "-"}），該裝置仍須重新輸入帳號密碼與驗證碼`,
        operator_name: auth.session.display_name,
      });

      return NextResponse.json({ ok: true });
    }

    if (body.action === "unlock_all") {
      const nowIso = new Date().toISOString();
      await supabase
        .from("admin_login_locks")
        .update({ unlocked_at: nowIso, unlocked_by: auth.session.display_name })
        .is("unlocked_at", null)
        .gt("locked_until", nowIso);

      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: "unlock_all",
        action_label: "解除全部異常裝置鎖定",
        detail_text: "最高管理者已解除所有目前鎖定中之登入裝置（仍須重新輸入帳密與驗證碼）",
        operator_name: auth.session.display_name,
      });

      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "不支援的操作" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "操作失敗" },
      { status: 500 }
    );
  }
}
