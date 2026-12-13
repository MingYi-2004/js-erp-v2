"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Search,
  Plus,
  LayoutList,
  Grid3X3,
  AlertTriangle,
  Loader2,
  Package,
  RefreshCw,
} from "lucide-react";
import {
  SITE_LABELS,
  type ActiveInventoryItem,
  type SiteCode,
} from "@/types/erp";

const NATURE_PREFS_KEY = "js_erp_v2_nature_prefs";
const MATRIX_FORMS = ["直式", "L", "T", "U", "D", "X", "45L", "45U", "45D"] as const;
const DEFAULT_WIDTHS = ["100W", "150W", "200W", "300W", "400W", "500W", "600W", "800W", "1000W"];

interface InventoryPanelProps {
  selectedSku: string | null;
  onSelectInventoryItem: (item: ActiveInventoryItem) => void;
  onOpenStockAction: (sku?: string, spec?: string) => void;
  refreshSignal: number;
}

function classifyForm(formType: string, specSummary: string): string {
  const src = `${formType} ${specSummary}`.toUpperCase();
  if (src.includes("45L") || src.includes("45°L")) return "45L";
  if (src.includes("45U") || src.includes("45°U")) return "45U";
  if (src.includes("45D") || src.includes("45°D")) return "45D";
  if (/\bL\b|水平90°L|90°L/.test(src)) return "L";
  if (/\bT\b|水平T/.test(src)) return "T";
  if (/\bU\b|垂直90°U|90°U/.test(src)) return "U";
  if (/\bD\b|垂直90°D|90°D/.test(src)) return "D";
  if (/\bX\b|十字/.test(src)) return "X";
  if (src.includes("直式") || src.includes("每支3米") || src.includes("密閉式") || src.includes("橫桿")) {
    return "直式";
  }
  return "直式";
}

function matchMaterialGroup(itemMaterial: string, filterMaterial: string): boolean {
  if (!filterMaterial) return true;
  if (filterMaterial === "鐵製") {
    return itemMaterial === "鐵製" || itemMaterial === "黑鐵製";
  }
  return itemMaterial === filterMaterial;
}

