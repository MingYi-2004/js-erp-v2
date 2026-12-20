"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Plus,
  Loader2,
  Eye,
  EyeOff,
  Folder,
  Trash2,
  AlertCircle,
  Truck,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { QuantityInput } from "@/components/QuantityInput";
import { DatePickerInput } from "@/components/DatePickerInput";
import { RecurringPoPanel } from "@/components/RecurringPoPanel";
import {
  createDefaultHistoryPeriod,
  HistoryPeriodFilter,
  isDateInHistoryPeriod,
  type HistoryPeriodState,
} from "@/components/HistoryPeriodFilter";
import { getRestDayInfo } from "@/lib/twHolidays";
import type { CatalogItem, PurchaseOrderItem, SupplierItem } from "@/types/erp";

type SupplierSubTab = "active" | "history" | "recurring";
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

function getTodayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

function formatMmDd(iso?: string | null): string {
  if (!iso) return "-";
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso);
  if (m) return `${m[1]}/${m[2]}`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(5, 10);
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
}

function formatOrderTypeLabel(orderType?: string | null): string {
  return orderType === "急件下訂" ? "急件下訂" : "一般庫存";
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
  onSelectPo: (po: PurchaseOrderItem | null) => void;
  isOnline: boolean;
  canOrderSupplier?: boolean;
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
}

