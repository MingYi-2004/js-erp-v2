"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Search,
  Plus,
  LayoutList,
  Grid3X3,
  Wrench,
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

const MATRIX_FORMS = ["直式", "L", "T", "U", "D", "X", "45L", "45U", "45D"] as const;
const BASE_WIDTHS = ["50W", "100W", "150W", "200W", "300W", "400W"];
const MATERIAL_OPTIONS = ["鋁製", "鐵製", "鍍鋅製", "不鏽鋼製", "銅製", "其他"] as const;
const MAIN_NATURES = ["線架", "線槽", "燈槽"] as const;

interface InventoryPanelProps {
  selectedSku: string | null;
  canStockTx?: boolean;
  onSelectInventoryItem: (item: ActiveInventoryItem) => void;
  onOpenStockAction: (sku?: string, spec?: string) => void;
  refreshSignal: number;
}

/** 嚴格 0→9 再 A→Z 排列 */
function compareSkuAsc(a: string, b: string): number {
  const ua = (a || "").toUpperCase();
  const ub = (b || "").toUpperCase();
  if (ua < ub) return -1;
  if (ua > ub) return 1;
  return 0;
}

function parseNumericPrefix(label: string): number {
  const m = /\d+/.exec(label || "");
  return m ? Number.parseInt(m[0], 10) : Number.MAX_SAFE_INTEGER;
}

function classifyForm(formType: string, specSummary: string): string {
  const src = `${formType} ${specSummary}`.toUpperCase();
  if (src.includes("45L") || src.includes("45°L")) return "45L";
  if (src.includes("45U") || src.includes("45°U")) return "45U";
  if (src.includes("45D") || src.includes("45°D")) return "45D";
  if (/\bL\b|水平90°L|90°L|水平L/.test(src)) return "L";
  if (/\bT\b|水平T/.test(src)) return "T";
  if (/\bU\b|垂直90°U|90°U|垂直上/.test(src)) return "U";
  if (/\bD\b|垂直90°D|90°D|垂直下/.test(src)) return "D";
  if (/\bX\b|十字|水平X/.test(src)) return "X";
  return "直式";
}

function matchMaterialGroup(itemMaterial: string, filterMaterial: string): boolean {
  if (!filterMaterial) return true;
  if (filterMaterial === "鐵製") {
    return itemMaterial === "鐵製" || itemMaterial === "黑鐵製";
  }
  if (filterMaterial === "其他") {
    return !["鋁製", "鐵製", "黑鐵製", "鍍鋅製", "不鏽鋼製", "銅製"].includes(itemMaterial);
  }
  return itemMaterial === filterMaterial;
}

function isAccessoryItem(item: ActiveInventoryItem): boolean {
  if (item.attribute === "配件") return true;
  if (!MAIN_NATURES.includes(item.nature as (typeof MAIN_NATURES)[number])) return true;
  return false;
}

function classifyAccessoryBucket(item: ActiveInventoryItem): "線架" | "線槽" | "燈槽" | "其他" {
  const hay = `${item.nature} ${item.spec_summary}`;
  if (item.nature === "線架" || hay.includes("線架")) return "線架";
  if (item.nature === "線槽" || hay.includes("線槽")) return "線槽";
  if (item.nature === "燈槽" || hay.includes("燈槽")) return "燈槽";
  return "其他";
}

