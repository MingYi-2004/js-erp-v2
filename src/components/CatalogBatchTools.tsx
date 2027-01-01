"use client";

import React, { useRef, useState } from "react";
import * as XLSX from "xlsx";
import {
  Download,
  Upload,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  FileSpreadsheet,
} from "lucide-react";
import { NoticeDialog } from "@/components/NoticeDialog";

interface BatchSkuDiffItem {
  rowNum?: number;
  current_sku: string;
  new_sku: string;
  changes: string[];
  conflict?: string;
  nature?: string;
  attribute?: string;
  spec_summary?: string;
  unit?: string;
  default_supplier?: string | null;
  is_disabled?: boolean;
}

interface CatalogBatchToolsProps {
  onUpdated: () => void;
}

function parseBoolFlag(raw: unknown): boolean | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const s = String(raw).trim().toLowerCase();
  if (["是", "停用", "true", "1", "y", "yes"].includes(s)) return true;
  if (["否", "啟用", "false", "0", "n", "no"].includes(s)) return false;
  return undefined;
}

function pickCol(row: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    if (k in row && row[k] !== undefined && row[k] !== null) {
      return String(row[k]).trim();
    }
  }
  return undefined;
}

export function CatalogBatchTools({ onUpdated }: CatalogBatchToolsProps) {
  const fileRef = useRef<HTMLInputElement>(null);

  // 匯出篩選條件
  const [exportNature, setExportNature] = useState("");
  const [exportMaterial, setExportMaterial] = useState("");
  const [exportIncludeDisabled, setExportIncludeDisabled] = useState(false);
  const [exportCompactCols, setExportCompactCols] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState("");

  // 匯入解析與差異預覽
  const [parsing, setParsing] = useState(false);
  const [parseProgress, setParseProgress] = useState("");
  const [diffItems, setDiffItems] = useState<BatchSkuDiffItem[]>([]);
  const [parsedTotalRows, setParsedTotalRows] = useState(0);
  const [applying, setApplying] = useState(false);
  const [applyProgress, setApplyProgress] = useState("");
  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const handleExportExcel = async () => {
    setExporting(true);
    setFeedback(null);
    setExportProgress("正在讀取產編...");
    try {
      const PAGE_SIZE = 1000;
      const fetchExportPage = async (pageNum: number) => {
        const params = new URLSearchParams({
          page: String(pageNum),
          pageSize: String(PAGE_SIZE),
          includeDisabled: exportIncludeDisabled ? "true" : "false",
        });
        if (exportNature) params.set("nature", exportNature);
        if (exportMaterial) params.set("material", exportMaterial);
        const res = await fetch(`/api/admin/sku/batch?${params.toString()}`, { cache: "no-store" });
        const json = (await res.json()) as {
          rows?: Array<Record<string, unknown>>;
          total?: number;
          hasMore?: boolean;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(json.error || "匯出產編失敗");
        }
        return json;
      };

      const allRows: Array<Record<string, unknown>> = [];
      const firstJson = await fetchExportPage(0);
      const total = typeof firstJson.total === "number" ? firstJson.total : 0;
      allRows.push(...(firstJson.rows ?? []));
      setExportProgress(
        total > 0
          ? `讀取中 ${allRows.length.toLocaleString()} / ${total.toLocaleString()} 筆...`
          : `已讀取 ${allRows.length.toLocaleString()} 筆...`
      );

      if (total > allRows.length) {
        const totalPages = Math.ceil(total / PAGE_SIZE);
        const CONCURRENCY = 4;
        for (let start = 1; start < totalPages; start += CONCURRENCY) {
          const batchPages = Array.from(
            { length: Math.min(CONCURRENCY, totalPages - start) },
            (_, k) => start + k
          );
          const batchResults = await Promise.all(batchPages.map((p) => fetchExportPage(p)));
          for (const br of batchResults) {
            allRows.push(...(br.rows ?? []));
          }
          setExportProgress(
            `讀取中 ${Math.min(allRows.length, total).toLocaleString()} / ${total.toLocaleString()} 筆...`
          );
        }
      } else if (firstJson.hasMore) {
        let page = 1;
        while (true) {
          const nextJson = await fetchExportPage(page);
          const batch = nextJson.rows ?? [];
          allRows.push(...batch);
          setExportProgress(`已讀取 ${allRows.length.toLocaleString()} 筆...`);
          if (!nextJson.hasMore || batch.length === 0) break;
          page += 1;
        }
      }

      if (allRows.length === 0) {
        setFeedback({ kind: "err", text: "目前篩選條件查無產編可匯出" });
        return;
      }

      setExportProgress("正在產生 Excel 檔案...");
      const sheetData = exportCompactCols
        ? allRows.map((r) => ({
            原始產編: r.sku ?? "",
            更正產編: "",
            性質: r.nature ?? "",
            屬性: r.attribute ?? "",
            規格摘要: r.spec_summary ?? "",
            單位: r.unit ?? "支",
            預設協力廠: r.default_supplier ?? "",
            是否停用: r.is_disabled ? "是" : "否",
          }))
        : allRows.map((r) => ({
            原始產編: r.sku ?? "",
            更正產編: "",
            性質: r.nature ?? "",
            屬性: r.attribute ?? "",
            材質: r.material ?? "",
            主體型式: r.form_type ?? "",
            "槽體／底板": r.body_structure ?? "",
            蓋板配置: r.cover_option ?? "",
            橫桿間距: r.rung_spacing ?? "",
            寬度: r.w1_label ?? "",
            高度: r.h_label ?? "",
            厚度: r.body_thickness ?? "",
            表面處理: r.surface_treatment ?? "",
            規格摘要: r.spec_summary ?? "",
            單位: r.unit ?? "支",
            預設協力廠: r.default_supplier ?? "",
            是否停用: r.is_disabled ? "是" : "否",
          }));

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(sheetData);
      ws["!cols"] = exportCompactCols
        ? [
            { wch: 18 },
            { wch: 18 },
            { wch: 8 },
            { wch: 10 },
            { wch: 46 },
            { wch: 6 },
            { wch: 14 },
            { wch: 10 },
          ]
        : [
            { wch: 18 },
            { wch: 18 },
            { wch: 8 },
            { wch: 10 },
            { wch: 10 },
            { wch: 14 },
            { wch: 14 },
            { wch: 10 },
            { wch: 10 },
            { wch: 8 },
            { wch: 8 },
            { wch: 8 },
            { wch: 10 },
            { wch: 44 },
            { wch: 6 },
            { wch: 14 },
            { wch: 10 },
          ];
      XLSX.utils.book_append_sheet(wb, ws, "產品編號總表");

      const guideRows = [
        { 說明項目: "1. 改產編", 填寫方式: "保留「原始產編」不動，將新編碼填在「更正產編」欄位；系統會自動連動庫存、預扣、排程、訂單與 BOM。" },
        { 說明項目: "2. 改性質／屬性／規格／單位／協力廠", 填寫方式: "直接修改該列的「性質」、「屬性」、「規格摘要」、「單位」或「預設協力廠」，空白表示不修改。" },
        { 說明項目: "3. 停用／恢復", 填寫方式: "「是否停用」填入「是」停用、填入「否」恢復啟用。" },
        { 說明項目: "4. 上傳方式", 填寫方式: "直接整份上傳即可，系統會於瀏覽器端自動比對並只送出有變更的列，安全不逾時。" },
      ];
      const guideWs = XLSX.utils.json_to_sheet(guideRows);
      guideWs["!cols"] = [{ wch: 24 }, { wch: 76 }];
      XLSX.utils.book_append_sheet(wb, guideWs, "填寫說明");

      const now = new Date();
      const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(
        now.getDate()
      ).padStart(2, "0")}`;
      const suffix = [
        exportNature || "全性質",
        exportMaterial || "全材質",
        ...(exportCompactCols ? ["精簡"] : []),
      ].join("_");
      XLSX.writeFile(wb, `靖聖產品編號_${suffix}_${ymd}.xlsx`, { compression: true });
      setFeedback({
        kind: "ok",
        text: `已成功匯出 ${allRows.length.toLocaleString()} 筆產編 Excel${
          exportCompactCols ? "（精簡 8 欄）" : ""
        }`,
      });
    } catch {
      setFeedback({ kind: "err", text: "匯出過程發生錯誤，請重試" });
    } finally {
      setExporting(false);
      setExportProgress("");
    }
  };

  const handleFilePicked = async (file: File) => {
    setParsing(true);
    setFeedback(null);
    setDiffItems([]);
    setParsedTotalRows(0);
    setParseProgress("正在解析 Excel 檔案...");
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: "array" });
      const sheetName =
        wb.SheetNames.find((n) => n.includes("產品編號") || n.includes("產編")) || wb.SheetNames[0];
      if (!sheetName) {
        setFeedback({ kind: "err", text: "Excel 內找不到有效工作表" });
        return;
      }
      const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], {
        defval: "",
      });

      const normalized = rawRows
        .map((r, idx) => {
          const currentSku = pickCol(r, ["原始產編", "產編", "產品編號", "sku", "SKU"]) || "";
          const newSku = pickCol(r, ["更正產編", "新產編", "新產品編號", "new_sku"]);
          const nature = pickCol(r, ["性質", "nature"]);
          const attribute = pickCol(r, ["屬性", "attribute"]);
          const spec = pickCol(r, ["規格摘要", "規格", "spec_summary"]);
          const unit = pickCol(r, ["單位", "unit"]);
          const hasSupplierCol = "預設協力廠" in r || "協力廠" in r || "default_supplier" in r;
          const supplier = hasSupplierCol
            ? pickCol(r, ["預設協力廠", "協力廠", "default_supplier"]) ?? ""
            : undefined;
          const hasDisabledCol = "是否停用" in r || "停用" in r || "is_disabled" in r;
          const isDisabled = hasDisabledCol
            ? parseBoolFlag(r["是否停用"] ?? r["停用"] ?? r["is_disabled"])
            : undefined;

          return {
            rowNum: idx + 2,
            current_sku: currentSku,
            new_sku: newSku,
            nature,
            attribute,
            spec_summary: spec,
            unit,
            default_supplier: supplier,
            is_disabled: isDisabled,
          };
        })
        .filter((r) => Boolean(r.current_sku));

      setParsedTotalRows(normalized.length);
      if (normalized.length === 0) {
        setFeedback({
          kind: "err",
          text: "找不到「原始產編」欄位或資料為空，請先匯出範本後修改再上傳",
        });
        return;
      }

      // 檢查上傳檔內是否有重複的目標更正產編
      const seenTargets = new Map<string, number>();
      const localDupTargets = new Set<string>();
      for (const r of normalized) {
        const t = (r.new_sku || "").trim();
        if (t && t !== r.current_sku) {
          if (seenTargets.has(t)) localDupTargets.add(t);
          seenTargets.set(t, r.rowNum);
        }
      }

      // 每批 1,800 筆送至後端比對差異，兼顧速度與請求大小
      const allDiffs: BatchSkuDiffItem[] = [];
      const chunkSize = 1800;
      for (let i = 0; i < normalized.length; i += chunkSize) {
        const chunk = normalized.slice(i, i + chunkSize);
        setParseProgress(
          `比對差異中 ${Math.min(i + chunk.length, normalized.length).toLocaleString()} / ${normalized.length.toLocaleString()} 筆...`
        );
        const res = await fetch("/api/admin/sku/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "diff", rows: chunk }),
        });
        const json = (await res.json()) as {
          ok?: boolean;
          diffs?: BatchSkuDiffItem[];
          error?: string;
        };
        if (!res.ok || !json.ok) {
          setFeedback({ kind: "err", text: json.error || "差異比對失敗" });
          return;
        }
        for (const d of json.diffs ?? []) {
          if (d.new_sku !== d.current_sku && localDupTargets.has(d.new_sku)) {
            d.conflict = `檔案內重複出現相同的更正產編「${d.new_sku}」`;
          }
          allDiffs.push(d);
        }
      }

      setDiffItems(allDiffs);
      if (allDiffs.length === 0) {
        setFeedback({
          kind: "ok",
          text: `已掃描 ${normalized.length.toLocaleString()} 筆，與線上資料庫完全一致，無須更新。`,
        });
      }
    } catch {
      setFeedback({ kind: "err", text: "解析 Excel 失敗，請確認檔案格式為 .xlsx" });
    } finally {
      setParsing(false);
      setParseProgress("");
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const validDiffs = diffItems.filter((d) => !d.conflict && d.changes.length > 0);
  const conflictDiffs = diffItems.filter((d) => Boolean(d.conflict));

  const executeBatchApply = async () => {
    if (validDiffs.length === 0) return;
    setConfirmApplyOpen(false);
    setApplying(true);
    setFeedback(null);
    let totalApplied = 0;
    const allErrors: Array<{ sku: string; error: string }> = [];

    try {
      const chunkSize = 40;
      for (let i = 0; i < validDiffs.length; i += chunkSize) {
        const chunk = validDiffs.slice(i, i + chunkSize);
        setApplyProgress(
          `寫入中 ${Math.min(i + chunk.length, validDiffs.length)} / ${validDiffs.length} 筆...`
        );
        const res = await fetch("/api/admin/sku/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "apply",
            rows: chunk.map((d) => ({
              current_sku: d.current_sku,
              new_sku: d.new_sku,
              nature: d.nature,
              attribute: d.attribute,
              spec_summary: d.spec_summary,
              unit: d.unit,
              default_supplier: d.default_supplier,
              is_disabled: d.is_disabled,
            })),
          }),
        });
        const json = (await res.json()) as {
          ok?: boolean;
          applied?: number;
          errors?: Array<{ sku: string; error: string }>;
          error?: string;
        };
        if (!res.ok || !json.ok) {
          allErrors.push({ sku: chunk[0].current_sku, error: json.error || "寫入失敗" });
        } else {
          totalApplied += json.applied ?? 0;
          if (Array.isArray(json.errors)) allErrors.push(...json.errors);
        }
      }

      setDiffItems([]);
      onUpdated();
      if (allErrors.length > 0) {
        setFeedback({
          kind: "err",
          text: `已更新 ${totalApplied} 筆，另有 ${allErrors.length} 筆失敗（例：${allErrors[0].sku}：${allErrors[0].error}）`,
        });
      } else {
        setFeedback({
          kind: "ok",
          text: `批次產編修正完成！共更新 ${totalApplied} 筆（關聯庫存、預扣、排程、訂單與 BOM 已同步）`,
        });
      }
    } catch {
      setFeedback({ kind: "err", text: "連線中斷，請重新比對後再試" });
    } finally {
      setApplying(false);
      setApplyProgress("");
    }
  };

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-bold text-[var(--foreground)]">
          <FileSpreadsheet className="h-4 w-4 text-[var(--primary)]" />
          <span>產編 Excel 匯出與批次匯入修正</span>
        </div>
        <span className="text-[11px] text-[var(--muted-foreground)]">
          支援直接修改「更正產編 / 規格 / 單位 / 協力廠 / 停用」並於瀏覽器端預覽差異
        </span>
      </div>

      {/* 區塊 A：條件匯出 Excel */}
      <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-3 space-y-2">
        <div className="font-semibold text-[var(--foreground)]">1. 匯出產編總表（.xlsx）</div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={exportNature}
            onChange={(e) => setExportNature(e.target.value)}
            className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs"
          >
            <option value="">全部性質</option>
            <option value="線架">線架</option>
            <option value="線槽">線槽</option>
            <option value="燈槽">燈槽</option>
            <option value="配件">配件</option>
            <option value="原料">原料</option>
            <option value="通用">通用</option>
            <option value="地板插座">地板插座</option>
            <option value="其他">其他</option>
          </select>
          <select
            value={exportMaterial}
            onChange={(e) => setExportMaterial(e.target.value)}
            className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs"
          >
            <option value="">全部材質</option>
            <option value="鋁製">鋁製</option>
            <option value="黑鐵製">黑鐵製</option>
            <option value="鍍鋅製">鍍鋅製</option>
            <option value="不鏽鋼製">不鏽鋼製</option>
          </select>
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--secondary-foreground)] cursor-pointer">
            <input
              type="checkbox"
              checked={exportIncludeDisabled}
              onChange={(e) => setExportIncludeDisabled(e.target.checked)}
            />
            含停用產編
          </label>
          <label
            title="僅匯出可批次修改的核心 8 欄（省略寬高厚等參考欄），檔案體積與試算表格數少約一半"
            className="inline-flex items-center gap-1.5 text-[11px] text-[var(--secondary-foreground)] cursor-pointer"
          >
            <input
              type="checkbox"
              checked={exportCompactCols}
              onChange={(e) => setExportCompactCols(e.target.checked)}
            />
            精簡欄位（僅 8 欄）
          </label>
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExportExcel()}
            className="ml-auto h-8 whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
          >
            {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {exporting ? "匯出中..." : "匯出 Excel"}
          </button>
        </div>
        {exportProgress && (
          <div className="text-[11px] font-mono text-[var(--primary)]">{exportProgress}</div>
        )}
      </div>

      {/* 區塊 B：上傳 Excel 批次比對與套用 */}
      <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-[var(--foreground)]">2. 匯入 Excel 批次修正</div>
          <div className="flex items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFilePicked(f);
              }}
            />
            <button
              type="button"
              disabled={parsing || applying}
              onClick={() => fileRef.current?.click()}
              className="h-8 whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-3 text-xs font-semibold text-[var(--site-js1-text)] disabled:opacity-40"
            >
              {parsing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              {parsing ? "比對中..." : "上傳修正後 Excel"}
            </button>
          </div>
        </div>

        {(parseProgress || applyProgress) && (
          <div className="text-[11px] font-mono text-[var(--primary)]">
            {applyProgress || parseProgress}
          </div>
        )}

        {diffItems.length > 0 && (
          <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--card)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="font-bold text-[var(--foreground)]">
                  掃描 {parsedTotalRows.toLocaleString()} 筆：可套用異動{" "}
                  <span className="text-[var(--primary)]">{validDiffs.length}</span> 筆
                  {conflictDiffs.length > 0 && (
                    <span className="ml-2 text-[var(--error)]">
                      · 衝突／異常 {conflictDiffs.length} 筆（將自動略過）
                    </span>
                  )}
                </div>
                <div className="text-[10.5px] text-[var(--muted-foreground)]">
                  僅寫入下方有變更的列，確認無誤後點選「確認批次寫入」。
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={applying}
                  onClick={() => setDiffItems([])}
                  className="h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs"
                >
                  清除預覽
                </button>
                <button
                  type="button"
                  disabled={applying || validDiffs.length === 0}
                  onClick={() => setConfirmApplyOpen(true)}
                  className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
                >
                  {applying && <Loader2 className="h-3 w-3 animate-spin" />}
                  確認批次寫入 ({validDiffs.length})
                </button>
              </div>
            </div>

            <div className="max-h-60 overflow-y-auto divide-y divide-[var(--border)] rounded border border-[var(--border)] bg-[var(--background)] scrollbar-thin">
              {diffItems.slice(0, 120).map((d, i) => (
                <div
                  key={`${d.current_sku}-${i}`}
                  className={`flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] ${
                    d.conflict ? "bg-red-50/70" : ""
                  }`}
                >
                  <div className="min-w-0">
                    <span className="font-mono font-bold text-[var(--foreground)]">
                      {d.current_sku}
                    </span>
                    {d.rowNum && (
                      <span className="ml-1.5 text-[10px] text-[var(--muted-foreground)]">
                        第 {d.rowNum} 列
                      </span>
                    )}
                  </div>
                  <div className="text-right">
                    {d.conflict ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-[var(--error)]">
                        <AlertTriangle className="h-3 w-3" />
                        {d.conflict}
                      </span>
                    ) : (
                      <span className="font-medium text-[var(--primary)]">
                        {d.changes.join(" ｜ ")}
                      </span>
                    )}
                  </div>
                </div>
              ))}
              {diffItems.length > 120 && (
                <div className="px-2.5 py-1.5 text-center text-[10px] text-[var(--muted-foreground)]">
                  僅預覽前 120 筆，其餘 {diffItems.length - 120} 筆會於確認後一併處理
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {feedback && (
        <div
          className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium ${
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

      <NoticeDialog
        open={confirmApplyOpen}
        mode="confirm"
        title="貼心提醒"
        message={`確定要批次寫入 ${validDiffs.length} 筆產編變更嗎？若含更正產編，系統會同步更新所有關聯的庫存、預扣、排程、訂單與 BOM。`}
        confirmText="確認批次寫入"
        cancelText="取消"
        onConfirm={() => void executeBatchApply()}
        onCancel={() => setConfirmApplyOpen(false)}
      />
    </div>
  );
}
