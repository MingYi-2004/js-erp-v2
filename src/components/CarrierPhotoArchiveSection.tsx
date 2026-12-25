"use client";

import React, { useCallback, useEffect, useState } from "react";
import { zipSync } from "fflate";
import * as XLSX from "xlsx";
import {
  Camera,
  Download,
  FolderArchive,
  Loader2,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  ScanSearch,
  Sparkles,
  RefreshCw,
} from "lucide-react";
import { DatePickerInput } from "@/components/DatePickerInput";
import { NoticeDialog } from "@/components/NoticeDialog";
import { useIsPcDevice } from "@/lib/deviceCheck";

interface MonthSummaryItem {
  month: string;
  photo_count: number;
  order_count: number;
  total_bytes: number;
  last_downloaded_at: string | null;
  last_downloaded_by: string | null;
}

interface ManifestPhotoItem {
  id: string;
  storage_path: string;
  month: string;
  ship_date: string;
  customer_name: string;
  mo_no: string;
  folder_label: string;
  file_name: string;
  file_size: number;
  uploaded_by: string;
  created_at: string;
  carrier_name: string;
  carrier_plate: string;
  shipped_at: string | null;
  signed_url: string;
}

interface GhostScanResult {
  scanned_at: string;
  total_storage_files: number;
  total_db_rows: number;
  orphan_storage_files: Array<{ path: string; size: number; created_at: string | null }>;
  stale_db_records: Array<{
    id: string;
    storage_path: string;
    customer_name: string;
    ship_date: string;
    reason: string;
  }>;
  stale_storage_paths: string[];
  reclaimable_bytes: number;
}

