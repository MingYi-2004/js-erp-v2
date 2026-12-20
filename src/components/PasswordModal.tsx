"use client";

import React, { useState } from "react";
import { Loader2, KeyRound, LogOut, Lock } from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";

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

  const handleSave = async (clearPassword = false) => {
    setErrorMsg("");
    setSuccessMsg("");
    if (!clearPassword) {
      if (!newPassword.trim()) {
        setErrorMsg("請輸入新密碼");
        return;
      }
      if (newPassword !== confirmPassword) {
        setErrorMsg("兩次輸入的新密碼不一致");
        return;
      }
    }

    setSaving(true);
    try {
      const res = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "self",
          current_password: currentPassword,
          new_password: clearPassword ? "" : newPassword.trim(),
          clear_password: clearPassword,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setErrorMsg(json.error || "更新失敗");
        return;
      }
      setSuccessMsg(clearPassword ? "已清除密碼（改為空白登入）" : "個人密碼已更新");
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
              {hasPassword && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave(true)}
                  className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                >
                  清除密碼
                </button>
              )}
              <button
                type="button"
                disabled={saving || !newPassword.trim()}
                onClick={() => void handleSave(false)}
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
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="輸入新密碼"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
          />
        </div>

        <div>
          <label className="mb-1 block font-semibold">再次確認新密碼</label>
          <input
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="再輸入一次新密碼"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
          />
        </div>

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
