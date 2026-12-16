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
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import {
  DEFAULT_SITES,
  getSiteBadgeClass,
  type ActiveInventoryItem,
  type SiteCode,
  type SiteItem,
} from "@/types/erp";

const MATRIX_FORMS = ["直式", "L", "T", "U", "D", "X", "45L", "45U", "45D"] as const;
const BASE_WIDTHS = ["50W", "100W", "150W", "200W", "300W", "400W"];
const MATERIAL_OPTIONS = ["鋁製", "鐵製", "鍍鋅製", "不鏽鋼製", "銅製", "其他"] as const;
const MAIN_NATURES = ["線架", "線槽", "燈槽"] as const;

interface InventoryPanelProps {
  selectedSku: string | null;
  canStockTx?: boolean;
  sites?: SiteItem[];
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
  sites,
  onSelectInventoryItem,
  onOpenStockAction,
  refreshSignal,
}: InventoryPanelProps) {
  const activeSites = useMemo(
    () => (sites && sites.length > 0 ? sites.filter((s) => s.is_active) : DEFAULT_SITES),
    [sites]
  );
  const [viewMode, setViewMode] = useState<"list" | "matrix" | "accessories">("list");
  const [q, setQ] = useState("");
  const [siteFilter, setSiteFilter] = useState<SiteCode | "">("");
  const [alertOnly, setAlertOnly] = useState(false);

  // 矩陣篩選條件（直接同時呈現線架／線槽／燈槽三大主體，各自可點擊縮放）
  const [matrixMaterial, setMatrixMaterial] = useState<string>("鋁製");
  const [matrixHeight, setMatrixHeight] = useState<string>("");
  const [matrixSite, setMatrixSite] = useState<SiteCode | "">("");

  // 各分區縮放狀態（清單、矩陣、配件皆支援點擊標頭縮放）
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const toggleSection = (key: string) => {
    setCollapsedSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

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

  // 矩陣可用高度快篩選項（依目前材質下三大主體實際存在的高度）
  const matrixMaterialItems = useMemo(
    () =>
      items.filter((item) => {
        if (isAccessoryItem(item)) return false;
        if (!MAIN_NATURES.includes(item.nature as (typeof MAIN_NATURES)[number])) return false;
        if (!matchMaterialGroup(item.material, matrixMaterial)) return false;
        return true;
      }),
    [items, matrixMaterial]
  );

  const availableHeights = useMemo(() => {
    const set = new Set<string>();
    for (const it of matrixMaterialItems) {
      if (it.h_label) set.add(it.h_label);
    }
    return Array.from(set).sort((a, b) => parseNumericPrefix(a) - parseNumericPrefix(b));
  }, [matrixMaterialItems]);

  useEffect(() => {
    if (matrixHeight && !availableHeights.includes(matrixHeight)) {
      setMatrixHeight("");
    }
  }, [availableHeights, matrixHeight]);

  // 三大主體各自聚合四維展開矩陣（若該主體無資料則標記 hasItems=false，精簡顯示 1 行）
  const matrixSections = useMemo(() => {
    return MAIN_NATURES.map((nature) => {
      const filtered = matrixMaterialItems.filter((it) => {
        if (it.nature !== nature) return false;
        if (matrixHeight && it.h_label !== matrixHeight) return false;
        return true;
      });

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

      return {
        nature,
        hasItems: filtered.length > 0,
        rows,
        cellMap,
      };
    });
  }, [matrixMaterialItems, matrixHeight]);

  const getSiteQty = (item: ActiveInventoryItem, site: SiteCode | "") => {
    if (!site) return item.available_qty;
    if (item.site_quantities && site in item.site_quantities) {
      return item.site_quantities[site] ?? 0;
    }
    if (site === "JS1") return item.js1_qty;
    if (site === "JSH") return item.jsh_qty;
    if (site === "W3") return item.w3_qty;
    return 0;
  };

  const renderSectionCard = (sectionKey: string, title: string, rows: ActiveInventoryItem[]) => {
    const isCollapsed = Boolean(collapsedSections[sectionKey]);
    return (
      <div
        key={sectionKey}
        className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden"
      >
        <button
          type="button"
          onClick={() => toggleSection(sectionKey)}
          className="w-full flex items-center justify-between border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-left text-xs hover:bg-[var(--sidebar)] transition-colors"
        >
          <span className="font-bold text-[var(--foreground)]">{title}</span>
          {isCollapsed ? (
            <ChevronRight className="h-4 w-4 text-[var(--muted-foreground)]" />
          ) : (
            <ChevronDown className="h-4 w-4 text-[var(--muted-foreground)]" />
          )}
        </button>

        {!isCollapsed &&
          (rows.length === 0 ? (
            <div className="py-4 text-center text-xs text-[var(--muted-foreground)]">
              尚無在庫品項
            </div>
          ) : (
            <>
          {/* 電腦端固定欄寬表格（動態支援任意數量廠房） */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full table-fixed text-left text-xs">
              <colgroup>
                <col className="w-[140px]" />
                <col />
                {activeSites.map((s) => (
                  <col key={s.code} className="w-[60px]" />
                ))}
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
                  {activeSites.map((s) => (
                    <th key={s.code} className="px-2 py-2 text-right font-semibold truncate">
                      {s.name}
                    </th>
                  ))}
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
                      {activeSites.map((s) => {
                        const qtyHere = getSiteQty(item, s.code);
                        const schedQty =
                          s.code === "JS1"
                            ? item.js1_sched_qty ?? 0
                            : s.code === "JSH"
                            ? item.jsh_sched_qty ?? 0
                            : 0;
                        return (
                          <td key={s.code} className="px-2 py-2.5 text-right font-mono font-semibold">
                            <div className={qtyHere < 0 ? "font-bold text-[var(--error)]" : ""}>
                              {qtyHere}
                            </div>
                            {schedQty > 0 && (
                              <div className="text-[10px] font-normal text-[var(--primary)]">
                                排 +{schedQty}
                              </div>
                            )}
                          </td>
                        );
                      })}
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
                  <div
                    className={`grid gap-1.5 text-center text-[11px] ${
                      activeSites.length <= 3 ? "grid-cols-4" : "grid-cols-3"
                    }`}
                  >
                    {activeSites.map((s) => {
                      const qtyHere = getSiteQty(item, s.code);
                      return (
                        <div
                          key={s.code}
                          className={`rounded border py-1 ${getSiteBadgeClass(s.code, activeSites)}`}
                        >
                          <div className="text-[10px] truncate px-1">{s.name}</div>
                          <div className={`font-mono font-bold ${qtyHere < 0 ? "text-[var(--error)]" : ""}`}>
                            {qtyHere}
                          </div>
                        </div>
                      );
                    })}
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
          ))}
      </div>
    );
  };

  const mobileListFilterValue = alertOnly ? "LOW" : siteFilter;

  return (
    <div className="space-y-2.5 md:space-y-3">
      {/* 頂部工具列（手機緊貼頂部固定＋背景遮罩不透字） */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 space-y-2 shadow-sm md:shadow-none">
        <div className="flex flex-col md:flex-row md:flex-wrap md:items-center gap-2">
          {/* 手機第 1 排：搜尋欄 + 入出庫；電腦維持單排原順序（重整鈕統一於頁首連線旁） */}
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

            {canStockTx && (
              <button
                type="button"
                onClick={() => onOpenStockAction()}
                className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 md:px-3 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] md:order-3"
              >
                <Plus className="h-3.5 w-3.5" />
                入出庫
              </button>
            )}
          </div>

          {/* 手機第 2 排：清單/矩陣/配件 + 右側直接放廠房與材質下拉（無第 3 排）；電腦維持原順序 */}
          <div className="flex items-center justify-between gap-1.5 md:contents">
            <div className="inline-flex shrink-0 rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 md:order-2">
              <button
                type="button"
                onClick={() => setViewMode("list")}
                className={`whitespace-nowrap inline-flex items-center gap-1 rounded-md px-1.5 md:px-2.5 py-1 text-[11px] md:text-xs font-medium ${
                  viewMode === "list"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                <LayoutList className="h-3 w-3 md:h-3.5 md:w-3.5" />
                清單
              </button>
              <button
                type="button"
                onClick={() => setViewMode("matrix")}
                className={`whitespace-nowrap inline-flex items-center gap-1 rounded-md px-1.5 md:px-2.5 py-1 text-[11px] md:text-xs font-medium ${
                  viewMode === "matrix"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                <Grid3X3 className="h-3 w-3 md:h-3.5 md:w-3.5" />
                矩陣
              </button>
              <button
                type="button"
                onClick={() => setViewMode("accessories")}
                className={`whitespace-nowrap inline-flex items-center gap-1 rounded-md px-1.5 md:px-2.5 py-1 text-[11px] md:text-xs font-medium ${
                  viewMode === "accessories"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                <Wrench className="h-3 w-3 md:h-3.5 md:w-3.5" />
                配件
              </button>
            </div>

            {viewMode !== "matrix" ? (
              <select
                value={mobileListFilterValue}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === "LOW") {
                    setAlertOnly(true);
                    setSiteFilter("");
                  } else {
                    setAlertOnly(false);
                    setSiteFilter(v as SiteCode | "");
                  }
                }}
                aria-label="篩選廠區或低庫存"
                className="md:hidden min-w-0 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px] font-medium text-[var(--foreground)]"
              >
                <option value="">全部</option>
                {activeSites.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.name}
                  </option>
                ))}
                <option value="LOW">低庫存 ({alertCount})</option>
              </select>
            ) : (
              <div className="md:hidden flex items-center gap-1 min-w-0 flex-1 justify-end">
                <select
                  value={matrixSite}
                  onChange={(e) => setMatrixSite(e.target.value as SiteCode | "")}
                  aria-label="矩陣廠區切換"
                  className="min-w-0 max-w-[92px] truncate rounded-lg border border-[var(--border)] bg-[var(--background)] px-1.5 py-1 text-[11px] font-medium text-[var(--foreground)]"
                >
                  <option value="">全廠可用</option>
                  {activeSites.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <select
                  value={matrixMaterial}
                  onChange={(e) => setMatrixMaterial(e.target.value)}
                  aria-label="矩陣材質切換"
                  className="min-w-0 max-w-[78px] truncate rounded-lg border border-[var(--border)] bg-[var(--background)] px-1.5 py-1 text-[11px] font-medium text-[var(--foreground)]"
                >
                  {MATERIAL_OPTIONS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </div>

        {/* 電腦版篩選列（手機版已整合至第 2 排，不再佔用第 3 排） */}
        {viewMode !== "matrix" ? (
          <div className="hidden md:flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setSiteFilter("")}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                siteFilter === ""
                  ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
              }`}
            >
              全部
            </button>
            {activeSites.map((s) => (
              <button
                key={s.code}
                type="button"
                onClick={() => setSiteFilter(s.code)}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  siteFilter === s.code
                    ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                }`}
              >
                {s.name}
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
        ) : (
          <div className="hidden md:block text-xs">
            <div className="flex flex-wrap items-center gap-2">
              {/* 材質切換 */}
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
                {activeSites.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.name}
                  </option>
                ))}
              </select>

              {/* 動態高度快篩 */}
              {availableHeights.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 md:ml-auto">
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
          {canStockTx && (
            <button
              type="button"
              onClick={() => onOpenStockAction()}
              className="mt-1 inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
            >
              <Plus className="h-3.5 w-3.5" />
              首次入庫
            </button>
          )}
        </div>
      ) : viewMode === "list" ? (
        <div className="space-y-3">
          {mainSections.map((sec) => renderSectionCard(`list_${sec.title}`, sec.title, sec.rows))}
        </div>
      ) : viewMode === "accessories" ? (
        <div className="space-y-3">
          {accessorySections.map((sec) => renderSectionCard(`acc_${sec.title}`, sec.title, sec.rows))}
        </div>
      ) : (
        /* 三大主體一次顯示（線架 / 線槽 / 燈槽），各自支援點擊標頭縮放，無資料時精簡 1 行 */
        <div className="space-y-3">
          {matrixSections.map((sec) => {
            const mKey = `matrix_${sec.nature}`;
            const isCollapsed = Boolean(collapsedSections[mKey]);
            return (
              <div
                key={mKey}
                className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => toggleSection(mKey)}
                  className="w-full flex items-center justify-between border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-left text-xs hover:bg-[var(--sidebar)] transition-colors"
                >
                  <span className="font-bold text-[var(--foreground)]">{sec.nature}</span>
                  {isCollapsed ? (
                    <ChevronRight className="h-4 w-4 text-[var(--muted-foreground)]" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-[var(--muted-foreground)]" />
                  )}
                </button>

                {!isCollapsed &&
                  (!sec.hasItems ? (
                    <div className="py-4 text-center text-xs text-[var(--muted-foreground)]">
                      尚無在庫品項
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-center text-xs">
                        <thead>
                          <tr className="border-b border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]">
                            <th className="sticky left-0 z-10 min-w-[88px] md:min-w-[104px] bg-[var(--background)] px-2.5 md:px-3 py-2 text-left font-semibold border-r border-[var(--border)]">
                              寬×高 \ 型式
                            </th>
                            {MATRIX_FORMS.map((f) => (
                              <th key={f} className="min-w-[66px] md:min-w-[78px] px-1.5 md:px-2 py-2 font-semibold">
                                {f}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]">
                          {sec.rows.map((row) => (
                            <tr key={row.key} className="hover:bg-[var(--secondary)]/35">
                              <td className="sticky left-0 z-10 bg-[var(--card)] px-2.5 md:px-3 py-1.5 md:py-2 text-left font-mono font-bold text-[var(--foreground)] border-r border-[var(--border)] whitespace-nowrap">
                                {row.label}
                              </td>
                              {MATRIX_FORMS.map((f) => {
                                const list = sec.cellMap.get(`${row.key}__${f}`) ?? [];
                                if (list.length === 0) {
                                  return (
                                    <td
                                      key={f}
                                      className="px-1.5 py-1.5 text-[var(--muted-foreground)]/35"
                                    >
                                      -
                                    </td>
                                  );
                                }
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
                                            className={`w-full flex items-center justify-between gap-1 rounded border px-1.5 py-0.5 md:py-1 font-mono text-[11px] transition-colors ${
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
                  ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
