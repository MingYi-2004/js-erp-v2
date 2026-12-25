"use client";

import React, { useCallback, useEffect, useState } from "react";
import * as XLSX from "xlsx";
import {
  Download,
  Trash2,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  History,
  Database,
  ShieldAlert,
  AlertCircle,
} from "lucide-react";
import { DatePickerInput } from "@/components/DatePickerInput";
import { NoticeDialog } from "@/components/NoticeDialog";
import { CarrierPhotoArchiveSection } from "@/components/CarrierPhotoArchiveSection";
import type { DocumentAuditLogItem } from "@/lib/auditLog";

interface OldYearSummary {
  year: number;
  schedules: number;
  reservations: number;
  purchase_orders: number;
  transactions: number;
  comms: number;
  total: number;
}

type ExportTableKey =
  | "schedules"
  | "inventory"
  | "transactions"
  | "reservations"
  | "purchase_orders"
  | "audit_logs"
  | "stocktake_entries";
type CleanupTableKey = "schedules" | "reservations" | "purchase_orders" | "transactions" | "comms";

const EXPORT_OPTIONS: Array<{ key: ExportTableKey; label: string }> = [
  { key: "schedules", label: "生產排程明細" },
  { key: "inventory", label: "當下廠房庫存快照" },
  { key: "transactions", label: "進出貨異動流水帳" },
  { key: "reservations", label: "客戶預扣單" },
  { key: "purchase_orders", label: "協力廠下訂紀錄" },
  { key: "audit_logs", label: "系統操作稽核紀錄" },
  { key: "stocktake_entries", label: "半年度盤點紀錄" },
];

const CLEANUP_OPTIONS: Array<{ key: CleanupTableKey; label: string }> = [
  { key: "schedules", label: "已完工／作廢排程" },
  { key: "reservations", label: "已出完／作廢預扣" },
  { key: "purchase_orders", label: "已結案／作廢協力單" },
  { key: "transactions", label: "歷史進出流水帳" },
  { key: "comms", label: "已完成通聯紀錄" },
];

function getMonthRange(year: number, monthIndex: number): { from: string; to: string } {
  const from = `${year}-${String(monthIndex + 1).padStart(2, "0")}-01`;
  const lastDay = new Date(year, monthIndex + 1, 0).getDate();
  const to = `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  return { from, to };
}

function formatDateTimeShort(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(
    d.getDate()
  ).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(
    2,
    "0"
  )}`;
}

interface DataManagementPanelProps {
  refreshSignal?: number;
  onOldCountLoaded?: (count: number) => void;
}

