"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  ShieldCheck,
  AlertTriangle,
  Trash2,
  Loader2,
  RefreshCw,
  CheckCircle2,
} from "lucide-react";
import { NoticeDialog } from "@/components/NoticeDialog";

type TestResetTarget =
  | "schedules"
  | "reservations"
  | "purchase_orders"
  | "inventory"
  | "rules"
  | "comms"
  | "audit_logs";

interface ResetCounts {
  schedules: number;
  schedules_detail?: { schedules: number; photos: number };
  reservations: number;
  purchase_orders: number;
  purchase_orders_detail?: { orders: number; material_pickups: number };
  inventory: number;
  inventory_detail?: { balances: number; transactions: number; pending_audits: number };
  rules: number;
  rules_detail?: { stock_replenish: number; recurring_po: number };
  comms: number;
  comms_detail?: { messages: number; memos: number };
  audit_logs: number;
}

interface ResetOptionDef {
  key: TestResetTarget;
  label: string;
  desc: string;
  defaultChecked: boolean;
}

const RESET_OPTIONS: ResetOptionDef[] = [
  {
    key: "schedules",
    label: "生產排程與外務／外車配送（含雲端出貨照片）",
    desc: "清空全部週排程、組長看板、外務派送、外車裝車紀錄與雲端出貨拍照圖檔",
    defaultChecked: true,
  },
  {
    key: "reservations",
    label: "客戶預扣與客戶取貨單",
    desc: "清空全部進行中／歷史客戶預扣單與臨單自取紀錄",
    defaultChecked: true,
  },
  {
    key: "purchase_orders",
    label: "協力廠下訂訂單與待載原料",
    desc: "清空全部協力廠採購訂單與待載原料單據（不影響協力廠名單主檔）",
    defaultChecked: true,
  },
  {
    key: "inventory",
    label: "廠房庫存餘額、進出貨流水帳與待審核盤點",
    desc: "歸零標準廠房庫存與流水帳（半年度盤點原檔與客製／特殊品不受影響，清空後可再由半年度盤點重新匯入配件庫存）",
    defaultChecked: true,
  },
  {
    key: "comms",
    label: "同事通聯與個人備忘",
    desc: "清空測試期間發送的通聯訊息與備忘錄（保留系統登入安全設定）",
    defaultChecked: true,
  },
  {
    key: "audit_logs",
    label: "系統稽核紀錄",
    desc: "清空測試期間累積的所有稽核紀錄，讓正式上線從空白開始紀錄",
    defaultChecked: true,
  },
  {
    key: "rules",
    label: "備庫排程清單與定期下訂規則",
    desc: "若已先建立好正式常備品清單或每月定期下訂規則，請勿勾選此項",
    defaultChecked: false,
  },
];

interface TestResetPanelProps {
  refreshSignal?: number;
  onResetDone?: () => void;
}

