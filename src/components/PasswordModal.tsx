"use client";

import React, { useState } from "react";
import { Loader2, KeyRound, LogOut, Lock, AlertTriangle } from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_POLICY_HINT,
  validateStrongPassword,
} from "@/lib/passwordPolicy";

interface PasswordModalProps {
  open: boolean;
  displayName: string;
  hasPassword: boolean;
  onClose: () => void;
  onPasswordUpdated: () => void;
  onLogout: () => void;
}

export function PasswordModal({
  open,
  displayName,
  hasPassword,
  onClose,
  onPasswordUpdated,
  onLogout,
}: PasswordModalProps) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  const resetForm = () => {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setErrorMsg("");
    setSuccessMsg("");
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
        hasPassword ? "個人密碼已更新" : "個人密碼已設定完成，已自動啟用 30 天保持登入！"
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

  const isPublicLocked = displayName.trim() === "靖聖金屬";

  return (
    <SafeFormModal
      open={open}
      title="個人帳號與密碼"
      subtitle={displayName}
      isDirty={!isPublicLocked && Boolean(newPassword || confirmPassword)}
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

          {!isPublicLocked ? (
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
      {isPublicLocked ? (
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