interface CarrierPhotoArchiveSectionProps {
  /** true 時顯示完整管理員工具（按月清空雲端 ＋ 掃描清理幽靈檔）；false 時僅供授權人員下載分類歸檔 ZIP */
  isAdmin?: boolean;
  /** 是否以內嵌卡片樣式顯示（資料管理分頁為 true，外車彈窗為 false） */
  embeddedCard?: boolean;
  refreshSignal?: number;
  onCleaned?: () => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDateTimeShort(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(
    2,
    "0"
  )} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function sanitizeZipPathSegment(raw: string, fallback: string): string {
  const cleaned = (raw || "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^\.+|\.+$/g, "")
    .trim()
    .slice(0, 50);
  return cleaned || fallback;
}

function getMonthRangeDefaults(): { from: string; to: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const lastDay = new Date(y, m, 0).getDate();
  return {
    from: `${y}-${String(m).padStart(2, "0")}-01`,
    to: `${y}-${String(m).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
  };
}

/**
 * 外車配送照片雲端歸檔、一鍵分類打包下載 (ZIP + Excel 清冊)、按月清空與幽靈掃描清理元件
 */
export function CarrierPhotoArchiveSection({
  isAdmin = false,
  embeddedCard = true,
  refreshSignal = 0,
  onCleaned,
}: CarrierPhotoArchiveSectionProps) {
  const defaultRange = getMonthRangeDefaults();
  const isPcDevice = useIsPcDevice();
  const [loading, setLoading] = useState(true);
  const [totalPhotos, setTotalPhotos] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [quotaBytes, setQuotaBytes] = useState(1024 * 1024 * 1024);
  const [usagePct, setUsagePct] = useState(0);
  const [months, setMonths] = useState<MonthSummaryItem[]>([]);

  // 自訂日期區間下載
  const [customFrom, setCustomFrom] = useState(defaultRange.from);
  const [customTo, setCustomTo] = useState(defaultRange.to);

  // 下載打包進度
  const [packingLabel, setPackingLabel] = useState<string | null>(null);
  const [packProgress, setPackProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });

  // 按月清空雲端確認
  const [cleanupTarget, setCleanupTarget] = useState<MonthSummaryItem | null>(null);
  const [cleaningMonth, setCleaningMonth] = useState(false);

  // 幽靈照片掃描與清理（僅管理員）
  const [scanningGhosts, setScanningGhosts] = useState(false);
  const [ghostScan, setGhostScan] = useState<GhostScanResult | null>(null);
  const [ghostConfirmOpen, setGhostConfirmOpen] = useState(false);
  const [cleaningGhosts, setCleaningGhosts] = useState(false);

  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/shipping/photos/archive?mode=summary", {
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json()) as {
        total_photos?: number;
        total_bytes?: number;
        quota_bytes?: number;
        usage_pct?: number;
        months?: MonthSummaryItem[];
      };
      setTotalPhotos(json.total_photos ?? 0);
      setTotalBytes(json.total_bytes ?? 0);
      setQuotaBytes(json.quota_bytes ?? 1024 * 1024 * 1024);
      setUsagePct(json.usage_pct ?? 0);
      setMonths(json.months ?? []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary, refreshSignal]);

  /**
   * 瀏覽器端高速分類打包 ZIP（使用 fflate level 0 不重複壓縮 JPEG，並附上同區間 Excel 索引清冊）
   */
  const handleDownloadArchive = async (opts: { month?: string; from?: string; to?: string }) => {
    if (!isPcDevice) {
      setFeedback({ kind: "err", text: "外車照片歸檔下載僅限電腦版（PC）操作，手機與平板不開放下載" });
      return;
    }
    setFeedback(null);
    const label = opts.month || `${opts.from || ""}_至_${opts.to || ""}`;
    setPackingLabel(label);
    setPackProgress({ done: 0, total: 0 });

    try {
      const params = new URLSearchParams({ mode: "manifest" });
      if (opts.month) params.set("month", opts.month);
      else {
        if (opts.from) params.set("from", opts.from);
        if (opts.to) params.set("to", opts.to);
      }

      const res = await fetch(`/api/shipping/photos/archive?${params.toString()}`, {
        cache: "no-store",
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        items?: ManifestPhotoItem[];
      };
      if (!res.ok || !json.ok) {
        setFeedback({ kind: "err", text: json.error || "讀取照片清單失敗" });
        return;
      }

      const items = json.items ?? [];
      if (items.length === 0) {
        setFeedback({ kind: "err", text: `區間「${label}」目前沒有可下載的外車照片` });
        return;
      }

      setPackProgress({ done: 0, total: items.length });

      const zipEntries: Record<string, Uint8Array> = {};
      const folderCounters = new Map<string, number>();
      const excelRows: Array<Record<string, string | number>> = [];
      let failedCount = 0;

      // 以 4 併發抓取簽章圖片，兼顧速度與瀏覽器記憶體穩定性
      let cursor = 0;
      let completed = 0;
      const workerCount = Math.min(4, items.length);

      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < items.length) {
          const idx = cursor;
          cursor += 1;
          const it = items[idx];

          const ymFolder = sanitizeZipPathSegment(it.month || "未分類", "未分類");
          const orderFolder = sanitizeZipPathSegment(
            `${it.ship_date || "無日期"}_${it.customer_name || "客戶"}_${it.mo_no || "無單號"}`,
            "單據"
          );
          const folderKey = `${ymFolder}/${orderFolder}`;
          const seq = (folderCounters.get(folderKey) ?? 0) + 1;
          folderCounters.set(folderKey, seq);

          const extMatch = /\.([a-zA-Z0-9]{2,5})$/.exec(it.storage_path || it.file_name || "");
          const ext = (extMatch?.[1] || "jpg").toLowerCase();
          const dt = new Date(it.created_at);
          const timeStamp = Number.isNaN(dt.getTime())
            ? "0000"
            : `${String(dt.getMonth() + 1).padStart(2, "0")}${String(dt.getDate()).padStart(
                2,
                "0"
              )}_${String(dt.getHours()).padStart(2, "0")}${String(dt.getMinutes()).padStart(
                2,
                "0"
              )}`;
          const uploaderSeg = sanitizeZipPathSegment(it.uploaded_by || "現場", "現場");
          const outFileName = `${String(seq).padStart(2, "0")}_${timeStamp}_${uploaderSeg}.${ext}`;
          const entryPath = `${folderKey}/${outFileName}`;

          let fetchedOk = false;
          if (it.signed_url) {
            try {
              const imgRes = await fetch(it.signed_url);
              if (imgRes.ok) {
                const buf = new Uint8Array(await imgRes.arrayBuffer());
                zipEntries[entryPath] = buf;
                fetchedOk = true;
              }
            } catch {
              fetchedOk = false;
            }
          }
          if (!fetchedOk) failedCount += 1;

          excelRows.push({
            序號: idx + 1,
            出貨日期: it.ship_date,
            客戶名稱: it.customer_name,
            製造單號: it.mo_no || "無單號",
            配合車行: it.carrier_name || "-",
            車牌聯絡: it.carrier_plate || "-",
            拍照人員: it.uploaded_by || "-",
            拍照時間: formatDateTimeShort(it.created_at),
            歸檔資料夾: folderKey,
            檔案名稱: outFileName,
            "大小(KB)": Math.max(1, Math.round((it.file_size || 0) / 1024)),
            狀態: fetchedOk ? "已打包" : "下載失敗",
          });

          completed += 1;
          setPackProgress({ done: completed, total: items.length });
        }
      });

      await Promise.all(workers);

      // 產生分類索引清冊 Excel 放入壓縮檔根目錄
      excelRows.sort((a, b) => Number(a.序號) - Number(b.序號));
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(excelRows);
      ws["!cols"] = [
        { wch: 6 },
        { wch: 12 },
        { wch: 18 },
        { wch: 14 },
        { wch: 14 },
        { wch: 16 },
        { wch: 10 },
        { wch: 14 },
        { wch: 36 },
        { wch: 28 },
        { wch: 10 },
        { wch: 10 },
      ];
      XLSX.utils.book_append_sheet(wb, ws, "外車拍照清冊");
      const xlsxArr = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
      const safeLabel = sanitizeZipPathSegment(label, "歸檔");
      zipEntries[`${safeLabel}_外車拍照清冊.xlsx`] = new Uint8Array(xlsxArr);

      const zipped = zipSync(zipEntries, { level: 0 });
      const blob = new Blob([new Uint8Array(zipped)], { type: "application/zip" });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = `靖聖外車出貨照_${safeLabel}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 3000);

      // 回寫備份紀錄供管理端顯示「已備份 ✓」
      await fetch("/api/shipping/photos/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "record_download",
          month: opts.month || undefined,
          label,
          count: items.length - failedCount,
        }),
      });

      setFeedback({
        kind: failedCount > 0 ? "err" : "ok",
        text:
          failedCount > 0
            ? `已下載分類壓縮檔（成功 ${items.length - failedCount} 張、失敗 ${failedCount} 張），解壓縮即自動依「年月／日期_客戶_單號」分類建檔。`
            : `已成功下載分類建檔 ZIP（共 ${items.length} 張照片 ＋ Excel 清冊），解壓縮即為完整分類資料夾！`,
      });
      void loadSummary();
    } catch {
      setFeedback({ kind: "err", text: "打包下載過程發生錯誤，請稍後重試" });
    } finally {
      setPackingLabel(null);
      setPackProgress({ done: 0, total: 0 });
    }
  };

  const handleConfirmCleanupMonth = async (typed?: string) => {
    if (!cleanupTarget) return;
    if ((typed || "").trim() !== cleanupTarget.month) {
      setFeedback({ kind: "err", text: `請輸入「${cleanupTarget.month}」確認清空` });
      return;
    }
    const targetMonth = cleanupTarget.month;
    setCleanupTarget(null);
    setCleaningMonth(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/shipping/photos/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cleanup_month", month: targetMonth }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        removedFiles?: number;
        removedRows?: number;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setFeedback({ kind: "err", text: json.error || "清空雲端照片失敗" });
        return;
      }
      setFeedback({
        kind: "ok",
        text: `已清空 ${targetMonth} 雲端外車照片（釋放 ${json.removedFiles ?? 0} 張雲端圖檔，原出貨單據文字完整保留）。`,
      });
      setGhostScan(null);
      void loadSummary();
      onCleaned?.();
    } finally {
      setCleaningMonth(false);
    }
  };

  const handleScanGhosts = async () => {
    setScanningGhosts(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/shipping/photos/archive?mode=scan_ghosts", {
        cache: "no-store",
      });
      const json = (await res.json()) as { ok?: boolean; error?: string } & Partial<GhostScanResult>;
      if (!res.ok || !json.ok) {
        setFeedback({ kind: "err", text: json.error || "掃描幽靈照片失敗" });
        return;
      }
      setGhostScan({
        scanned_at: json.scanned_at || new Date().toISOString(),
        total_storage_files: json.total_storage_files ?? 0,
        total_db_rows: json.total_db_rows ?? 0,
        orphan_storage_files: json.orphan_storage_files ?? [],
        stale_db_records: json.stale_db_records ?? [],
        stale_storage_paths: json.stale_storage_paths ?? [],
        reclaimable_bytes: json.reclaimable_bytes ?? 0,
      });
    } finally {
      setScanningGhosts(false);
    }
  };

  const handleConfirmCleanGhosts = async () => {
    setGhostConfirmOpen(false);
    setCleaningGhosts(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/shipping/photos/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cleanup_ghosts" }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        removedStorageFiles?: number;
        removedDbRows?: number;
        reclaimedBytes?: number;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setFeedback({ kind: "err", text: json.error || "清理幽靈照片失敗" });
        return;
      }
      setFeedback({
        kind: "ok",
        text: `已清理 ${json.removedStorageFiles ?? 0} 個雲端幽靈圖檔、${
          json.removedDbRows ?? 0
        } 筆失效紀錄（回收約 ${formatBytes(json.reclaimedBytes ?? 0)}）。`,
      });
      setGhostScan(null);
      void loadSummary();
      onCleaned?.();
    } finally {
      setCleaningGhosts(false);
    }
  };

  const isCapacityWarning = usagePct >= 75;
  const isCapacityCritical = usagePct >= 90;
  const totalGhostIssues =
    (ghostScan?.orphan_storage_files.length ?? 0) + (ghostScan?.stale_db_records.length ?? 0);

  const body = (
    <div className="space-y-3 text-xs">
      {feedback && (
        <div
          className={`flex items-start gap-1.5 rounded-xl border px-3 py-2 font-medium ${
            feedback.kind === "ok"
              ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--success)]"
              : "border-[var(--error)] bg-red-50 text-[var(--error)]"
          }`}
        >
          {feedback.kind === "ok" ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : (
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 容量儀表板 */}
      <div
        className={`rounded-xl border p-3 space-y-2 ${
          isCapacityCritical
            ? "border-[var(--error)] bg-red-50/70"
            : isCapacityWarning
            ? "border-amber-400 bg-amber-50/70"
            : "border-[var(--border)] bg-[var(--background)]"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-bold text-[var(--foreground)]">
            <Camera className="h-3.5 w-3.5 text-[var(--primary)]" />
            <span>
              雲端已存 {totalPhotos} 張照片 · 約 {formatBytes(totalBytes)} /{" "}
              {formatBytes(quotaBytes)}（{usagePct}%）
            </span>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadSummary()}
            className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[10.5px] font-medium hover:bg-[var(--secondary)]"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            重整統計
          </button>
        </div>

        <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--border)]/70">
          <div
            className={`h-full rounded-full transition-all ${
              isCapacityCritical
                ? "bg-[var(--error)]"
                : isCapacityWarning
                ? "bg-amber-500"
                : "bg-[var(--primary)]"
            }`}
            style={{ width: `${Math.min(100, Math.max(totalPhotos > 0 ? 2 : 0, usagePct))}%` }}
          />
        </div>

        {isCapacityWarning && (
          <div className="text-[11px] font-bold text-amber-800">
            ⚠️ 雲端相片容量已超過 75%，建議立即按月「一鍵下載分類 ZIP」備份至公司電腦後清空舊月份雲端照片。
          </div>
        )}
      </div>

      {!isPcDevice && (
        <div className="flex items-start gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--secondary)]/70 px-3 py-2 text-[11px] font-medium text-[var(--secondary-foreground)]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
          <span>
            外車照片分類下載僅限<strong>電腦版（PC）</strong>使用，手機與平板已鎖定下載按鈕（請於公司電腦登入後下載歸檔）。
          </span>
        </div>
      )}

      {/* 打包進度條 */}
      {packingLabel && (
        <div className="rounded-xl border border-[var(--primary)] bg-[var(--site-js1-bg)] p-3 space-y-1.5">
          <div className="flex items-center justify-between font-bold text-[var(--site-js1-text)]">
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              正在分類打包「{packingLabel}」...
            </span>
            <span className="font-mono">
              {packProgress.done} / {packProgress.total} 張
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/70">
            <div
              className="h-full rounded-full bg-[var(--primary)] transition-all"
              style={{
                width: `${
                  packProgress.total > 0
                    ? Math.round((packProgress.done / packProgress.total) * 100)
                    : 15
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {/* 按月份清單：一鍵下載分類建檔 ZIP ＋（管理員）清空雲端 */}
      {loading ? (
        <div className="flex items-center justify-center py-6 text-[var(--muted-foreground)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          統計外車雲端照片中...
        </div>
      ) : months.length === 0 ? (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-3.5 py-5 text-center text-[var(--muted-foreground)]">
          目前雲端尚無外車裝車照片。
        </div>
      ) : (
        <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--background)]">
          {months.map((m) => {
            const backedUp = Boolean(m.last_downloaded_at);
            return (
              <div
                key={m.month}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-xs font-bold text-[var(--foreground)]">
                      {m.month}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                      {m.order_count} 單 · {m.photo_count} 張 · 約 {formatBytes(m.total_bytes)}
                    </span>
                    {backedUp ? (
                      <span className="rounded border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--success)]">
                        已備份 ✓
                      </span>
                    ) : (
                      <span className="rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)]">
                        尚未備份
                      </span>
                    )}
                  </div>
                  {backedUp && (
                    <div className="text-[10px] text-[var(--muted-foreground)]">
                      最近下載：{formatDateTimeShort(m.last_downloaded_at)}（{m.last_downloaded_by}）
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {isPcDevice ? (
                    <button
                      type="button"
                      disabled={Boolean(packingLabel) || cleaningMonth}
                      onClick={() => void handleDownloadArchive({ month: m.month })}
                      className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 text-[11px] font-bold text-[var(--primary-foreground)] disabled:opacity-40"
                    >
                      <Download className="h-3 w-3" />
                      下載分類 ZIP
                    </button>
                  ) : (
                    <span className="h-7 whitespace-nowrap inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--card)] px-2 text-[10.5px] text-[var(--muted-foreground)]">
                      僅限 PC 下載
                    </span>
                  )}
                  {isAdmin && (
                    <button
                      type="button"
                      disabled={Boolean(packingLabel) || cleaningMonth}
                      onClick={() => setCleanupTarget(m)}
                      className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--error)]/70 bg-[var(--card)] px-2.5 text-[11px] font-semibold text-[var(--error)] hover:bg-red-50 disabled:opacity-40"
                    >
                      <Trash2 className="h-3 w-3" />
                      清空雲端
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 自訂日期區間分類下載（僅限 PC 端操作） */}
      {isPcDevice && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-2">
          <div className="font-semibold text-[var(--foreground)]">
            自訂日期區間打包下載（解壓縮即自動依「年月／日期_客戶_單號」建立資料夾＋Excel 清冊）
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] items-end gap-2">
            <div>
              <label className="mb-1 block text-[10.5px] text-[var(--muted-foreground)]">開始日期</label>
              <DatePickerInput value={customFrom} onChange={setCustomFrom} />
            </div>
            <div>
              <label className="mb-1 block text-[10.5px] text-[var(--muted-foreground)]">結束日期</label>
              <DatePickerInput value={customTo} onChange={setCustomTo} />
            </div>
            <button
              type="button"
              disabled={Boolean(packingLabel) || !customFrom || !customTo}
              onClick={() => void handleDownloadArchive({ from: customFrom, to: customTo })}
              className="h-9 whitespace-nowrap inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-3 text-xs font-bold text-[var(--site-js1-text)] hover:bg-[var(--primary)] hover:text-[var(--primary-foreground)] transition-colors disabled:opacity-40"
            >
              <FolderArchive className="h-3.5 w-3.5" />
              下載區間 ZIP
            </button>
          </div>
        </div>
      )}

      {/* 管理員專屬：雙向掃描與清理幽靈照片工具 */}
      {isAdmin && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5 min-w-0">
              <div className="inline-flex items-center gap-1.5 font-bold text-[var(--foreground)]">
                <ScanSearch className="h-3.5 w-3.5 text-[var(--primary)]" />
                <span>幽靈照片／失效紀錄巡檢清理</span>
              </div>
              <p className="text-[10.5px] text-[var(--muted-foreground)]">
                自動比對雲端 Storage 實體檔案與資料庫單據，揪出斷線殘留的孤兒圖檔、破圖或已作廢／改轉單據的無效照片（自動跳過 10 分鐘內剛上傳的檔案）。
              </p>
            </div>
            <button
              type="button"
              disabled={scanningGhosts || cleaningGhosts}
              onClick={() => void handleScanGhosts()}
              className="h-8 shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs font-bold text-[var(--foreground)] hover:bg-[var(--secondary)] disabled:opacity-40"
            >
              {scanningGhosts ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ScanSearch className="h-3.5 w-3.5 text-[var(--primary)]" />
              )}
              {scanningGhosts ? "掃描中..." : "掃描幽靈檔"}
            </button>
          </div>

          {ghostScan && (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-2.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-[var(--foreground)]">
                  掃描完成（雲端實體 {ghostScan.total_storage_files} 檔 · 資料庫{" "}
                  {ghostScan.total_db_rows} 筆）
                </span>
                <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                  {formatDateTimeShort(ghostScan.scanned_at)}
                </span>
              </div>

              {totalGhostIssues === 0 ? (
                <div className="flex items-center gap-1.5 rounded-md bg-[var(--site-jsh-bg)] px-2.5 py-2 font-semibold text-[var(--success)]">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  雲端儲存與資料庫完全同步，沒有發現任何幽靈圖檔或失效紀錄！
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
                    <div className="rounded border border-amber-300 bg-amber-50/70 py-1.5">
                      <div className="font-sans text-[10px] text-amber-900">雲端孤兒圖檔</div>
                      <strong className="text-amber-900">
                        {ghostScan.orphan_storage_files.length} 檔
                      </strong>
                    </div>
                    <div className="rounded border border-amber-300 bg-amber-50/70 py-1.5">
                      <div className="font-sans text-[10px] text-amber-900">失效照片紀錄</div>
                      <strong className="text-amber-900">
                        {ghostScan.stale_db_records.length} 筆
                      </strong>
                    </div>
                    <div className="rounded border border-[var(--border)] bg-[var(--background)] py-1.5">
                      <div className="font-sans text-[10px] text-[var(--muted-foreground)]">
                        預計可回收空間
                      </div>
                      <strong>{formatBytes(ghostScan.reclaimable_bytes)}</strong>
                    </div>
                  </div>

                  {ghostScan.stale_db_records.length > 0 && (
                    <div className="max-h-28 overflow-y-auto rounded border border-[var(--border)] bg-[var(--background)] p-2 space-y-1 text-[10.5px]">
                      {ghostScan.stale_db_records.slice(0, 10).map((r) => (
                        <div key={r.id} className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium">
                            {r.ship_date} {r.customer_name || "-"}
                          </span>
                          <span className="shrink-0 text-[var(--error)]">{r.reason}</span>
                        </div>
                      ))}
                      {ghostScan.stale_db_records.length > 10 && (
                        <div className="text-[10px] text-[var(--muted-foreground)]">
                          … 還有 {ghostScan.stale_db_records.length - 10} 筆
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={cleaningGhosts}
                      onClick={() => setGhostConfirmOpen(true)}
                      className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--error)] px-3 text-xs font-bold text-white disabled:opacity-40"
                    >
                      {cleaningGhosts ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      一鍵清理幽靈檔
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 清空月份二次確認（特別標註是否已備份） */}
      <NoticeDialog
        open={Boolean(cleanupTarget)}
        mode="prompt"
        title="貼心提醒 · 清空外車雲端照片"
        message={
          cleanupTarget
            ? `${
                cleanupTarget.last_downloaded_at
                  ? `✅ 此月份已於 ${formatDateTimeShort(cleanupTarget.last_downloaded_at)} 下載備份。`
                  : "⚠️ 警告：系統尚未偵測到此月份的下載備份紀錄，強烈建議先按「下載分類 ZIP」保存至公司電腦！"
              }\n\n確定要清空「${cleanupTarget.month}」共 ${
                cleanupTarget.photo_count
              } 張雲端照片（約 ${formatBytes(
                cleanupTarget.total_bytes
              )}）嗎？出貨單據文字與稽核紀錄將完整保留。請輸入「${cleanupTarget.month}」確認：`
            : ""
        }
        placeholder={cleanupTarget ? `輸入 ${cleanupTarget.month}` : ""}
        requiredInput
        confirmText="確認清空雲端"
        cancelText="取消"
        danger
        onConfirm={(val) => void handleConfirmCleanupMonth(val)}
        onCancel={() => setCleanupTarget(null)}
      />

      {/* 清理幽靈檔確認 */}
      <NoticeDialog
        open={ghostConfirmOpen}
        mode="confirm"
        title="貼心提醒 · 清理幽靈照片"
        message={`確定要清除掃描出的 ${ghostScan?.orphan_storage_files.length ?? 0} 個雲端孤兒圖檔與 ${
          ghostScan?.stale_db_records.length ?? 0
        } 筆失效照片紀錄嗎？（有效出貨單的照片完全不受影響）`}
        confirmText="確認清理"
        cancelText="取消"
        danger
        onConfirm={() => void handleConfirmCleanGhosts()}
        onCancel={() => setGhostConfirmOpen(false)}
      />
    </div>
  );

  if (!embeddedCard) return body;

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2">
        <span className="inline-flex items-center gap-1.5 font-bold text-[var(--foreground)]">
          <FolderArchive className="h-3.5 w-3.5 text-[var(--primary)]" />
          外車拍照雲端歸檔、下載與容量清理
        </span>
        <span className="text-[10.5px] text-[var(--muted-foreground)]">
          先下載分類 ZIP 存本機，再按月清空雲端不爆容量
        </span>
      </div>
      <div className="p-3.5">{body}</div>
    </div>
  );
}