export function TestResetPanel({
  refreshSignal = 0,
  onResetDone,
}: TestResetPanelProps) {
  const [counts, setCounts] = useState<ResetCounts | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<TestResetTarget[]>(
    RESET_OPTIONS.filter((o) => o.defaultChecked).map((o) => o.key)
  );
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadCounts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/test-reset", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as { counts?: ResetCounts };
      if (json.counts) setCounts(json.counts);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCounts();
  }, [loadCounts, refreshSignal]);

  const toggleKey = (key: TestResetTarget) => {
    setSelected((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const formatSubDetail = (key: TestResetTarget): string => {
    if (!counts) return "";
    if (key === "schedules" && counts.schedules_detail) {
      return `排程 ${counts.schedules_detail.schedules} 筆 · 照片 ${counts.schedules_detail.photos} 筆`;
    }
    if (key === "purchase_orders" && counts.purchase_orders_detail) {
      return `訂單 ${counts.purchase_orders_detail.orders} 筆 · 待載原料 ${counts.purchase_orders_detail.material_pickups} 筆`;
    }
    if (key === "inventory" && counts.inventory_detail) {
      return `餘額 ${counts.inventory_detail.balances} 筆 · 流水帳 ${counts.inventory_detail.transactions} 筆 · 待審 ${counts.inventory_detail.pending_audits} 筆`;
    }
    if (key === "rules" && counts.rules_detail) {
      return `備庫清單 ${counts.rules_detail.stock_replenish} 筆 · 定期規則 ${counts.rules_detail.recurring_po} 筆`;
    }
    if (key === "comms" && counts.comms_detail) {
      return `通聯 ${counts.comms_detail.messages} 筆 · 備忘 ${counts.comms_detail.memos} 筆`;
    }
    return "";
  };

  const executeReset = async (confirmText: string) => {
    setConfirmOpen(false);
    setRunning(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/test-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targets: selected,
          confirm_text: confirmText,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        cleared?: Record<string, number>;
        removedStorageFiles?: number;
      };
      if (!res.ok || !json.ok) {
        setFeedback({ kind: "err", text: json.error || "清空測試資料失敗" });
        return;
      }
      const totalDeleted = Object.values(json.cleared ?? {}).reduce((a, b) => a + b, 0);
      const photoMsg =
        (json.removedStorageFiles ?? 0) > 0
          ? `（並釋放 ${json.removedStorageFiles} 張雲端出貨照片）`
          : "";
      setFeedback({
        kind: "ok",
        text: `已成功清空所選 ${selected.length} 項測試模組，共移除 ${totalDeleted.toLocaleString()} 筆測試紀錄${photoMsg}。`,
      });
      await loadCounts();
      onResetDone?.();
    } catch {
      setFeedback({ kind: "err", text: "連線失敗，請稍後重試" });
    } finally {
      setRunning(false);
    }
  };

  const selectedTotalRows = counts
    ? selected.reduce((sum, key) => sum + (counts[key] ?? 0), 0)
    : 0;

  return (
    <div className="space-y-3 text-xs">
      {/* 永久受保護區塊說明 */}
      <div className="rounded-xl border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)]/65 p-3.5 space-y-1.5">
        <div className="flex items-center gap-1.5 font-bold text-[var(--site-jsh-text)]">
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>以下主檔、設定與半年度盤點資料受系統保護，絕對不會被清除</span>
        </div>
        <div className="flex flex-wrap gap-1.5 pt-0.5 text-[11px]">
          {[
            "產品編號總表 & BOM 拆解表",
            "廠房、單位、職位設定",
            "全部同事帳號、密碼與權限",
            "產線接單指派",
            "協力廠名單 & 外車廠商名單",
            "半年度盤點全部批次與明細",
            "客製／特殊品庫存",
          ].map((tag) => (
            <span
              key={tag}
              className="rounded-md border border-[var(--site-jsh-border)] bg-[var(--card)] px-2 py-0.5 font-medium text-[var(--foreground)]"
            >
              {tag}
            </span>
          ))}
        </div>
      </div>

      {feedback && (
        <div
          className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
            feedback.kind === "ok"
              ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--success)]"
              : "border-[var(--error)] bg-red-50 text-[var(--error)]"
          }`}
        >
          {feedback.kind === "ok" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 可勾選清空清單 */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 font-bold text-[var(--foreground)]">
            <AlertTriangle className="h-4 w-4 text-[var(--error)]" />
            <span>勾選要清空的測試資料模組（僅限陳明義・正式上線前可移除此分頁）</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                setSelected(RESET_OPTIONS.filter((o) => o.defaultChecked).map((o) => o.key))
              }
              className="rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px] font-medium hover:bg-[var(--background)]"
            >
              常用測試項目
            </button>
            <button
              type="button"
              onClick={() => setSelected(RESET_OPTIONS.map((o) => o.key))}
              className="rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px] font-medium hover:bg-[var(--background)]"
            >
              全選
            </button>
            <button
              type="button"
              onClick={() => setSelected([])}
              className="rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px] font-medium hover:bg-[var(--background)]"
            >
              全部取消
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadCounts()}
              title="重新統計筆數"
              className="rounded-md border border-[var(--border)] bg-[var(--card)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        <div className="divide-y divide-[var(--border)]">
          {RESET_OPTIONS.map((opt) => {
            const checked = selected.includes(opt.key);
            const countVal = counts ? counts[opt.key] ?? 0 : null;
            const detail = formatSubDetail(opt.key);
            return (
              <label
                key={opt.key}
                className={`flex items-start gap-3 px-3.5 py-3 cursor-pointer transition-colors ${
                  checked ? "bg-red-50/45" : "hover:bg-[var(--secondary)]/35"
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleKey(opt.key)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--error)]"
                />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-[var(--foreground)]">{opt.label}</span>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[11px] font-bold ${
                        countVal && countVal > 0
                          ? "border-red-300 bg-red-50 text-[var(--error)]"
                          : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]"
                      }`}
                    >
                      {loading ? "統計中..." : `${(countVal ?? 0).toLocaleString()} 筆`}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--muted-foreground)]">{opt.desc}</div>
                  {detail && (
                    <div className="font-mono text-[10.5px] text-[var(--secondary-foreground)]">
                      {detail}
                    </div>
                  )}
                </div>
              </label>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--background)] px-3.5 py-3">
          <div className="text-[11px] text-[var(--muted-foreground)]">
            已勾選 <strong className="font-mono text-[var(--foreground)]">{selected.length}</strong>{" "}
            項模組，預計清空約{" "}
            <strong className="font-mono text-[var(--error)]">
              {selectedTotalRows.toLocaleString()}
            </strong>{" "}
            筆測試紀錄（清空前建議可先至「資料管理」下載全站備份）
          </div>
          <button
            type="button"
            disabled={running || selected.length === 0}
            onClick={() => setConfirmOpen(true)}
            className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg bg-[var(--error)] px-4 py-2 text-xs font-bold text-white hover:opacity-90 disabled:opacity-35"
          >
            {running ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
            {running ? "清空中..." : `清空所選測試資料 (${selected.length} 項)`}
          </button>
        </div>
      </div>

      <NoticeDialog
        open={confirmOpen}
        mode="prompt"
        title="高風險確認：清空測試資料"
        message={`即將永久清空所勾選的 ${selected.length} 項測試模組（共約 ${selectedTotalRows.toLocaleString()} 筆紀錄，不會動到任何主檔、人員權限與半年度盤點）。請手動輸入「確認清空測試」以執行：`}
        placeholder="請輸入：確認清空測試"
        requiredInput
        confirmText="立即清空"
        cancelText="取消"
        danger
        onConfirm={(val) => {
          if ((val || "").trim() !== "確認清空測試") {
            setConfirmOpen(false);
            setFeedback({ kind: "err", text: "確認字樣不符，已取消清空操作。" });
            return;
          }
          void executeReset(val || "");
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
