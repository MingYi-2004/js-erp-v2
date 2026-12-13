"use client";

import React, { useEffect, useCallback, useState } from "react";
import { X } from "lucide-react";
import { NoticeDialog } from "@/components/NoticeDialog";

interface SafeFormModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  headerExtra?: React.ReactNode;
  /** 表單類預設為 false，點擊視窗外圍灰底絕不關閉，徹底避免誤觸 */
  closeOnBackdropClick?: boolean;
  /** 若已有輸入內容，按關閉或 Esc 時自動跳「貼心提醒」二次確認 */
  isDirty?: boolean;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  maxWidthClass?: string;
}

export function SafeFormModal({
  open,
  title,
  subtitle,
  headerExtra,
  closeOnBackdropClick = false,
  isDirty = false,
  onClose,
  children,
  footer,
  maxWidthClass = "max-w-xl",
}: SafeFormModalProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);

  const attemptClose = useCallback(() => {
    if (isDirty) {
      setConfirmOpen(true);
      return;
    }
    onClose();
  }, [isDirty, onClose]);

  useEffect(() => {
    if (!open) setConfirmOpen(false);
  }, [open]);

  useEffect(() => {
    if (!open || confirmOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        attemptClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, confirmOpen, attemptClose]);

  if (!open) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-3 md:p-6"
        onMouseDown={(e) => {
          if (closeOnBackdropClick && e.target === e.currentTarget) {
            attemptClose();
          }
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          className={`w-full ${maxWidthClass} rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-xl overflow-hidden flex flex-col max-h-[90vh]`}
        >
          <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--sidebar)] px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-3 min-w-0">
              <div>
                <h2 className="text-base font-bold text-[var(--foreground)]">{title}</h2>
                {subtitle && (
                  <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">{subtitle}</p>
                )}
              </div>
              {headerExtra}
            </div>
            <button
              type="button"
              onClick={attemptClose}
              aria-label="關閉視窗"
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-5 scrollbar-thin">{children}</div>

          {footer && (
            <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border)] bg-[var(--secondary)] px-5 py-3">
              {footer}
            </div>
          )}
        </div>
      </div>

      <NoticeDialog
        open={confirmOpen}
        mode="confirm"
        title="貼心提醒"
        message="尚有未儲存的內容，確定要離開嗎？"
        confirmText="確定離開"
        cancelText="繼續編輯"
        onConfirm={() => {
          setConfirmOpen(false);
          onClose();
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}