export function SuppliersPanel({
  selectedPoId,
  onSelectPo,
  isOnline,
  canOrderSupplier = true,
  operatorName = "",
  refreshSignal,
  onChanged,
  prefillItem = null,
  onConsumedPrefill,
}: SuppliersPanelProps) {
  const [subTab, setSubTab] = useState<SupplierSubTab>("active");
  const [recurringDueCount, setRecurringDueCount] = useState(0);
  const [historyPeriod, setHistoryPeriod] = useState<HistoryPeriodState>(createDefaultHistoryPeriod);
  const [orders, setOrders] = useState<PurchaseOrderItem[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const [q, setQ] = useState("");
  const [supplierFilter, setSupplierFilter] = useState<string>("");
  const [showVoided, setShowVoided] = useState(true);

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

  const loadData = useCallback(async () => {
    const isInitial = !hasLoadedRef.current;
    if (isInitial) setLoading(true);
    setErrorMsg("");
    try {
      const [poRes, supRes, recRes] = await Promise.all([
        fetch("/api/purchase-orders?pendingOnly=false&includeVoided=true", {
          cache: "no-store",
        }),
        fetch("/api/suppliers?includeInactive=true", { cache: "no-store" }),
        fetch("/api/recurring-po", { cache: "no-store" }).catch(() => null),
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
      hasLoadedRef.current = true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "連線失敗");
    } finally {
      if (isInitial) setLoading(false);
    }
  }, []);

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

  const activeOrders = useMemo(
    () => filteredOrders.filter((po) => !po.is_voided && !po.is_closed),
    [filteredOrders]
  );

  const historyOrdersAll = useMemo(
    () =>
      filteredOrders.filter((po) => {
        if (po.is_voided) return showVoided;
        return po.is_closed;
      }),
    [filteredOrders, showVoided]
  );

  const historyOrders = useMemo(
    () =>
      historyOrdersAll.filter((po) =>
        isDateInHistoryPeriod(po.due_date || po.created_at, historyPeriod)
      ),
    [historyOrdersAll, historyPeriod]
  );

  const openCreatePo = () => {
    const defaultSup =
      activeSuppliers.find((s) => s.name === "昌龍")?.name ||
      activeSuppliers[0]?.name ||
      "昌龍";
    setPoSupplierName(defaultSup);
    setPoOrderType("一般庫存下訂");
    setPoDueDate(getTodayIso());
    setPoLines([createEmptyPoLine()]);
    setPoSupplierNote("");
    setPoInternalNote("");
    setPoFormError("");
    setPoIdemKey(makeKey());
    setPoModalOpen(true);
  };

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
      setPoModalOpen(false);
      onChanged();
      void loadData();
    } catch {
      setPoFormError("連線失敗，請重試");
    } finally {
      setPoSubmitting(false);
    }
  };

  const renderPoTable = (rows: PurchaseOrderItem[], isHistory: boolean) => (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
      {rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
          <Truck className="h-7 w-7 opacity-40" />
          <span>{isHistory ? "尚無已結案或已作廢訂單" : "目前無進行中協力廠訂單"}</span>
        </div>
      ) : (
        <>
          {/* 手機版：3 欄上下排列卡片（無橫向捲軸、無重疊；點擊開啟詳情浮窗看三日期、內部備註與右上進貨） */}
          <div className="md:hidden p-2.5 space-y-2">
            {rows.map((po) => {
              const selected = selectedPoId === po.id;
              const isOverdue = !po.is_voided && !po.is_closed && po.due_date < today;
              const isDelivered = po.is_closed && !po.is_voided;
              const deliveredIso = po.last_received_info?.received_at || po.due_date;
              const unitLabel = po.unit || "支";
              const typeLabel = formatOrderTypeLabel(po.order_type);
              return (
                <button
                  key={po.id}
                  type="button"
                  data-keep-selection="true"
                  onClick={() => onSelectPo(po)}
                  className={`w-full rounded-xl border-2 p-2.5 text-left transition-all space-y-1.5 ${
                    selected
                      ? "border-[var(--primary)] bg-[var(--site-js1-bg)]"
                      : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
                  }`}
                >
                  {/* 卡片頂列：左（協力廠 + 訂單編號 PO...）｜ 右（一般庫存/急件下訂 + 狀態） */}
                  <div className="flex items-center justify-between gap-1.5">
                    <div className={`flex items-center gap-1 min-w-0 ${po.is_voided ? "doc-voided" : ""}`}>
                      <span className="shrink-0 rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--foreground)]">
                        {po.supplier_name}
                      </span>
                      <span className="shrink-0 text-[10px] text-[var(--muted-foreground)]">
                        訂單編號
                      </span>
                      <span className="font-mono text-[11px] font-bold text-[var(--foreground)] truncate">
                        {po.po_no}
                      </span>
                    </div>
                    <div className="shrink-0 flex items-center gap-1.5 whitespace-nowrap">
                      {!po.is_voided && (
                        <span
                          className={`text-[10px] font-bold ${
                            po.order_type === "急件下訂"
                              ? "text-[var(--error)]"
                              : "text-[var(--muted-foreground)]"
                          }`}
                        >
                          {typeLabel}
                        </span>
                      )}
                      <span className="text-[11px] font-bold">
                        {po.is_voided ? (
                          <span className="text-[var(--muted-foreground)] font-semibold">已作廢</span>
                        ) : po.is_closed ? (
                          <span className="text-[var(--success)]">交貨完成</span>
                        ) : isOverdue ? (
                          <span className="text-[var(--error)]">逾期</span>
                        ) : po.is_confirmed ? (
                          <span className="text-[var(--primary)]">已接單</span>
                        ) : (
                          <span className="text-[var(--muted-foreground)] font-semibold">待確認</span>
                        )}
                      </span>
                    </div>
                  </div>

                  {/* 3 欄上下對齊：左（訂 / 預 or 交）｜中（產品規格/備註）｜右（總量/交貨量） */}
                  <div
                    className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 border-t border-[var(--border)]/60 pt-1.5 ${
                      po.is_voided ? "doc-voided" : ""
                    }`}
                  >
                    {/* 左欄：下單日 / 預交日（交貨完成切換為「交」） */}
                    <div className="font-mono text-[10px] leading-snug whitespace-nowrap space-y-0.5">
                      <div className="text-[var(--muted-foreground)]">
                        訂 {formatMmDd(po.created_at)}
                      </div>
                      {isDelivered ? (
                        <div className="font-bold text-[var(--success)]">
                          交 {formatMmDd(deliveredIso)}
                        </div>
                      ) : (
                        <div
                          className={
                            isOverdue
                              ? "font-bold text-[var(--error)]"
                              : "font-semibold text-[var(--foreground)]"
                          }
                        >
                          預 {formatMmDd(po.due_date)}
                        </div>
                      )}
                    </div>

                    {/* 中欄：產品規格 / 備註 */}
                    <div className="min-w-0 leading-snug space-y-0.5">
                      <div className="text-[11px] font-semibold text-[var(--foreground)] truncate">
                        {po.spec_summary || po.sku}
                      </div>
                      <div className="text-[10px] text-[var(--muted-foreground)] truncate">
                        備註：{po.supplier_note || "-"}
                      </div>
                    </div>

                    {/* 右欄：總數量 / 當前交貨量 */}
                    <div className="font-mono text-[11px] text-right leading-snug whitespace-nowrap space-y-0.5 border-l border-[var(--border)]/60 pl-2">
                      <div className="text-[var(--muted-foreground)]">
                        總 <strong className="text-[var(--foreground)]">{po.ordered_qty}</strong>{" "}
                        <span className="text-[10px]">{unitLabel}</span>
                      </div>
                      <div
                        className={
                          po.received_qty >= po.ordered_qty
                            ? "font-bold text-[var(--success)]"
                            : "text-[var(--foreground)]"
                        }
                      >
                        交 <strong>{po.received_qty}</strong>{" "}
                        <span className="text-[10px]">{unitLabel}</span>
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* 電腦與平板版：固定欄寬對齊表格（下單/預(交)日、訂單編號/協力廠、規格/備註、交貨/總量、類型/狀態） */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full table-fixed text-left text-xs">
              <colgroup>
                <col className="w-[108px]" />
                <col className="w-[186px]" />
                <col />
                <col className="w-[124px]" />
                <col className="w-[132px]" />
              </colgroup>
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                  <th className="px-3 py-2 font-semibold">下單 / 預(交)日</th>
                  <th className="px-3 py-2 font-semibold">協力廠 / 訂單編號</th>
                  <th className="px-3 py-2 font-semibold">產品規格 / 備註</th>
                  <th className="px-2 py-2 font-semibold">
                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1">
                      <span className="text-right">交貨</span>
                      <span className="text-center">/</span>
                      <span className="text-left">總量</span>
                    </div>
                  </th>
                  <th className="px-2 py-2 text-center font-semibold">類型 / 狀態</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {rows.map((po) => {
                  const selected = selectedPoId === po.id;
                  const isOverdue = !po.is_voided && !po.is_closed && po.due_date < today;
                  const isDelivered = po.is_closed && !po.is_voided;
                  const deliveredIso = po.last_received_info?.received_at || po.due_date;
                  const typeLabel = formatOrderTypeLabel(po.order_type);
                  return (
                    <tr
                      key={po.id}
                      data-keep-selection="true"
                      onClick={() => onSelectPo(po)}
                      className={`cursor-pointer transition-colors ${
                        selected ? "bg-[var(--site-js1-bg)]" : "hover:bg-[var(--secondary)]/60"
                      }`}
                    >
                      <td
                        className={`px-3 py-2.5 font-mono whitespace-nowrap ${
                          po.is_voided ? "doc-voided" : ""
                        }`}
                      >
                        <div className="text-[10px] text-[var(--muted-foreground)]">
                          訂 {formatMmDd(po.created_at)}
                        </div>
                        {isDelivered ? (
                          <div className="font-bold text-[var(--success)]">
                            交 {formatMmDd(deliveredIso)}
                          </div>
                        ) : (
                          <div
                            className={
                              isOverdue
                                ? "font-bold text-[var(--error)]"
                                : "font-semibold text-[var(--foreground)]"
                            }
                          >
                            預 {formatMmDd(po.due_date)}
                          </div>
                        )}
                      </td>
                      <td className={`px-3 py-2.5 min-w-0 ${po.is_voided ? "doc-voided" : ""}`}>
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="shrink-0 rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[10px] font-semibold">
                            {po.supplier_name}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate">
                          <span className="text-[10px] text-[var(--muted-foreground)] mr-1">訂單編號</span>
                          <span className="font-mono text-[11px] font-bold text-[var(--foreground)]">
                            {po.po_no}
                          </span>
                        </div>
                      </td>
                      <td className={`px-3 py-2.5 min-w-0 ${po.is_voided ? "doc-voided" : ""}`}>
                        <div className="font-semibold text-[var(--foreground)] truncate">
                          {po.spec_summary || po.sku}
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-[var(--muted-foreground)] min-w-0">
                          <span className="shrink-0 font-mono text-[10px]">{po.sku}</span>
                          {po.supplier_note && (
                            <span className="truncate">· 備註：{po.supplier_note}</span>
                          )}
                        </div>
                      </td>
                      <td
                        className={`px-2 py-2.5 font-mono whitespace-nowrap ${
                          po.is_voided ? "doc-voided" : ""
                        }`}
                      >
                        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1">
                          <strong
                            className={`text-right ${
                              po.received_qty >= po.ordered_qty
                                ? "text-[var(--success)]"
                                : "text-[var(--foreground)]"
                            }`}
                          >
                            {po.received_qty}
                          </strong>
                          <span className="text-center text-[var(--muted-foreground)]">/</span>
                          <span className="text-left text-[var(--muted-foreground)]">
                            {po.ordered_qty}
                          </span>
                        </div>
                      </td>
                      <td className="px-2 py-2.5 text-center whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {!po.is_voided && (
                            <span
                              className={`text-[10px] font-bold ${
                                po.order_type === "急件下訂"
                                  ? "text-[var(--error)]"
                                  : "text-[var(--muted-foreground)]"
                              }`}
                            >
                              {typeLabel}
                            </span>
                          )}
                          {po.is_voided ? (
                            <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                              已作廢
                            </span>
                          ) : po.is_closed ? (
                            <span className="text-[11px] font-bold text-[var(--success)]">交貨完成</span>
                          ) : isOverdue ? (
                            <span className="text-[11px] font-bold text-[var(--error)]">逾期</span>
                          ) : po.is_confirmed ? (
                            <span className="text-[11px] font-bold text-[var(--primary)]">已接單</span>
                          ) : (
                            <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                              待確認
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );

  return (
    <div className="space-y-2.5 md:space-y-3">
      {/* 頂部工具列（手機緊貼頂部固定＋實底遮罩；電腦單排） */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex flex-col md:flex-row md:flex-wrap md:items-center gap-2 shadow-sm md:shadow-none">
        <div className="flex items-center gap-1.5 md:contents">
          <div className="relative flex-1 min-w-0 md:min-w-[160px] md:order-2">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜尋單號、協力廠或編號"
              className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs focus:border-[var(--primary)] focus:outline-none"
            />
          </div>

          {canOrderSupplier && (
            <button
              type="button"
              onClick={openCreatePo}
              className="hidden md:inline-flex shrink-0 h-8 md:ml-auto whitespace-nowrap items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-foreground)] md:order-5"
            >
              <Plus className="h-3.5 w-3.5" />
              新增下訂
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-1.5 md:contents">
          <div className="inline-flex h-8 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 md:order-1">
            <button
              type="button"
              onClick={() => setSubTab("active")}
              className={`whitespace-nowrap inline-flex items-center rounded-md px-2 md:px-3 text-xs font-bold transition-colors ${
                subTab === "active"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <span className="md:hidden">進行中 ({activeOrders.length})</span>
              <span className="hidden md:inline">進行中訂單 ({activeOrders.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab("history")}
              className={`whitespace-nowrap inline-flex items-center rounded-md px-2 md:px-3 text-xs font-bold transition-colors ${
                subTab === "history"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <span className="md:hidden">歷史 ({historyOrdersAll.length})</span>
              <span className="hidden md:inline">交貨完成 / 已作廢 ({historyOrdersAll.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab("recurring")}
              className={`whitespace-nowrap inline-flex items-center gap-1 rounded-md px-2 md:px-3 text-xs font-bold transition-colors ${
                subTab === "recurring"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <span className="md:hidden">定期</span>
              <span className="hidden md:inline">定期下訂</span>
              {recurringDueCount > 0 && (
                <span
                  className={`inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[10px] font-bold ${
                    subTab === "recurring"
                      ? "bg-white/25 text-white"
                      : "bg-amber-600 text-white"
                  }`}
                >
                  {recurringDueCount}
                </span>
              )}
            </button>
          </div>

          <div className="flex items-center gap-1 md:contents">
            <select
              value={supplierFilter}
              onChange={(e) => setSupplierFilter(e.target.value)}
              className="h-8 max-w-[104px] md:max-w-none rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs md:order-3"
            >
              <option value="">全部協力廠</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.name}>
                  {s.name}
                </option>
              ))}
            </select>

            {subTab === "history" && (
              <button
                type="button"
                onClick={() => setShowVoided((v) => !v)}
                aria-label={showVoided ? "顯示已作廢" : "隱藏已作廢"}
                title={showVoided ? "目前顯示已作廢（點此隱藏）" : "目前隱藏已作廢（點此顯示）"}
                className={`shrink-0 h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border px-2 md:px-2.5 text-xs font-medium transition-colors md:order-4 ${
                  showVoided
                    ? "border-[var(--primary)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                    : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                {showVoided ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                <Folder className="h-3.5 w-3.5 md:hidden" />
                <span className="hidden md:inline">{showVoided ? "顯示已作廢" : "隱藏已作廢"}</span>
              </button>
            )}
          </div>
        </div>
      </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-[var(--error)] bg-red-50 px-4 py-2.5 text-xs text-[var(--error)]">
          {errorMsg}
        </div>
      )}

      {subTab === "recurring" ? (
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
        <div className="flex items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--card)] py-14 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          載入中...
        </div>
      ) : subTab === "active" ? (
        renderPoTable(activeOrders, false)
      ) : (
        <div className="space-y-2.5">
          <HistoryPeriodFilter
            value={historyPeriod}
            onChange={setHistoryPeriod}
            totalCount={historyOrdersAll.length}
            visibleCount={historyOrders.length}
          />
          {renderPoTable(historyOrders, true)}
        </div>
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
        onClose={() => setPoModalOpen(false)}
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
                onClick={() => setPoModalOpen(false)}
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
      {/* 手機端左下角懸浮「新增下訂」按鈕 */}
      {canOrderSupplier && (
        <button
          type="button"
          onClick={openCreatePo}
          className="md:hidden fixed left-3 bottom-16 z-30 inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 py-3 text-xs font-bold text-[var(--primary-foreground)] shadow-lg active:scale-95 transition-transform"
        >
          <Plus className="h-4 w-4" />
          新增下訂
        </button>
      )}
    </div>
  );
}
