"use client";

import React, { useState } from "react";
import { LogIn, Loader2, Building2, Users, KeyRound, User } from "lucide-react";
import type { SessionPayload } from "@/lib/auth";

interface LoginScreenProps {
  onLoggedIn: (user: SessionPayload) => void;
}

export function LoginScreen({ onLoggedIn }: LoginScreenProps) {
  const [kind, setKind] = useState<"staff" | "supplier">("staff");
  const [accountName, setAccountName] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accountName.trim()) {
      setErrorMsg(kind === "supplier" ? "請輸入協力廠名稱" : "請輸入姓名");
      return;
    }
    setErrorMsg("");
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          name: accountName.trim(),
          password,
          remember,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        user?: SessionPayload;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.user) {
        setErrorMsg(json.error || "帳號或密碼錯誤");
        return;
      }
      onLoggedIn(json.user);
    } catch {
      setErrorMsg("連線失敗，請稍後重試");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--background)] p-4 text-[var(--foreground)]">
      <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-sm overflow-hidden">
        <div className="border-b border-[var(--border)] bg-[var(--sidebar)] px-6 py-5 text-center space-y-1">
          <h1 className="text-base font-bold text-[var(--foreground)]">靖聖輔助型 ERP V2</h1>
          <p className="text-xs text-[var(--muted-foreground)]">請輸入帳號登入</p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-6 space-y-4 text-xs">
          {/* 身份切換：內部同仁 / 協力廠 */}
          <div className="grid grid-cols-2 rounded-lg border border-[var(--border)] bg-[var(--background)] p-1 gap-1">
            <button
              type="button"
              onClick={() => {
                setKind("staff");
                setAccountName("");
                setPassword("");
                setErrorMsg("");
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-bold transition-colors ${
                kind === "staff"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              內部同仁
            </button>
            <button
              type="button"
              onClick={() => {
                setKind("supplier");
                setAccountName("");
                setPassword("");
                setErrorMsg("");
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-bold transition-colors ${
                kind === "supplier"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <Building2 className="h-3.5 w-3.5" />
              協力廠登入
            </button>
          </div>

          {/* 手動輸入帳號 */}
          <div>
            <label className="mb-1.5 block font-semibold">
              {kind === "staff" ? "姓名" : "協力廠名稱"}
            </label>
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
                }}
                placeholder={kind === "staff" ? "輸入姓名" : "輸入協力廠名稱"}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-2.5 pl-9 pr-3 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>
          </div>

          {/* 手動輸入密碼 */}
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
                }}
                placeholder="輸入密碼（未設密碼可留空）"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-2.5 pl-9 pr-3 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>
          </div>

          <label className="inline-flex items-center gap-2 cursor-pointer text-[var(--secondary-foreground)]">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              className="rounded border-[var(--border)]"
            />
            <span>保持登入 30 天</span>
          </label>

          {errorMsg && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs font-semibold text-[var(--error)]">
              {errorMsg}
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
      </div>
    </div>
  );
}
