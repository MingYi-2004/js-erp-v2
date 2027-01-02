"use client";

import React, { useState } from "react";
import {
  LogIn,
  Loader2,
  KeyRound,
  User,
  ShieldCheck,
  ShieldAlert,
  ArrowLeft,
  Smartphone,
} from "lucide-react";
import type { SessionPayload } from "@/lib/auth";

interface LoginScreenProps {
  onLoggedIn: (user: SessionPayload, hasPassword?: boolean) => void;
}

export function LoginScreen({ onLoggedIn }: LoginScreenProps) {
  const [accountName, setAccountName] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [isLockedError, setIsLockedError] = useState(false);

  // 最高管理者 2FA 第二步狀態
  const [challengeToken, setChallengeToken] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [trustDevice, setTrustDevice] = useState(false);
  const [deviceName, setDeviceName] = useState("");
  const [suggestedDeviceLabel, setSuggestedDeviceLabel] = useState("");

  const reset2faStep = (keepError?: boolean) => {
    setChallengeToken("");
    setTotpCode("");
    setTrustDevice(false);
    setDeviceName("");
    setSuggestedDeviceLabel("");
    setPassword("");
    if (!keepError) {
      setErrorMsg("");
      setIsLockedError(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accountName.trim()) {
      setErrorMsg("請輸入姓名或帳號");
      setIsLockedError(false);
      return;
    }
    setErrorMsg("");
    setIsLockedError(false);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: accountName.trim(),
          password,
          remember,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        requires2fa?: boolean;
        challengeToken?: string;
        suggestedDeviceLabel?: string;
        alreadyTrusted?: boolean;
        locked?: boolean;
        user?: SessionPayload;
        hasPassword?: boolean;
        error?: string;
      };

      if (json.requires2fa && json.challengeToken) {
        setChallengeToken(json.challengeToken);
        setTotpCode("");
        setSuggestedDeviceLabel(json.suggestedDeviceLabel || "個人裝置");
        setDeviceName(json.suggestedDeviceLabel || "");
        setTrustDevice(Boolean(json.alreadyTrusted));
        return;
      }

      if (!res.ok || !json.ok || !json.user) {
        setIsLockedError(res.status === 423 || Boolean(json.locked));
        setErrorMsg(json.error || "帳號或密碼錯誤");
        return;
      }
      onLoggedIn(json.user, Boolean(json.hasPassword));
    } catch {
      setErrorMsg("連線失敗，請稍後重試");
      setIsLockedError(false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = totpCode.trim();
    if (!cleaned) {
      setErrorMsg("請輸入 6 位數動態驗證碼或 8 碼備用復原碼");
      setIsLockedError(false);
      return;
    }
    setErrorMsg("");
    setIsLockedError(false);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challengeToken,
          totpCode: cleaned,
          trustDevice,
          deviceName: trustDevice ? deviceName.trim() : "",
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        locked?: boolean;
        user?: SessionPayload;
        hasPassword?: boolean;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.user) {
        const locked = res.status === 423 || Boolean(json.locked);
        setIsLockedError(locked);
        setErrorMsg(json.error || "動態驗證碼錯誤");
        // 若觸發 1 日鎖定或 challenge 逾時，強制退回第一步，解鎖後必須重新輸入帳密
        if (locked || res.status === 401) {
          reset2faStep(true);
        }
        return;
      }
      onLoggedIn(json.user, Boolean(json.hasPassword));
    } catch {
      setErrorMsg("連線失敗，請稍後重試");
      setIsLockedError(false);
    } finally {
      setSubmitting(false);
    }
  };

  const in2faStep = Boolean(challengeToken);

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--background)] p-4 text-[var(--foreground)]">
      <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm overflow-hidden">
        <div className="border-b border-[var(--border)] bg-[var(--sidebar)] px-6 py-5 text-center space-y-1">
          <h1 className="text-base font-bold text-[var(--foreground)]">靖聖輔助型 ERP V2</h1>
          <p className="text-xs text-[var(--muted-foreground)]">
            {in2faStep ? "最高管理者兩步驟驗證" : "請輸入帳號登入"}
          </p>
        </div>

        {!in2faStep ? (
          <form onSubmit={(e) => void handleSubmit(e)} className="p-6 space-y-4 text-xs">
            {/* 單一帳號輸入：系統自動依權限名單判別對應視角 */}
            <div>
              <label className="mb-1.5 block font-semibold">姓名 / 帳號</label>
              <div className="relative">
                <User className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
                <input
                  type="text"
                  autoFocus
                  autoComplete="username"
                  value={accountName}
                  onChange={(e) => {
                    setAccountName(e.target.value);
                    setErrorMsg("");
                    setIsLockedError(false);
                  }}
                  placeholder="輸入姓名或帳號"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-2.5 pl-9 pr-3 text-xs focus:border-[var(--primary)] focus:outline-none"
                />
              </div>
            </div>

            {/* 密碼輸入 */}
            <div>
              <label className="mb-1.5 block font-semibold">密碼</label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
                <input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setErrorMsg("");
                    setIsLockedError(false);
                  }}
                  placeholder="輸入密碼(未設密碼直接登入即可)"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-2.5 pl-9 pr-3 text-xs focus:border-[var(--primary)] focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="inline-flex items-center gap-2 cursor-pointer text-[var(--secondary-foreground)]">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                  className="rounded border-[var(--border)]"
                />
                <span>保持登入 30 天（須已設定個人密碼）</span>
              </label>
            </div>

            {errorMsg && (
              <div
                className={`rounded-lg border px-3 py-2.5 text-xs leading-relaxed ${
                  isLockedError
                    ? "border-red-400 bg-red-50 text-red-800"
                    : "border-[var(--error)] bg-red-50 font-semibold text-[var(--error)]"
                }`}
              >
                {isLockedError ? (
                  <div className="flex items-start gap-2">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                    <div className="space-y-1">
                      <div className="font-bold">此電腦／裝置已安全鎖定 1 天</div>
                      <div className="text-[11.5px]">{errorMsg}</div>
                    </div>
                  </div>
                ) : (
                  errorMsg
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !accountName.trim()}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--primary)] py-2.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <LogIn className="h-4 w-4" />
              )}
              登入系統
            </button>
          </form>
        ) : (
          <form onSubmit={(e) => void handleSubmit2fa(e)} className="p-6 space-y-4 text-xs">
            <div className="rounded-xl border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)]/55 p-3 flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--primary)]" />
              <div className="space-y-0.5 text-[11.5px] leading-relaxed">
                <div className="font-bold text-[var(--foreground)]">
                  帳號「{accountName.trim()}」已通過密碼驗證
                </div>
                <div className="text-[var(--muted-foreground)]">
                  請開啟手機 <strong>Google Authenticator</strong>，輸入目前顯示的 6 位數動態碼（或 8 碼備用復原碼）。
                </div>
              </div>
            </div>

            <div>
              <label className="mb-1.5 block font-semibold">動態驗證碼 / 復原碼</label>
              <input
                type="text"
                autoFocus
                inputMode="text"
                autoComplete="one-time-code"
                maxLength={12}
                value={totpCode}
                onChange={(e) => {
                  setTotpCode(e.target.value.replace(/\s+/g, ""));
                  setErrorMsg("");
                }}
                placeholder="輸入 6 位數字（例：482913）"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2.5 text-center font-mono text-base font-bold tracking-[0.28em] focus:border-[var(--primary)] focus:outline-none"
              />
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-2.5">
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={trustDevice}
                  onChange={(e) => setTrustDevice(e.target.checked)}
                  className="mt-0.5 rounded border-[var(--border)] accent-[var(--primary)]"
                />
                <div className="space-y-0.5">
                  <div className="font-semibold text-[var(--foreground)] inline-flex items-center gap-1">
                    <Smartphone className="h-3.5 w-3.5 text-[var(--primary)]" />
                    設為我的私人信任裝置（個人手機／家機 PC）
                  </div>
                  <div className="text-[11px] text-[var(--muted-foreground)] leading-relaxed">
                    {trustDevice
                      ? "勾選後將自動長期續期（免 30 天重登），之後仍可隨時從安全設定遠端撤銷。"
                      : "未勾選（如公司電腦）：連續 3 天未登入將自動登出，須重新輸入帳密與驗證碼。"}
                  </div>
                </div>
              </label>

              {trustDevice && (
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--muted-foreground)]">
                    裝置名稱（方便日後辨識管理）
                  </label>
                  <input
                    type="text"
                    maxLength={40}
                    value={deviceName}
                    onChange={(e) => setDeviceName(e.target.value)}
                    placeholder={suggestedDeviceLabel || "例：明義手機、家裡電腦"}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-xs focus:border-[var(--primary)] focus:outline-none"
                  />
                </div>
              )}
            </div>

            <div className="text-[11px] text-[var(--muted-foreground)] leading-relaxed">
              ※ 安全提醒：若驗證碼輸入錯誤，此電腦將立即鎖定 1 天（可由已登入的個人手機或家裡電腦遠端解鎖）。
            </div>

            {errorMsg && (
              <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs font-semibold text-[var(--error)]">
                {errorMsg}
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => reset2faStep(false)}
                className="shrink-0 inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--secondary)]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                返回
              </button>
              <button
                type="submit"
                disabled={submitting || !totpCode.trim()}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--primary)] py-2.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ShieldCheck className="h-4 w-4" />
                )}
                驗證並登入
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