export function DataManagementPanel({
  refreshSignal = 0,
  onOldCountLoaded,
}: DataManagementPanelProps) {
  const now = new Date();
  const defaultRange = getMonthRange(now.getFullYear(), now.getMonth());

  // 1. 帳務備份匯出
  const [fromDate, setFromDate] = useState(defaultRange.from);
  const [toDate, setToDate] = useState(defaultRange.to);
  const [exportTables, setExportTables] = useState<ExportTableKey[]>([
    "schedules",
    "inventory",
    "transactions",
    "reservations",
    "purchase_orders",
  ]);
  const [exporting, setExporting] = useState(false);
  const [fullBackingUp, setFullBackingUp] = useState(false);

  // 2. 滿 3 年舊資料檢測與清理
  const [loading, setLoading] = useState(true);
  const [thresholdYear, setThresholdYear] = useState(now.getFullYear() - 3);
  const [oldYears, setOldYears] = useState<OldYearSummary[]>([]);
  const [selectedCleanupYear, setSelectedCleanupYear] = useState<number | null>(null);
  const [cleanupTables, setCleanupTables] = useState<CleanupTableKey[]>([
    "schedules",
    "reservations",
    "purchase_orders",
    "transactions",
    "comms",
  ]);
  const [cleanupConfirmOpen, setCleanupConfirmOpen] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  // 3. 系統操作稽核日誌
  const [auditLogs, setAuditLogs] = useState<DocumentAuditLogItem[]>([]);
  const [auditMigrationRequired, setAuditMigrationRequired] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/data?mode=overview", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        thresholdYear?: number;
        totalOldCount?: number;
        oldYears?: OldYearSummary[];
        auditLogs?: DocumentAuditLogItem[];
        auditMigrationRequired?: boolean;
      };
      if (typeof json.thresholdYear === "number") setThresholdYear(json.thresholdYear);
      const yrs = json.oldYears ?? [];
      setOldYears(yrs);
      setSelectedCleanupYear((prev) =>
        prev && yrs.some((y) => y.year === prev) ? prev : yrs[0]?.year ?? null
      );
      setAuditLogs(json.auditLogs ?? []);
      setAuditMigrationRequired(Boolean(json.auditMigrationRequired));
      onOldCountLoaded?.(json.totalOldCount ?? 0);
    } finally {
      setLoading(false);
    }
  }, [onOldCountLoaded]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, refreshSignal]);

  const applyPresetRange = (preset: "thisMonth" | "lastMonth" | "recent2m" | "thisYear") => {
    const today = new Date();
    if (preset === "thisMonth") {
      const r = getMonthRange(today.getFullYear(), today.getMonth());
      setFromDate(r.from);
      setToDate(r.to);
    } else if (preset === "lastMonth") {
      const d = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const r = getMonthRange(d.getFullYear(), d.getMonth());
      setFromDate(r.from);
      setToDate(r.to);
    } else if (preset === "recent2m") {
      const d = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
      const end = getMonthRange(today.getFullYear(), today.getMonth()).to;
      setFromDate(from);
      setToDate(end);
    } else {
      setFromDate(`${today.getFullYear()}-01-01`);
      setToDate(`${today.getFullYear()}-12-31`);
    }
  };

  const runFullDisasterBackup = async () => {
    setFullBackingUp(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/data?mode=full_backup", { cache: "no-store" });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        data?: {
          inventory?: Array<Record<string, unknown>>;
          active_schedules?: Array<Record<string, unknown>>;
          active_reservations?: Array<Record<string, unknown>>;
          open_purchase_orders?: Array<Record<string, unknown>>;
          recent_transactions?: Array<Record<string, unknown>>;
          staff_permissions?: Array<Record<string, unknown>>;
        };
      };
      if (!res.ok || !json.ok || !json.data) {
        setFeedback({ kind: "err", text: json.error || "下載全站備份包失敗" });
        return;
      }

      const wb = XLSX.utils.book_new();
      const sections: Array<{ title: string; rows: Array<Record<string, unknown>> }> = [
        { title: "廠房庫存餘額", rows: json.data.inventory ?? [] },
        { title: "進行中生產排程", rows: json.data.active_schedules ?? [] },
        { title: "進行中客戶預扣", rows: json.data.active_reservations ?? [] },
        { title: "未結案協力廠訂單", rows: json.data.open_purchase_orders ?? [] },
        { title: "近期異動流水帳", rows: json.data.recent_transactions ?? [] },
        { title: "人員與權限設定", rows: json.data.staff_permissions ?? [] },
      ];

      for (const sec of sections) {
        const ws = XLSX.utils.json_to_sheet(
          sec.rows.length > 0 ? sec.rows : [{ 備註: "目前無資料" }]
        );
        XLSX.utils.book_append_sheet(wb, ws, sec.title);
      }

      const d = new Date();
      const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
      ).padStart(2, "0")}_${String(d.getHours()).padStart(2, "0")}${String(
        d.getMinutes()
      ).padStart(2, "0")}`;
      XLSX.writeFile(wb, `靖聖ERP_全站即時備份包_${stamp}.xlsx`, { compression: true });
      setFeedback({
        kind: "ok",
        text: `已成功下載全站即時災難備份包（含 6 大頁籤：庫存、進行中排程、預扣、未結協力單、近期流水帳、人員權限）`,
      });
      void loadOverview();
    } catch {
      setFeedback({ kind: "err", text: "連線失敗，無法產生全站備份包" });
    } finally {
      setFullBackingUp(false);
    }
  };

  const runExportBackup = async (overrideFrom?: string, overrideTo?: string, fileTag?: string) => {
    const targetFrom = overrideFrom ?? fromDate;
    const targetTo = overrideTo ?? toDate;
    const tables = overrideFrom
      ? (["schedules", "transactions", "reservations", "purchase_orders"] as ExportTableKey[])
      : exportTables;

    if (tables.length === 0) {
      setFeedback({ kind: "err", text: "請至少勾選一項要匯出的資料表" });
      return;
    }

    setExporting(true);
    setFeedback(null);
    try {
      const params = new URLSearchParams({
        mode: "export",
        from: targetFrom,
        to: targetTo,
        tables: tables.join(","),
      });
      const res = await fetch(`/api/admin/data?${params.toString()}`, { cache: "no-store" });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        data?: Record<string, Array<Record<string, unknown>>>;
      };
      if (!res.ok || !json.ok || !json.data) {
        setFeedback({ kind: "err", text: json.error || "匯出備份失敗" });
        return;
      }

      const wb = XLSX.utils.book_new();
      let sheetAdded = 0;
      const sheetTitles: Record<ExportTableKey, string> = {
        schedules: "生產排程",
        inventory: "廠房庫存快照",
        transactions: "進出貨流水帳",
        reservations: "客戶預扣單",
        purchase_orders: "協力廠下訂",
        audit_logs: "系統稽核紀錄",
        stocktake_entries: "半年度盤點明細",
      };

      for (const key of tables) {
        const rows = json.data[key] ?? [];
        const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ 備註: "此區間無資料" }]);
        XLSX.utils.book_append_sheet(wb, ws, sheetTitles[key]);
        sheetAdded += 1;
      }

      if (sheetAdded > 0) {
        const label = fileTag || `${targetFrom}_至_${targetTo}`;
        XLSX.writeFile(wb, `靖聖ERP備份_${label}.xlsx`, { compression: true });
        setFeedback({ kind: "ok", text: `已成功下載 Excel 備份檔（區間：${label}）` });
      }
    } catch {
      setFeedback({ kind: "err", text: "連線失敗，無法匯出備份" });
    } finally {
      setExporting(false);
    }
  };

  const executeCleanupYear = async (typedText?: string) => {
    if (!selectedCleanupYear) return;
    if ((typedText || "").trim() !== String(selectedCleanupYear)) {
      setFeedback({ kind: "err", text: `請輸入「${selectedCleanupYear}」以確認清理` });
      return;
    }
    setCleanupConfirmOpen(false);
    setCleaning(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/data", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          year: selectedCleanupYear,
          tables: cleanupTables,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        totalDeleted?: number;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setFeedback({ kind: "err", text: json.error || "清理失敗" });
        return;
      }
      setFeedback({
        kind: "ok",
        text: `已安全清理 ${selectedCleanupYear} 年共 ${json.totalDeleted ?? 0} 筆已結案舊資料（進行中單據與現有庫存完全保留）。`,
      });
      void loadOverview();
    } catch {
      setFeedback({ kind: "err", text: "連線失敗，請稍後重試" });
    } finally {
      setCleaning(false);
    }
  };

  const activeOldYearObj = oldYears.find((y) => y.year === selectedCleanupYear) ?? null;

  return (
    <div className="space-y-3 text-xs">
      {auditMigrationRequired && (
        <div className="flex items-start gap-2 rounded-xl border border-[var(--warning)] bg-amber-50/70 px-3.5 py-2.5 text-xs text-[var(--foreground)]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" />
          <span>
            請至 Supabase SQL Editor 執行{" "}
            <code className="rounded bg-[var(--secondary)] px-1 font-mono text-[11px]">
              011_audit_logs_and_data_mgmt.sql
            </code>{" "}
            即可啟用全站「操作異動歷史」紀錄功能。
          </span>
        </div>
      )}

      {feedback && (
        <div
          className={`flex items-center gap-1.5 rounded-xl border px-3.5 py-2.5 font-medium ${
            feedback.kind === "ok"
              ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--success)]"
              : "border-[var(--error)] bg-red-50 text-[var(--error)]"
          }`}
        >
          {feedback.kind === "ok" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 區塊 0：一鍵全站即時災難備份包（多頁籤完整營運快照） */}
      <div className="rounded-xl border border-[var(--primary)]/40 bg-[var(--card)] p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="inline-flex items-center gap-1.5 font-bold text-[var(--foreground)]">
            <ShieldAlert className="h-4 w-4 text-[var(--primary)] shrink-0" />
            <span>一鍵下載全站即時災難備份包（6 頁籤完整快照）</span>
          </div>
          <p className="text-[11px] text-[var(--muted-foreground)] leading-relaxed">
            不限日期區間，一次打包當下「廠房庫存餘額、所有未結案生產排程、進行中客戶預扣、未結案協力廠訂單、近期異動流水帳、人員與權限設定（不含密碼雜湊）」至單一 Excel 檔留存。
          </p>
        </div>
        <button
          type="button"
          disabled={fullBackingUp}
          onClick={() => void runFullDisasterBackup()}
          className="shrink-0 whitespace-nowrap inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--primary)] px-3.5 py-2 text-xs font-bold text-[var(--primary-foreground)] hover:opacity-95 disabled:opacity-40"
        >
          {fullBackingUp ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          一鍵下載全站備份 (.xlsx)
        </button>
      </div>

      {/* 區塊 1：自選時間／月份區間 Excel 備份匯出 */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2">
          <span className="inline-flex items-center gap-1.5 font-bold text-[var(--foreground)]">
            <Database className="h-3.5 w-3.5 text-[var(--primary)]" />
            帳務資料 Excel 備份匯出
          </span>
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => applyPresetRange("thisMonth")}
              className="rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[10.5px] hover:bg-[var(--background)]"
            >
              當月
            </button>
            <button
              type="button"
              onClick={() => applyPresetRange("lastMonth")}
              className="rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[10.5px] hover:bg-[var(--background)]"
            >
              上個月
            </button>
            <button
              type="button"
              onClick={() => applyPresetRange("recent2m")}
              className="rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[10.5px] hover:bg-[var(--background)]"
            >
              近 2 個月
            </button>
            <button
              type="button"
              onClick={() => applyPresetRange("thisYear")}
              className="rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[10.5px] hover:bg-[var(--background)]"
            >
              整年度
            </button>
          </div>
        </div>

        <div className="p-3.5 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--muted-foreground)]">
                開始日期
              </label>
              <DatePickerInput value={fromDate} onChange={setFromDate} />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--muted-foreground)]">
                結束日期
              </label>
              <DatePickerInput value={toDate} onChange={setToDate} />
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {EXPORT_OPTIONS.map((opt) => {
              const checked = exportTables.includes(opt.key);
              return (
                <label
                  key={opt.key}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 cursor-pointer transition-colors ${
                    checked
                      ? "border-[var(--primary)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)] font-semibold"
                      : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setExportTables((prev) =>
                        prev.includes(opt.key)
                          ? prev.filter((k) => k !== opt.key)
                          : [...prev, opt.key]
                      )
                    }
                  />
                  <span>{opt.label}</span>
                </label>
              );
            })}
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={exporting || exportTables.length === 0}
              onClick={() => void runExportBackup()}
              className="h-8 whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3.5 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              {exporting ? "匯出中..." : "下載多工作表 Excel 備份"}
            </button>
          </div>
        </div>
      </div>

      {/* 區塊 1.5：外車拍照雲端歸檔、一鍵分類下載 ZIP、按月清空與幽靈照片掃描清理 */}
      <CarrierPhotoArchiveSection
        isAdmin={true}
        embeddedCard={true}
        refreshSignal={refreshSignal}
        onCleaned={() => void loadOverview()}
      />

      {/* 區塊 2：滿 3 年舊資料清理提醒與指定年度刪除 */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2">
          <span className="inline-flex items-center gap-1.5 font-bold text-[var(--foreground)]">
            <Trash2 className="h-3.5 w-3.5 text-[var(--error)]" />
            滿 3 年舊資料清理（{thresholdYear} 年及以前）
          </span>
          <span className="text-[10.5px] text-[var(--muted-foreground)]">
            僅清理已結案／已作廢歷史，絕不動現有庫存
          </span>
        </div>

        <div className="p-3.5 space-y-3">
          {loading ? (
            <div className="flex items-center justify-center py-6 text-[var(--muted-foreground)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              掃描歷史年度中...
            </div>
          ) : oldYears.length === 0 ? (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-3.5 py-4 text-center text-[var(--muted-foreground)]">
              目前尚無超過 3 年（{thresholdYear} 年及以前）的已結案舊資料需要清理。
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                  選擇清理年度：
                </span>
                {oldYears.map((y) => (
                  <button
                    key={y.year}
                    type="button"
                    onClick={() => setSelectedCleanupYear(y.year)}
                    className={`rounded-lg border px-2.5 py-1 font-mono text-xs font-bold transition-colors ${
                      selectedCleanupYear === y.year
                        ? "border-[var(--error)] bg-red-50 text-[var(--error)]"
                        : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)]"
                    }`}
                  >
                    {y.year} 年（{y.total} 筆）
                  </button>
                ))}
              </div>

              {activeOldYearObj && (
                <div className="space-y-2.5 rounded-lg border border-[var(--error)]/40 bg-red-50/40 p-3">
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 text-center font-mono text-[11px]">
                    <div className="rounded border border-[var(--border)] bg-[var(--card)] py-1.5">
                      <div className="text-[10px] font-sans text-[var(--muted-foreground)]">排程</div>
                      <strong>{activeOldYearObj.schedules}</strong>
                    </div>
                    <div className="rounded border border-[var(--border)] bg-[var(--card)] py-1.5">
                      <div className="text-[10px] font-sans text-[var(--muted-foreground)]">預扣</div>
                      <strong>{activeOldYearObj.reservations}</strong>
                    </div>
                    <div className="rounded border border-[var(--border)] bg-[var(--card)] py-1.5">
                      <div className="text-[10px] font-sans text-[var(--muted-foreground)]">協力廠</div>
                      <strong>{activeOldYearObj.purchase_orders}</strong>
                    </div>
                    <div className="rounded border border-[var(--border)] bg-[var(--card)] py-1.5">
                      <div className="text-[10px] font-sans text-[var(--muted-foreground)]">流水帳</div>
                      <strong>{activeOldYearObj.transactions}</strong>
                    </div>
                    <div className="rounded border border-[var(--border)] bg-[var(--card)] py-1.5">
                      <div className="text-[10px] font-sans text-[var(--muted-foreground)]">通聯</div>
                      <strong>{activeOldYearObj.comms}</strong>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {CLEANUP_OPTIONS.map((opt) => {
                      const checked = cleanupTables.includes(opt.key);
                      return (
                        <label
                          key={opt.key}
                          className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px] cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setCleanupTables((prev) =>
                                prev.includes(opt.key)
                                  ? prev.filter((k) => k !== opt.key)
                                  : [...prev, opt.key]
                              )
                            }
                          />
                          <span>{opt.label}</span>
                        </label>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={exporting}
                      onClick={() =>
                        void runExportBackup(
                          `${activeOldYearObj.year}-01-01`,
                          `${activeOldYearObj.year}-12-31`,
                          `${activeOldYearObj.year}整年備份`
                        )
                      }
                      className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)]"
                    >
                      <Download className="h-3.5 w-3.5" />
                      先備份 {activeOldYearObj.year} 年 Excel
                    </button>
                    <button
                      type="button"
                      disabled={cleaning || cleanupTables.length === 0}
                      onClick={() => setCleanupConfirmOpen(true)}
                      className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--error)] px-3 text-xs font-semibold text-white disabled:opacity-40"
                    >
                      {cleaning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                      刪除 {activeOldYearObj.year} 年已結案資料
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <NoticeDialog
        open={cleanupConfirmOpen}
        mode="prompt"
        title="貼心提醒 · 確認清理舊資料"
        message={`確定要永久刪除 ${selectedCleanupYear || ""} 年所勾選的已結案歷史資料嗎？建議先點「先備份 Excel」留底。請輸入「${selectedCleanupYear || ""}」確認執行：`}
        placeholder={`輸入 ${selectedCleanupYear || ""}`}
        requiredInput
        confirmText="確認刪除"
        cancelText="取消"
        danger
        onConfirm={(val) => void executeCleanupYear(val)}
        onCancel={() => setCleanupConfirmOpen(false)}
      />
    </div>
  );
}
