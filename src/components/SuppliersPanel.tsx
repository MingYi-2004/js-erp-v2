"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Plus,
  Loader2,
  Trash2,
  AlertCircle,
  Truck,
} from "lucide-react";
import { FolderTabsBar, type FolderTabItem } from "@/components/FolderTabsBar";
import { SafeFormModal } from "@/components/SafeFormModal";
import { QuantityInput } from "@/components/QuantityInput";
import { DatePickerInput } from "@/components/DatePickerInput";
import { RecurringPoPanel } from "@/components/RecurringPoPanel";
import { MaterialPickupPanel } from "@/components/MaterialPickupPanel";
import { formatMmDd, getTodayIso } from "@/lib/taiwanTime";
import {
  createDefaultHistoryPeriod,
  HistoryPeriodFilter,
  isDateInHistoryPeriod,
  type HistoryPeriodState,
} from "@/components/HistoryPeriodFilter";
import {
  groupPurchaseOrders,
  type GroupedPurchaseOrder,
} from "@/lib/orderGrouping";
import { getRestDayInfo } from "@/lib/twHolidays";
import type { CatalogItem, PurchaseOrderItem, SiteItem, SupplierItem } from "@/types/erp";

type SupplierSubTab = "active" | "materials" | "completed" | "voided" | "recurring";
type ActiveOrderTypeTab = "all" | "urgent" | "stock" | "recurring";
type LineCategoryFilter = "全部" | "線架" | "線槽" | "燈槽" | "配件";
const LINE_CATEGORIES: LineCategoryFilter[] = ["全部", "線架", "線槽", "燈槽", "配件"];

interface PoProductLine {
  key: string;
  category: LineCategoryFilter;
  sku: string;
  specSummary: string;
  unit: string;
  qty: number;
  query: string;
  results: CatalogItem[];
  searching: boolean;
}

function formatOrderTypeLabel(orderType?: string | null, isRecurring?: boolean): string {
  if (orderType === "急件下訂") return "急件下訂";
  if (isRecurring) return "定期下訂";
  return "一般庫存";
}

function makeKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `po_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function createEmptyPoLine(): PoProductLine {
  return {
    key: `poline_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    category: "配件",
    sku: "",
    specSummary: "",
    unit: "",
    qty: 1,
    query: "",
    results: [],
    searching: false,
  };
}

interface SuppliersPanelProps {
  selectedPoId: string | null;
  onSelectPo: (po: PurchaseOrderItem | null, groupItems?: PurchaseOrderItem[]) => void;
  sites?: SiteItem[];
  isOnline: boolean;
  canOrderSupplier?: boolean;
  canPrepareMaterial?: boolean;
  canVoidDocs?: boolean;
  operatorName?: string;
  refreshSignal: number;
  onChanged: () => void;
  prefillItem?: {
    sku: string;
    spec_summary: string;
    unit: string;
    default_supplier?: string | null;
    nonce: number;
  } | null;
  onConsumedPrefill?: () => void;
  modalOnly?: boolean;
  externalOpenRequest?: { dueDate: string; nonce: number } | null;
  onExternalModalClose?: () => void;
}

