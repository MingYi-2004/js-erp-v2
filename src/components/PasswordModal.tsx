"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Loader2,
  KeyRound,
  LogOut,
  Lock,
  AlertTriangle,
  ShieldCheck,
  ShieldAlert,
  Smartphone,
  Copy,
  Check,
  Trash2,
  Unlock,
  RefreshCw,
  QrCode,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_POLICY_HINT,
  validateStrongPassword,
} from "@/lib/passwordPolicy";

interface TrustedDeviceItem {
  id: string;
  device_name: string;
  device_label: string;
  last_ip: string;
  created_at: string;
  last_seen_at: string;
  is_current: boolean;
}

interface AdminLockItem {
  id: string;
  ip_address: string;
  device_label: string;
  reason: string;
  locked_until: string;
  unlocked_at: string | null;
  unlocked_by: string | null;
  created_at: string;
  is_active: boolean;
}

interface AdminSecurityState {
  migrationRequired: boolean;
  totpEnabled: boolean;
  totpEnabledAt: string | null;
  recoveryCodesRemaining: number;
  currentDeviceLabel: string;
  currentIsTrusted: boolean;
  trustedDevices: TrustedDeviceItem[];
  activeLocks: AdminLockItem[];
  recentLocks: AdminLockItem[];
}

interface PasswordModalProps {
  open: boolean;
  displayName: string;
  hasPassword: boolean;
  isMasterAdmin?: boolean;
  activeAdminLockCount?: number;
  initialTab?: "password" | "security";
  onClose: () => void;
  onPasswordUpdated: () => void;
  onSecurityChanged?: () => void;
  onLogout: () => void;
}

function formatTwShort(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const tw = new Date(d.getTime() + 8 * 60 * 60 * 1000);
  const m = String(tw.getUTCMonth() + 1).padStart(2, "0");
  const day = String(tw.getUTCDate()).padStart(2, "0");
  const hh = String(tw.getUTCHours()).padStart(2, "0");
  const mm = String(tw.getUTCMinutes()).padStart(2, "0");
  return `${m}/${day} ${hh}:${mm}`;
}

