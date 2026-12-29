"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search, History, Loader2, AlertCircle } from "lucide-react";
import { DatePickerInput } from "@/components/DatePickerInput";
import { formatDateTimeWithYear as formatDateTimeShort } from "@/lib/taiwanTime";
import type { DocumentAuditLogItem } from "@/lib/auditLog";
import type { StaffMemberItem } from "@/types/erp";

interface AuditLogsPanelProps {
  staff: StaffMemberItem[];
  refreshSignal: number;
}

const REF_TYPE_OPTIONS = [
  { id: "all", label: "全部類型" },
  { id: "inventory", label: "廠房庫存" },
  { id: "schedule", label: "生產排程" },
  { id: "reservation", label: "客戶預扣" },
  { id: "po", label: "協力廠單" },
  { id: "system", label: "系統設定" },
] as const;

function refTypeLabel(t: string): string {
  if (t === "inventory") return "廠房庫存";
  if (t === "schedule") return "生產排程";
  if (t === "reservation") return "客戶預扣";
  if (t === "po") return "協力廠單";
  if (t === "system") return "系統設定";
  return t;
}

function refTypeBadgeClass(t: string): string {
  if (t === "inventory") {
    return "bg-[var(--site-jsh-bg)] text-[var(--site-jsh-text)] border border-[var(--site-jsh-border)]";
  }
  if (t === "schedule") {
    return "bg-[var(--site-js1-bg)] text-[var(--site-js1-text)] border border-[var(--site-js1-border)]";
  }
  return "bg-[var(--secondary)] text-[var(--muted-foreground)] border border-transparent";
}

export function AuditLogsPanel({ staff, refreshSignal }: AuditLogsPanelProps) {
  const [items, setItems] = useState<DocumentAuditLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [migrationRequired, setMigrationRequired] = useState(false);
  const hasLoadedRef = useRef(false);

  const [refType, setRefType] = useState<string>("all");
  const [operator, setOperator] = useState<string>("");
  const [fromDate, setFromDate] = useState<string>("");
  const [toDate, setToDate] = useState<string>("");
  const [q, setQ] = useState<string>("");

  const loadLogs = useCallback(async () => {
    const isInitial = !hasLoadedRef.current;
    if (isInitial) setLoading(true);
    try {
      const params = new URLSearchParams({ mode: "all", limit: "200" });
      if (refType !== "all") params.set("refType", refType);
      if (operator) params.set("operator", operator);
      if (fromDate) params.set("from", fromDate);
      if (toDate) params.set("to", toDate);
      if (q.trim()) params.set("q", q.trim());

      const res = await fetch(`/api/audit-logs?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        items?: DocumentAuditLogItem[];
        migrationRequired?: boolean;
      };
      setItems(json.items ?? []);
      setMigrationRequired(Boolean(json.migrationRequired));
      hasLoadedRef.current = true;
    } finally {
      if (isInitial) setLoading(false);
    }
  }, [refType, operator, fromDate, toDate, q]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadLogs();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadLogs, refreshSignal]);

  const operatorNames = useMemo(() => {
    const set = new Set<string>();
    for (const s of staff) set.add(s.display_name);
    for (const it of items) {
      if (it.operator_name) set.add(it.operator_name);
    }
    return Array.from(set);
  }, [staff, items]);

  return (
    <div className="space-y-2.5 md:space-y-3">
      {/* 頂部篩選列（手機嚴格壓縮為兩排：第 1 排搜尋／全部同事／全部類型，第 2 排開始日期／結束日期） */}
      <div className="sticky top-0 z-20 -mx-3 md:mx-0 bg-[var(--background)]/95 backdrop-blur px-3 pt-2.5 pb-1 md:p-0 md:static md:bg-transparent">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 space-y-2">
          {/* 第 1 排：搜尋 ＋ 全部同事 ＋ 全部類型 */}
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1 min-w-0">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜尋動作、單據或姓名"
                className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-7 pr-2 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>

            <select
              value={operator}
              onChange={(e) => setOperator(e.target.value)}
              aria-label="篩選同事"
              className="h-8 shrink-0 max-w-[88px] sm:max-w-[130px] rounded-lg border border-[var(--border)] bg-[var(--background)] px-1.5 sm:px-2 text-[11px] sm:text-xs font-semibold truncate"
            >
              <option value="">全部同事</option>
              {operatorNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>

            <select
              value={refType}
              onChange={(e) => setRefType(e.target.value)}
              aria-label="篩選類型"
              className="h-8 shrink-0 max-w-[88px] sm:max-w-[120px] rounded-lg border border-[var(--border)] bg-[var(--background)] px-1.5 sm:px-2 text-[11px] sm:text-xs font-semibold truncate"
            >
              {REF_TYPE_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>

          {/* 第 2 排：開始日期 ～ 結束日期 */}
          <div className="flex items-center gap-1.5 text-xs">
            <span className="hidden md:inline shrink-0 text-[11px] text-[var(--muted-foreground)]">
              日期起訖
            </span>
            <div className="flex-1 min-w-0 md:flex-none md:w-[140px]">
              <DatePickerInput
                value={fromDate}
                onChange={setFromDate}
                placeholder="開始日期"
                className="h-8 py-1"
              />
            </div>
            <span className="shrink-0 text-[var(--muted-foreground)]">～</span>
            <div className="flex-1 min-w-0 md:flex-none md:w-[140px]">
              <DatePickerInput
                value={toDate}
                onChange={setToDate}
                placeholder="結束日期"
                className="h-8 py-1"
              />
            </div>
            {(fromDate || toDate || operator || refType !== "all" || q) && (
              <button
                type="button"
                onClick={() => {
                  setFromDate("");
                  setToDate("");
                  setOperator("");
                  setRefType("all");
                  setQ("");
                }}
                className="h-8 shrink-0 whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 sm:px-2.5 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              >
                <span className="sm:hidden">清除</span>
                <span className="hidden sm:inline">清除篩選</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {migrationRequired && (
        <div className="rounded-xl border border-amber-400 bg-amber-50 p-3 text-xs text-amber-900 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          尚未建立稽核資料表，請確認已執行 011_audit_logs_and_recurring_po.sql。
        </div>
      )}

      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
        {loading ? (
          <div className="py-12 flex items-center justify-center text-xs text-[var(--muted-foreground)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            載入稽核紀錄中...
          </div>
        ) : items.length === 0 ? (
          <div className="py-12 text-center text-xs text-[var(--muted-foreground)] space-y-1.5">
            <History className="mx-auto h-7 w-7 opacity-40" />
            <div>查無符合條件的操作稽核紀錄</div>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {items.map((log) => (
              <div
                key={log.id}
                className="px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs hover:bg-[var(--secondary)]/40"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${refTypeBadgeClass(log.ref_type)}`}>
                      {refTypeLabel(log.ref_type)}
                    </span>
                    <span className="font-bold text-[var(--foreground)]">{log.action_label}</span>
                    <span className="font-semibold text-[var(--primary)]">
                      {log.operator_name}
                    </span>
                  </div>
                  {log.detail_text && (
                    <div className="text-[11px] text-[var(--secondary-foreground)] break-words">
                      {log.detail_text}
                    </div>
                  )}
                </div>
                <div className="shrink-0 font-mono text-[10px] text-[var(--muted-foreground)]">
                  {formatDateTimeShort(log.created_at)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