export function InventoryPanel({
  selectedSku,
  onSelectInventoryItem,
  onOpenStockAction,
  refreshSignal,
}: InventoryPanelProps) {
  const [viewMode, setViewMode] = useState<"list" | "matrix">("list");
  const [q, setQ] = useState("");
  const [siteFilter, setSiteFilter] = useState<SiteCode | "">("");
  const [alertOnly, setAlertOnly] = useState(false);

  // 矩陣篩選條件
  const [matrixNature, setMatrixNature] = useState<"線槽" | "線架">("線槽");
  const [matrixMaterial, setMatrixMaterial] = useState<string>("鋁製");
  const [matrixThickness, setMatrixThickness] = useState<string>("");
  const [matrixSite, setMatrixSite] = useState<SiteCode | "">("");

  const [items, setItems] = useState<ActiveInventoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");

  const fetchInventory = useCallback(async () => {
    setLoading(true);
    setErrorMsg("");
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set("q", q.trim());
      if (siteFilter) params.set("site", siteFilter);
      if (alertOnly) params.set("alertOnly", "true");

      // 套用個人設定的性質順序與隱藏項目
      try {
        const raw = window.localStorage.getItem(NATURE_PREFS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as { order?: string[]; hidden?: string[] };
          if (Array.isArray(parsed.order) && parsed.order.length > 0) {
            params.set("natureOrder", parsed.order.join(","));
          }
          if (Array.isArray(parsed.hidden) && parsed.hidden.length > 0) {
            params.set("hiddenNatures", parsed.hidden.join(","));
          }
        }
      } catch {
        // ignore
      }

      const res = await fetch(`/api/inventory?${params.toString()}`, { cache: "no-store" });
      const json = (await res.json()) as { items?: ActiveInventoryItem[]; error?: string };
      if (!res.ok) {
        setErrorMsg(json.error || "讀取庫存失敗");
        setItems([]);
        return;
      }
      setItems(json.items ?? []);
    } catch {
      setErrorMsg("連線失敗");
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [q, siteFilter, alertOnly]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchInventory();
    }, 150);
    return () => clearTimeout(timer);
  }, [fetchInventory, refreshSignal]);

  const alertCount = useMemo(
    () => items.filter((i) => i.alert_level !== "ok").length,
    [items]
  );

  // 矩陣資料聚合
  const matrixData = useMemo(() => {
    const filtered = items.filter((item) => {
      if (item.nature !== matrixNature) return false;
      if (!matchMaterialGroup(item.material, matrixMaterial)) return false;
      if (matrixThickness && item.body_thickness !== matrixThickness) return false;
      return true;
    });

    const widthSet = new Set<string>(DEFAULT_WIDTHS);
    const cellMap = new Map<string, ActiveInventoryItem[]>();

    for (const item of filtered) {
      const w = item.w1_label || "其他";
      widthSet.add(w);
      const form = classifyForm(item.form_type, item.spec_summary);
      const key = `${w}__${form}`;
      const list = cellMap.get(key) ?? [];
      list.push(item);
      cellMap.set(key, list);
    }

    const widths = Array.from(widthSet).sort((a, b) => {
      const na = parseInt(a, 10);
      const nb = parseInt(b, 10);
      if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
      return a.localeCompare(b, "en");
    });

    return { widths, cellMap };
  }, [items, matrixNature, matrixMaterial, matrixThickness]);

  const getSiteQty = (item: ActiveInventoryItem, site: SiteCode | "") => {
    if (site === "JS1") return item.js1_qty;
    if (site === "JSH") return item.jsh_qty;
    if (site === "W3") return item.w3_qty;
    return item.available_qty;
  };

  return (
    <div className="space-y-3">
      {/* 頂部工具列 */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜尋編號或規格"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-1.5 pl-8 pr-3 text-xs text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
            />
          </div>

          {/* 視圖切換 */}
          <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("list")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
                viewMode === "list"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <LayoutList className="h-3.5 w-3.5" />
              清單
            </button>
            <button
              type="button"
              onClick={() => setViewMode("matrix")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
                viewMode === "matrix"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <Grid3X3 className="h-3.5 w-3.5" />
              矩陣
            </button>
          </div>

          <button
            type="button"
            onClick={() => void fetchInventory()}
            aria-label="重新整理"
            className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={() => onOpenStockAction()}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
          >
            <Plus className="h-3.5 w-3.5" />
            入出庫
          </button>
        </div>

        {/* 篩選列 */}
        {viewMode === "list" ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              {(["", "JS1", "JSH", "W3"] as (SiteCode | "")[]).map((s) => (
                <button
                  key={s || "ALL"}
                  type="button"
                  onClick={() => setSiteFilter(s)}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                    siteFilter === s
                      ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                  }`}
                >
                  {s ? SITE_LABELS[s] : "全部"}
                </button>
              ))}

              <button
                type="button"
                onClick={() => setAlertOnly((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  alertOnly
                    ? "border-[var(--error)] bg-[var(--error)] text-white"
                    : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                }`}
              >
                <AlertTriangle className="h-3 w-3" />
                低庫存 ({alertCount})
              </button>
            </div>
            <span className="text-[11px] font-mono text-[var(--muted-foreground)]">
              活躍 {items.length} 筆
            </span>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--background)] p-0.5">
              {(["線槽", "線架"] as const).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setMatrixNature(n)}
                  className={`rounded px-2.5 py-1 text-xs font-medium ${
                    matrixNature === n
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "text-[var(--muted-foreground)]"
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>

            <select
              value={matrixMaterial}
              onChange={(e) => setMatrixMaterial(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-xs"
            >
              <option value="鋁製">鋁製</option>
              <option value="鐵製">鐵製</option>
              <option value="鍍鋅製">鍍鋅製</option>
              <option value="不鏽鋼製">不鏽鋼製</option>
            </select>

            <select
              value={matrixThickness}
              onChange={(e) => setMatrixThickness(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-xs"
            >
              <option value="">全部厚度</option>
              <option value="1.2t">1.2t</option>
              <option value="1.5t">1.5t</option>
              <option value="1.6t">1.6t</option>
              <option value="2.0t">2.0t</option>
              <option value="3.0t">3.0t</option>
            </select>

            <select
              value={matrixSite}
              onChange={(e) => setMatrixSite(e.target.value as SiteCode | "")}
              className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-xs"
            >
              <option value="">全廠可用</option>
              <option value="JS1">JS1</option>
              <option value="JSH">JSH</option>
              <option value="W3">倉庫</option>
            </select>
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-[var(--error)] bg-red-50 px-4 py-2.5 text-xs text-[var(--error)]">
          {errorMsg}
        </div>
      )}

      {/* 內容區 */}
      {loading ? (
        <div className="flex items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--card)] py-14 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          載入中...
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--card)] py-14 text-xs text-[var(--muted-foreground)]">
          <Package className="h-7 w-7 opacity-40" />
          <span>尚無在庫品項</span>
          <button
            type="button"
            onClick={() => onOpenStockAction()}
            className="mt-1 inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
          >
            <Plus className="h-3.5 w-3.5" />
            首次入庫
          </button>
        </div>
      ) : viewMode === "list" ? (
        <>
          {/* 電腦端清單表格 */}
          <div className="hidden md:block overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--card)]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                  <th className="px-3 py-2.5 font-semibold">產品編號</th>
                  <th className="px-3 py-2.5 font-semibold">規格組合</th>
                  <th className="px-2.5 py-2.5 text-right font-semibold">JS1</th>
                  <th className="px-2.5 py-2.5 text-right font-semibold">JSH</th>
                  <th className="px-2.5 py-2.5 text-right font-semibold">倉庫</th>
                  <th className="px-2.5 py-2.5 text-right font-semibold">預扣</th>
                  <th className="px-2.5 py-2.5 text-right font-semibold">排單</th>
                  <th className="px-2.5 py-2.5 text-right font-semibold">可用</th>
                  <th className="px-2.5 py-2.5 text-center font-semibold">燈號</th>
                  <th className="px-2.5 py-2.5 text-right font-semibold">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {items.map((item) => {
                  const selected = selectedSku === item.sku;
                  return (
                    <tr
                      key={item.sku}
                      onClick={() => onSelectInventoryItem(item)}
                      className={`cursor-pointer transition-colors ${
                        selected ? "bg-[var(--site-js1-bg)]" : "hover:bg-[var(--secondary)]/60"
                      }`}
                    >
                      <td className="px-3 py-2.5 font-mono font-bold text-[var(--foreground)] whitespace-nowrap">
                        <div>{item.sku}</div>
                        <span className="text-[10px] font-normal text-[var(--muted-foreground)]">
                          {item.nature}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-[var(--foreground)] max-w-xs truncate">
                        {item.spec_summary}
                      </td>
                      <td className="px-2.5 py-2.5 text-right font-mono font-semibold">
                        <div className={item.js1_qty < 0 ? "font-bold text-[var(--error)]" : ""}>
                          {item.js1_qty}
                        </div>
                        {(item.js1_sched_qty ?? 0) > 0 && (
                          <div className="text-[10px] font-normal text-[var(--primary)]">
                            排 +{item.js1_sched_qty}
                          </div>
                        )}
                      </td>
                      <td className="px-2.5 py-2.5 text-right font-mono font-semibold">
                        <div className={item.jsh_qty < 0 ? "font-bold text-[var(--error)]" : ""}>
                          {item.jsh_qty}
                        </div>
                        {(item.jsh_sched_qty ?? 0) > 0 && (
                          <div className="text-[10px] font-normal text-[var(--primary)]">
                            排 +{item.jsh_sched_qty}
                          </div>
                        )}
                      </td>
                      <td
                        className={`px-2.5 py-2.5 text-right font-mono font-semibold ${
                          item.w3_qty < 0 ? "font-bold text-[var(--error)]" : ""
                        }`}
                      >
                        {item.w3_qty}
                      </td>
                      <td className="px-2.5 py-2.5 text-right font-mono text-[var(--warning)]">
                        {item.reserved_qty > 0 ? item.reserved_qty : "-"}
                      </td>
                      <td className="px-2.5 py-2.5 text-right font-mono text-[var(--primary)]">
                        {(item.in_transit_qty ?? 0) > 0 ? `+${item.in_transit_qty}` : "-"}
                      </td>
                      <td
                        className={`px-2.5 py-2.5 text-right font-mono font-bold ${
                          item.available_qty < 0
                            ? "text-[var(--error)]"
                            : "text-[var(--foreground)]"
                        }`}
                      >
                        {item.available_qty}
                      </td>
                      <td className="px-2.5 py-2.5 text-center">
                        <span
                          className={`inline-block h-2.5 w-2.5 rounded-full ${
                            item.alert_level === "red"
                              ? "bg-[var(--error)]"
                              : item.alert_level === "yellow"
                              ? "bg-[var(--warning)]"
                              : "bg-[var(--success)]"
                          }`}
                          title={
                            item.alert_level === "red"
                              ? "低於安全庫存"
                              : item.alert_level === "yellow"
                              ? "扣除預扣後低於安全庫存"
                              : "正常"
                          }
                        />
                      </td>
                      <td className="px-2.5 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenStockAction(item.sku, item.spec_summary);
                          }}
                          className="rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px] font-medium hover:bg-[var(--secondary)]"
                        >
                          異動
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* 手機端簡潔卡片 */}
          <div className="md:hidden space-y-2">
            {items.map((item) => {
              const selected = selectedSku === item.sku;
              return (
                <div
                  key={item.sku}
                  data-keep-selection="true"
                  onClick={() => onSelectInventoryItem(item)}
                  className={`rounded-xl border p-3 space-y-2 transition-colors ${
                    selected
                      ? "border-[var(--primary)] bg-[var(--site-js1-bg)]"
                      : "border-[var(--border)] bg-[var(--card)]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`inline-block h-2 w-2 rounded-full ${
                            item.alert_level === "red"
                              ? "bg-[var(--error)]"
                              : item.alert_level === "yellow"
                              ? "bg-[var(--warning)]"
                              : "bg-[var(--success)]"
                          }`}
                        />
                        <span className="font-mono text-sm font-bold text-[var(--foreground)]">
                          {item.sku}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-[var(--secondary-foreground)] line-clamp-1">
                        {item.spec_summary}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenStockAction(item.sku, item.spec_summary);
                      }}
                      className="shrink-0 rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-[11px] font-semibold"
                    >
                      異動
                    </button>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5 text-center text-[11px]">
                    <div className="rounded border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] py-1">
                      <div className="text-[10px] text-[var(--site-js1-text)]">JS1</div>
                      <div
                        className={`font-mono font-bold ${
                          item.js1_qty < 0 ? "text-[var(--error)]" : ""
                        }`}
                      >
                        {item.js1_qty}
                      </div>
                    </div>
                    <div className="rounded border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] py-1">
                      <div className="text-[10px] text-[var(--site-jsh-text)]">JSH</div>
                      <div
                        className={`font-mono font-bold ${
                          item.jsh_qty < 0 ? "text-[var(--error)]" : ""
                        }`}
                      >
                        {item.jsh_qty}
                      </div>
                    </div>
                    <div className="rounded border border-[var(--site-w3-border)] bg-[var(--site-w3-bg)] py-1">
                      <div className="text-[10px] text-[var(--site-w3-text)]">倉庫</div>
                      <div
                        className={`font-mono font-bold ${
                          item.w3_qty < 0 ? "text-[var(--error)]" : ""
                        }`}
                      >
                        {item.w3_qty}
                      </div>
                    </div>
                    <div className="rounded border border-[var(--border)] bg-[var(--secondary)] py-1">
                      <div className="text-[10px] text-[var(--muted-foreground)]">可用</div>
                      <div
                        className={`font-mono font-bold ${
                          item.available_qty < 0 ? "text-[var(--error)]" : ""
                        }`}
                      >
                        {item.available_qty}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        /* 2D 矩陣總覽 */
        <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--card)]">
          <table className="w-full text-center text-xs">
            <thead>
              <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                <th className="sticky left-0 z-10 bg-[var(--secondary)] px-3 py-2.5 text-left font-semibold">
                  寬度 \ 型式
                </th>
                {MATRIX_FORMS.map((f) => (
                  <th key={f} className="px-2.5 py-2.5 font-semibold">
                    {f}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {matrixData.widths.map((w) => (
                <tr key={w} className="hover:bg-[var(--secondary)]/40">
                  <td className="sticky left-0 z-10 bg-[var(--card)] px-3 py-2 text-left font-mono font-bold text-[var(--foreground)] border-r border-[var(--border)]">
                    {w}
                  </td>
                  {MATRIX_FORMS.map((f) => {
                    const list = matrixData.cellMap.get(`${w}__${f}`) ?? [];
                    if (list.length === 0) {
                      return (
                        <td
                          key={f}
                          className="px-2 py-2 text-[var(--muted-foreground)]/40"
                        >
                          -
                        </td>
                      );
                    }
                    const sum = list.reduce((acc, it) => acc + getSiteQty(it, matrixSite), 0);
                    const hasRed = list.some((it) => it.alert_level === "red");
                    const hasYellow = list.some((it) => it.alert_level === "yellow");
                    return (
                      <td key={f} className="p-1">
                        <button
                          type="button"
                          onClick={() => onSelectInventoryItem(list[0])}
                          title={list.map((i) => `${i.sku}: ${getSiteQty(i, matrixSite)}`).join("\n")}
                          className={`w-full rounded-md border px-2 py-1.5 font-mono font-bold transition-colors ${
                            hasRed
                              ? "border-[var(--error)] bg-red-50 text-[var(--error)]"
                              : hasYellow
                              ? "border-[var(--warning)] bg-amber-50 text-[var(--warning)]"
                              : "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--foreground)] hover:border-[var(--primary)]"
                          }`}
                        >
                          {sum}
                          {list.length > 1 && (
                            <span className="ml-0.5 text-[10px] font-normal opacity-70">
                              ({list.length})
                            </span>
                          )}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