export function PasswordModal({
  open,
  displayName,
  hasPassword,
  isMasterAdmin = false,
  activeAdminLockCount = 0,
  initialTab = "password",
  onClose,
  onPasswordUpdated,
  onSecurityChanged,
  onLogout,
}: PasswordModalProps) {
  const [activeTab, setActiveTab] = useState<"password" | "security">("password");

  // 密碼表單狀態
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  // 最高管理者 2FA / 信任裝置 / 1 日鎖定狀態
  const [securityLoading, setSecurityLoading] = useState(false);
  const [securityBusy, setSecurityBusy] = useState(false);
  const [securityError, setSecurityError] = useState("");
  const [securitySuccess, setSecuritySuccess] = useState("");
  const [securityData, setSecurityData] = useState<AdminSecurityState | null>(null);

  // 綁定 QR Code 流程狀態
  const [setupData, setSetupData] = useState<{
    secret: string;
    qrDataUrl: string;
    setupToken: string;
    suggestedDeviceLabel: string;
  } | null>(null);
  const [bindCode, setBindCode] = useState("");
  const [bindTrustNow, setBindTrustNow] = useState(true);
  const [bindDeviceName, setBindDeviceName] = useState("");
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [justGeneratedCodes, setJustGeneratedCodes] = useState<string[]>([]);
  const [copiedRecovery, setCopiedRecovery] = useState(false);

  // 停用 2FA 折疊表單
  const [showDisableForm, setShowDisableForm] = useState(false);
  const [disablePwd, setDisablePwd] = useState("");
  const [disableCode, setDisableCode] = useState("");

  // 單獨將本機設為信任裝置
  const [quickTrustName, setQuickTrustName] = useState("");

  const loadSecurity = useCallback(async () => {
    if (!isMasterAdmin) return;
    setSecurityLoading(true);
    setSecurityError("");
    try {
      const res = await fetch("/api/auth/admin-security", { cache: "no-store" });
      const json = (await res.json()) as AdminSecurityState & { error?: string };
      if (!res.ok) {
        setSecurityError(json.error || "讀取安全中心失敗");
        return;
      }
      setSecurityData(json);
      setQuickTrustName((prev) => prev || json.currentDeviceLabel || "");
    } catch {
      setSecurityError("連線失敗，無法讀取安全設定");
    } finally {
      setSecurityLoading(false);
    }
  }, [isMasterAdmin]);

  useEffect(() => {
    if (!open) return;
    const nextTab = isMasterAdmin ? initialTab : "password";
    setActiveTab(nextTab);
    if (isMasterAdmin && nextTab === "security") {
      void loadSecurity();
    }
  }, [open, isMasterAdmin, initialTab, loadSecurity]);

  useEffect(() => {
    if (open && isMasterAdmin && activeTab === "security" && !securityData && !securityLoading) {
      void loadSecurity();
    }
  }, [open, isMasterAdmin, activeTab, securityData, securityLoading, loadSecurity]);

  const resetForm = () => {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setErrorMsg("");
    setSuccessMsg("");
    setSecurityError("");
    setSecuritySuccess("");
    setSetupData(null);
    setBindCode("");
    setShowDisableForm(false);
    setDisablePwd("");
    setDisableCode("");
    setJustGeneratedCodes([]);
    setCopiedSecret(false);
    setCopiedRecovery(false);
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const handleSave = async () => {
    setErrorMsg("");
    setSuccessMsg("");
    const trimmed = newPassword.trim();
    const policyErr = validateStrongPassword(trimmed);
    if (policyErr) {
      setErrorMsg(policyErr);
      return;
    }
    if (trimmed !== confirmPassword.trim()) {
      setErrorMsg("兩次輸入的新密碼不一致");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "self",
          current_password: currentPassword,
          new_password: trimmed,
          clear_password: false,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setErrorMsg(json.error || "更新失敗");
        return;
      }
      setSuccessMsg(
        hasPassword
          ? "個人密碼已更新"
          : isMasterAdmin
          ? "個人密碼已設定完成！"
          : "個人密碼已設定完成，已自動啟用 30 天保持登入！"
      );
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      onPasswordUpdated();
    } catch {
      setErrorMsg("連線失敗");
    } finally {
      setSaving(false);
    }
  };

  const runSecurityAction = async (
    payload: Record<string, unknown>,
    onSuccess?: (json: Record<string, unknown>) => void
  ) => {
    setSecurityBusy(true);
    setSecurityError("");
    setSecuritySuccess("");
    try {
      const res = await fetch("/api/auth/admin-security", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok || !json.ok) {
        setSecurityError(String(json.error || "操作失敗"));
        return;
      }
      onSuccess?.(json);
      await loadSecurity();
      onSecurityChanged?.();
    } catch {
      setSecurityError("連線失敗，請稍後重試");
    } finally {
      setSecurityBusy(false);
    }
  };

  const handleStartSetupTotp = async () => {
    await runSecurityAction({ action: "setup_totp" }, (json) => {
      const suggested = String(json.suggestedDeviceLabel || "個人裝置");
      setSetupData({
        secret: String(json.secret || ""),
        qrDataUrl: String(json.qrDataUrl || ""),
        setupToken: String(json.setupToken || ""),
        suggestedDeviceLabel: suggested,
      });
      setBindCode("");
      setBindTrustNow(true);
      setBindDeviceName(suggested);
    });
  };

  const handleConfirmEnableTotp = async () => {
    if (!setupData || !bindCode.trim()) return;
    await runSecurityAction(
      {
        action: "enable_totp",
        setupToken: setupData.setupToken,
        totpCode: bindCode.trim(),
        trustCurrentDevice: bindTrustNow,
        deviceName: bindDeviceName.trim(),
      },
      (json) => {
        setSetupData(null);
        setBindCode("");
        const codes = Array.isArray(json.recoveryCodes)
          ? json.recoveryCodes.map((x) => String(x))
          : [];
        setJustGeneratedCodes(codes);
        setSecuritySuccess("已成功啟用 Google Authenticator 兩步驟驗證！請務必保存下方備用復原碼。");
      }
    );
  };

  const handleDisableTotp = async () => {
    if (!disableCode.trim()) {
      setSecurityError("請輸入目前 6 位數動態碼或備用復原碼");
      return;
    }
    await runSecurityAction(
      {
        action: "disable_totp",
        currentPassword: disablePwd,
        totpCode: disableCode.trim(),
      },
      () => {
        setShowDisableForm(false);
        setDisablePwd("");
        setDisableCode("");
        setSecuritySuccess("已停用兩步驟驗證");
      }
    );
  };

  const handleCopyText = async (text: string, kind: "secret" | "recovery") => {
    try {
      await navigator.clipboard.writeText(text);
      if (kind === "secret") {
        setCopiedSecret(true);
        window.setTimeout(() => setCopiedSecret(false), 1800);
      } else {
        setCopiedRecovery(true);
        window.setTimeout(() => setCopiedRecovery(false), 1800);
      }
    } catch {
      // ignore
    }
  };

  const isPublicLocked = displayName.trim() === "靖聖金屬";
  const liveLockCount = securityData ? securityData.activeLocks.length : activeAdminLockCount;

  return (
    <SafeFormModal
      open={open}
      title={isMasterAdmin ? "帳號與安全設定" : "個人帳號與密碼"}
      subtitle={displayName}
      maxWidthClass={isMasterAdmin ? "max-w-lg" : "max-w-xl"}
      isDirty={
        !isPublicLocked &&
        activeTab === "password" &&
        Boolean(newPassword || confirmPassword)
      }
      onClose={handleClose}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              handleClose();
              onLogout();
            }}
            className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--error)]/60 bg-[var(--card)] px-3 py-1.5 text-xs font-semibold text-[var(--error)] hover:bg-red-50"
          >
            <LogOut className="h-3.5 w-3.5" />
            登出切換帳號
          </button>

          {activeTab === "security" && isMasterAdmin ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={securityLoading || securityBusy}
                onClick={() => void loadSecurity()}
                className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--secondary)] disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${securityLoading ? "animate-spin" : ""}`} />
                更新狀態
              </button>
              <button
                type="button"
                onClick={handleClose}
                className="whitespace-nowrap rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
              >
                完成
              </button>
            </div>
          ) : !isPublicLocked ? (
            <div className="flex items-center gap-2">
              {!hasPassword && (
                <button
                  type="button"
                  onClick={handleClose}
                  className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                >
                  稍後再設
                </button>
              )}
              <button
                type="button"
                disabled={saving || !newPassword.trim()}
                onClick={() => void handleSave()}
                className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <KeyRound className="h-3.5 w-3.5" />
                )}
                儲存密碼
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleClose}
              className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium"
            >
              關閉
            </button>
          )}
        </div>
      }
    >
      {/* 最高管理者專屬雙頁籤切換 */}
      {isMasterAdmin && (
        <div className="mb-4 grid grid-cols-2 gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--background)] p-1 text-xs">
          <button
            type="button"
            onClick={() => setActiveTab("password")}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-semibold transition-colors ${
              activeTab === "password"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)] shadow-sm"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            密碼設定
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab("security");
              void loadSecurity();
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-semibold transition-colors ${
              activeTab === "security"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)] shadow-sm"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>2FA 與信任裝置</span>
            {liveLockCount > 0 && (
              <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white">
                {liveLockCount}
              </span>
            )}
          </button>
        </div>
      )}

      {/* 分頁 2：最高管理者（陳明義）2FA、信任裝置與異常鎖定遠端解鎖中心 */}
      {isMasterAdmin && activeTab === "security" ? (
        <div className="space-y-3.5 text-xs">
          {securityLoading && !securityData ? (
            <div className="py-10 flex items-center justify-center text-[var(--muted-foreground)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--primary)]" />
              載入安全設定中...
            </div>
          ) : securityData?.migrationRequired ? (
            <div className="rounded-xl border border-amber-400 bg-amber-50 p-3.5 space-y-1.5 text-amber-950">
              <div className="flex items-center gap-1.5 font-bold">
                <AlertTriangle className="h-4 w-4 text-amber-700" />
                尚未初始化 2FA 與信任裝置資料表
              </div>
              <div className="text-[11.5px] leading-relaxed">
                請先至 Supabase SQL Editor 執行{" "}
                <code className="rounded bg-amber-100 px-1 py-0.5 font-mono">
                  025_master_admin_2fa_and_devices.sql
                </code>
                ，完成後點擊右下角「更新狀態」即可立即啟用。
              </div>
            </div>
          ) : (
            <>
              {securityError && (
                <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs font-semibold text-[var(--error)]">
                  {securityError}
                </div>
              )}
              {securitySuccess && (
                <div className="rounded-lg border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-3 py-2 text-xs font-semibold text-[var(--success)]">
                  {securitySuccess}
                </div>
              )}

              {/* 1. 異常登入 1 日鎖定警示區（有鎖定時紅底醒目置頂） */}
              <div
                className={`rounded-xl border p-3.5 space-y-2.5 ${
                  (securityData?.activeLocks.length ?? 0) > 0
                    ? "border-red-300 bg-red-50/80"
                    : "border-[var(--border)] bg-[var(--background)]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-[var(--foreground)]">
                    <ShieldAlert
                      className={`h-4 w-4 ${
                        (securityData?.activeLocks.length ?? 0) > 0
                          ? "text-red-600"
                          : "text-[var(--muted-foreground)]"
                      }`}
                    />
                    <span>
                      異常登入 1 日鎖定清單
                      {(securityData?.activeLocks.length ?? 0) > 0
                        ? `（${securityData?.activeLocks.length} 台鎖定中）`
                        : "（目前無鎖定裝置）"}
                    </span>
                  </div>
                  {(securityData?.activeLocks.length ?? 0) > 1 && (
                    <button
                      type="button"
                      disabled={securityBusy}
                      onClick={() =>
                        void runSecurityAction({ action: "unlock_all" }, () => {
                          setSecuritySuccess("已解除全部鎖定裝置（仍須重新輸入帳密）");
                        })
                      }
                      className="whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-red-300 bg-white px-2 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                    >
                      <Unlock className="h-3 w-3" />
                      全部解鎖
                    </button>
                  )}
                </div>

                {(securityData?.activeLocks.length ?? 0) > 0 ? (
                  <div className="space-y-2">
                    <p className="text-[11px] text-red-800 leading-relaxed">
                      有人嘗試登入您的最高管理者帳號失敗，系統已自動鎖定該電腦 1 天。解除鎖定後，該電腦仍須<strong>重新輸入帳號、密碼{securityData?.totpEnabled ? "與動態驗證碼" : ""}</strong>才可登入。
                    </p>
                    {securityData?.activeLocks.map((lk) => (
                      <div
                        key={lk.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-white px-3 py-2"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-bold text-[var(--foreground)] truncate">
                            {lk.device_label} · <span className="text-red-700">{lk.reason}</span>
                          </div>
                          <div className="text-[10.5px] font-mono text-[var(--muted-foreground)]">
                            IP: {lk.ip_address || "-"} ｜ 鎖定至 {formatTwShort(lk.locked_until)}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={securityBusy}
                          onClick={() =>
                            void runSecurityAction(
                              { action: "unlock_device", lockId: lk.id },
                              () => {
                                setSecuritySuccess(
                                  `已解除「${lk.device_label}」的 1 日鎖定，請於該電腦重新輸入帳密登入。`
                                );
                              }
                            )
                          }
                          className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-red-700 disabled:opacity-50"
                        >
                          <Unlock className="h-3 w-3" />
                          解除鎖定
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[11px] text-[var(--muted-foreground)] leading-relaxed">
                    若任何電腦輸入「陳明義」密碼或動態驗證碼錯誤，將立即鎖定 1 天並顯示於此處，您可隨時透過手機或家裡電腦遠端解鎖。
                  </div>
                )}

                {(securityData?.recentLocks.length ?? 0) > 0 && (
                  <details className="pt-1">
                    <summary className="cursor-pointer text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
                      檢視近期已解鎖／過期紀錄（{securityData?.recentLocks.length} 筆）
                    </summary>
                    <div className="mt-1.5 space-y-1">
                      {securityData?.recentLocks.slice(0, 5).map((lk) => (
                        <div
                          key={lk.id}
                          className="flex items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-[10.5px] text-[var(--muted-foreground)]"
                        >
                          <span className="truncate">
                            {lk.device_label}（{lk.reason}・{lk.ip_address || "-"}）
                          </span>
                          <span className="shrink-0 font-mono">
                            {lk.unlocked_at
                              ? `已於 ${formatTwShort(lk.unlocked_at)} 解鎖`
                              : `已期滿`}
                          </span>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </div>

              {/* 剛啟用 2FA 產生的 8 組一次性備用復原碼 */}
              {justGeneratedCodes.length > 0 && (
                <div className="rounded-xl border border-amber-400 bg-amber-50 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-bold text-amber-950">
                      請妥善保存這 8 組備用復原碼（僅顯示這一次）
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyText(justGeneratedCodes.join("\n"), "recovery")
                      }
                      className="shrink-0 inline-flex items-center gap-1 rounded-md border border-amber-400 bg-white px-2 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                    >
                      {copiedRecovery ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-600" />
                          已複製
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          全部複製
                        </>
                      )}
                    </button>
                  </div>
                  <div className="text-[11px] text-amber-900 leading-relaxed">
                    若日後手機遺失或更換，可用其中任一組替代 6 位數動態碼登入（每組限用一次）。
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {justGeneratedCodes.map((code) => (
                      <div
                        key={code}
                        className="rounded-md border border-amber-300 bg-white px-2.5 py-1.5 text-center font-mono text-xs font-bold tracking-wider text-amber-950"
                      >
                        {code}
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setJustGeneratedCodes([])}
                    className="w-full rounded-lg border border-amber-400 bg-amber-100/80 py-1.5 text-[11px] font-bold text-amber-950 hover:bg-amber-200/70"
                  >
                    我已抄錄／保存完成
                  </button>
                </div>
              )}

              {/* 2. Google Authenticator (TOTP) 2FA 設定卡片 */}
              <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-[var(--foreground)]">
                    <QrCode className="h-4 w-4 text-[var(--primary)]" />
                    Google Authenticator 兩步驟驗證（方案 A）
                  </div>
                  {securityData?.totpEnabled ? (
                    <span className="shrink-0 rounded-full border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-2 py-0.5 text-[10.5px] font-bold text-[var(--success)]">
                      已啟用
                    </span>
                  ) : (
                    <span className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--muted-foreground)]">
                      尚未啟用
                    </span>
                  )}
                </div>

                {securityData?.totpEnabled ? (
                  <div className="space-y-2.5">
                    <div className="rounded-lg border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)]/50 px-3 py-2 text-[11.5px] leading-relaxed text-[var(--foreground)]">
                      <div>
                        新裝置或超過 3 天未登入的非信任電腦，須額外輸入手機 Google Authenticator 的 6 位數動態碼。
                      </div>
                      <div className="mt-1 text-[10.5px] text-[var(--muted-foreground)]">
                        啟用時間：{formatTwShort(securityData.totpEnabledAt)} ｜ 剩餘備用復原碼：
                        <strong>{securityData.recoveryCodesRemaining}</strong> 組
                      </div>
                    </div>

                    {!showDisableForm ? (
                      <button
                        type="button"
                        onClick={() => {
                          setShowDisableForm(true);
                          setSecurityError("");
                        }}
                        className="text-[11px] font-medium text-[var(--muted-foreground)] underline hover:text-[var(--error)]"
                      >
                        停用兩步驟驗證...
                      </button>
                    ) : (
                      <div className="rounded-lg border border-red-200 bg-white p-3 space-y-2">
                        <div className="font-bold text-red-700">確認停用 2FA（須二次核對）</div>
                        <input
                          type="password"
                          value={disablePwd}
                          onChange={(e) => setDisablePwd(e.target.value)}
                          placeholder="輸入目前登入密碼"
                          className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="text"
                          value={disableCode}
                          onChange={(e) => setDisableCode(e.target.value.replace(/\s+/g, ""))}
                          placeholder="輸入目前 6 位數動態碼或備用復原碼"
                          className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 font-mono text-xs"
                        />
                        <div className="flex items-center justify-end gap-2 pt-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              setShowDisableForm(false);
                              setDisablePwd("");
                              setDisableCode("");
                            }}
                            className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px]"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={securityBusy || !disableCode.trim()}
                            onClick={() => void handleDisableTotp()}
                            className="rounded-lg bg-red-600 px-3 py-1 text-[11px] font-bold text-white disabled:opacity-40"
                          >
                            確認停用
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : !setupData ? (
                  <div className="space-y-2.5">
                    <div className="text-[11.5px] text-[var(--muted-foreground)] leading-relaxed">
                      僅針對您的最高管理者帳號啟用（其餘同仁不受影響）。手機下載 <strong>Google Authenticator</strong> 掃碼綁定後，即使密碼外洩也無法被他人冒登。
                    </div>
                    <button
                      type="button"
                      disabled={securityBusy}
                      onClick={() => void handleStartSetupTotp()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3.5 py-2 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
                    >
                      {securityBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <QrCode className="h-3.5 w-3.5" />
                      )}
                      開始綁定 Google Authenticator
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3 rounded-lg border border-[var(--primary)]/40 bg-[var(--card)] p-3">
                    <div className="text-[11.5px] leading-relaxed text-[var(--foreground)]">
                      <strong>步驟 1：</strong>開啟手機 Google Authenticator → 點右下角「＋」→「掃描 QR 圖碼」（或點下方複製金鑰手動輸入）。
                    </div>
                    <div className="flex flex-col sm:flex-row items-center gap-3">
                      <img
                        src={setupData.qrDataUrl}
                        alt="Google Authenticator 綁定 QR Code"
                        className="h-40 w-40 shrink-0 rounded-lg border border-[var(--border)] bg-[#FAF8F3] p-1.5"
                      />
                      <div className="w-full space-y-2 min-w-0">
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          手動輸入金鑰（本機直接產生，絕不外傳）：
                        </div>
                        <div className="rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 font-mono text-[11px] font-bold break-all">
                          {setupData.secret}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCopyText(setupData.secret, "secret")}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-[11px] font-medium hover:bg-[var(--secondary)]"
                        >
                          {copiedSecret ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-600" />
                              已複製金鑰
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              複製金鑰
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="border-t border-[var(--border)] pt-2.5 space-y-2">
                      <label className="block font-semibold">
                        步驟 2：輸入手機目前顯示的 6 位數動態碼
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={bindCode}
                        onChange={(e) => setBindCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                        placeholder="輸入 6 位數字"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-center font-mono text-base font-bold tracking-[0.28em]"
                      />
                      <label className="flex items-center gap-2 cursor-pointer pt-0.5 text-[11.5px]">
                        <input
                          type="checkbox"
                          checked={bindTrustNow}
                          onChange={(e) => setBindTrustNow(e.target.checked)}
                          className="rounded accent-[var(--primary)]"
                        />
                        <span>同時將目前這台裝置設為私人信任裝置（免 30 天重登）</span>
                      </label>
                      {bindTrustNow && (
                        <input
                          type="text"
                          maxLength={40}
                          value={bindDeviceName}
                          onChange={(e) => setBindDeviceName(e.target.value)}
                          placeholder="裝置名稱（例：明義手機、家裡電腦）"
                          className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs"
                        />
                      )}
                      <div className="flex items-center justify-end gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setSetupData(null);
                            setBindCode("");
                          }}
                          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={securityBusy || bindCode.length !== 6}
                          onClick={() => void handleConfirmEnableTotp()}
                          className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
                        >
                          {securityBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <ShieldCheck className="h-3.5 w-3.5" />
                          )}
                          驗證並啟用 2FA
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* 3. 私人信任裝置管理（個人手機／家機 PC 免 30 天重登） */}
              <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-[var(--foreground)]">
                    <Smartphone className="h-4 w-4 text-[var(--primary)]" />
                    私人信任裝置（免 30 天重登）
                  </div>
                  <span className="text-[11px] text-[var(--muted-foreground)]">
                    共 {securityData?.trustedDevices.length ?? 0} 台
                  </span>
                </div>

                <div className="text-[11px] text-[var(--muted-foreground)] leading-relaxed">
                  • <strong>已信任裝置（個人手機／家機 PC）</strong>：自動滑動續期，免每 30 天重新登入。
                  <br />• <strong>未信任電腦（如公司 PC）</strong>：連續 <strong>3 天</strong>未登入將自動登出，須重輸帳密與驗證碼。
                </div>

                {!securityData?.currentIsTrusted && (
                  <div className="rounded-lg border border-dashed border-[var(--primary)]/50 bg-[var(--card)] p-2.5 space-y-2">
                    <div className="text-[11px] font-semibold text-[var(--foreground)]">
                      目前這台（{securityData?.currentDeviceLabel || "本機"}）尚未設為私人信任裝置
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        maxLength={40}
                        value={quickTrustName}
                        onChange={(e) => setQuickTrustName(e.target.value)}
                        placeholder="輸入裝置名稱（例：明義手機、家裡電腦）"
                        className="flex-1 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        disabled={securityBusy}
                        onClick={() =>
                          void runSecurityAction(
                            {
                              action: "trust_current_device",
                              deviceName: quickTrustName.trim(),
                            },
                            () => {
                              setSecuritySuccess("已將目前這台設為私人信任裝置（自動續期免 30 天重登）");
                            }
                          )
                        }
                        className="shrink-0 whitespace-nowrap rounded-lg bg-[var(--primary)] px-3 py-1.5 text-[11px] font-bold text-[var(--primary-foreground)] disabled:opacity-40"
                      >
                        設為信任裝置
                      </button>
                    </div>
                  </div>
                )}

                {(securityData?.trustedDevices.length ?? 0) === 0 ? (
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-3 text-center text-[11px] text-[var(--muted-foreground)]">
                    尚未登記任何私人信任裝置，可在您的個人手機或家裡電腦點上方按鈕加入。
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {securityData?.trustedDevices.map((dev) => (
                      <div
                        key={dev.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-[var(--foreground)] truncate">
                              {dev.device_name}
                            </span>
                            {dev.is_current && (
                              <span className="shrink-0 rounded bg-[var(--site-jsh-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--success)]">
                                目前使用中
                              </span>
                            )}
                          </div>
                          <div className="text-[10.5px] font-mono text-[var(--muted-foreground)] truncate">
                            {dev.device_label} · IP {dev.last_ip || "-"} · 最後活躍{" "}
                            {formatTwShort(dev.last_seen_at)}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={securityBusy}
                          onClick={() =>
                            void runSecurityAction(
                              { action: "revoke_trusted_device", deviceId: dev.id },
                              () => {
                                setSecuritySuccess(
                                  dev.is_current
                                    ? "已移除本機信任，本機已切回「3 天未登入自動登出」模式。"
                                    : `已遠端撤銷「${dev.device_name}」，該裝置將立即失效。`
                                );
                              }
                            )
                          }
                          className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px] font-medium text-[var(--error)] hover:bg-red-50 disabled:opacity-40"
                        >
                          <Trash2 className="h-3 w-3" />
                          撤銷
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      ) : isPublicLocked ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3.5 flex items-start gap-2.5 text-xs">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[var(--primary)]" />
          <div className="space-y-1">
            <div className="font-bold text-[var(--foreground)]">現場公用帳號密碼功能已鎖定</div>
            <div className="text-[var(--muted-foreground)] leading-relaxed">
              「靖聖金屬」為廠區公共設備專用帳號，為避免現場誤設密碼導致其他同仁無法使用，密碼設定僅限最高管理者於「權限管理」後台維護。
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-3 text-xs">
          {!hasPassword && (
            <div className="rounded-xl border border-amber-400 bg-amber-50/90 p-3 flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div className="space-y-1 text-[11.5px] leading-relaxed text-amber-950">
                <div className="font-bold">請立即設定您的個人登入密碼</div>
                <div>
                  目前帳號為免密碼狀態，系統<strong>不會保留登入狀態</strong>（下次重開 APP 需重新輸入姓名並再次提醒）。設定 <strong>{PASSWORD_POLICY_HINT}</strong> 後即可自動保持登入 30 天。
                </div>
              </div>
            </div>
          )}

          {hasPassword && (
            <div>
              <label className="mb-1 block font-semibold">目前密碼</label>
              <input
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="輸入目前密碼"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block font-semibold">
              {hasPassword ? "新密碼" : "設定個人密碼"}
            </label>
            <input
              type="password"
              maxLength={PASSWORD_MAX_LENGTH}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={`輸入 ${PASSWORD_POLICY_HINT}`}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
            />
            <p className="mt-1 text-[10.5px] text-[var(--muted-foreground)]">
              規則：{PASSWORD_POLICY_HINT}，不可含空白
            </p>
          </div>

          <div>
            <label className="mb-1 block font-semibold">再次確認新密碼</label>
            <input
              type="password"
              maxLength={PASSWORD_MAX_LENGTH}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="再輸入一次新密碼"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
            />
          </div>

          {hasPassword && (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-[11px] leading-relaxed text-[var(--muted-foreground)]">
              已設定個人密碼後不可自行清除回免密登入；如需清除或忘記密碼，請聯繫管理者「陳明義」重設。
            </div>
          )}

          {errorMsg && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {errorMsg}
            </div>
          )}
          {successMsg && (
            <div className="rounded-lg border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-3 py-2 text-xs font-semibold text-[var(--success)]">
              {successMsg}
            </div>
          )}
        </div>
      )}
    </SafeFormModal>
  );
}
