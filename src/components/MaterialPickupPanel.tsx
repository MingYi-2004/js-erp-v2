"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Plus,
  Loader2,
  Trash2,
  AlertCircle,
  CheckCircle2,
  RotateCcw,
  Package,
  Layers,
  Truck,
  Ban,
  ArrowRight,
  Scissors,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { NoticeDialog } from "@/components/NoticeDialog";
import { QuantityInput } from "@/components/QuantityInput";
import { DatePickerInput } from "@/components/DatePickerInput";
import { formatDateTimeShort, formatMmDd, getTodayIso } from "@/lib/taiwanTime";
import { getRestDayInfo } from "@/lib/twHolidays";
import {
  DEFAULT_SITES,
  getSiteBadgeClass,
  getSiteLabel,
  type CatalogItem,
  type SiteCode,
  type SiteItem,
  type SupplierItem,
  type SupplierMaterialPickupItem,
} from "@/types/erp";

type MaterialCatFilter = "全部" | "原料" | "線架" | "線槽" | "燈槽" | "配件";
type TargetCatFilter = "全部" | "配件" | "線架" | "線槽" | "燈槽";

const MATERIAL_CATEGORIES: MaterialCatFilter[] = ["全部", "原料", "線架", "線槽", "燈槽", "配件"];
const TARGET_CATEGORIES: TargetCatFilter[] = ["全部", "配件", "線架", "線槽", "燈槽"];
const SHEET_KEYWORD_RE = /(板料|鋁板|鐵板|黑鐵板|鍍鋅板|不鏽鋼板|白鐵板|鋼板)/;

interface DraftMaterialLine {
  key: string;
  category: MaterialCatFilter;
  sku: string;
  specSummary: string;
  unit: string;
  isSheet: boolean;
  cutW: string;
  cutL: string;
  qty: number;
  deductStock: boolean;
  siteQuantities: Record<string, number> | null;
  siteAvailableQuantities: Record<string, number> | null;
  loadingStock: boolean;
  query: string;
  results: CatalogItem[];
  searching: boolean;
  // 對應加工成品（選填，建立時自動連動至進行中訂單）
  targetCategory: TargetCatFilter;
  targetSku: string;
  targetSpec: string;
  targetUnit: string;
  targetQty: number;
  targetQuery: string;
  targetResults: CatalogItem[];
  targetSearching: boolean;
}