export function SuppliersPanel({
  selectedPoId,
  onSelectPo,
  sites,
  isOnline,
  canOrderSupplier = true,
  canPrepareMaterial = false,
  canVoidDocs = false,
  operatorName = "",
  refreshSignal,
  onChanged,
  prefillItem = null,
  onConsumedPrefill,
  modalOnly = false,
  externalOpenRequest = null,
  onExternalModalClose,
}: SuppliersPanelProps) {
  const [subTab, setSubTab] = useState<SupplierSubTab>("active");
  const [activeTypeTab, setActiveTypeTab] = useState<ActiveOrderTypeTab>("all");
  const [recurringDueCount, setRecurringDueCount] = useState(0);
  const [materialSummaryItems, setMaterialSummaryItems] = useState<
    Array<{ supplier_name: string; status: string; is_voided: boolean }>
  >([]);
  const [materialActiveCountOverride, setMaterialActiveCountOverride] = useState<number | null>(null);
  const [materialModalOpen, setMaterialModalOpen] = useState(false);
  const [materialRefreshSignal, setMaterialRefreshSignal] = useState(0);
  const [historyPeriod, setHistoryPeriod] = useState<HistoryPeriodState>(createDefaultHistoryPeriod);
  const [orders, setOrders] = useState<PurchaseOrderItem[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const [q, setQ] = useState("");
  const [supplierFilter, setSupplierFilter] = useState<string>("");

  // 新增協力廠下訂彈窗
  const [poModalOpen, setPoModalOpen] = useState(false);
  const [poSupplierName, setPoSupplierName] = useState("昌龍");
  const [poOrderType, setPoOrderType] = useState<"一般庫存下訂" | "急件下訂">("一般庫存下訂");
  const [poDueDate, setPoDueDate] = useState(getTodayIso());
  const [poLines, setPoLines] = useState<PoProductLine[]>([createEmptyPoLine()]);
  const [poSupplierNote, setPoSupplierNote] = useState("");
  const [poInternalNote, setPoInternalNote] = useState("");
  const [poIdemKey, setPoIdemKey] = useState("");
  const [poSubmitting, setPoSubmitting] = useState(false);
  const [poFormError, setPoFormError] = useState("");
  const searchTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const today = useMemo(() => getTodayIso(), []);

  const hasLoadedRef = useRef(false);

  const historyMonthParam =
    historyPeriod.mode === "month"
      ? `${historyPeriod.year}-${String(historyPeriod.monthIndex + 1).padStart(2, "0")}`
      : "";

  const loadData = useCallback(async () => {
    const isInitial = !hasLoadedRef.current;
    if (isInitial) setLoading(true);
    setErrorMsg("");
    try {
      if (modalOnly) {
        const supRes = await fetch("/api/suppliers?includeInactive=true", { cache: "no-store" });
        const supJson = (await supRes.json()) as { suppliers?: SupplierItem[] };
        setSuppliers(supJson.suppliers ?? []);
        hasLoadedRef.current = true;
        return;
      }
      const poUrl = historyMonthParam
        ? `/api/purchase-orders?pendingOnly=false&includeVoided=true&month=${encodeURIComponent(historyMonthParam)}`
        : "/api/purchase-orders?pendingOnly=false&includeVoided=true";
      const [poRes, supRes, recRes, matRes] = await Promise.all([
        fetch(poUrl, { cache: "no-store" }),
        fetch("/api/suppliers?includeInactive=true", { cache: "no-store" }),
        fetch("/api/recurring-po", { cache: "no-store" }).catch(() => null),
        fetch("/api/supplier-materials", { cache: "no-store" }).catch(() => null),
      ]);
      const poJson = (await poRes.json()) as { items?: PurchaseOrderItem[]; error?: string };
      const supJson = (await supRes.json()) as { suppliers?: SupplierItem[] };
      if (!poRes.ok) throw new Error(poJson.error || "讀取協力廠訂單失敗");
      setOrders(poJson.items ?? []);
      setSuppliers(supJson.suppliers ?? []);
      if (recRes && recRes.ok) {
        const recJson = (await recRes.json()) as { dueCount?: number };
        setRecurringDueCount(recJson.dueCount ?? 0);
      }
      if (matRes && matRes.ok) {
        const matJson = (await matRes.json()) as {
          items?: Array<{ supplier_name: string; status: string; is_voided: boolean }>;
        };
        setMaterialSummaryItems(matJson.items ?? []);
        setMaterialActiveCountOverride(null);
      }
      hasLoadedRef.current = true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "連線失敗");
    } finally {
      if (isInitial) setLoading(false);
    }
  }, [historyMonthParam, modalOnly]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshSignal]);

  const activeSuppliers = useMemo(
    () => suppliers.filter((s) => s.is_active),
    [suppliers]
  );

  const filteredOrders = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return orders.filter((po) => {
      if (supplierFilter && po.supplier_name !== supplierFilter) return false;
      if (!kw) return true;
      const hay = `${po.po_no} ${po.supplier_name} ${po.sku} ${po.spec_summary || ""} ${po.supplier_note} ${po.internal_note}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [orders, q, supplierFilter]);

  const allGroups = useMemo(
    () => groupPurchaseOrders(filteredOrders),
    [filteredOrders]
  );

  const activeGroups = useMemo(
    () => allGroups.filter((g) => !g.is_all_voided && !g.is_all_closed),
    [allGroups]
  );

  const urgentActiveGroups = useMemo(
    () => activeGroups.filter((g) => g.order_type === "急件下訂"),
    [activeGroups]
  );

  const recurringActiveGroups = useMemo(
    () => activeGroups.filter((g) => g.order_type !== "急件下訂" && g.is_recurring),
    [activeGroups]
  );

  const stockActiveGroups = useMemo(
    () => activeGroups.filter((g) => g.order_type !== "急件下訂" && !g.is_recurring),
    [activeGroups]
  );

  const activeOrderTypeTabs = useMemo<FolderTabItem<ActiveOrderTypeTab>[]>(
    () => [
      { id: "all", label: "全部" },
      { id: "urgent", label: "急件", count: urgentActiveGroups.length, dotClass: "bg-[var(--error)]" },
      { id: "stock", label: "一般庫存", count: stockActiveGroups.length, dotClass: "bg-[#2563EB]" },
      {
        id: "recurring",
        label: "定期下訂",
        count: recurringActiveGroups.length,
        dotClass: "bg-[#F59E0B]",
      },
    ],
    [urgentActiveGroups.length, stockActiveGroups.length, recurringActiveGroups.length]
  );

  const filteredActiveGroups = useMemo(() => {
    if (activeTypeTab === "urgent") return urgentActiveGroups;
    if (activeTypeTab === "stock") return stockActiveGroups;
    if (activeTypeTab === "recurring") return recurringActiveGroups;
    return activeGroups;
  }, [activeTypeTab, activeGroups, urgentActiveGroups, stockActiveGroups, recurringActiveGroups]);

  const completedGroupsAll = useMemo(
    () => allGroups.filter((g) => !g.is_all_voided && g.is_all_closed),
    [allGroups]
  );

  const completedGroups = useMemo(
    () =>
      completedGroupsAll.filter((g) =>
        isDateInHistoryPeriod(g.delivered_at || g.due_date || g.created_at, historyPeriod)
      ),
    [completedGroupsAll, historyPeriod]
  );

  const voidedGroupsAll = useMemo(
    () => allGroups.filter((g) => g.is_all_voided),
    [allGroups]
  );

  const voidedGroups = useMemo(
    () =>
      voidedGroupsAll.filter((g) =>
        isDateInHistoryPeriod(g.delivered_at || g.due_date || g.created_at, historyPeriod)
      ),
    [voidedGroupsAll, historyPeriod]
  );

  const materialActiveCount = useMemo(() => {
    if (subTab === "materials" && materialActiveCountOverride !== null) {
      return materialActiveCountOverride;
    }
    return materialSummaryItems.filter((p) => {
      if (p.is_voided || p.status === "已載走結案") return false;
      if (supplierFilter && p.supplier_name !== supplierFilter) return false;
      return true;
    }).length;
  }, [subTab, materialActiveCountOverride, materialSummaryItems, supplierFilter]);

  const supplierFolderTabs = useMemo<FolderTabItem<SupplierSubTab>[]>(
    () => [
      { id: "active", label: "進行中訂單", count: activeGroups.length, dotClass: "bg-[#2563EB]" },
      {
        id: "materials",
        label: "待載原料",
        count: materialActiveCount,
        dotClass: "bg-[#D97706]",
      },
      { id: "completed", label: "交貨完成", count: completedGroupsAll.length, dotClass: "bg-[#22C55E]" },
      { id: "voided", label: "已作廢", count: voidedGroupsAll.length, dotClass: "bg-[#A39E93]" },
      {
        id: "recurring",
        label: "定期下訂",
        count: recurringDueCount,
        dotClass: "bg-[#F59E0B]",
        badgeAlert: true,
      },
    ],
    [
      activeGroups.length,
      materialActiveCount,
      completedGroupsAll.length,
      voidedGroupsAll.length,
      recurringDueCount,
    ]
  );

  const closeCreatePo = () => {
    setPoModalOpen(false);
    onExternalModalClose?.();
  };

  const openCreatePo = (presetDueDate?: string) => {
    const defaultSup =
      activeSuppliers.find((s) => s.name === "昌龍")?.name ||
      activeSuppliers[0]?.name ||
      "昌龍";
    setPoSupplierName(defaultSup);
    setPoOrderType("一般庫存下訂");
    setPoDueDate(presetDueDate || getTodayIso());
    setPoLines([createEmptyPoLine()]);
    setPoSupplierNote("");
    setPoInternalNote("");
    setPoFormError("");
    setPoIdemKey(makeKey());
    setPoModalOpen(true);
  };

  const consumedExternalNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!externalOpenRequest || !canOrderSupplier) return;
    if (consumedExternalNonceRef.current === externalOpenRequest.nonce) return;
    consumedExternalNonceRef.current = externalOpenRequest.nonce;
    openCreatePo(externalOpenRequest.dueDate);
  }, [externalOpenRequest, canOrderSupplier, activeSuppliers]);

  // 從「產編查詢／廠房庫存」一鍵帶入下訂協力廠
  const consumedPrefillNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!prefillItem || !canOrderSupplier) return;
    if (consumedPrefillNonceRef.current === prefillItem.nonce) return;
    consumedPrefillNonceRef.current = prefillItem.nonce;

    const preferredSup =
      (prefillItem.default_supplier &&
        activeSuppliers.find((s) => s.name === prefillItem.default_supplier)?.name) ||
      prefillItem.default_supplier ||
      activeSuppliers.find((s) => s.name === "昌龍")?.name ||
      activeSuppliers[0]?.name ||
      "昌龍";

    setSubTab("active");
    setPoSupplierName(preferredSup);
    setPoOrderType("一般庫存下訂");
    setPoDueDate(getTodayIso());
    setPoLines([
      {
        key: `poline_${Date.now()}_prefill`,
        category: "全部",
        sku: prefillItem.sku,
        specSummary: prefillItem.spec_summary || prefillItem.sku,
        unit: prefillItem.unit || "支",
        qty: 1,
        query: "",
        results: [],
        searching: false,
      },
    ]);
    setPoSupplierNote("");
    setPoInternalNote("");
    setPoFormError("");
    setPoIdemKey(makeKey());
    setPoModalOpen(true);
    onConsumedPrefill?.();
  }, [prefillItem, canOrderSupplier, activeSuppliers, onConsumedPrefill]);

  const updatePoLine = (key: string, patch: Partial<PoProductLine>) => {
    setPoLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const searchPoSku = (key: string, queryText: string, overrideCategory?: LineCategoryFilter) => {
    const target = poLines.find((l) => l.key === key);
    const cat = overrideCategory ?? target?.category ?? "全部";
    updatePoLine(key, {
      query: queryText,
      ...(overrideCategory ? { category: overrideCategory } : {}),
    });

    const prevTimer = searchTimersRef.current[key];
    if (prevTimer) clearTimeout(prevTimer);

    const trimmed = queryText.trim();
    if (!trimmed) {
      updatePoLine(key, { results: [], searching: false });
      return;
    }

    searchTimersRef.current[key] = setTimeout(async () => {
      updatePoLine(key, { searching: true });
      try {
        const params = new URLSearchParams({
          q: trimmed,
          pageSize: "30",
          stockableOnly: "true",
          smartPrefix: "true",
        });
        if (cat === "線架" || cat === "線槽" || cat === "燈槽") {
          params.set("nature", cat);
        } else if (cat === "配件") {
          params.set("attribute", "配件");
        }
        const res = await fetch(`/api/catalog?${params.toString()}`, { cache: "no-store" });
        const json = (await res.json()) as { items?: CatalogItem[] };
        updatePoLine(key, { results: json.items ?? [], searching: false });
      } catch {
        updatePoLine(key, { results: [], searching: false });
      }
    }, 250);
  };

  const validPoLines = poLines.filter((l) => l.sku && l.qty > 0);

  const handleCreatePo = async () => {
    setPoFormError("");
    if (!isOnline) {
      setPoFormError("目前離線，無法建立訂單");
      return;
    }
    if (!poSupplierName || !poDueDate || validPoLines.length === 0) {
      setPoFormError("請選擇協力廠、交期與至少一項產品");
      return;
    }
    setPoSubmitting(true);
    try {
      const supObj = suppliers.find((s) => s.name === poSupplierName);
      const res = await fetch("/api/purchase-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          supplier_id: supObj?.id,
          supplier_name: poSupplierName,
          order_type: poOrderType,
          due_date: poDueDate,
          supplier_note: poSupplierNote.trim(),
          internal_note: poInternalNote.trim(),
          created_by: operatorName,
          idempotency_key: poIdemKey,
          items: validPoLines.map((l) => ({ sku: l.sku, qty: l.qty })),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setPoFormError(json.error || "建立訂單失敗");
        return;
      }
      closeCreatePo();
      onChanged();
      if (!modalOnly) void loadData();
    } catch {
      setPoFormError("連線失敗，請重試");
    } finally {
      setPoSubmitting(false);
    }
  };

  const renderPoGroups = (
    groups: GroupedPurchaseOrder[],
    emptyLabel: string,
    includeVoidedItems: boolean
  ) => {
    if (groups.length === 0) {
      return (
        <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
          <Truck className="h-7 w-7 opacity-40" />
          <span>{emptyLabel}</span>
        </div>
      );
    }

    return (
      <div className="space-y-2">
        {groups.map((grp) => {
          const selected = Boolean(
            selectedPoId && grp.items.some((it) => it.id === selectedPoId)
          );
          const isOverdue = !grp.is_all_voided && !grp.is_all_closed && grp.due_date < today;
          const isDelivered = grp.is_all_closed && !grp.is_all_voided;
          const typeLabel = formatOrderTypeLabel(grp.order_type, grp.is_recurring);
          const visibleItems = includeVoidedItems
            ? grp.items
            : grp.items.filter((x) => !x.is_voided);
          const listItems = visibleItems.length > 0 ? visibleItems : grp.items;
          const primaryItem =
            listItems.find((x) => !x.is_voided && !x.is_closed) ?? listItems[0];

          return (
            <button
              key={grp.groupKey}
              type="button"
              data-keep-selection="true"
              onClick={() => onSelectPo(primaryItem, grp.items)}
              className={`w-full rounded-xl border p-3 text-left transition-all space-y-2 ${
                selected
                  ? "border-2 border-[var(--primary)] bg-[var(--site-js1-bg)]"
                  : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]/50"
              }`}
            >
              {/* 頂列第 1 排：左（協力廠 + 訂單編號 + 共 N 項）｜ 右（類型 + 狀態） */}
              <div className="space-y-1 border-b border-[var(--border)]/70 pb-2">
                <div className="flex items-center justify-between gap-2">
                  <div
                    className={`flex items-center gap-1.5 min-w-0 flex-1 ${
                      grp.is_all_voided ? "doc-voided" : ""
                    }`}
                  >
                    <span className="shrink-0 rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--foreground)]">
                      {grp.supplier_name}
                    </span>
                    <span className="shrink-0 text-[10px] text-[var(--muted-foreground)]">
                      訂單編號
                    </span>
                    <span className="font-mono text-xs font-bold text-[var(--foreground)] truncate">
                      {grp.display_po_no}
                    </span>
                    {listItems.length > 1 && (
                      <span className="shrink-0 rounded border border-[var(--primary)]/30 bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-js1-text)]">
                        共 {listItems.length} 項
                      </span>
                    )}
                  </div>

                  <div className="shrink-0 flex items-center gap-1.5 whitespace-nowrap">
                    {!grp.is_all_voided && (
                      <span
                        className={`text-[10px] font-bold ${
                          grp.order_type === "急件下訂"
                            ? "text-[var(--error)]"
                            : grp.is_recurring
                            ? "text-amber-700"
                            : "text-[var(--muted-foreground)]"
                        }`}
                      >
                        {typeLabel}
                      </span>
                    )}
                    <span className="text-[11px] font-bold">
                      {grp.is_all_voided ? (
                        <span className="text-[var(--muted-foreground)] font-semibold">已作廢</span>
                      ) : grp.is_all_closed ? (
                        <span className="text-[var(--success)]">交貨完成</span>
                      ) : isOverdue ? (
                        <span className="text-[var(--error)]">逾期</span>
                      ) : grp.is_partially_received ? (
                        <span className="text-[var(--warning)]">部分到貨</span>
                      ) : grp.is_all_confirmed ? (
                        <span className="text-[var(--primary)]">已接單</span>
                      ) : (
                        <span className="text-[var(--muted-foreground)] font-semibold">待確認</span>
                      )}
                    </span>
                  </div>
                </div>

                {/* 頂列第 2 排：左（下單日 · 協力廠備註 · 內部備註）｜ 右（建單人移至日期左側 + 預交/交貨日） */}
                <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted-foreground)]">
                  <div
                    className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0"
                    title={[
                      grp.supplier_note ? `給協力廠備註：${grp.supplier_note}` : "",
                      grp.internal_note ? `內部備註：${grp.internal_note}` : "",
                    ]
                      .filter(Boolean)
                      .join(" ｜ ")}
                  >
                    <span className="font-mono shrink-0">訂 {formatMmDd(grp.created_at)}</span>
                    {grp.supplier_note && (
                      <span className="truncate max-w-full">· 備註：{grp.supplier_note}</span>
                    )}
                    {grp.internal_note && (
                      <span className="inline-flex items-center rounded border border-amber-300/90 bg-amber-50 px-1.5 py-0 text-[10.5px] font-semibold text-amber-900 max-w-full truncate">
                        內部：{grp.internal_note}
                      </span>
                    )}
                  </div>
                  <div className="shrink-0 flex items-center gap-1.5 whitespace-nowrap">
                    {grp.created_by && (
                      <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--foreground)]">
                        {grp.created_by}
                      </span>
                    )}
                    {isDelivered ? (
                      <span className="font-mono font-bold text-[var(--success)]">
                        交 {formatMmDd(grp.delivered_at || grp.due_date)}
                      </span>
                    ) : (
                      <span
                        className={`font-mono ${
                          isOverdue
                            ? "font-bold text-[var(--error)]"
                            : "font-semibold text-[var(--foreground)]"
                        }`}
                      >
                        預 {formatMmDd(grp.due_date)}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* 品項列表：外部最多顯示 3 項，點擊展開全部並可分項進貨點收 */}
              <div className="space-y-1">
                {listItems.slice(0, 3).map((po) => {
                  const unitLabel = po.unit || "支";
                  const itemDone = !po.is_voided && (po.is_closed || po.received_qty >= po.ordered_qty);
                  return (
                    <div
                      key={po.id}
                      className={`flex items-center justify-between gap-2 text-[11px] ${
                        po.is_voided ? "doc-voided opacity-65" : ""
                      }`}
                    >
                      <span className="font-semibold text-[var(--foreground)] truncate">
                        {po.spec_summary || po.sku}
                      </span>
                      <span className="shrink-0 font-mono whitespace-nowrap">
                        <span className={itemDone ? "font-bold text-[var(--success)]" : "font-bold text-[var(--foreground)]"}>
                          交 {po.received_qty}
                        </span>
                        <span className="text-[var(--muted-foreground)]">
                          {" "}
                          / 總 {po.ordered_qty} {unitLabel}
                        </span>
                      </span>
                    </div>
                  );
                })}
                {listItems.length > 3 && (
                  <div className="pt-0.5 text-[10px] font-semibold text-[var(--primary)]">
                    … 還有 {listItems.length - 3} 項品項，點擊檢視全部與分項點收
                  </div>
                )}
              </div>
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div className={modalOnly ? "" : "space-y-2.5 md:space-y-3"}>
      {!modalOnly && (
        <>
      {/* 頂部工具列：手機與電腦皆為單排（搜尋欄 ＋ 全部協力廠 ＋ 電腦新增下訂） */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex items-center gap-1.5 md:gap-2 shadow-sm md:shadow-none">
          <div className="relative flex-1 min-w-0">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜尋單號、協力廠或編號"
              className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs focus:border-[var(--primary)] focus:outline-none"
            />
          </div>

          <select
            value={supplierFilter}
            onChange={(e) => setSupplierFilter(e.target.value)}
            aria-label="切換協力廠"
            className="h-8 shrink-0 max-w-[116px] md:max-w-none rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs font-medium"
          >
            <option value="">全部協力廠</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>

          {canOrderSupplier && (
            <button
              type="button"
              onClick={() => {
                if (subTab === "materials") {
                  setMaterialModalOpen(true);
                } else {
                  openCreatePo();
                }
              }}
              className="hidden md:inline-flex shrink-0 h-8 whitespace-nowrap items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-foreground)]"
            >
              <Plus className="h-3.5 w-3.5" />
              {subTab === "materials" ? "新增待載原料" : "新增下訂"}
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-[var(--error)] bg-red-50 px-4 py-2.5 text-xs text-[var(--error)]">
          {errorMsg}
        </div>
      )}

      {/* 頁籤式清單（進行中訂單 / 待載原料 / 交貨完成 / 已作廢 / 定期下訂） */}
      <FolderTabsBar
        tabs={supplierFolderTabs}
        activeTab={subTab}
        onSelect={setSubTab}
      >
        {subTab === "materials" ? (
          <MaterialPickupPanel
            mode="staff"
            supplierFilter={supplierFilter}
            searchQuery={q}
            suppliers={suppliers}
            sites={sites}
            isOnline={isOnline}
            canCreate={canOrderSupplier}
            canPrepareMaterial={canPrepareMaterial}
            canConfirmPickup={canPrepareMaterial || canOrderSupplier}
            canVoidDocs={canVoidDocs}
            createOpen={materialModalOpen}
            onCloseCreate={() => setMaterialModalOpen(false)}
            refreshSignal={refreshSignal + materialRefreshSignal}
            onCountChange={(activeCnt) => setMaterialActiveCountOverride(activeCnt)}
            onChanged={() => {
              onChanged();
              void loadData();
              setMaterialRefreshSignal((n) => n + 1);
            }}
          />
        ) : subTab === "recurring" ? (
          <RecurringPoPanel
            suppliers={suppliers}
            canOrderSupplier={canOrderSupplier}
            isOnline={isOnline}
            refreshSignal={refreshSignal}
            onSubmitted={() => {
              onChanged();
              void loadData();
            }}
            onDueCountChange={setRecurringDueCount}
          />
        ) : loading ? (
          <div className="flex items-center justify-center py-14 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            載入中...
          </div>
        ) : subTab === "active" ? (
          <FolderTabsBar
            tabs={activeOrderTypeTabs}
            activeTab={activeTypeTab}
            onSelect={setActiveTypeTab}
          >
            {renderPoGroups(
              filteredActiveGroups,
              activeTypeTab === "urgent"
                ? "目前無急件進行中訂單"
                : activeTypeTab === "stock"
                ? "目前無一般庫存進行中訂單"
                : activeTypeTab === "recurring"
                ? "目前無定期下訂進行中訂單"
                : "目前無進行中協力廠訂單",
              false
            )}
          </FolderTabsBar>
        ) : subTab === "completed" ? (
          <div className="space-y-2.5">
            <HistoryPeriodFilter
              value={historyPeriod}
              onChange={setHistoryPeriod}
              totalCount={completedGroupsAll.length}
              visibleCount={completedGroups.length}
            />
            {renderPoGroups(completedGroups, "尚無交貨完成訂單", false)}
          </div>
        ) : (
          <div className="space-y-2.5">
            <HistoryPeriodFilter
              value={historyPeriod}
              onChange={setHistoryPeriod}
              totalCount={voidedGroupsAll.length}
              visibleCount={voidedGroups.length}
            />
            {renderPoGroups(voidedGroups, "尚無已作廢訂單", true)}
          </div>
        )}
      </FolderTabsBar>
        </>
      )}

      {/* 新增協力廠下訂彈窗（比照新增排程統一版型） */}
      <SafeFormModal
        open={poModalOpen}
        title="新增下訂"
        headerExtra={
          <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
            {(["一般庫存下訂", "急件下訂"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setPoOrderType(t)}
                className={`whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors ${
                  poOrderType === t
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
        }
        isDirty={Boolean(
          poSupplierNote.trim() ||
            poInternalNote.trim() ||
            poLines.some((l) => l.sku || l.query.trim())
        )}
        onClose={closeCreatePo}
        footer={
          <div className="flex w-full items-center justify-between gap-3">
            <div className="flex-1 text-center">
              {(() => {
                const rest = getRestDayInfo(poDueDate);
                return rest.isRestDay ? (
                  <span className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-bold text-[var(--error)]">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    預計交期為休息日（{rest.label}）
                  </span>
                ) : null;
              })()}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={closeCreatePo}
                className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-[11px] font-medium"
              >
                取消
              </button>
              <button
                type="button"
                disabled={poSubmitting || !isOnline || !poSupplierName || validPoLines.length === 0}
                onClick={() => void handleCreatePo()}
                className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
              >
                {poSubmitting && <Loader2 className="h-3 w-3 animate-spin" />}
                建立下訂 ({validPoLines.length} 項)
              </button>
            </div>
          </div>
        }
      >
        <div className="min-h-[420px] space-y-4 text-xs pb-16">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">協力廠</label>
              <select
                value={poSupplierName}
                onChange={(e) => setPoSupplierName(e.target.value)}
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
              <label className="mb-1 block font-semibold">預計交期</label>
              <DatePickerInput value={poDueDate} onChange={setPoDueDate} />
            </div>
          </div>

          <div className="space-y-2 border-t border-[var(--border)] pt-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold">產品編號 ({poLines.length})</span>
              <button
                type="button"
                onClick={() => setPoLines((prev) => [...prev, createEmptyPoLine()])}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-2.5 py-1 text-[11px] font-bold text-[var(--site-js1-text)]"
              >
                <Plus className="h-3.5 w-3.5" />
                新增產品
              </button>
            </div>

            <div className="space-y-2.5">
              {poLines.map((line, idx) => (
                <div
                  key={line.key}
                  className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-2.5 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                      品項 #{idx + 1}
                    </span>
                    <div className="flex items-center gap-1">
                      {!line.sku && (
                        <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--card)] p-0.5">
                          {LINE_CATEGORIES.map((cat) => (
                            <button
                              key={cat}
                              type="button"
                              onClick={() => {
                                if (line.query.trim()) {
                                  searchPoSku(line.key, line.query, cat);
                                } else {
                                  updatePoLine(line.key, { category: cat });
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
                      {poLines.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setPoLines((prev) => prev.filter((l) => l.key !== line.key))
                          }
                          className="ml-1 inline-flex items-center gap-0.5 text-[11px] text-[var(--error)] hover:underline"
                        >
                          <Trash2 className="h-3 w-3" />
                          移除
                        </button>
                      )}
                    </div>
                  </div>

                  {line.sku ? (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--primary)] bg-[var(--card)] px-2.5 py-1.5">
                      <div className="min-w-0">
                        <div className="font-mono font-bold">{line.sku}</div>
                        <div className="truncate text-[11px] text-[var(--secondary-foreground)]">
                          {line.specSummary}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          updatePoLine(line.key, {
                            sku: "",
                            specSummary: "",
                            unit: "",
                            query: "",
                            results: [],
                          })
                        }
                        className="shrink-0 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px]"
                      >
                        重選
                      </button>
                    </div>
                  ) : (
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
                      <input
                        type="text"
                        value={line.query}
                        onChange={(e) => searchPoSku(line.key, e.target.value)}
                        placeholder="搜尋編號或規格"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] py-1.5 pl-8 pr-7 text-xs focus:border-[var(--primary)] focus:outline-none"
                      />
                      {line.searching && (
                        <Loader2 className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-[var(--muted-foreground)]" />
                      )}
                      {line.results.length > 0 && (
                        <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-48 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)] shadow-xl">
                          {line.results.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() =>
                                updatePoLine(line.key, {
                                  sku: item.sku,
                                  specSummary: item.spec_summary,
                                  unit: item.unit || "支",
                                  results: [],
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

                  <QuantityInput
                    size="sm"
                    min={1}
                    value={line.qty}
                    rightLabel={line.unit ? `數量(${line.unit})` : "數量(支/只/片)"}
                    onChange={(nextQty) => updatePoLine(line.key, { qty: nextQty })}
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block text-[var(--muted-foreground)]">給協力廠備註（選填）</label>
              <input
                type="text"
                value={poSupplierNote}
                onChange={(e) => setPoSupplierNote(e.target.value)}
                placeholder="輸入備註"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[var(--muted-foreground)]">內部備註（選填）</label>
              <input
                type="text"
                value={poInternalNote}
                onChange={(e) => setPoInternalNote(e.target.value)}
                placeholder="僅內部可見"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
            </div>
          </div>

          {poFormError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {poFormError}
            </div>
          )}
        </div>
      </SafeFormModal>
      {/* 非待載原料頁籤時靜默同步頁籤角標數 */}
      {!modalOnly && subTab !== "materials" && (
        <div className="hidden">
          <MaterialPickupPanel
            mode="staff"
            supplierFilter={supplierFilter}
            searchQuery={q}
            suppliers={suppliers}
            sites={sites}
            isOnline={isOnline}
            canCreate={false}
            refreshSignal={refreshSignal + materialRefreshSignal}
            onCountChange={(activeCnt) => setMaterialActiveCountOverride(activeCnt)}
          />
        </div>
      )}

      {/* 手機端左下角懸浮按鈕（依目前頁籤自動切換為「新增待載原料」或「新增下訂」） */}
      {!modalOnly && canOrderSupplier && (
        <button
          type="button"
          onClick={() => {
            if (subTab === "materials") {
              setMaterialModalOpen(true);
            } else {
              openCreatePo();
            }
          }}
          className="md:hidden fixed left-3 mobile-fab-bottom z-30 inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 py-3 text-xs font-bold text-[var(--primary-foreground)] shadow-lg active:scale-95 transition-transform"
        >
          <Plus className="h-4 w-4" />
          {subTab === "materials" ? "新增待載原料" : "新增下訂"}
        </button>
      )}
    </div>
  );
}
