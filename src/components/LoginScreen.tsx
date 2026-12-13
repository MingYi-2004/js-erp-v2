"use client";

import React, { useMemo, useState } from "react";
import { Lock, LogIn, Loader2, Building2, Users, KeyRound } from "lucide-react";
import type { SessionPayload } from "@/lib/auth";

export interface StaffLoginOption {
  id: string;
  display_name: string;
  department_name: string;
  job_title: string;
  has_password: boolean;
}

export interface SupplierLoginOption {
  id: string;
  name: string;
  supplier_type: string;
  has_password: boolean;
}

interface LoginScreenProps {
  staffOptions: StaffLoginOption[];
  supplierOptions: SupplierLoginOption[];
  onLoggedIn: (user: SessionPayload) => void;
}

export function LoginScreen({
  staffOptions,
  supplierOptions,
  onLoggedIn,
}: LoginScreenProps) {
  const [kind, setKind] = useState<"staff" | "supplier">("staff");
  const [selectedId, setSelectedId] = useState<string>("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const selectedStaff = useMemo(
    () => (kind === "staff" ? staffOptions.find((s) => s.id === selectedId) ?? null : null),
    [kind, staffOptions, selectedId]
  );

  const selectedSupplier = useMemo(
    () => (kind === "supplier" ? supplierOptions.find((s) => s.id === selectedId) ?? null : null),
    [kind, supplierOptions, selectedId]
  );

  const requiresPassword =
    kind === "staff"
      ? Boolean(selectedStaff?.has_password)
      : Boolean(selectedSupplier?.has_password);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId) {
      setErrorMsg("請先選擇登入帳號");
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
          id: selectedId,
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
        setErrorMsg(json.error || "登入失敗");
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
          <p className="text-xs text-[var(--muted-foreground)]">請選擇登入身份</p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-6 space-y-4 text-xs">
          {/* 身份切換：內部同仁 / 協力廠 */}
          <div className="grid grid-cols-2 rounded-lg border border-[var(--border)] bg-[var(--background)] p-1 gap-1">
            <button
              type="button"
              onClick={() => {
                setKind("staff");
                setSelectedId("");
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
                setSelectedId("");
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

          {/* 選擇帳號 */}
          <div>
            <label className="mb-1.5 block font-semibold">
              {kind === "staff" ? "選擇同仁姓名" : "選擇協力廠"}
            </label>
            {kind === "staff" ? (
              <select
                value={selectedId}
                onChange={(e) => {
                  setSelectedId(e.target.value);
                  setPassword("");
                  setErrorMsg("");
                }}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2.5 text-xs font-medium focus:border-[var(--primary)] focus:outline-none"
              >
                <option value="">請選擇姓名</option>
                {staffOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.display_name}（{s.department_name} · {s.job_title}）
                    {s.has_password ? " 🔒" : ""}
                  </option>
                ))}
              </select>
            ) : (
              <select
                value={selectedId}
                onChange={(e) => {
                  setSelectedId(e.target.value);
                  setPassword("");
                  setErrorMsg("");
                }}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2.5 text-xs font-medium focus:border-[var(--primary)] focus:outline-none"
              >
                <option value="">請選擇協力廠</option>
                {supplierOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}（{s.supplier_type}）{s.has_password ? " 🔒" : ""}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* 密碼欄：依帳號是否有設密碼動態顯示 */}
          {selectedId && (
            <div>
              <label className="mb-1.5 flex items-center justify-between font-semibold">
                <span className="inline-flex items-center gap-1">
                  <Lock className="h-3.5 w-3.5 text-[var(--primary)]" />
                  登入密碼
                </span>
                {!requiresPassword && (
                  <span className="font-normal text-[11px] text-[var(--success)]">
                    未設密碼，可直接登入
                  </span>
                )}
              </label>
              {requiresPassword && (
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
                  <input
                    type="password"
                    autoFocus
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="輸入個人密碼"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-2.5 pl-9 pr-3 text-xs focus:border-[var(--primary)] focus:outline-none"
                  />
                </div>
              )}
            </div>
          )}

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
            disabled={submitting || !selectedId || (requiresPassword && !password)}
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