export function InventoryPanel({
  selectedSku,
  canStockTx = true,
  onSelectInventoryItem,
  onOpenStockAction,
  refreshSignal,
}: InventoryPanelProps) {
  const [viewMode, setViewMode] = useState<"list" | "matrix" | "accessories">("list");
  const [q, setQ] = useState("");
  const [siteFilter, setSiteFilter] = useState<SiteCode | "">("");
  const [alertOnly, setAlertOnly] = useState(false);

  // 矩陣篩選條件（取消厚度下拉，直接展開所有厚度；新增高度快篩）
  const [matrixNature, setMatrixNature] = useState<"線架" | "線槽" | "燈槽">("線架");
  const [matrixMaterial, setMatrixMaterial] = useState<string>("鋁製");
  const [matrixHeight, setMatrixHeight] = useState<string>("");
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

  // 分離：主體與彎頭（線架 / 線槽 / 燈槽）vs 獨立配件視角（搭配線架 / 線槽 / 燈槽 / 其他）
  const mainSections = useMemo(() => {
    const nonAcc = items.filter((i) => !isAccessoryItem(i));
    return MAIN_NATURES.map((nature) => ({
      title: nature,
      rows: nonAcc
        .filter((i) => i.nature === nature)
        .sort((a, b) => compareSkuAsc(a.sku, b.sku)),
    }));
  }, [items]);

  const accessoryItems = useMemo(
    () => items.filter((i) => isAccessoryItem(i)),
    [items]
  );

  const accessorySections = useMemo(() => {
    const buckets: Array<{ key: "線架" | "線槽" | "燈槽" | "其他"; title: string }> = [
      { key: "線架", title: "搭配線架" },
      { key: "線槽", title: "搭配線槽" },
      { key: "燈槽", title: "搭配燈槽" },
      { key: "其他", title: "其他 / 通用配件" },
    ];
    return buckets.map((b) => ({
      title: b.title,
      rows: accessoryItems
        .filter((i) => classifyAccessoryBucket(i) === b.key)
        .sort((a, bItem) => compareSkuAsc(a.sku, bItem.sku)),
    }));
  }, [accessoryItems]);

  // 矩陣可用高度快篩選項（動態依該性質＋材質實際存在的高度）
  const matrixBaseItems = useMemo(
    () =>
      items.filter((item) => {
        if (isAccessoryItem(item)) return false;
        if (item.nature !== matrixNature) return false;
        if (!matchMaterialGroup(item.material, matrixMaterial)) return false;
        return true;
      }),
    [items, matrixNature, matrixMaterial]
  );

  const availableHeights = useMemo(() => {
    const set = new Set<string>();
    for (const it of matrixBaseItems) {
      if (it.h_label) set.add(it.h_label);
    }
    return Array.from(set).sort((a, b) => parseNumericPrefix(a) - parseNumericPrefix(b));
  }, [matrixBaseItems]);

  // 若切換性質／材質後原高度不存在，自動回到全部高度
  useEffect(() => {
    if (matrixHeight && !availableHeights.includes(matrixHeight)) {
      setMatrixHeight("");
    }
  }, [availableHeights, matrixHeight]);

  // 四維展開矩陣聚合：列 = 寬×高（預設 50W~400W，>400W 有資料才補列），欄 = 型式，格內展開所有厚度
  const matrixData = useMemo(() => {
    const filtered = matrixHeight
      ? matrixBaseItems.filter((it) => it.h_label === matrixHeight)
      : matrixBaseItems;

    // 依寬度分組有哪些實際高度
    const widthToHeights = new Map<string, Set<string>>();
    const cellMap = new Map<string, ActiveInventoryItem[]>();

    for (const item of filtered) {
      const w = item.w1_label || "其他";
      const h = item.h_label || "";
      if (!widthToHeights.has(w)) widthToHeights.set(w, new Set());
      widthToHeights.get(w)!.add(h);

      const form = classifyForm(item.form_type, item.spec_summary);
      const rowKey = `${w}__${h}`;
      const cellKey = `${rowKey}__${form}`;
      const list = cellMap.get(cellKey) ?? [];
      list.push(item);
      cellMap.set(cellKey, list);
    }

    // 決定要顯示的寬度：固定 50W~400W，超過 400W 僅有實際資料才加入
    const allWidths = new Set<string>(BASE_WIDTHS);
    for (const w of widthToHeights.keys()) {
      allWidths.add(w);
    }

    const sortedWidths = Array.from(allWidths).sort((a, b) => {
      const na = parseNumericPrefix(a);
      const nb = parseNumericPrefix(b);
      if (na !== nb) return na - nb;
      return a.localeCompare(b, "en");
    });

    const rows: Array<{ key: string; label: string; width: string; height: string }> = [];
    for (const w of sortedWidths) {
      const hSet = widthToHeights.get(w);
      if (!hSet || hSet.size === 0) {
        // 僅對 50W~400W 顯示空白參考列
        if (BASE_WIDTHS.includes(w)) {
          rows.push({
            key: `${w}__`,
            label: matrixHeight ? `${w}×${matrixHeight}` : w,
            width: w,
            height: "",
          });
        }
      } else {
        const sortedH = Array.from(hSet).sort(
          (a, b) => parseNumericPrefix(a) - parseNumericPrefix(b)
        );
        for (const h of sortedH) {
          rows.push({
            key: `${w}__${h}`,
            label: h ? `${w}×${h}` : w,
            width: w,
            height: h,
          });
        }
      }
    }

    return { rows, cellMap };
  }, [matrixBaseItems, matrixHeight]);

  const getSiteQty = (item: ActiveInventoryItem, site: SiteCode | "") => {
    if (site === "JS1") return item.js1_qty;
    if (site === "JSH") return item.jsh_qty;
    if (site === "W3") return item.w3_qty;
    return item.available_qty;
  };

  const renderSectionCard = (title: string, rows: ActiveInventoryItem[]) => (
    <div
      key={title}
      className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden"
    >
      <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-xs">
        <span className="font-bold text-[var(--foreground)]">{title}</span>
        <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
          {rows.length} 筆
        </span>
      </div>

      {rows.length === 0 ? (
        <div className="py-5 text-center text-xs text-[var(--muted-foreground)]">
          尚無在庫品項
        </div>
      ) : (
        <>
          {/* 電腦端固定欄寬表格（上下所有分區像素級對齊） */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full table-fixed text-left text-xs">
              <colgroup>
                <col className="w-[140px]" />
                <col />
                <col className="w-[62px]" />
                <col className="w-[62px]" />
                <col className="w-[58px]" />
                <col className="w-[54px]" />
                <col className="w-[54px]" />
                <col className="w-[60px]" />
                <col className="w-[46px]" />
                <col className="w-[62px]" />
              </colgroup>
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]">
                  <th className="px-3 py-2 font-semibold">產品編號</th>
                  <th className="px-3 py-2 font-semibold">規格組合</th>
                  <th className="px-2 py-2 text-right font-semibold">JS1</th>
                  <th className="px-2 py-2 text-right font-semibold">JSH</th>
                  <th className="px-2 py-2 text-right font-semibold">倉庫</th>
                  <th className="px-2 py-2 text-right font-semibold">預扣</th>
                  <th className="px-2 py-2 text-right font-semibold">排單</th>
                  <th className="px-2 py-2 text-right font-semibold">可用</th>
                  <th className="px-2 py-2 text-center font-semibold">燈號</th>
                  <th className="px-2 py-2 text-center font-semibold">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {rows.map((item) => {
                  const selected = selectedSku === item.sku;
                  return (
                    <tr
                      key={item.sku}
                      onClick={() => onSelectInventoryItem(item)}
                      className={`cursor-pointer transition-colors ${
                        selected ? "bg-[var(--site-js1-bg)]" : "hover:bg-[var(--secondary)]/60"
                      }`}
                    >
                      <td className="px-3 py-2.5 font-mono font-bold text-[var(--foreground)] truncate">
                        {item.sku}
                      </td>
                      <td className="px-3 py-2.5 text-[var(--foreground)] truncate">
                        {item.spec_summary}
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono font-semibold">
                        <div className={item.js1_qty < 0 ? "font-bold text-[var(--error)]" : ""}>
                          {item.js1_qty}
                        </div>
                        {(item.js1_sched_qty ?? 0) > 0 && (
                          <div className="text-[10px] font-normal text-[var(--primary)]">
                            排 +{item.js1_sched_qty}
                          </div>
                        )}
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono font-semibold">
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
                        className={`px-2 py-2.5 text-right font-mono font-semibold ${
                          item.w3_qty < 0 ? "font-bold text-[var(--error)]" : ""
                        }`}
                      >
                        {item.w3_qty}
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono text-[var(--warning)]">
                        {item.reserved_qty > 0 ? item.reserved_qty : "-"}
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono text-[var(--primary)]">
                        {(item.in_transit_qty ?? 0) > 0 ? `+${item.in_transit_qty}` : "-"}
                      </td>
                      <td
                        className={`px-2 py-2.5 text-right font-mono font-bold ${
                          item.available_qty < 0
                            ? "text-[var(--error)]"
                            : "text-[var(--foreground)]"
                        }`}
                      >
                        {item.available_qty}
                      </td>
                      <td className="px-2 py-2.5 text-center">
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
                      <td className="px-2 py-2.5 text-center">
                        {canStockTx ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenStockAction(item.sku, item.spec_summary);
                            }}
                            className="whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px] font-medium hover:bg-[var(--secondary)]"
                          >
                            異動
                          </button>
                        ) : (
                          <span className="text-[10px] text-[var(--muted-foreground)]">-</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* 手機端簡潔卡片 */}
          <div className="md:hidden p-2.5 space-y-2">
            {rows.map((item) => {
              const selected = selectedSku === item.sku;
              return (
                <div
                  key={item.sku}
                  data-keep-selection="true"
                  onClick={() => onSelectInventoryItem(item)}
                  className={`rounded-xl border p-2.5 space-y-2 transition-colors ${
                    selected
                      ? "border-[var(--primary)] bg-[var(--site-js1-bg)]"
                      : "border-[var(--border)] bg-[var(--background)]"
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
                        <span className="font-mono text-xs font-bold text-[var(--foreground)]">
                          {item.sku}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-[var(--secondary-foreground)] line-clamp-1">
                        {item.spec_summary}
                      </p>
                    </div>
                    {canStockTx && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenStockAction(item.sku, item.spec_summary);
                        }}
                        className="shrink-0 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-semibold"
                      >
                        異動
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-4 gap-1.5 text-center text-[11px]">
                    <div className="rounded border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] py-1">
                      <div className="text-[10px] text-[var(--site-js1-text)]">JS1</div>
                      <div className={`font-mono font-bold ${item.js1_qty < 0 ? "text-[var(--error)]" : ""}`}>
                        {item.js1_qty}
                      </div>
                    </div>
                    <div className="rounded border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] py-1">
                      <div className="text-[10px] text-[var(--site-jsh-text)]">JSH</div>
                      <div className={`font-mono font-bold ${item.jsh_qty < 0 ? "text-[var(--error)]" : ""}`}>
                        {item.jsh_qty}
                      </div>
                    </div>
                    <div className="rounded border border-[var(--site-w3-border)] bg-[var(--site-w3-bg)] py-1">
                      <div className="text-[10px] text-[var(--site-w3-text)]">倉庫</div>
                      <div className={`font-mono font-bold ${item.w3_qty < 0 ? "text-[var(--error)]" : ""}`}>
                        {item.w3_qty}
                      </div>
                    </div>
                    <div className="rounded border border-[var(--border)] bg-[var(--secondary)] py-1">
                      <div className="text-[10px] text-[var(--muted-foreground)]">可用</div>
                      <div className={`font-mono font-bold ${item.available_qty < 0 ? "text-[var(--error)]" : ""}`}>
                        {item.available_qty}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );

  return (
    <div className="space-y-3">
      {/* 頂部工具列 */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 space-y-2.5">
        <div className="flex flex-col md:flex-row md:flex-wrap md:items-center gap-2">
          {/* 手機第 1 排：搜尋欄 + 重整 + 入出庫；電腦維持單排原順序 */}
          <div className="flex items-center gap-1.5 md:contents">
            <div className="relative flex-1 min-w-0 md:min-w-[180px] md:order-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜尋編號或規格"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-1.5 pl-8 pr-2.5 text-xs text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => void fetchInventory()}
              aria-label="重新整理"
              className="shrink-0 rounded-lg border border-[var(--border)] bg-[var(--background)] p-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)] md:order-3"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>

            {canStockTx && (
              <button
                type="button"
                onClick={() => onOpenStockAction()}
                className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 md:px-3 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] md:order-4"
              >
                <Plus className="h-3.5 w-3.5" />
                入出庫
              </button>
            )}
          </div>

          {/* 視圖切換：清單 / 矩陣 / 配件（手機第 2 排、電腦接在搜尋後） */}
          <div className="inline-flex self-start rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 md:order-2">
            <button
              type="button"
              onClick={() => setViewMode("list")}
              className={`whitespace-nowrap inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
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
              className={`whitespace-nowrap inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
                viewMode === "matrix"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <Grid3X3 className="h-3.5 w-3.5" />
              矩陣
            </button>
            <button
              type="button"
              onClick={() => setViewMode("accessories")}
              className={`whitespace-nowrap inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
                viewMode === "accessories"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <Wrench className="h-3.5 w-3.5" />
              配件 ({accessoryItems.length})
            </button>
          </div>
        </div>

        {/* 篩選列 */}
        {viewMode !== "matrix" ? (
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
          <div className="space-y-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              {/* 線架 / 線槽 / 燈槽 切換 */}
              <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--background)] p-0.5">
                {MAIN_NATURES.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setMatrixNature(n)}
                    className={`rounded px-2.5 py-1 text-xs font-bold ${
                      matrixNature === n
                        ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>

              {/* 材質切換（依公司標準順序：鋁>鐵>鍍鋅>不鏽鋼>銅>其他） */}
              <select
                value={matrixMaterial}
                onChange={(e) => setMatrixMaterial(e.target.value)}
                className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-xs font-medium"
              >
                {MATERIAL_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>

              {/* 廠區切換 */}
              <select
                value={matrixSite}
                onChange={(e) => setMatrixSite(e.target.value as SiteCode | "")}
                className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-xs font-medium"
              >
                <option value="">全廠可用</option>
                <option value="JS1">JS1</option>
                <option value="JSH">JSH</option>
                <option value="W3">倉庫</option>
              </select>

              {/* 動態高度快篩 */}
              {availableHeights.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 ml-auto">
                  <button
                    type="button"
                    onClick={() => setMatrixHeight("")}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      matrixHeight === ""
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]"
                    }`}
                  >
                    全部高度
                  </button>
                  {availableHeights.map((h) => (
                    <button
                      key={h}
                      type="button"
                      onClick={() => setMatrixHeight(h)}
                      className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium ${
                        matrixHeight === h
                          ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]"
                      }`}
                    >
                      {h}
                    </button>
                  ))}
                </div>
              )}
            </div>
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
        <div className="space-y-3">
          {mainSections.map((sec) => renderSectionCard(sec.title, sec.rows))}
        </div>
      ) : viewMode === "accessories" ? (
        <div className="space-y-3">
          {accessorySections.map((sec) => renderSectionCard(sec.title, sec.rows))}
        </div>
      ) : (
        /* 四維展開矩陣：寬×高 × 型式（格內直接展開所有厚度數量，預設至 400W，>400W 有料才補列） */
        <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--card)]">
          <table className="w-full text-center text-xs">
            <thead>
              <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                <th className="sticky left-0 z-10 min-w-[104px] bg-[var(--secondary)] px-3 py-2.5 text-left font-semibold border-r border-[var(--border)]">
                  寬×高 \ 型式
                </th>
                {MATRIX_FORMS.map((f) => (
                  <th key={f} className="min-w-[78px] px-2 py-2.5 font-semibold">
                    {f}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {matrixData.rows.map((row) => (
                <tr key={row.key} className="hover:bg-[var(--secondary)]/35">
                  <td className="sticky left-0 z-10 bg-[var(--card)] px-3 py-2 text-left font-mono font-bold text-[var(--foreground)] border-r border-[var(--border)] whitespace-nowrap">
                    {row.label}
                  </td>
                  {MATRIX_FORMS.map((f) => {
                    const list = matrixData.cellMap.get(`${row.key}__${f}`) ?? [];
                    if (list.length === 0) {
                      return (
                        <td
                          key={f}
                          className="px-2 py-2 text-[var(--muted-foreground)]/35"
                        >
                          -
                        </td>
                      );
                    }
                    // 直接展開該格所有厚度與對應數量
                    const sortedByThick = [...list].sort(
                      (a, b) =>
                        parseFloat(a.body_thickness || "99") -
                        parseFloat(b.body_thickness || "99")
                    );
                    return (
                      <td key={f} className="p-1 align-top">
                        <div className="space-y-1">
                          {sortedByThick.map((it) => {
                            const qtyVal = getSiteQty(it, matrixSite);
                            const isSelected = selectedSku === it.sku;
                            const isNeg = qtyVal < 0;
                            const thickLabel = it.body_thickness || "-";
                            return (
                              <button
                                key={it.sku}
                                type="button"
                                onClick={() => onSelectInventoryItem(it)}
                                title={`${it.sku} · ${it.spec_summary}`}
                                className={`w-full flex items-center justify-between gap-1 rounded border px-1.5 py-1 font-mono text-[11px] transition-colors ${
                                  isSelected
                                    ? "border-[var(--primary)] bg-[var(--site-js1-bg)]"
                                    : "border-[var(--border)] bg-[var(--background)] hover:border-[var(--primary)]"
                                }`}
                              >
                                <span className="text-[10px] text-[var(--muted-foreground)]">
                                  {thickLabel}
                                </span>
                                <strong
                                  className={
                                    isNeg
                                      ? "text-[var(--error)]"
                                      : qtyVal > 0
                                      ? "text-[var(--success)]"
                                      : "text-[var(--foreground)]"
                                  }
                                >
                                  {qtyVal}
                                </strong>
                              </button>
                            );
                          })}
                        </div>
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
