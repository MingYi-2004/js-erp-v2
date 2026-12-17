"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Calendar,
  Truck,
  ArrowLeft,
  RefreshCw,
  Loader2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Wifi,
  WifiOff,
  Building2,
  KeyRound,
  LogOut,
  X,
} from "lucide-react";
import { getRestDayInfo } from "@/lib/twHolidays";
import { YearMonthPopover } from "@/components/YearMonthPopover";
import type { PurchaseOrderItem, SupplierItem } from "@/types/erp";

type PortalMenu = "orders" | "calendar";

const WEEK_HEADERS = ["一", "二", "三", "四", "五", "六", "日"];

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

function formatDateYmd(iso?: string | null): string {
  if (!iso) return "-";
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  if (m) return m[1];
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

function formatOrderTypeLabel(orderType?: string | null): string {
  return orderType === "急件下訂" ? "急件下訂" : "一般庫存";
}

interface SupplierPortalShellProps {
  supplierName: string;
  suppliers: SupplierItem[];
  todayText: string;
  isOnline: boolean;
  isAdminPreview: boolean;
  onChangeSupplier: (nextSupplier: string) => void;
  onExitPreview: () => void;
  onOrderConfirmed: () => void;
  onOpenPassword?: () => void;
  onLogout?: () => void;
}

export function SupplierPortalShell({
  supplierName,
  suppliers,
  todayText,
  isOnline,
  isAdminPreview,
  onChangeSupplier,
  onExitPreview,
  onOrderConfirmed,
  onOpenPassword,
  onLogout,
}: SupplierPortalShellProps) {
  const [menu, setMenu] = useState<PortalMenu>("orders");
  const [orderTab, setOrderTab] = useState<"open" | "closed">("open");
  const [orders, setOrders] = useState<PurchaseOrderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  // 置中詳情浮窗（僅顯示協力廠可見資訊，絕不顯示內部備註）
  const [detailPo, setDetailPo] = useState<PurchaseOrderItem | null>(null);
  const [modalSwipeX, setModalSwipeX] = useState(0);
  const modalTouchRef = useRef<{ x: number; y: number; active: boolean } | null>(null);

  const now = useMemo(() => new Date(), []);
  const todayIso = useMemo(() => getTodayIso(), []);
  const [year, setYear] = useState(now.getFullYear());
  const [monthIndex, setMonthIndex] = useState(now.getMonth());
  const [selectedDate, setSelectedDate] = useState(todayIso);

  const loadSupplierOrders = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/purchase-orders?pendingOnly=false&includeVoided=true&supplier=${encodeURIComponent(
          supplierName
        )}`,
        { cache: "no-store" }
      );
      if (res.status === 401) {
        onLogout?.();
        return;
      }
      if (!res.ok) return;
      const json = (await res.json()) as { items?: PurchaseOrderItem[] };
      const list = json.items ?? [];
      setOrders(list);
      setDetailPo((prev) => (prev ? list.find((x) => x.id === prev.id) ?? null : null));
    } finally {
      setLoading(false);
    }
  }, [supplierName, onLogout]);

  useEffect(() => {
    void loadSupplierOrders();
  }, [loadSupplierOrders]);

  const handleConfirmPo = async (poId: string) => {
    if (isAdminPreview) return;
    setConfirmingId(poId);
    try {
      const res = await fetch(`/api/purchase-orders/${encodeURIComponent(poId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "confirm" }),
      });
      if (res.status === 401) {
        onLogout?.();
        return;
      }
      if (res.ok) {
        onOrderConfirmed();
        void loadSupplierOrders();
      }
    } finally {
      setConfirmingId(null);
    }
  };

  const openOrders = useMemo(
    () => orders.filter((po) => !po.is_voided && !po.is_closed),
    [orders]
  );
  const closedOrders = useMemo(
    () => orders.filter((po) => po.is_voided || po.is_closed),
    [orders]
  );
  const pendingConfirmCount = useMemo(
    () => openOrders.filter((po) => !po.is_confirmed).length,
    [openOrders]
  );

  const calendarCells = useMemo(() => {
    const firstDay = new Date(year, monthIndex, 1);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
    const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

    const cells: Array<{ iso: string; dayNum: number; inMonth: boolean }> = [];
    for (let i = 0; i < totalCells; i++) {
      const d = new Date(year, monthIndex, 1 - startOffset + i);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
      ).padStart(2, "0")}`;
      cells.push({
        iso,
        dayNum: d.getDate(),
        inMonth: d.getMonth() === monthIndex,
      });
    }
    return cells;
  }, [year, monthIndex]);

  const ordersByDate = useMemo(() => {
    const map = new Map<string, PurchaseOrderItem[]>();
    for (const po of orders) {
      if (po.is_voided) continue;
      const arr = map.get(po.due_date) ?? [];
      arr.push(po);
      map.set(po.due_date, arr);
    }
    return map;
  }, [orders]);

  const selectedDateOrders = ordersByDate.get(selectedDate) ?? [];
  const visibleRows = orderTab === "open" ? openOrders : closedOrders;

  const prevMonth = () => {
    if (monthIndex === 0) {
      setYear((y) => y - 1);
      setMonthIndex(11);
    } else {
      setMonthIndex((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (monthIndex === 11) {
      setYear((y) => y + 1);
      setMonthIndex(0);
    } else {
      setMonthIndex((m) => m + 1);
    }
  };

  const closeDetailModal = () => {
    setModalSwipeX(0);
    setDetailPo(null);
  };

  const renderStatusOrConfirmBtn = (po: PurchaseOrderItem, stopProp = false) => {
    const isOverdue = !po.is_voided && !po.is_closed && po.due_date < todayIso;
    if (po.is_voided) {
      return <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">已取消</span>;
    }
    if (po.is_closed) {
      return <span className="text-[11px] font-bold text-[var(--success)]">交貨完成</span>;
    }
    if (po.is_confirmed) {
      return isOverdue ? (
        <span className="text-[11px] font-bold text-[var(--error)]">逾期</span>
      ) : (
        <span className="inline-flex items-center gap-0.5 text-[11px] font-bold text-[var(--primary)]">
          <CheckCircle2 className="h-3 w-3" />
          已接單
        </span>
      );
    }
    if (isAdminPreview) {
      return (
        <span
          title="協力廠端此處為「確認接單」按鈕（管理端預覽唯讀）"
          className="inline-block whitespace-nowrap rounded-md bg-[var(--primary)]/55 px-2 py-0.5 text-[10px] font-bold text-[var(--primary-foreground)]"
        >
          確認接單
        </span>
      );
    }
    return (
      <button
        type="button"
        disabled={confirmingId === po.id || !isOnline}
        onClick={(e) => {
          if (stopProp) e.stopPropagation();
          void handleConfirmPo(po.id);
        }}
        className="whitespace-nowrap rounded-md bg-[var(--primary)] px-2 py-0.5 text-[10px] font-bold text-[var(--primary-foreground)] disabled:opacity-40"
      >
        {confirmingId === po.id ? "處理中" : "確認接單"}
      </button>
    );
  };

  return (
    <div className="h-[100dvh] overflow-hidden md:h-auto md:min-h-screen md:overflow-visible flex bg-[var(--background)] text-[var(--foreground)]">
      {/* 協力廠專屬極簡左側欄（僅顯示 2 個頁面，無任何內部選單） */}
      <aside className="hidden md:flex md:sticky md:top-0 md:h-screen md:w-52 shrink-0 flex-col border-r border-[var(--border)] bg-[var(--sidebar)]">
        <div className="border-b border-[var(--border)] px-3.5 py-3 space-y-1.5">
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--foreground)] min-w-0">
              <Building2 className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
              <span className="truncate">{supplierName}</span>
            </div>
            <span
              className={`shrink-0 inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                isOnline
                  ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--site-jsh-text)]"
                  : "border-[var(--error)] bg-red-50 text-[var(--error)]"
              }`}
            >
              {isOnline ? <Wifi className="h-2.5 w-2.5" /> : <WifiOff className="h-2.5 w-2.5" />}
              <span>{isOnline ? "已連線" : "離線"}</span>
            </span>
          </div>
          <div className="text-[11px] font-mono text-[var(--muted-foreground)]">
            {todayText || "—"}
          </div>
        </div>

        <nav className="flex-1 p-2.5 space-y-1">
          <button
            type="button"
            onClick={() => setMenu("orders")}
            className={`w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-medium transition-colors ${
              menu === "orders"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--foreground)] hover:bg-[var(--secondary)]"
            }`}
          >
            <span className="flex items-center gap-2.5">
              <Truck className="h-4 w-4 shrink-0" />
              <span>訂單清單</span>
            </span>
            {pendingConfirmCount > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                  menu === "orders"
                    ? "bg-white/20 text-white"
                    : "bg-[var(--secondary)] text-[var(--foreground)]"
                }`}
              >
                {pendingConfirmCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setMenu("calendar")}
            className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-xs font-medium transition-colors ${
              menu === "calendar"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--foreground)] hover:bg-[var(--secondary)]"
            }`}
          >
            <Calendar className="h-4 w-4 shrink-0" />
            <span>交付月曆</span>
          </button>
        </nav>

        {isAdminPreview ? (
          <div className="border-t border-[var(--border)] p-2.5">
            <button
              type="button"
              onClick={onExitPreview}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回管理端
            </button>
          </div>
        ) : (
          <div className="border-t border-[var(--border)] p-2.5 space-y-1.5">
            {onOpenPassword && (
              <button
                type="button"
                onClick={onOpenPassword}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--secondary)]"
              >
                <KeyRound className="h-3.5 w-3.5" />
                修改密碼
              </button>
            )}
            {onLogout && (
              <button
                type="button"
                onClick={onLogout}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-xs text-[var(--muted-foreground)] hover:text-[var(--error)]"
              >
                <LogOut className="h-3.5 w-3.5" />
                登出
              </button>
            )}
          </div>
        )}
      </aside>

      {/* 全寬主區域（無右側內部資訊欄） */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        <header className="shrink-0 md:sticky md:top-0 z-30 flex h-12 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--card)] px-3 md:px-4">
          <div className="flex items-center gap-2 min-w-0">
            <h1 className="truncate text-sm font-bold text-[var(--foreground)]">
              {menu === "orders" ? "訂單清單" : "交付月曆"}
            </h1>
            <span className="shrink-0 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] font-semibold text-[var(--secondary-foreground)]">
              {supplierName}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isAdminPreview && (
              <>
                <span className="hidden sm:inline text-[11px] font-semibold text-[var(--primary)]">
                  協力廠預覽（唯讀）：
                </span>
                <select
                  value={supplierName}
                  onChange={(e) => onChangeSupplier(e.target.value)}
                  className="rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-xs font-bold"
                >
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.name}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={onExitPreview}
                  className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">返回管理端</span>
                  <span className="sm:hidden">返回</span>
                </button>
              </>
            )}

            {!isAdminPreview && (
              <div className="flex md:hidden items-center gap-1">
                {onOpenPassword && (
                  <button
                    type="button"
                    onClick={onOpenPassword}
                    aria-label="修改密碼"
                    title="修改密碼"
                    className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                  </button>
                )}
                {onLogout && (
                  <button
                    type="button"
                    onClick={onLogout}
                    aria-label="登出"
                    title="登出"
                    className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-1.5 text-[var(--muted-foreground)] hover:text-[var(--error)]"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => void loadSupplierOrders()}
              aria-label="重新整理"
              title="重新整理"
              className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </header>

        <main className="flex-1 min-w-0 overflow-y-auto px-3 pt-0 pb-20 md:overflow-visible md:p-5 md:pb-6 space-y-2.5 md:space-y-3 scrollbar-thin">
          {menu === "orders" ? (
            <>
              <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
                <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex items-center justify-between gap-2 shadow-sm md:shadow-none">
                  <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setOrderTab("open")}
                      className={`whitespace-nowrap rounded-md px-2.5 md:px-3 py-1 md:py-1.5 text-xs font-bold transition-colors ${
                        orderTab === "open"
                          ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                      }`}
                    >
                      <span className="md:hidden">進行中 ({openOrders.length})</span>
                      <span className="hidden md:inline">待交貨訂單 ({openOrders.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setOrderTab("closed")}
                      className={`whitespace-nowrap rounded-md px-2.5 md:px-3 py-1 md:py-1.5 text-xs font-bold transition-colors ${
                        orderTab === "closed"
                          ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                      }`}
                    >
                      <span className="md:hidden">歷史 ({closedOrders.length})</span>
                      <span className="hidden md:inline">交貨完成 / 已取消 ({closedOrders.length})</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
                {loading ? (
                  <div className="flex items-center justify-center py-14 text-xs text-[var(--muted-foreground)]">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    載入中...
                  </div>
                ) : visibleRows.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
                    <Truck className="h-7 w-7 opacity-40" />
                    <span>
                      {orderTab === "open" ? "目前無待交貨訂單" : "尚無交貨完成或已取消訂單"}
                    </span>
                  </div>
                ) : (
                  <>
                    {/* 手機版：與公司端完全一致的 3 欄上下卡片（右上為確認接單按鈕／狀態，點卡片開安全詳情浮窗） */}
                    <div className="md:hidden p-2.5 space-y-2">
                      {visibleRows.map((po) => {
                        const isOverdue = !po.is_voided && !po.is_closed && po.due_date < todayIso;
                        const isDelivered = po.is_closed && !po.is_voided;
                        const deliveredIso = po.last_received_info?.received_at || po.due_date;
                        const unitLabel = po.unit || "支";
                        const typeLabel = formatOrderTypeLabel(po.order_type);
                        return (
                          <div
                            key={po.id}
                            role="button"
                            tabIndex={0}
                            onClick={() => setDetailPo(po)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                setDetailPo(po);
                              }
                            }}
                            className="w-full cursor-pointer rounded-xl border-2 border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)] p-2.5 text-left transition-all space-y-1.5"
                          >
                            {/* 頂列：左（訂單編號 PO...）｜ 右（一般庫存/急件下訂 + 確認接單鈕或交貨完成） */}
                            <div className="flex items-center justify-between gap-1.5">
                              <div className={`min-w-0 truncate ${po.is_voided ? "doc-voided" : ""}`}>
                                <span className="text-[10px] text-[var(--muted-foreground)] mr-1">
                                  訂單編號
                                </span>
                                <span className="font-mono text-[11px] font-bold text-[var(--foreground)]">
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
                                {renderStatusOrConfirmBtn(po, true)}
                              </div>
                            </div>

                            {/* 3 欄上下對齊：左（訂/預 or 交）｜中（產品規格/備註）｜右（總量/交貨量） */}
                            <div
                              className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 border-t border-[var(--border)]/60 pt-1.5 ${
                                po.is_voided ? "doc-voided" : ""
                              }`}
                            >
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

                              <div className="min-w-0 leading-snug space-y-0.5">
                                <div className="text-[11px] font-semibold text-[var(--foreground)] truncate">
                                  {po.spec_summary || po.sku}
                                </div>
                                <div className="text-[10px] text-[var(--muted-foreground)] truncate">
                                  備註：{po.supplier_note || "-"}
                                </div>
                              </div>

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
                          </div>
                        );
                      })}
                    </div>

                    {/* 電腦與平板版：與公司端對齊表格（點任一列開置中浮窗） */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full table-fixed text-left text-xs">
                        <colgroup>
                          <col className="w-[108px]" />
                          <col className="w-[176px]" />
                          <col />
                          <col className="w-[124px]" />
                          <col className="w-[144px]" />
                        </colgroup>
                        <thead>
                          <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                            <th className="px-3 py-2 font-semibold">下單 / 預(交)日</th>
                            <th className="px-3 py-2 font-semibold">訂單編號</th>
                            <th className="px-3 py-2 font-semibold">產品規格 / 備註</th>
                            <th className="px-2 py-2 font-semibold">
                              <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1">
                                <span className="text-right">已交</span>
                                <span className="text-center">/</span>
                                <span className="text-left">總量</span>
                              </div>
                            </th>
                            <th className="px-2 py-2 text-center font-semibold">類型 / 接單狀態</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]">
                          {visibleRows.map((po) => {
                            const isOverdue = !po.is_voided && !po.is_closed && po.due_date < todayIso;
                            const isDelivered = po.is_closed && !po.is_voided;
                            const deliveredIso = po.last_received_info?.received_at || po.due_date;
                            const typeLabel = formatOrderTypeLabel(po.order_type);
                            return (
                              <tr
                                key={po.id}
                                onClick={() => setDetailPo(po)}
                                className="cursor-pointer hover:bg-[var(--secondary)]/50 transition-colors"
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
                                  <div className="truncate">
                                    <span className="text-[10px] text-[var(--muted-foreground)] mr-1">
                                      訂單編號
                                    </span>
                                    <span className="font-mono text-[11px] font-bold text-[var(--foreground)]">
                                      {po.po_no}
                                    </span>
                                  </div>
                                </td>
                                <td className={`px-3 py-2.5 min-w-0 ${po.is_voided ? "doc-voided" : ""}`}>
                                  <div className="font-semibold text-[var(--foreground)] truncate">
                                    {po.spec_summary || po.sku}
                                  </div>
                                  <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                                    備註：{po.supplier_note || "-"}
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
                                    {renderStatusOrConfirmBtn(po, true)}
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
            </>
          ) : (
            /* 協力廠專屬交付月曆（只看得到該協力廠交期與台灣假日） */
            <>
              <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
                <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex items-center justify-between gap-2 shadow-sm md:shadow-none">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={prevMonth}
                      className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-1.5 hover:bg-[var(--secondary)]"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <YearMonthPopover
                      year={year}
                      monthIndex={monthIndex}
                      onChange={(nextY, nextM) => {
                        setYear(nextY);
                        setMonthIndex(nextM);
                      }}
                    />
                    <button
                      type="button"
                      onClick={nextMonth}
                      className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-1.5 hover:bg-[var(--secondary)]"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setYear(now.getFullYear());
                        setMonthIndex(now.getMonth());
                        setSelectedDate(todayIso);
                      }}
                      className="ml-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs font-medium hover:bg-[var(--secondary)]"
                    >
                      本月
                    </button>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
                <div className="grid grid-cols-7 border-b border-[var(--border)] bg-[var(--secondary)] text-center text-[11px] font-bold">
                  {WEEK_HEADERS.map((w, idx) => (
                    <div
                      key={w}
                      className={`py-2 ${idx >= 5 ? "text-[var(--error)]" : "text-[var(--muted-foreground)]"}`}
                    >
                      週{w}
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-7 divide-x divide-y divide-[var(--border)]">
                  {calendarCells.map((cell) => {
                    const rest = getRestDayInfo(cell.iso);
                    const count = ordersByDate.get(cell.iso)?.length ?? 0;
                    const isToday = cell.iso === todayIso;
                    const isSelected = cell.iso === selectedDate;
                    return (
                      <button
                        key={cell.iso}
                        type="button"
                        onClick={() => setSelectedDate(cell.iso)}
                        className={`min-h-[54px] md:min-h-[76px] p-1 md:p-1.5 text-left flex flex-col justify-between transition-colors ${
                          isSelected
                            ? "bg-[var(--site-js1-bg)] ring-1 ring-inset ring-[var(--primary)]"
                            : !cell.inMonth
                            ? "bg-[var(--secondary)]/35 opacity-55"
                            : rest.isRestDay
                            ? "bg-red-50/25 hover:bg-[var(--secondary)]/50"
                            : "bg-[var(--card)] hover:bg-[var(--secondary)]/50"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span
                            className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 font-mono text-[11px] font-bold ${
                              isToday
                                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                                : rest.isRestDay
                                ? "text-[var(--error)]"
                                : "text-[var(--foreground)]"
                            }`}
                          >
                            {cell.dayNum}
                          </span>
                          {rest.holidayName && (
                            <span className="truncate text-[9px] font-semibold text-[var(--error)]">
                              {rest.holidayName}
                            </span>
                          )}
                        </div>
                        {count > 0 && (
                          <div className="truncate rounded bg-[var(--site-w3-bg)] px-1 py-0.5 font-mono text-[10px] font-bold text-[var(--site-w3-text)]">
                            交貨 {count}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
                <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-xs">
                  <span className="font-mono font-bold">{selectedDate} 交付明細</span>
                </div>
                {selectedDateOrders.length === 0 ? (
                  <div className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                    當日無預計交付訂單
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border)]">
                    {selectedDateOrders.map((po) => (
                      <div
                        key={po.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => setDetailPo(po)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setDetailPo(po);
                          }
                        }}
                        className="cursor-pointer flex items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-[var(--secondary)]/50 transition-colors"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10px] text-[var(--muted-foreground)]">訂單編號</span>
                            <span className="font-mono font-bold">{po.po_no}</span>
                            <span
                              className={`text-[10px] font-bold ${
                                po.order_type === "急件下訂"
                                  ? "text-[var(--error)]"
                                  : "text-[var(--muted-foreground)]"
                              }`}
                            >
                              {formatOrderTypeLabel(po.order_type)}
                            </span>
                          </div>
                          <div className="truncate text-[11px] text-[var(--secondary-foreground)]">
                            {po.spec_summary || po.sku}
                          </div>
                        </div>
                        <div className="shrink-0 flex items-center gap-2.5">
                          <span className="font-mono font-bold">
                            {po.received_qty} / {po.ordered_qty} {po.unit || "支"}
                          </span>
                          {renderStatusOrConfirmBtn(po, true)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </main>
      </div>

      {/* 協力廠專屬置中詳情浮窗（完整顯示三日期與給協力廠備註；絕不外洩公司內部備註） */}
      {detailPo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3.5"
          onClick={closeDetailModal}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            onTouchStart={(e) => {
              const t = e.touches[0];
              if (!t) return;
              modalTouchRef.current = { x: t.clientX, y: t.clientY, active: false };
            }}
            onTouchMove={(e) => {
              const st = modalTouchRef.current;
              const t = e.touches[0];
              if (!st || !t) return;
              const dx = t.clientX - st.x;
              const dy = t.clientY - st.y;
              if (!st.active) {
                if (Math.abs(dx) > 18 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                  st.active = true;
                } else {
                  return;
                }
              }
              setModalSwipeX(dx);
            }}
            onTouchEnd={() => {
              const st = modalTouchRef.current;
              modalTouchRef.current = null;
              if (st?.active && Math.abs(modalSwipeX) > 72) {
                closeDetailModal();
                return;
              }
              setModalSwipeX(0);
            }}
            style={{
              transform: modalSwipeX ? `translateX(${modalSwipeX}px)` : undefined,
              opacity: modalSwipeX ? Math.max(0.35, 1 - Math.abs(modalSwipeX) / 260) : 1,
              transition: modalSwipeX ? "none" : "transform 160ms ease, opacity 160ms ease",
            }}
            className="flex w-full max-w-[400px] max-h-[82vh] flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--sidebar)] shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--card)] px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-[var(--muted-foreground)]">訂單編號</span>
                  <span className={`font-mono text-xs font-bold text-[var(--foreground)] ${detailPo.is_voided ? "doc-voided" : ""}`}>
                    {detailPo.po_no}
                  </span>
                </div>
                <div className="text-[10px] text-[var(--muted-foreground)]">左右滑或點空白關閉</div>
              </div>
              <button
                type="button"
                onClick={closeDetailModal}
                aria-label="關閉訂單詳情"
                className="shrink-0 rounded-lg border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--foreground)] hover:bg-[var(--secondary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs scrollbar-thin">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3.5 space-y-3">
                {/* 類型與狀態 */}
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`font-bold ${
                      detailPo.order_type === "急件下訂"
                        ? "text-[var(--error)]"
                        : "text-[var(--foreground)]"
                    }`}
                  >
                    {formatOrderTypeLabel(detailPo.order_type)}
                  </span>
                  {renderStatusOrConfirmBtn(detailPo)}
                </div>

                {/* 三個完整日期：下單日期 / 預計交期 / 交貨完成日 */}
                <div className="grid grid-cols-3 gap-2 border-t border-[var(--border)] pt-2.5 text-center">
                  <div className="rounded-lg bg-[var(--background)] px-1.5 py-1.5">
                    <div className="text-[10px] text-[var(--muted-foreground)]">下單日期</div>
                    <div className="mt-0.5 font-mono text-[11px] font-semibold text-[var(--foreground)]">
                      {formatDateYmd(detailPo.created_at)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--background)] px-1.5 py-1.5">
                    <div className="text-[10px] text-[var(--muted-foreground)]">預計交期</div>
                    <div className="mt-0.5 font-mono text-[11px] font-semibold text-[var(--foreground)]">
                      {detailPo.due_date}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--background)] px-1.5 py-1.5">
                    <div className="text-[10px] text-[var(--muted-foreground)]">交貨完成日</div>
                    <div
                      className={`mt-0.5 font-mono text-[11px] font-bold ${
                        detailPo.is_closed && !detailPo.is_voided
                          ? "text-[var(--success)]"
                          : "text-[var(--muted-foreground)]"
                      }`}
                    >
                      {detailPo.is_closed && !detailPo.is_voided
                        ? formatDateYmd(detailPo.last_received_info?.received_at || detailPo.due_date)
                        : "-"}
                    </div>
                  </div>
                </div>

                {/* 規格與數量 */}
                <div className="border-t border-[var(--border)] pt-2.5 space-y-1.5">
                  <div>
                    <div className="text-[10px] text-[var(--muted-foreground)]">產品規格</div>
                    <div className="mt-0.5 font-semibold text-[var(--foreground)] leading-relaxed break-words">
                      {detailPo.spec_summary || detailPo.sku}
                    </div>
                    <div className="font-mono text-[10px] text-[var(--muted-foreground)]">
                      {detailPo.sku}
                    </div>
                  </div>
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[var(--muted-foreground)]">交貨進度（已交 / 總量）</span>
                    <span className="font-mono font-bold text-[var(--foreground)]">
                      <span
                        className={
                          detailPo.received_qty >= detailPo.ordered_qty ? "text-[var(--success)]" : ""
                        }
                      >
                        {detailPo.received_qty}
                      </span>{" "}
                      / {detailPo.ordered_qty} {detailPo.unit || "支"}
                    </span>
                  </div>
                </div>

                {/* 給協力廠備註（完整顯示，絕不包含公司內部備註） */}
                <div className="border-t border-[var(--border)] pt-2.5">
                  <div className="text-[10px] text-[var(--muted-foreground)]">交貨備註</div>
                  <div className="mt-0.5 text-[var(--foreground)] leading-relaxed break-words">
                    {detailPo.supplier_note || "-"}
                  </div>
                </div>
              </div>

              {!detailPo.is_voided && !detailPo.is_closed && !detailPo.is_confirmed && !isAdminPreview && (
                <button
                  type="button"
                  disabled={confirmingId === detailPo.id || !isOnline}
                  onClick={() => void handleConfirmPo(detailPo.id)}
                  className="w-full rounded-lg bg-[var(--primary)] px-4 py-2.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
                >
                  {confirmingId === detailPo.id ? "確認中..." : "確認接單"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 手機端極簡 2 格底部導覽 */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 grid grid-cols-2 border-t border-[var(--border)] bg-[var(--card)]">
        <button
          type="button"
          onClick={() => setMenu("orders")}
          className={`flex flex-col items-center justify-center gap-0.5 py-2 text-[11px] font-medium ${
            menu === "orders" ? "text-[var(--primary)] font-bold" : "text-[var(--muted-foreground)]"
          }`}
        >
          <Truck className="h-4 w-4" />
          <span>訂單清單</span>
        </button>
        <button
          type="button"
          onClick={() => setMenu("calendar")}
          className={`flex flex-col items-center justify-center gap-0.5 py-2 text-[11px] font-medium ${
            menu === "calendar" ? "text-[var(--primary)] font-bold" : "text-[var(--muted-foreground)]"
          }`}
        >
          <Calendar className="h-4 w-4" />
          <span>交付月曆</span>
        </button>
      </nav>
    </div>
  );
}
