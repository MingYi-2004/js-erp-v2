"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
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
      if (!res.ok) return;
      const json = (await res.json()) as { items?: PurchaseOrderItem[] };
      setOrders(json.items ?? []);
    } finally {
      setLoading(false);
    }
  }, [supplierName]);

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

  return (
    <div className="min-h-screen flex bg-[var(--background)] text-[var(--foreground)]">
      {/* 協力廠專屬極簡左側欄（僅顯示 2 個頁面，無任何內部選單與計數） */}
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
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 flex h-12 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--card)] px-4">
          <div className="flex items-center gap-3 min-w-0">
            <h1 className="truncate text-sm font-bold text-[var(--foreground)]">
              {menu === "orders" ? "訂單清單" : "交付月曆"}
            </h1>
            <span className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] font-semibold text-[var(--secondary-foreground)]">
              {supplierName}
            </span>
          </div>

          {isAdminPreview && (
            <div className="flex items-center gap-2 shrink-0">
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
                className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                返回管理端
              </button>
            </div>
          )}
        </header>

        <main className="flex-1 min-w-0 overflow-y-auto p-3.5 md:p-5 pb-20 md:pb-6 space-y-3 scrollbar-thin">
          {menu === "orders" ? (
            <>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
                  <button
                    type="button"
                    onClick={() => setOrderTab("open")}
                    className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-bold transition-colors ${
                      orderTab === "open"
                        ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                    }`}
                  >
                    待交貨訂單 ({openOrders.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setOrderTab("closed")}
                    className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-bold transition-colors ${
                      orderTab === "closed"
                        ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                    }`}
                  >
                    已結案 / 已取消 ({closedOrders.length})
                  </button>
                </div>

                <div className="flex items-center gap-3 text-xs">
                  <span className="text-[var(--muted-foreground)]">
                    待確認接單：
                    <strong className="font-mono text-[var(--foreground)]">
                      {pendingConfirmCount}
                    </strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => void loadSupplierOrders()}
                    aria-label="重新整理"
                    className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                  </button>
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
                      {orderTab === "open" ? "目前無待交貨訂單" : "尚無已結案或已取消訂單"}
                    </span>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full table-fixed text-left text-xs">
                      <colgroup>
                        <col className="w-[104px]" />
                        <col className="w-[126px]" />
                        <col />
                        <col className="w-[180px]" />
                        <col className="w-[124px]" />
                        <col className="w-[96px]" />
                      </colgroup>
                      <thead>
                        <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                          <th className="px-3 py-2 font-semibold">預計交期</th>
                          <th className="px-3 py-2 font-semibold">下訂編號</th>
                          <th className="px-3 py-2 font-semibold">產品編號 / 規格</th>
                          <th className="px-3 py-2 font-semibold">交貨備註</th>
                          <th className="px-2 py-2 font-semibold">
                            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1">
                              <span className="text-right">已交</span>
                              <span className="text-center">/</span>
                              <span className="text-left">訂購</span>
                            </div>
                          </th>
                          <th className="px-2 py-2 text-center font-semibold">接單狀態</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]">
                        {visibleRows.map((po) => {
                          const isOverdue = !po.is_voided && !po.is_closed && po.due_date < todayIso;
                          return (
                            <tr key={po.id} className="hover:bg-[var(--secondary)]/40">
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
                                  <div className="text-[10px] font-bold text-[var(--error)]">
                                    急件下訂
                                  </div>
                                )}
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
                                className={`px-3 py-2.5 text-[11px] text-[var(--secondary-foreground)] truncate ${
                                  po.is_voided ? "doc-voided" : ""
                                }`}
                              >
                                {po.supplier_note || "-"}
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
                                    已取消
                                  </span>
                                ) : po.is_closed ? (
                                  <span className="text-[11px] font-bold text-[var(--success)]">
                                    已結案
                                  </span>
                                ) : po.is_confirmed ? (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[var(--success)]">
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    已接單
                                  </span>
                                ) : isAdminPreview ? (
                                  <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                                    待確認
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={confirmingId === po.id || !isOnline}
                                    onClick={() => void handleConfirmPo(po.id)}
                                    className="whitespace-nowrap rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-bold text-[var(--primary-foreground)] disabled:opacity-40"
                                  >
                                    {confirmingId === po.id ? "處理中" : "確認接單"}
                                  </button>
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
            </>
          ) : (
            /* 協力廠專屬交付月曆（只看得到該協力廠交期與台灣假日） */
            <>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 flex items-center justify-between gap-2">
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

                <button
                  type="button"
                  onClick={() => void loadSupplierOrders()}
                  className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                </button>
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
                        className={`min-h-[76px] p-1.5 text-left flex flex-col justify-between transition-colors ${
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
                            交貨 {count} 筆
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
                  <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                    共 {selectedDateOrders.length} 筆
                  </span>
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
                        className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold">{po.po_no}</span>
                            {po.order_type === "急件下訂" && (
                              <span className="text-[10px] font-bold text-[var(--error)]">急件</span>
                            )}
                          </div>
                          <div className="truncate text-[11px] text-[var(--secondary-foreground)]">
                            {po.spec_summary || po.sku}
                          </div>
                        </div>
                        <div className="shrink-0 flex items-center gap-3">
                          <span className="font-mono font-bold">
                            {po.received_qty} / {po.ordered_qty} {po.unit || "支"}
                          </span>
                          {po.is_closed ? (
                            <span className="text-[11px] font-bold text-[var(--success)]">已結案</span>
                          ) : po.is_confirmed ? (
                            <span className="text-[11px] font-bold text-[var(--success)]">已接單</span>
                          ) : isAdminPreview ? (
                            <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                              待確認
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={confirmingId === po.id || !isOnline}
                              onClick={() => void handleConfirmPo(po.id)}
                              className="whitespace-nowrap rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-bold text-[var(--primary-foreground)]"
                            >
                              確認接單
                            </button>
                          )}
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
