"use client";

import React, { useEffect, useState } from "react";
import { X, AlertCircle } from "lucide-react";

export interface NoticeDialogProps {
  open: boolean;
  mode?: "confirm" | "prompt" | "alert";
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  placeholder?: string;
  defaultValue?: string;
  requiredInput?: boolean;
  danger?: boolean;
  onConfirm: (inputValue?: string) => void;
  onCancel: () => void;
}

export function NoticeDialog({
  open,
  mode = "confirm",
  title = "貼心提醒",
  message,
  confirmText = "確定",
  cancelText = "取消",
  placeholder = "請輸入原因（選填）...",
  defaultValue = "",
  requiredInput = false,
  danger = false,
  onConfirm,
  onCancel,
}: NoticeDialogProps) {
  const [inputValue, setInputValue] = useState(defaultValue);

  useEffect(() => {
    if (open) setInputValue(defaultValue);
  }, [open, defaultValue]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4">
      <div
        role="alertdialog"
        aria-modal="true"
        className="w-full max-w-sm rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden"
      >
        {/* 統一標題列：貼心提醒 */}
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--sidebar)] px-4 py-3">
          <div className="flex items-center gap-1.5 text-sm font-bold text-[var(--foreground)]">
            <AlertCircle className="h-4 w-4 text-[var(--primary)]" />
            <span>{title}</span>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="關閉"
            className="rounded-md border border-[var(--border)] bg-[var(--card)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* 內容 */}
        <div className="p-4 space-y-3 text-xs text-[var(--foreground)]">
          <p className="leading-relaxed">{message}</p>
          {mode === "prompt" && (
            <input
              type="text"
              autoFocus
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (requiredInput && !inputValue.trim()) return;
                  onConfirm(inputValue);
                }
              }}
              placeholder={placeholder}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
            />
          )}
        </div>

        {/* 統一按鈕列 */}
        <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--secondary)] px-4 py-2.5">
          {mode !== "alert" && (
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--background)]"
            >
              {cancelText}
            </button>
          )}
          <button
            type="button"
            disabled={mode === "prompt" && requiredInput && !inputValue.trim()}
            onClick={() => onConfirm(mode === "prompt" ? inputValue : undefined)}
            className={`rounded-lg px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-40 ${
              danger ? "bg-[var(--error)]" : "bg-[var(--primary)]"
            }`}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