function createEmptyMaterialLine(): DraftMaterialLine {
  return {
    key: `mpline_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    category: "原料",
    sku: "",
    specSummary: "",
    unit: "",
    isSheet: false,
    cutW: "",
    cutL: "",
    qty: 1,
    deductStock: true,
    siteQuantities: null,
    siteAvailableQuantities: null,
    loadingStock: false,
    query: "",
    results: [],
    searching: false,
    targetCategory: "配件",
    targetSku: "",
    targetSpec: "",
    targetUnit: "",
    targetQty: 1,
    targetQuery: "",
    targetResults: [],
    targetSearching: false,
  };
}

function makeIdemKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `mp_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function detectIsSheetProduct(item: CatalogItem): boolean {
  if ((item.attribute || "").trim() === "板料") return true;
  return SHEET_KEYWORD_RE.test(`${item.spec_summary || ""} ${item.product_category || ""}`);
}

interface MaterialPickupPanelProps {
  mode: "staff" | "supplier";
  supplierName?: string; // supplier 模式鎖定該協力廠
  supplierFilter?: string; // staff 模式依上方下拉篩選
  searchQuery?: string; // staff 模式依上方搜尋框篩選
  suppliers?: SupplierItem[];
  sites?: SiteItem[];
  isOnline: boolean;
  isAdminPreview?: boolean;
  canCreate?: boolean;
  canPrepareMaterial?: boolean;
  canConfirmPickup?: boolean;
  canVoidDocs?: boolean;
  createOpen?: boolean;
  onCloseCreate?: () => void;
  refreshSignal?: number;
  onCountChange?: (activeCount: number, readyCount: number) => void;
  onChanged?: (opts?: { stockChanged?: boolean; poCreated?: boolean }) => void;
  onUnauthorized?: () => void;
}

export function MaterialPickupPanel({
  mode,
  supplierName = "",
  supplierFilter = "",
  searchQuery = "",
  suppliers = [],
  sites,
  isOnline,
  isAdminPreview = false,
  canCreate = false,
  canPrepareMaterial = false,
  canConfirmPickup = false,
  canVoidDocs = false,
  createOpen = false,
  onCloseCreate,
  refreshSignal = 0,
  onCountChange,
  onChanged,
  onUnauthorized,
}: MaterialPickupPanelProps) {
  const [fetchedSites, setFetchedSites] = useState<SiteItem[] | null>(null);
  const activeSites = useMemo(() => {
    if (fetchedSites && fetchedSites.length > 0) {
      return fetchedSites.filter((s) => s.is_active);
    }
    return sites && sites.length > 0 ? sites.filter((s) => s.is_active) : DEFAULT_SITES;
  }, [fetchedSites, sites]);
  const activeSuppliers = useMemo(
    () => suppliers.filter((s) => s.is_active),
    [suppliers]
  );

  const [items, setItems] = useState<SupplierMaterialPickupItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [stageFilter, setStageFilter] = useState<"active" | "done">("active");
  const [actingId, setActingId] = useState<string | null>(null);
  const [actionConfirm, setActionConfirm] = useState<{
    item: SupplierMaterialPickupItem;
    action: "revert_to_preparing" | "revert_to_ready" | "void";
    message: string;
    danger?: boolean;
    promptReason?: boolean;
  } | null>(null);

  // 新增待載原料彈窗狀態
  const [mpSupplier, setMpSupplier] = useState("昌龍");
  const [mpSiteCode, setMpSiteCode] = useState<SiteCode>("JS1");
  const [mpDueDate, setMpDueDate] = useState(getTodayIso());
  const [mpPoDueDate, setMpPoDueDate] = useState(getTodayIso());
  const [mpPoDueTouched, setMpPoDueTouched] = useState(false);
  const [mpPoOrderType, setMpPoOrderType] = useState<"一般庫存下訂" | "急件下訂">("一般庫存下訂");
  const [mpNote, setMpNote] = useState("");
  const [mpInternalNote, setMpInternalNote] = useState("");
  const [mpLines, setMpLines] = useState<DraftMaterialLine[]>([createEmptyMaterialLine()]);
  const [mpIdemKey, setMpIdemKey] = useState("");
  const [mpSubmitting, setMpSubmitting] = useState(false);
  const [mpError, setMpError] = useState("");
  const searchTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const hasLoadedRef = useRef(false);
  const today = useMemo(() => getTodayIso(), []);

  const loadPickups = useCallback(async () => {
    const isInitial = !hasLoadedRef.current;
    if (isInitial) setLoading(true);
    setErrorMsg("");
    try {
      const params = new URLSearchParams();
      if (mode === "supplier" && supplierName) {
        params.set("supplier", supplierName);
      }
      const url = params.toString()
        ? `/api/supplier-materials?${params.toString()}`
        : "/api/supplier-materials";
      const res = await fetch(url, { cache: "no-store" });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const json = (await res.json()) as {
        items?: SupplierMaterialPickupItem[];
        sites?: SiteItem[];
        migrationRequired?: boolean;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error || "讀取待載原料失敗");
      }
      const list = json.items ?? [];
      setItems(list);
      if (Array.isArray(json.sites) && json.sites.length > 0) {
        setFetchedSites(json.sites);
      }
      setMigrationRequired(Boolean(json.migrationRequired));
      hasLoadedRef.current = true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "連線失敗");
    } finally {
      if (isInitial) setLoading(false);
    }
  }, [mode, supplierName, onUnauthorized]);

  useEffect(() => {
    void loadPickups();
  }, [loadPickups, refreshSignal]);

  // 篩選後清單
  const filteredItems = useMemo(() => {
    const kw = searchQuery.trim().toLowerCase();
    return items.filter((p) => {
      if (p.is_voided) return false;
      if (mode === "staff" && supplierFilter && p.supplier_name !== supplierFilter) {
        return false;
      }
      if (!kw) return true;
      const lineText = p.items
        .map((it) => `${it.sku} ${it.spec_summary} ${it.target_sku || ""} ${it.target_spec || ""}`)
        .join(" ");
      const hay = `${p.pickup_no} ${p.supplier_name} ${p.site_code} ${p.linked_po_no} ${p.note} ${p.internal_note} ${lineText}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [items, mode, supplierFilter, searchQuery]);

  const activeItems = useMemo(
    () => filteredItems.filter((p) => p.status !== "已載走結案"),
    [filteredItems]
  );
  const readyItemsCount = useMemo(
    () => activeItems.filter((p) => p.status === "已備妥待載").length,
    [activeItems]
  );
  const doneItems = useMemo(
    () =>
      filteredItems
        .filter((p) => p.status === "已載走結案")
        .sort((a, b) => (b.picked_up_at || b.due_date).localeCompare(a.picked_up_at || a.due_date)),
    [filteredItems]
  );

  useEffect(() => {
    onCountChange?.(activeItems.length, readyItemsCount);
  }, [activeItems.length, readyItemsCount, onCountChange]);

  // 開啟新增浮窗時重置表單
  useEffect(() => {
    if (!createOpen) return;
    const defaultSup =
      (supplierFilter && activeSuppliers.find((s) => s.name === supplierFilter)?.name) ||
      activeSuppliers.find((s) => s.name === "昌龍")?.name ||
      activeSuppliers[0]?.name ||
      "昌龍";
    const defaultSite = activeSites[0]?.code || "JS1";
    const todayIso = getTodayIso();
    setMpSupplier(defaultSup);
    setMpSiteCode(defaultSite);
    setMpDueDate(todayIso);
    setMpPoDueDate(todayIso);
    setMpPoDueTouched(false);
    setMpPoOrderType("一般庫存下訂");
    setMpNote("");
    setMpInternalNote("");
    setMpLines([createEmptyMaterialLine()]);
    setMpIdemKey(makeIdemKey());
    setMpError("");
  }, [createOpen, supplierFilter, activeSuppliers, activeSites]);

  const updateLine = (key: string, patch: Partial<DraftMaterialLine>) => {
    setMpLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const fetchStockForLine = async (lineKey: string, sku: string) => {
    updateLine(lineKey, { loadingStock: true });
    try {
      const res = await fetch(`/api/inventory?sku=${encodeURIComponent(sku)}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        updateLine(lineKey, {
          loadingStock: false,
          siteQuantities: {},
          siteAvailableQuantities: {},
        });
        return;
      }
      const json = (await res.json()) as {
        site_quantities?: Record<string, number>;
        site_available_quantities?: Record<string, number>;
        js1_qty?: number;
        jsh_qty?: number;
        w3_qty?: number;
      };
      const sq = json.site_quantities ?? {
        JS1: json.js1_qty ?? 0,
        JSH: json.jsh_qty ?? 0,
        W3: json.w3_qty ?? 0,
      };
      const sav = json.site_available_quantities ?? sq;
      updateLine(lineKey, {
        loadingStock: false,
        siteQuantities: sq,
        siteAvailableQuantities: sav,
      });
    } catch {
      updateLine(lineKey, { loadingStock: false });
    }
  };

  const searchMaterialSku = (
    lineKey: string,
    query: string,
    catOverride?: MaterialCatFilter
  ) => {
    const curLine = mpLines.find((l) => l.key === lineKey);
    const cat = catOverride ?? curLine?.category ?? "原料";
    updateLine(lineKey, { query, category: cat });
    const timerKey = `mat_${lineKey}`;
    if (searchTimersRef.current[timerKey]) clearTimeout(searchTimersRef.current[timerKey]);
    const trimmed = query.trim();
    if (!trimmed) {
      updateLine(lineKey, { results: [], searching: false });
      return;
    }
    updateLine(lineKey, { searching: true });
    searchTimersRef.current[timerKey] = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          q: trimmed,
          pageSize: "12",
          smartPrefix: "true",
        });
        if (cat === "配件") params.set("attribute", "配件");
        else if (cat !== "全部") params.set("nature", cat);
        const res = await fetch(`/api/catalog?${params.toString()}`, { cache: "no-store" });
        const json = (await res.json()) as { items?: CatalogItem[] };
        updateLine(lineKey, { results: json.items ?? [], searching: false });
      } catch {
        updateLine(lineKey, { results: [], searching: false });
      }
    }, 180);
  };

  const searchTargetSku = (
    lineKey: string,
    query: string,
    catOverride?: TargetCatFilter
  ) => {
    const curLine = mpLines.find((l) => l.key === lineKey);
    const cat = catOverride ?? curLine?.targetCategory ?? "配件";
    updateLine(lineKey, { targetQuery: query, targetCategory: cat });
    const timerKey = `tgt_${lineKey}`;
    if (searchTimersRef.current[timerKey]) clearTimeout(searchTimersRef.current[timerKey]);
    const trimmed = query.trim();
    if (!trimmed) {
      updateLine(lineKey, { targetResults: [], targetSearching: false });
      return;
    }
    updateLine(lineKey, { targetSearching: true });
    searchTimersRef.current[timerKey] = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          q: trimmed,
          pageSize: "12",
          smartPrefix: "true",
        });
        if (cat === "配件") params.set("attribute", "配件");
        else if (cat !== "全部") params.set("nature", cat);
        const res = await fetch(`/api/catalog?${params.toString()}`, { cache: "no-store" });
        const json = (await res.json()) as { items?: CatalogItem[] };
        updateLine(lineKey, { targetResults: json.items ?? [], targetSearching: false });
      } catch {
        updateLine(lineKey, { targetResults: [], targetSearching: false });
      }
    }, 180);
  };

  const validDraftLines = useMemo(
    () => mpLines.filter((l) => Boolean(l.sku) && l.qty > 0),
    [mpLines]
  );

  const linkedTargetCount = useMemo(
    () => validDraftLines.filter((l) => Boolean(l.targetSku) && l.targetQty > 0).length,
    [validDraftLines]
  );

  const handleSubmitCreate = async () => {
    setMpError("");
    if (!mpSupplier) {
      setMpError("請選擇協力廠");
      return;
    }
    if (validDraftLines.length === 0) {
      setMpError("請至少選擇一項待載原料");
      return;
    }
    for (const l of validDraftLines) {
      if (l.isSheet) {
        const w = Number(l.cutW);
        const len = Number(l.cutL);
        if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(len) || len <= 0) {
          setMpError(`板料「${l.sku}」請填寫有效的 W（寬度）與 L（長度）`);
          return;
        }
      }
    }
    setMpSubmitting(true);
    try {
      const res = await fetch("/api/supplier-materials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          supplier_name: mpSupplier,
          site_code: mpSiteCode,
          due_date: mpDueDate,
          po_due_date: linkedTargetCount > 0 ? mpPoDueDate || mpDueDate : undefined,
          po_order_type: mpPoOrderType,
          note: mpNote.trim(),
          internal_note: mpInternalNote.trim(),
          idempotency_key: mpIdemKey,
          items: validDraftLines.map((l) => ({
            sku: l.sku,
            is_sheet: l.isSheet,
            cut_w: l.isSheet ? Number(l.cutW) : null,
            cut_l: l.isSheet ? Number(l.cutL) : null,
            qty: l.qty,
            deduct_stock: !l.isSheet && l.deductStock,
            target_sku: l.targetSku || undefined,
            target_qty: l.targetSku ? l.targetQty : undefined,
          })),
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        createdPoCount?: number;
      };
      if (!res.ok || !json.ok) {
        setMpError(json.error || "建立待載原料失敗");
        return;
      }
      onCloseCreate?.();
      await loadPickups();
      onChanged?.({ poCreated: (json.createdPoCount ?? 0) > 0 });
    } catch {
      setMpError("連線失敗，請稍後重試");
    } finally {
      setMpSubmitting(false);
    }
  };

  const executeStatusAction = async (
    item: SupplierMaterialPickupItem,
    action: "mark_ready" | "revert_to_preparing" | "mark_picked_up" | "revert_to_ready" | "void",
    voidReason?: string
  ) => {
    setActingId(item.id);
    setErrorMsg("");
    try {
      const res = await fetch("/api/supplier-materials", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: item.id,
          action,
          ...(voidReason ? { void_reason: voidReason } : {}),
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        stockChanged?: boolean;
      };
      if (!res.ok || !json.ok) {
        setErrorMsg(json.error || "更新狀態失敗");
        return;
      }
      await loadPickups();
      onChanged?.({ stockChanged: Boolean(json.stockChanged) });
    } catch {
      setErrorMsg("連線失敗，請稍後重試");
    } finally {
      setActingId(null);
    }
  };

  const visibleList = stageFilter === "active" ? activeItems : doneItems;

  return (
    <div className="space-y-2.5">
      {migrationRequired && (
        <div className="flex items-start gap-2 rounded-xl border border-[var(--warning)] bg-amber-50/75 px-3.5 py-2.5 text-xs text-[var(--foreground)]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" />
          <span>
            請先至 Supabase SQL Editor 執行{" "}
            <code className="rounded bg-[var(--secondary)] px-1 font-mono text-[11px]">
              023_supplier_material_pickups.sql
            </code>{" "}
            後，即可啟用「待載原料」管理與雙向備料／載走結案流程。
          </span>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-[var(--error)] bg-red-50 px-3.5 py-2 text-xs text-[var(--error)]">
          {errorMsg}
        </div>
      )}

      {/* 狀態分組切換：待處理（備料中 / 已備妥待載）vs 已載走結案 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setStageFilter("active")}
            className={`whitespace-nowrap rounded-md px-2.5 py-1 font-bold transition-colors ${
              stageFilter === "active"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            待處理 ({activeItems.length})
          </button>
          <button
            type="button"
            onClick={() => setStageFilter("done")}
            className={`whitespace-nowrap rounded-md px-2.5 py-1 font-bold transition-colors ${
              stageFilter === "done"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            已載走結案 ({doneItems.length})
          </button>
        </div>

        {stageFilter === "active" && readyItemsCount > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--site-jsh-text)]">
            <CheckCircle2 className="h-3 w-3" />
            已備妥待載：{readyItemsCount} 單
          </span>
        )}
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-14 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          載入中...
        </div>
      ) : visibleList.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
          <Package className="h-7 w-7 opacity-40" />
          <span>
            {stageFilter === "active" ? "目前無待載原料單據" : "尚無已載走結案紀錄"}
          </span>
        </div>
      ) : (
        <div className="space-y-2.5">
          {visibleList.map((pickup) => {
            const isOverdue = pickup.status !== "已載走結案" && pickup.due_date < today;
            const isActing = actingId === pickup.id;
            const siteLabel = getSiteLabel(pickup.site_code, activeSites);
            const hasDeducted = pickup.items.some((it) => it.stock_deducted);

            const statusBadgeClass =
              pickup.status === "備料中"
                ? "border-amber-300 bg-amber-50 text-amber-900"
                : pickup.status === "已備妥待載"
                ? "border-emerald-400 bg-emerald-50 text-emerald-900"
                : "border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]";

            return (
              <div
                key={pickup.id}
                className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 text-xs space-y-2.5"
              >
                {/* 單據標頭 */}
                <div className="space-y-1 border-b border-[var(--border)]/70 pb-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      {mode === "staff" && (
                        <span className="font-bold text-[var(--foreground)]">
                          {pickup.supplier_name}
                        </span>
                      )}
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10.5px] font-bold ${getSiteBadgeClass(
                          pickup.site_code,
                          activeSites
                        )}`}
                      >
                        {siteLabel}
                      </span>
                      <span className="font-mono text-[11px] font-semibold text-[var(--secondary-foreground)]">
                        {pickup.pickup_no}
                      </span>
                      {pickup.linked_po_no && (
                        <span className="rounded border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--site-js1-text)]">
                          連動訂單 {pickup.linked_po_no}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${statusBadgeClass}`}
                      >
                        {pickup.status}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--muted-foreground)]">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                      <span
                        className={`font-mono ${
                          isOverdue
                            ? "font-bold text-[var(--error)]"
                            : "font-semibold text-[var(--foreground)]"
                        }`}
                      >
                        預計備料日 {formatMmDd(pickup.due_date)}
                        {isOverdue ? "（逾期）" : ""}
                      </span>
                      {pickup.prepared_by && (
                        <span>
                          · 備妥：{pickup.prepared_by} {formatDateTimeShort(pickup.prepared_at)}
                        </span>
                      )}
                      {pickup.picked_up_by && (
                        <span>
                          · 載走：{pickup.picked_up_by} {formatDateTimeShort(pickup.picked_up_at)}
                        </span>
                      )}
                    </div>
                    {mode === "staff" && pickup.created_by && (
                      <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--foreground)]">
                        建單：{pickup.created_by}
                      </span>
                    )}
                  </div>
                </div>

                {/* 原料明細 */}
                <div className="space-y-1.5">
                  {pickup.items.map((line, idx) => (
                    <div
                      key={`${pickup.id}_${idx}`}
                      className="rounded-lg border border-[var(--border)]/80 bg-[var(--background)] px-2.5 py-2 space-y-1"
                    >
                      {line.is_sheet ? (
                        <div className="space-y-1">
                          {/* 第 1 排：原料產編 ＋ 板料規格 */}
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span className="font-mono font-bold text-[var(--foreground)] shrink-0">
                              {line.sku}
                            </span>
                            <span className="text-[11px] font-medium text-[var(--secondary-foreground)]">
                              {line.spec_summary}
                            </span>
                          </div>
                          {/* 第 2 排：板料裁切尺寸（純亮黃無外框） ｜ 右側對應裁切數量 */}
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] font-bold text-amber-600">
                              <Scissors className="h-3 w-3 shrink-0" />
                              板料裁切 {line.cut_w}W × {line.cut_l}L mm
                            </span>
                            <div className="shrink-0 font-mono text-right font-bold text-[var(--foreground)] whitespace-nowrap">
                              {line.qty} 片
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-bold text-[var(--foreground)]">
                                {line.sku}
                              </span>
                              {line.deduct_stock ? (
                                <span
                                  className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                                    line.stock_deducted
                                      ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                                      : "border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                                  }`}
                                >
                                  {line.stock_deducted
                                    ? `已扣 ${siteLabel} 庫存`
                                    : `載走扣 ${siteLabel} 庫存`}
                                </span>
                              ) : null}
                            </div>
                            <div className="text-[11px] text-[var(--secondary-foreground)]">
                              {line.spec_summary}
                            </div>
                          </div>
                          <div className="shrink-0 font-mono text-right font-bold text-[var(--foreground)] whitespace-nowrap">
                            {line.qty} {line.unit || "支"}
                          </div>
                        </div>
                      )}

                      {line.target_sku && (
                        <div className="flex items-center justify-between gap-2 border-t border-dashed border-[var(--border)] pt-1 text-[11px]">
                          <div className="flex items-center gap-1.5 min-w-0 text-[var(--primary)]">
                            <ArrowRight className="h-3 w-3 shrink-0" />
                            <span className="font-semibold shrink-0">對應成品</span>
                            <span className="font-mono font-bold shrink-0">{line.target_sku}</span>
                            <span className="truncate text-[var(--secondary-foreground)]">
                              {line.target_spec}
                            </span>
                          </div>
                          <span className="shrink-0 font-mono font-bold text-[var(--primary)] whitespace-nowrap">
                            × {line.target_qty} {line.target_unit || "支"}
                          </span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* 備註 */}
                {(pickup.note || (mode === "staff" && pickup.internal_note)) && (
                  <div className="space-y-0.5 text-[11px] text-[var(--muted-foreground)]">
                    {pickup.note && <div>備註：{pickup.note}</div>}
                    {mode === "staff" && pickup.internal_note && (
                      <div className="text-amber-800">內部備註：{pickup.internal_note}</div>
                    )}
                  </div>
                )}

                {/* 雙向權限操作按鈕（含退回上一步） */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)]/70 pt-2">
                  <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--muted-foreground)]">
                    {pickup.status === "備料中" && mode === "supplier" && (
                      <span>等待廠內備料完成中</span>
                    )}
                    {pickup.status === "已備妥待載" && mode === "supplier" && (
                      <span className="font-semibold text-emerald-800">
                        原料已於「{siteLabel}」備妥，可安排載料
                      </span>
                    )}
                    {mode === "staff" && canVoidDocs && pickup.status !== "已載走結案" && (
                      <button
                        type="button"
                        disabled={isActing || !isOnline}
                        onClick={() =>
                          setActionConfirm({
                            item: pickup,
                            action: "void",
                            message: `確定要作廢待載原料單「${pickup.pickup_no}」嗎？請輸入作廢原因：`,
                            danger: true,
                            promptReason: true,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--error)]/50 bg-[var(--background)] px-2 py-1 text-[11px] font-medium text-[var(--error)] hover:bg-red-50 disabled:opacity-40"
                      >
                        <Ban className="h-3 w-3" />
                        作廢
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {/* 我司同事：備料中 → 已備妥待載 */}
                    {mode === "staff" && pickup.status === "備料中" && canPrepareMaterial && (
                      <button
                        type="button"
                        disabled={isActing || !isOnline}
                        onClick={() => void executeStatusAction(pickup, "mark_ready")}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 py-1.5 text-[11px] font-bold text-[var(--primary-foreground)] disabled:opacity-40"
                      >
                        {isActing ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        備料完成（已備妥待載）
                      </button>
                    )}

                    {/* 我司同事：已備妥待載 → 退回備料中 */}
                    {mode === "staff" && pickup.status === "已備妥待載" && canPrepareMaterial && (
                      <button
                        type="button"
                        disabled={isActing || !isOnline}
                        onClick={() =>
                          setActionConfirm({
                            item: pickup,
                            action: "revert_to_preparing",
                            message: `確定將「${pickup.pickup_no}」退回上一步（備料中）嗎？`,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)] disabled:opacity-40"
                      >
                        <RotateCcw className="h-3 w-3" />
                        退回備料中
                      </button>
                    )}

                    {/* 協力廠／我司權限者：已備妥待載 → 已載走結案 */}
                    {pickup.status === "已備妥待載" &&
                      (mode === "supplier" ? (
                        isAdminPreview ? (
                          <span
                            title="協力廠端具權限者可按此鍵確認已載走結案（管理端預覽唯讀）"
                            className="inline-flex items-center gap-1 rounded-lg bg-[var(--success)]/55 px-3 py-1.5 text-[11px] font-bold text-white"
                          >
                            <Truck className="h-3.5 w-3.5" />
                            確認已載走結案
                          </span>
                        ) : canConfirmPickup ? (
                          <button
                            type="button"
                            disabled={isActing || !isOnline}
                            onClick={() => void executeStatusAction(pickup, "mark_picked_up")}
                            className="inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-40"
                          >
                            {isActing ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Truck className="h-3.5 w-3.5" />
                            )}
                            確認已載走結案
                          </button>
                        ) : null
                      ) : canConfirmPickup ? (
                        <button
                          type="button"
                          disabled={isActing || !isOnline}
                          onClick={() => void executeStatusAction(pickup, "mark_picked_up")}
                          className="inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-40"
                        >
                          {isActing ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Truck className="h-3.5 w-3.5" />
                          )}
                          已載走結案
                        </button>
                      ) : null)}

                    {/* 協力廠／我司權限者：已載走結案 → 退回上一步（已備妥待載，並自動回補庫存） */}
                    {pickup.status === "已載走結案" &&
                      !isAdminPreview &&
                      canConfirmPickup && (
                        <button
                          type="button"
                          disabled={isActing || !isOnline}
                          onClick={() =>
                            setActionConfirm({
                              item: pickup,
                              action: "revert_to_ready",
                              message: `確定將「${pickup.pickup_no}」退回上一步（已備妥待載）嗎？${
                                hasDeducted
                                  ? "原先扣除的非板料庫存將自動原量回補。"
                                  : ""
                              }`,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)] disabled:opacity-40"
                        >
                          <RotateCcw className="h-3 w-3" />
                          退回上一步
                        </button>
                      )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 新增待載原料浮窗（比照「新增下訂」風格） */}
      {mode === "staff" && canCreate && (
        <SafeFormModal
          open={createOpen}
          title="新增待載原料"
          maxWidthClass="max-w-2xl"
          isDirty={Boolean(
            mpNote.trim() ||
              mpInternalNote.trim() ||
              mpLines.some((l) => l.sku || l.query.trim() || l.targetSku)
          )}
          onClose={() => onCloseCreate?.()}
          footer={
            <div className="flex w-full items-center justify-between gap-3">
              <div className="flex-1 text-center">
                {(() => {
                  const rest = getRestDayInfo(mpDueDate);
                  return rest.isRestDay ? (
                    <span className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-bold text-[var(--error)]">
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      預計備料日為休息日（{rest.label}）
                    </span>
                  ) : null;
                })()}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => onCloseCreate?.()}
                  className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-[11px] font-medium"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={mpSubmitting || !isOnline || !mpSupplier || validDraftLines.length === 0}
                  onClick={() => void handleSubmitCreate()}
                  className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
                >
                  {mpSubmitting && <Loader2 className="h-3 w-3 animate-spin" />}
                  建立待載原料 ({validDraftLines.length} 項
                  {linkedTargetCount > 0 ? ` · 連動 ${linkedTargetCount} 項訂單` : ""})
                </button>
              </div>
            </div>
          }
        >
          <div className="min-h-[420px] space-y-4 text-xs pb-16">
            {/* 第一排：協力廠 / 預計交期（給廠內員工看備料期限） */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-semibold">協力廠</label>
                <select
                  value={mpSupplier}
                  onChange={(e) => setMpSupplier(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
                >
                  {activeSuppliers.map((s) => (
                    <option key={s.id} value={s.name}>
                      {s.name}（{s.supplier_type}）
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-semibold">
                  預計交期（廠內備料完成給協力廠帶走日）
                </label>
                <DatePickerInput
                  value={mpDueDate}
                  onChange={(next) => {
                    setMpDueDate(next);
                    if (!mpPoDueTouched) setMpPoDueDate(next);
                  }}
                />
              </div>
            </div>

            {/* 第二排：廠區選擇（動態連動廠房管理增減） */}
            <div>
              <label className="mb-1.5 block font-semibold">備料／載料廠區</label>
              <div className="flex flex-wrap gap-1.5">
                {activeSites.map((s) => {
                  const selected = mpSiteCode === s.code;
                  return (
                    <button
                      key={s.code}
                      type="button"
                      onClick={() => setMpSiteCode(s.code)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition-all ${
                        selected
                          ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)] shadow-sm"
                          : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                      }`}
                    >
                      {s.name}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 原料品項明細 */}
            <div className="space-y-2 border-t border-[var(--border)] pt-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold">待載原料明細 ({mpLines.length})</span>
                <button
                  type="button"
                  onClick={() => setMpLines((prev) => [...prev, createEmptyMaterialLine()])}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-2.5 py-1 text-[11px] font-bold text-[var(--site-js1-text)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  新增原料
                </button>
              </div>

              <div className="space-y-3">
                {mpLines.map((line, idx) => {
                  const currentSiteLabel = getSiteLabel(mpSiteCode, activeSites);
                  const siteOnHand = line.siteQuantities?.[mpSiteCode] ?? 0;
                  const siteAvail = line.siteAvailableQuantities?.[mpSiteCode] ?? siteOnHand;

                  return (
                    <div
                      key={line.key}
                      className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-[var(--foreground)]">
                          原料 #{idx + 1}
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                          {!line.sku && (
                            <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--card)] p-0.5">
                              {MATERIAL_CATEGORIES.map((cat) => (
                                <button
                                  key={cat}
                                  type="button"
                                  onClick={() => {
                                    if (line.query.trim()) {
                                      searchMaterialSku(line.key, line.query, cat);
                                    } else {
                                      updateLine(line.key, { category: cat });
                                    }
                                  }}
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    line.category === cat
                                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                                      : "text-[var(--muted-foreground)]"
                                  }`}
                                >
                                  {cat}
                                </button>
                              ))}
                            </div>
                          )}
                          {mpLines.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                setMpLines((prev) => prev.filter((l) => l.key !== line.key))
                              }
                              className="ml-1 inline-flex items-center gap-0.5 text-[11px] text-[var(--error)] hover:underline"
                            >
                              <Trash2 className="h-3 w-3" />
                              移除
                            </button>
                          )}
                        </div>
                      </div>

                      {/* 原料產編選擇 */}
                      {line.sku ? (
                        <div className="rounded-lg border border-[var(--primary)] bg-[var(--card)] px-2.5 py-2 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-mono font-bold">{line.sku}</span>
                                <label className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={line.isSheet}
                                    onChange={(e) => {
                                      const nextSheet = e.target.checked;
                                      updateLine(line.key, {
                                        isSheet: nextSheet,
                                        deductStock: nextSheet ? false : true,
                                      });
                                      if (!nextSheet && !line.siteQuantities) {
                                        void fetchStockForLine(line.key, line.sku);
                                      }
                                    }}
                                  />
                                  <span>板料裁切 (W×L)</span>
                                </label>
                              </div>
                              <div className="truncate text-[11px] text-[var(--secondary-foreground)]">
                                {line.specSummary}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                updateLine(line.key, {
                                  sku: "",
                                  specSummary: "",
                                  unit: "",
                                  isSheet: false,
                                  cutW: "",
                                  cutL: "",
                                  siteQuantities: null,
                                  siteAvailableQuantities: null,
                                  query: "",
                                  results: [],
                                })
                              }
                              className="shrink-0 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px]"
                            >
                              重選
                            </button>
                          </div>

                          {/* 板料：填寫 W(寬度) / L(長度) / 數量，不扣庫存 */}
                          {line.isSheet ? (
                            <div className="grid grid-cols-3 gap-2 pt-1 border-t border-[var(--border)]/70">
                              <div>
                                <label className="mb-1 block text-[10.5px] font-semibold text-amber-900">
                                  W 寬度 (mm)
                                </label>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={line.cutW}
                                  onChange={(e) =>
                                    updateLine(line.key, {
                                      cutW: e.target.value.replace(/[^0-9.]/g, ""),
                                    })
                                  }
                                  placeholder="例：120"
                                  className="w-full rounded-lg border border-amber-300 bg-amber-50/40 px-2 py-1.5 font-mono text-xs"
                                />
                              </div>
                              <div>
                                <label className="mb-1 block text-[10.5px] font-semibold text-amber-900">
                                  L 長度 (mm)
                                </label>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={line.cutL}
                                  onChange={(e) =>
                                    updateLine(line.key, {
                                      cutL: e.target.value.replace(/[^0-9.]/g, ""),
                                    })
                                  }
                                  placeholder="例：2440"
                                  className="w-full rounded-lg border border-amber-300 bg-amber-50/40 px-2 py-1.5 font-mono text-xs"
                                />
                              </div>
                              <div>
                                <label className="mb-1 block text-[10.5px] font-semibold text-amber-900">
                                  數量 (片)
                                </label>
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  value={String(line.qty)}
                                  onFocus={(e) => e.currentTarget.select()}
                                  onChange={(e) => {
                                    const n = parseInt(e.target.value.replace(/[^0-9]/g, ""), 10);
                                    updateLine(line.key, { qty: Number.isFinite(n) && n > 0 ? n : 1 });
                                  }}
                                  className="w-full rounded-lg border border-amber-300 bg-amber-50/40 px-2 py-1.5 font-mono text-xs"
                                />
                              </div>
                            </div>
                          ) : (
                            /* 非板料原料／另件：即時顯示該廠在庫量 ＋ 勾選載走結案連動扣庫存 */
                            <div className="space-y-2 pt-1.5 border-t border-[var(--border)]/70">
                              <QuantityInput
                                size="sm"
                                min={1}
                                value={line.qty}
                                rightLabel={line.unit ? `數量(${line.unit})` : "數量"}
                                onChange={(nextQty) => updateLine(line.key, { qty: nextQty })}
                              />
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)]/60 px-2.5 py-1.5">
                                <span className="text-[11px] font-semibold text-[var(--site-js1-text)]">
                                  {line.loadingStock ? (
                                    <span className="inline-flex items-center gap-1">
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                      查詢「{currentSiteLabel}」庫存中...
                                    </span>
                                  ) : (
                                    <>
                                      {currentSiteLabel} 目前在庫：
                                      <strong
                                        className={`font-mono ${
                                          siteOnHand <= 0 ? "text-[var(--error)]" : ""
                                        }`}
                                      >
                                        {siteOnHand}
                                      </strong>{" "}
                                      {line.unit || "支"}（可用{" "}
                                      <strong className="font-mono">{siteAvail}</strong>）
                                    </>
                                  )}
                                </span>
                                <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[var(--foreground)] cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={line.deductStock}
                                    onChange={(e) =>
                                      updateLine(line.key, { deductStock: e.target.checked })
                                    }
                                    className="h-3.5 w-3.5 accent-[var(--primary)]"
                                  />
                                  <span>載走結案連動扣除「{currentSiteLabel}」庫存</span>
                                </label>
                              </div>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
                          <input
                            type="text"
                            value={line.query}
                            onChange={(e) => searchMaterialSku(line.key, e.target.value)}
                            placeholder="搜尋待載原料產編或品名規格"
                            className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] py-1.5 pl-8 pr-7 text-xs focus:border-[var(--primary)] focus:outline-none"
                          />
                          {line.searching && (
                            <Loader2 className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-[var(--muted-foreground)]" />
                          )}
                          {line.results.length > 0 && (
                            <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-48 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)] shadow-xl">
                              {line.results.map((item) => {
                                const sheetDetected = detectIsSheetProduct(item);
                                return (
                                  <button
                                    key={item.id}
                                    type="button"
                                    onClick={() => {
                                      updateLine(line.key, {
                                        sku: item.sku,
                                        specSummary: item.spec_summary,
                                        unit: item.unit || (sheetDetected ? "片" : "支"),
                                        isSheet: sheetDetected,
                                        deductStock: !sheetDetected,
                                        results: [],
                                      });
                                      if (!sheetDetected) {
                                        void fetchStockForLine(line.key, item.sku);
                                      }
                                    }}
                                    className="w-full px-2.5 py-1.5 text-left hover:bg-[var(--secondary)]"
                                  >
                                    <div className="flex items-center gap-1.5">
                                      <span className="font-mono font-bold">{item.sku}</span>
                                      <span className="rounded border border-[var(--border)] bg-[var(--background)] px-1 py-0 text-[10px] text-[var(--muted-foreground)]">
                                        {item.nature} / {item.attribute || "-"}
                                      </span>
                                      {sheetDetected && (
                                        <span className="rounded bg-amber-100 px-1 py-0 text-[10px] font-bold text-amber-900">
                                          板料
                                        </span>
                                      )}
                                    </div>
                                    <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                                      {item.spec_summary}
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      {/* 對應產品編號（選填：有填即連動於進行中訂單新增對應訂單） */}
                      <div className="rounded-lg border border-dashed border-[var(--border)] bg-[var(--card)]/70 p-2.5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--primary)]">
                            <Layers className="h-3 w-3" />
                            對應加工成品（選填，建立時自動連動至進行中訂單）
                          </span>
                          {!line.targetSku && (
                            <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--background)] p-0.5">
                              {TARGET_CATEGORIES.map((cat) => (
                                <button
                                  key={cat}
                                  type="button"
                                  onClick={() => {
                                    if (line.targetQuery.trim()) {
                                      searchTargetSku(line.key, line.targetQuery, cat);
                                    } else {
                                      updateLine(line.key, { targetCategory: cat });
                                    }
                                  }}
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    line.targetCategory === cat
                                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                                      : "text-[var(--muted-foreground)]"
                                  }`}
                                >
                                  {cat}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {line.targetSku ? (
                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)]/50 px-2.5 py-1.5">
                              <div className="min-w-0">
                                <div className="font-mono font-bold text-[var(--foreground)]">
                                  {line.targetSku}
                                </div>
                                <div className="truncate text-[11px] text-[var(--secondary-foreground)]">
                                  {line.targetSpec}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  updateLine(line.key, {
                                    targetSku: "",
                                    targetSpec: "",
                                    targetUnit: "",
                                    targetQty: 1,
                                    targetQuery: "",
                                    targetResults: [],
                                  })
                                }
                                className="shrink-0 rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[11px]"
                              >
                                清除
                              </button>
                            </div>
                            <QuantityInput
                              size="sm"
                              min={1}
                              value={line.targetQty}
                              rightLabel={
                                line.targetUnit ? `成品數量(${line.targetUnit})` : "成品數量"
                              }
                              onChange={(nextQty) => updateLine(line.key, { targetQty: nextQty })}
                            />
                          </div>
                        ) : (
                          <div className="relative">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
                            <input
                              type="text"
                              value={line.targetQuery}
                              onChange={(e) => searchTargetSku(line.key, e.target.value)}
                              placeholder="搜尋對應產品編號或規格（不需自動開訂單可留空）"
                              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-1.5 pl-8 pr-7 text-xs focus:border-[var(--primary)] focus:outline-none"
                            />
                            {line.targetSearching && (
                              <Loader2 className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-[var(--muted-foreground)]" />
                            )}
                            {line.targetResults.length > 0 && (
                              <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-44 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)] shadow-xl">
                                {line.targetResults.map((item) => (
                                  <button
                                    key={item.id}
                                    type="button"
                                    onClick={() =>
                                      updateLine(line.key, {
                                        targetSku: item.sku,
                                        targetSpec: item.spec_summary,
                                        targetUnit: item.unit || "只",
                                        targetResults: [],
                                      })
                                    }
                                    className="w-full px-2.5 py-1.5 text-left hover:bg-[var(--secondary)]"
                                  >
                                    <div className="font-mono font-bold">{item.sku}</div>
                                    <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                                      {item.spec_summary}
                                    </div>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 做法 A：若有填對應成品，顯示連動建立「進行中訂單」的成品預計交期與訂單類型 */}
            {linkedTargetCount > 0 && (
              <div className="rounded-xl border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)]/55 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-[var(--site-js1-text)]">
                    將同步於「進行中訂單」自動新增對應訂單（共 {linkedTargetCount} 項成品）
                  </span>
                  <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--card)] p-0.5">
                    {(["一般庫存下訂", "急件下訂"] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setMpPoOrderType(t)}
                        className={`whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors ${
                          mpPoOrderType === t
                            ? t === "急件下訂"
                              ? "bg-[var(--error)] text-white"
                              : "bg-[var(--primary)] text-[var(--primary-foreground)]"
                            : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                        }`}
                      >
                        {t === "一般庫存下訂" ? "一般庫存" : t}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="max-w-xs">
                  <label className="mb-1 block text-[11px] font-semibold text-[var(--foreground)]">
                    連動訂單・成品預計交期
                  </label>
                  <DatePickerInput
                    value={mpPoDueDate}
                    onChange={(next) => {
                      setMpPoDueDate(next);
                      setMpPoDueTouched(true);
                    }}
                  />
                </div>
              </div>
            )}

            {/* 備註 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-[var(--muted-foreground)]">
                  給協力廠備註（選填）
                </label>
                <input
                  type="text"
                  value={mpNote}
                  onChange={(e) => setMpNote(e.target.value)}
                  placeholder="輸入備註（協力廠可見）"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--muted-foreground)]">
                  內部備註（選填）
                </label>
                <input
                  type="text"
                  value={mpInternalNote}
                  onChange={(e) => setMpInternalNote(e.target.value)}
                  placeholder="僅內部廠務可見"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
                />
              </div>
            </div>

            {mpError && (
              <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
                {mpError}
              </div>
            )}
          </div>
        </SafeFormModal>
      )}

      {/* 退回上一步／作廢二次確認對話框 */}
      <NoticeDialog
        open={Boolean(actionConfirm)}
        mode={actionConfirm?.promptReason ? "prompt" : "confirm"}
        title="貼心提醒"
        message={actionConfirm?.message || ""}
        placeholder={actionConfirm?.promptReason ? "請輸入作廢原因" : undefined}
        requiredInput={Boolean(actionConfirm?.promptReason)}
        confirmText={actionConfirm?.danger ? "確認作廢" : "確認退回"}
        cancelText="取消"
        danger={Boolean(actionConfirm?.danger)}
        onConfirm={(reason) => {
          if (!actionConfirm) return;
          const target = actionConfirm;
          setActionConfirm(null);
          void executeStatusAction(target.item, target.action, reason);
        }}
        onCancel={() => setActionConfirm(null)}
      />
    </div>
  );
}
