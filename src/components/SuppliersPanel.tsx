"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Plus,
  RefreshCw,
  Loader2,
  Eye,
  EyeOff,
  Trash2,
  AlertCircle,
  Truck,
  Building2,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { QuantityInput } from "@/components/QuantityInput";
import { DatePickerInput } from "@/components/DatePickerInput";
import { getRestDayInfo } from "@/lib/twHolidays";
import type { CatalogItem, PurchaseOrderItem, SupplierItem } from "@/types/erp";

type SupplierSubTab = "active" | "history" | "directory";
type LineCategoryFilter = "全部" | "線架" | "線槽" | "燈槽" | "配件";
const LINE_CATEGORIES: LineCategoryFilter[] = ["全部", "線架", "線槽", "燈槽", "配件"];
const SUPPLIER_TYPES = ["配件廠", "板料商", "鋁擠料商", "表面處理廠", "其他"];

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
  isAdmin?: boolean;
  canOrderSupplier?: boolean;
  onEnterSupplierPortal?: (supplierName: string) => void;
  operatorName?: string;
  refreshSignal: number;
  onChanged: () => void;
}

export function SuppliersPanel({
  selectedPoId,
  onSelectPo,
  isOnline,
  isAdmin = false,
  canOrderSupplier = true,
  onEnterSupplierPortal,
  operatorName = "靖聖 / 管理者(我)",
  refreshSignal,
  onChanged,
}: SuppliersPanelProps) {
  const [subTab, setSubTab] = useState<SupplierSubTab>("active");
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

  // 新增/編輯協力廠彈窗
  const [supModalOpen, setSupModalOpen] = useState(false);
  const [editingSup, setEditingSup] = useState<SupplierItem | null>(null);
  const [supName, setSupName] = useState("");
  const [supType, setSupType] = useState("配件廠");
  const [supContact, setSupContact] = useState("");
  const [supPhone, setSupPhone] = useState("");
  const [supNote, setSupNote] = useState("");
  const [supNewPassword, setSupNewPassword] = useState("");
  const [supClearPassword, setSupClearPassword] = useState(false);
  const [supSaving, setSupSaving] = useState(false);
  const [supError, setSupError] = useState("");

  const today = useMemo(() => getTodayIso(), []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg("");
    try {
      const [poRes, supRes] = await Promise.all([
        fetch("/api/purchase-orders?pendingOnly=false&includeVoided=true", {
          cache: "no-store",
        }),
        fetch("/api/suppliers?includeInactive=true", { cache: "no-store" }),
      ]);
      const poJson = (await poRes.json()) as { items?: PurchaseOrderItem[]; error?: string };
      const supJson = (await supRes.json()) as { suppliers?: SupplierItem[] };
      if (!poRes.ok) throw new Error(poJson.error || "讀取協力廠訂單失敗");
      setOrders(poJson.items ?? []);
      setSuppliers(supJson.suppliers ?? []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "連線失敗");
    } finally {
      setLoading(false);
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

  const historyOrders = useMemo(
    () =>
      filteredOrders.filter((po) => {
        if (po.is_voided) return showVoided;
        return po.is_closed;
      }),
    [filteredOrders, showVoided]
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

  const openSupplierModal = (sup?: SupplierItem) => {
    setEditingSup(sup ?? null);
    setSupName(sup?.name || "");
    setSupType(sup?.supplier_type || "配件廠");
    setSupContact(sup?.contact_name || "");
    setSupPhone(sup?.phone || "");
    setSupNote(sup?.note || "");
    setSupNewPassword("");
    setSupClearPassword(false);
    setSupError("");
    setSupModalOpen(true);
  };

  const handleSaveSupplier = async () => {
    setSupError("");
    if (!supName.trim()) {
      setSupError("請填寫協力廠名稱");
      return;
    }
    setSupSaving(true);
    try {
      const res = await fetch("/api/suppliers", {
        method: editingSup ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          editingSup
            ? {
                id: editingSup.id,
                name: supName.trim(),
                supplier_type: supType,
                contact_name: supContact.trim(),
                phone: supPhone.trim(),
                note: supNote.trim(),
              }
            : {
                name: supName.trim(),
                supplier_type: supType,
                contact_name: supContact.trim(),
                phone: supPhone.trim(),
                note: supNote.trim(),
              }
        ),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; supplier?: { id: string } };
      if (!res.ok || !json.ok) {
        setSupError(json.error || "儲存失敗");
        return;
      }
      const targetSupId = editingSup?.id || json.supplier?.id;
      if (isAdmin && targetSupId && (supNewPassword.trim() || supClearPassword)) {
        await fetch("/api/auth/password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "admin_reset",
            target_kind: "supplier",
            target_id: targetSupId,
            new_password: supNewPassword.trim(),
            clear_password: supClearPassword,
          }),
        });
      }
      setSupModalOpen(false);
      onChanged();
      void loadData();
    } catch {
      setSupError("連線失敗");
    } finally {
      setSupSaving(false);
    }
  };

  const toggleSupplierActive = async (sup: SupplierItem) => {
    await fetch("/api/suppliers", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: sup.id, is_active: !sup.is_active }),
    });
    onChanged();
    void loadData();
  };

  const renderPoTable = (rows: PurchaseOrderItem[], isHistory: boolean) => (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
      {rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
          <Truck className="h-7 w-7 opacity-40" />
          <span>{isHistory ? "尚無已結案或已作廢訂單" : "目前無進行中協力廠訂單"}</span>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full table-fixed text-left text-xs">
            <colgroup>
              <col className="w-[104px]" />
              <col className="w-[126px]" />
              <col className="w-[94px]" />
              <col />
              <col className="w-[124px]" />
              <col className="w-[74px]" />
            </colgroup>
            <thead>
              <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                <th className="px-3 py-2 font-semibold">預計交期</th>
                <th className="px-3 py-2 font-semibold">下訂編號</th>
                <th className="px-2 py-2 text-center font-semibold">協力廠</th>
                <th className="px-3 py-2 font-semibold">產品編號 / 規格</th>
                <th className="px-2 py-2 font-semibold">
                  <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1">
                    <span className="text-right">已收</span>
                    <span className="text-center">/</span>
                    <span className="text-left">訂購</span>
                  </div>
                </th>
                <th className="px-2 py-2 text-center font-semibold">狀態</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {rows.map((po) => {
                const selected = selectedPoId === po.id;
                const isOverdue = !po.is_voided && !po.is_closed && po.due_date < today;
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
                        po.is_voided
                          ? "doc-voided"
                          : isOverdue
                          ? "font-bold text-[var(--error)]"
                          : "text-[var(--foreground)]"
                      }`}
                    >
                      {po.due_date}
                    </td>
                    <td className={`px-3 py-2.5 min-w-0 ${po.is_voided ? "doc-voided" : ""}`}>
                      <div className="font-mono font-bold text-[var(--foreground)] truncate">
                        {po.po_no}
                      </div>
                      {po.order_type === "急件下訂" && !po.is_voided && (
                        <div className="text-[10px] font-bold text-[var(--error)]">急件下訂</div>
                      )}
                    </td>
                    <td className="px-2 py-2.5 text-center whitespace-nowrap">
                      <span className="inline-block rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] font-semibold">
                        {po.supplier_name}
                      </span>
                    </td>
                    <td className={`px-3 py-2.5 min-w-0 ${po.is_voided ? "doc-voided" : ""}`}>
                      <div className="font-mono font-bold text-[var(--foreground)] truncate">
                        {po.sku}
                      </div>
                      {po.spec_summary && (
                        <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                          {po.spec_summary}
                        </div>
                      )}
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
                      {po.is_voided ? (
                        <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                          已作廢
                        </span>
                      ) : po.is_closed ? (
                        <span className="text-[11px] font-bold text-[var(--success)]">已結案</span>
                      ) : isOverdue ? (
                        <span className="text-[11px] font-bold text-[var(--error)]">逾期</span>
                      ) : po.is_confirmed ? (
                        <span className="text-[11px] font-bold text-[var(--primary)]">已接單</span>
                      ) : (
                        <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                          待確認
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-3">
      {/* 頂部工具列（手機第 1 排搜尋＋重整＋建檔、第 2 排書籤；電腦維持單排） */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 flex flex-col md:flex-row md:flex-wrap md:items-center gap-2">
        <div className="flex items-center gap-1.5 md:contents">
          {subTab !== "directory" ? (
            <div className="relative flex-1 min-w-0 md:min-w-[160px] md:order-2">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜尋單號、協力廠或編號"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-1.5 pl-8 pr-2.5 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>
          ) : (
            <div className="flex-1 md:hidden text-xs font-bold text-[var(--foreground)]">
              協力廠名單 ({suppliers.length})
            </div>
          )}

          <button
            type="button"
            onClick={() => void loadData()}
            aria-label="重新整理"
            className="shrink-0 md:ml-auto rounded-lg border border-[var(--border)] bg-[var(--background)] p-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)] md:order-5"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>

          {canOrderSupplier &&
            (subTab === "directory" ? (
              <button
                type="button"
                onClick={() => openSupplierModal()}
                className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 md:px-3 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] md:order-7"
              >
                <Plus className="h-3.5 w-3.5" />
                <span className="md:hidden">協力廠</span>
                <span className="hidden md:inline">新增協力廠</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={openCreatePo}
                className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 md:px-3 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] md:order-7"
              >
                <Plus className="h-3.5 w-3.5" />
                <span className="md:hidden">下訂</span>
                <span className="hidden md:inline">新增下訂</span>
              </button>
            ))}
        </div>

        <div className="inline-flex self-start overflow-x-auto max-w-full rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 md:order-1">
          <button
            type="button"
            onClick={() => setSubTab("active")}
            className={`whitespace-nowrap rounded-md px-2.5 md:px-3 py-1.5 text-xs font-bold transition-colors ${
              subTab === "active"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            進行中訂單 ({activeOrders.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("history")}
            className={`whitespace-nowrap rounded-md px-2.5 md:px-3 py-1.5 text-xs font-bold transition-colors ${
              subTab === "history"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            已結案 / 已作廢 ({historyOrders.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("directory")}
            className={`whitespace-nowrap rounded-md px-2.5 md:px-3 py-1.5 text-xs font-bold transition-colors ${
              subTab === "directory"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            協力廠名單 ({suppliers.length})
          </button>
        </div>

        {(subTab !== "directory" || (isAdmin && onEnterSupplierPortal)) && (
          <div className="flex flex-wrap items-center gap-1.5 md:contents">
            {subTab !== "directory" && (
              <>
                <select
                  value={supplierFilter}
                  onChange={(e) => setSupplierFilter(e.target.value)}
                  className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs md:order-3"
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
                    className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs font-medium hover:bg-[var(--secondary)] md:order-4"
                  >
                    {showVoided ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                    {showVoided ? "顯示已作廢" : "隱藏已作廢"}
                  </button>
                )}
              </>
            )}

            {isAdmin && onEnterSupplierPortal && (
              <button
                type="button"
                onClick={() => {
                  const defaultSup =
                    supplierFilter ||
                    activeSuppliers.find((s) => s.name === "昌龍")?.name ||
                    activeSuppliers[0]?.name ||
                    "昌龍";
                  onSelectPo(null);
                  onEnterSupplierPortal(defaultSup);
                }}
                className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--secondary)] md:order-6"
              >
                <Eye className="h-3.5 w-3.5 text-[var(--primary)]" />
                協力廠視角
              </button>
            )}
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-[var(--error)] bg-red-50 px-4 py-2.5 text-xs text-[var(--error)]">
          {errorMsg}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--card)] py-14 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          載入中...
        </div>
      ) : subTab === "active" ? (
        renderPoTable(activeOrders, false)
      ) : subTab === "history" ? (
        renderPoTable(historyOrders, true)
      ) : (
        /* 協力廠名單管理 */
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
          {suppliers.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
              <Building2 className="h-7 w-7 opacity-40" />
              <span>尚無協力廠資料</span>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full table-fixed text-left text-xs">
                <colgroup>
                  <col className="w-[140px]" />
                  <col className="w-[110px]" />
                  <col className="w-[110px]" />
                  <col className="w-[130px]" />
                  <col />
                  <col className="w-[120px]" />
                </colgroup>
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                    <th className="px-3 py-2 font-semibold">協力廠名稱</th>
                    <th className="px-3 py-2 font-semibold">類別</th>
                    <th className="px-3 py-2 font-semibold">聯絡人</th>
                    <th className="px-3 py-2 font-semibold">電話</th>
                    <th className="px-3 py-2 font-semibold">備註</th>
                    <th className="px-2 py-2 text-center font-semibold">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {suppliers.map((s) => (
                    <tr key={s.id} className={s.is_active ? "" : "opacity-55"}>
                      <td className="px-3 py-2.5 font-bold text-[var(--foreground)] truncate">
                        {s.name}
                      </td>
                      <td className="px-3 py-2.5 text-[var(--secondary-foreground)]">
                        {s.supplier_type}
                      </td>
                      <td className="px-3 py-2.5 text-[var(--foreground)] truncate">
                        {s.contact_name || "-"}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[var(--foreground)] truncate">
                        {s.phone || "-"}
                      </td>
                      <td className="px-3 py-2.5 text-[var(--muted-foreground)] truncate">
                        {s.note || "-"}
                      </td>
                      <td className="px-2 py-2.5 text-center whitespace-nowrap space-x-1.5">
                        <button
                          type="button"
                          onClick={() => openSupplierModal(s)}
                          className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] hover:bg-[var(--secondary)]"
                        >
                          編輯
                        </button>
                        <button
                          type="button"
                          onClick={() => void toggleSupplierActive(s)}
                          className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] hover:bg-[var(--secondary)]"
                        >
                          {s.is_active ? "停用" : "啟用"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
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
                {t}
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

      {/* 新增 / 編輯協力廠彈窗 */}
      <SafeFormModal
        open={supModalOpen}
        title={editingSup ? "編輯協力廠" : "新增協力廠"}
        isDirty={Boolean(supName.trim())}
        onClose={() => setSupModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setSupModalOpen(false)}
              className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={supSaving || !supName.trim()}
              onClick={() => void handleSaveSupplier()}
              className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {supSaving && <Loader2 className="h-3 w-3 animate-spin" />}
              儲存
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">協力廠名稱</label>
              <input
                type="text"
                value={supName}
                onChange={(e) => setSupName(e.target.value)}
                placeholder="例：昌龍"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">廠商類別</label>
              <select
                value={supType}
                onChange={(e) => setSupType(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                {SUPPLIER_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block text-[var(--muted-foreground)]">聯絡人（選填）</label>
              <input
                type="text"
                value={supContact}
                onChange={(e) => setSupContact(e.target.value)}
                placeholder="輸入聯絡人"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[var(--muted-foreground)]">電話（選填）</label>
              <input
                type="text"
                value={supPhone}
                onChange={(e) => setSupPhone(e.target.value)}
                placeholder="輸入電話"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[var(--muted-foreground)]">備註（選填）</label>
            <input
              type="text"
              value={supNote}
              onChange={(e) => setSupNote(e.target.value)}
              placeholder="輸入備註"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>

          {isAdmin && (
            <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold">協力廠登入密碼（選填）</span>
                {editingSup && (
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={supClearPassword}
                      onChange={(e) => {
                        setSupClearPassword(e.target.checked);
                        if (e.target.checked) setSupNewPassword("");
                      }}
                    />
                    <span>清空密碼</span>
                  </label>
                )}
              </div>
              <input
                type="password"
                disabled={supClearPassword}
                value={supNewPassword}
                onChange={(e) => setSupNewPassword(e.target.value)}
                placeholder="設定或重設協力廠登入密碼"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs disabled:opacity-40"
              />
            </div>
          )}

          {supError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {supError}
            </div>
          )}
        </div>
      </SafeFormModal>
    </div>
  );
}
