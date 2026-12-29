"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Loader2,
  Calendar as CalendarIcon,
  Plus,
} from "lucide-react";
import { getRestDayInfo } from "@/lib/twHolidays";
import { getTodayIso } from "@/lib/taiwanTime";
import { getScheduleDisplayStatusBadge } from "@/lib/scheduleStatus";
import { groupPurchaseOrders } from "@/lib/orderGrouping";
import { YearMonthPopover } from "@/components/YearMonthPopover";
import {
  SITE_LABELS,
  type ProductionScheduleItem,
  type PurchaseOrderItem,
  type ReservationItem,
} from "@/types/erp";

type CalendarFilter = "all" | "schedules" | "reservations" | "pos";

const WEEK_HEADERS = ["一", "二", "三", "四", "五", "六", "日"];

function formatMonthParam(year: number, monthIndex: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}`;
}

interface CalendarPanelProps {
  refreshSignal: number;
  selectedEventKey?: string | null;
  canViewSchedules?: boolean;
  canViewReservations?: boolean;
  canViewSuppliers?: boolean;
  canCreateOrder?: boolean;
  onOpenQuickOrder?: (dateIso: string) => void;
  onSelectSchedule: (s: ProductionScheduleItem, group?: ProductionScheduleItem[]) => void;
  onSelectReservation: (r: ReservationItem, group?: ReservationItem[]) => void;
  onSelectPo: (po: PurchaseOrderItem, group?: PurchaseOrderItem[]) => void;
}

export function CalendarPanel({
  refreshSignal,
  selectedEventKey = null,
  canViewSchedules = true,
  canViewReservations = true,
  canViewSuppliers = true,
  canCreateOrder = false,
  onOpenQuickOrder,
  onSelectSchedule,
  onSelectReservation,
  onSelectPo,
}: CalendarPanelProps) {
  const now = useMemo(() => new Date(), []);
  const todayIso = useMemo(() => getTodayIso(), []);
  const [year, setYear] = useState(now.getFullYear());
  const [monthIndex, setMonthIndex] = useState(now.getMonth());
  const [filter, setFilter] = useState<CalendarFilter>("all");
  const [selectedDate, setSelectedDate] = useState<string>(todayIso);
  const [mobileWeekCollapsed, setMobileWeekCollapsed] = useState(false);

  const [schedules, setSchedules] = useState<ProductionScheduleItem[]>([]);
  const [reservations, setReservations] = useState<ReservationItem[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const hasLoadedRef = useRef(false);

  const monthParam = useMemo(() => formatMonthParam(year, monthIndex), [year, monthIndex]);

  const loadMonth = useCallback(async () => {
    const isInitial = !hasLoadedRef.current;
    if (isInitial) setLoading(true);
    try {
      const res = await fetch(`/api/calendar?month=${monthParam}`, { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        schedules?: ProductionScheduleItem[];
        reservations?: ReservationItem[];
        purchaseOrders?: PurchaseOrderItem[];
      };
      setSchedules(canViewSchedules ? json.schedules ?? [] : []);
      setReservations(canViewReservations ? json.reservations ?? [] : []);
      setPurchaseOrders(canViewSuppliers ? json.purchaseOrders ?? [] : []);
      hasLoadedRef.current = true;
    } finally {
      if (isInitial) setLoading(false);
    }
  }, [monthParam, canViewSchedules, canViewReservations, canViewSuppliers]);

  useEffect(() => {
    void loadMonth();
  }, [loadMonth, refreshSignal]);

  const calendarCells = useMemo(() => {
    const firstDay = new Date(year, monthIndex, 1);
    // 週一開始 (0=一 ... 6=日)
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

  const eventsByDate = useMemo(() => {
    const map = new Map<
      string,
      {
        schedules: ProductionScheduleItem[];
        reservations: ReservationItem[];
        pos: PurchaseOrderItem[];
      }
    >();
    const ensure = (iso: string) => {
      if (!map.has(iso)) {
        map.set(iso, { schedules: [], reservations: [], pos: [] });
      }
      return map.get(iso)!;
    };
    for (const s of schedules) ensure(s.ship_date).schedules.push(s);
    for (const r of reservations) ensure(r.due_date).reservations.push(r);
    for (const p of purchaseOrders) ensure(p.due_date).pos.push(p);
    return map;
  }, [schedules, reservations, purchaseOrders]);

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

  const goToday = () => {
    setYear(now.getFullYear());
    setMonthIndex(now.getMonth());
    setSelectedDate(todayIso);
  };

  const selectedDayData = eventsByDate.get(selectedDate) ?? {
    schedules: [],
    reservations: [],
    pos: [],
  };
  const selectedRest = getRestDayInfo(selectedDate);

  const visibleSchedules =
    filter === "all" || filter === "schedules" ? selectedDayData.schedules : [];
  const visibleReservations =
    filter === "all" || filter === "reservations" ? selectedDayData.reservations : [];
  const visiblePos = filter === "all" || filter === "pos" ? selectedDayData.pos : [];
  const visiblePoGroups = useMemo(() => groupPurchaseOrders(visiblePos), [visiblePos]);
  const totalSelectedCount =
    visibleSchedules.length + visibleReservations.length + visiblePoGroups.length;

  const mobileSelectedWeekRowIndex = useMemo(() => {
    const idx = calendarCells.findIndex((c) => c.iso === selectedDate);
    if (idx < 0) return 0;
    return Math.floor(idx / 7);
  }, [calendarCells, selectedDate]);

  return (
    <div className="flex flex-col h-[calc(100dvh-7.25rem)] pt-2.5 md:pt-0 md:h-auto md:block space-y-2 md:space-y-3">
      {/* 頂部月份切換與篩選列（手機固定置頂兩排、重整移至第 1 排右側） */}
      <div className="shrink-0 rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex flex-col md:flex-row md:flex-wrap md:items-center md:justify-between gap-2">
        <div className="flex items-center justify-between gap-1.5 md:contents">
          <div className="flex items-center gap-1.5 md:order-1">
            <button
              type="button"
              onClick={prevMonth}
              aria-label="上個月"
              className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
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
              aria-label="下個月"
              className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          <button
            type="button"
            onClick={goToday}
            className="ml-1 h-8 whitespace-nowrap inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-medium hover:bg-[var(--secondary)]"
          >
            本月
          </button>
          </div>

          {/* 手機版：於頂部工具列右上角顯示「+ 新增排程」（依權限控制） */}
          {canCreateOrder && onOpenQuickOrder && (
            <button
              type="button"
              onClick={() => onOpenQuickOrder(selectedDate)}
              className="md:hidden h-8 shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 text-xs font-bold text-[var(--primary-foreground)] shadow-sm active:scale-95 transition-transform"
            >
              <Plus className="h-3.5 w-3.5" />
              新增排程
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 md:order-2 md:ml-auto">
          <div className="flex flex-1 md:flex-none h-8 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
            {(
              [
                { id: "all", label: "全部", allowed: true },
                { id: "schedules", label: `排程(${schedules.length})`, allowed: canViewSchedules },
                { id: "reservations", label: `預扣(${reservations.length})`, allowed: canViewReservations },
                { id: "pos", label: `協力(${purchaseOrders.length})`, allowed: canViewSuppliers },
              ] as Array<{ id: CalendarFilter; label: string; allowed: boolean }>
            )
              .filter((item) => item.allowed)
              .map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setFilter(item.id)}
                className={`flex-1 md:flex-none whitespace-nowrap inline-flex items-center justify-center rounded-md px-2 md:px-2.5 text-[11px] md:text-xs font-semibold transition-colors ${
                  filter === item.id
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 月曆格子（手機緊湊佔比 35~40% 且可收合為單週；電腦維持大格） */}
      <div className="shrink-0 rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
        <div className="grid grid-cols-7 border-b border-[var(--border)] bg-[var(--secondary)] text-center text-[11px] font-bold">
          {WEEK_HEADERS.map((w, idx) => (
            <div
              key={w}
              className={`py-1.5 md:py-2 ${idx >= 5 ? "text-[var(--error)]" : "text-[var(--muted-foreground)]"}`}
            >
              <span className="md:hidden">{w}</span>
              <span className="hidden md:inline">週{w}</span>
            </div>
          ))}
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-10 md:py-16 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            載入月曆中...
          </div>
        ) : (
          <div className="grid grid-cols-7 divide-x divide-y divide-[var(--border)]">
            {calendarCells.map((cell, cellIdx) => {
              const rowIdx = Math.floor(cellIdx / 7);
              const hiddenOnMobileCollapsed =
                mobileWeekCollapsed && rowIdx !== mobileSelectedWeekRowIndex;
              const rest = getRestDayInfo(cell.iso);
              const dayEvents = eventsByDate.get(cell.iso);
              const sCount =
                filter === "all" || filter === "schedules"
                  ? dayEvents?.schedules.length ?? 0
                  : 0;
              const rCount =
                filter === "all" || filter === "reservations"
                  ? dayEvents?.reservations.length ?? 0
                  : 0;
              const pCount =
                filter === "all" || filter === "pos" ? dayEvents?.pos.length ?? 0 : 0;

              const isToday = cell.iso === todayIso;
              const isSelected = cell.iso === selectedDate;

              return (
                <button
                  key={cell.iso}
                  type="button"
                  onClick={() => setSelectedDate(cell.iso)}
                  className={`${
                    hiddenOnMobileCollapsed ? "hidden md:flex" : "flex"
                  } min-h-[48px] md:min-h-[82px] p-1 md:p-1.5 text-left align-top transition-colors flex-col justify-between ${
                    isSelected
                      ? "bg-[var(--site-js1-bg)] ring-1 ring-inset ring-[var(--primary)]"
                      : !cell.inMonth
                      ? "bg-[var(--secondary)]/35 opacity-55 hover:opacity-80"
                      : rest.isRestDay
                      ? "bg-red-50/25 hover:bg-[var(--secondary)]/60"
                      : "bg-[var(--card)] hover:bg-[var(--secondary)]/50"
                  }`}
                >
                  <div className="flex items-center justify-between gap-0.5 md:gap-1">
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
                      <span className="hidden md:inline truncate text-[9px] font-semibold text-[var(--error)]">
                        {rest.holidayName}
                      </span>
                    )}
                    {rest.holidayName && (
                      <span
                        title={rest.holidayName}
                        className="md:hidden h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--error)]"
                      />
                    )}
                  </div>

                  {/* 手機版：迷你色塊數字（避免文字被截斷） */}
                  <div className="md:hidden flex flex-wrap items-center gap-0.5 pt-0.5">
                    {sCount > 0 && (
                      <span className="rounded bg-[var(--site-js1-bg)] px-1 font-mono text-[9px] font-bold text-[var(--site-js1-text)]">
                        {sCount}
                      </span>
                    )}
                    {rCount > 0 && (
                      <span className="rounded bg-[var(--site-jsh-bg)] px-1 font-mono text-[9px] font-bold text-[var(--site-jsh-text)]">
                        {rCount}
                      </span>
                    )}
                    {pCount > 0 && (
                      <span className="rounded bg-[var(--site-w3-bg)] px-1 font-mono text-[9px] font-bold text-[var(--site-w3-text)]">
                        {pCount}
                      </span>
                    )}
                  </div>

                  {/* 電腦版：完整標籤 */}
                  <div className="hidden md:block space-y-0.5 pt-1">
                    {sCount > 0 && (
                      <div className="truncate rounded bg-[var(--site-js1-bg)] px-1 py-0.5 font-mono text-[10px] font-bold text-[var(--site-js1-text)]">
                        排程 {sCount}
                      </div>
                    )}
                    {rCount > 0 && (
                      <div className="truncate rounded bg-[var(--site-jsh-bg)] px-1 py-0.5 font-mono text-[10px] font-bold text-[var(--site-jsh-text)]">
                        預扣 {rCount}
                      </div>
                    )}
                    {pCount > 0 && (
                      <div className="truncate rounded bg-[var(--site-w3-bg)] px-1 py-0.5 font-mono text-[10px] font-bold text-[var(--site-w3-text)]">
                        協力 {pCount}
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 電腦版：月曆與當日明細之間靠右顯示「+ 新增排程」（依權限控制），將下方明細外框略微下移 */}
      {canCreateOrder && onOpenQuickOrder && (
        <div className="hidden md:flex items-center justify-end pt-0.5">
          <button
            type="button"
            onClick={() => onOpenQuickOrder(selectedDate)}
            className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-bold text-[var(--primary-foreground)] shadow-sm hover:opacity-95 transition-opacity"
          >
            <Plus className="h-3.5 w-3.5" />
            新增 {selectedDate.slice(5)} 排程
          </button>
        </div>
      )}

      {/* 點擊日期展開當日明細（手機版獨立上下捲動，上方月曆維持固定不跑掉） */}
      <div className="flex-1 min-h-0 flex flex-col md:block rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
        <div className="shrink-0 flex items-center justify-between border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <CalendarIcon className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
            <span className="font-mono font-bold text-[var(--foreground)]">{selectedDate}</span>
            {selectedRest.isRestDay && (
              <span className="truncate text-[11px] font-bold text-[var(--error)]">
                {selectedRest.holidayName || selectedRest.label}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMobileWeekCollapsed((v) => !v)}
              className="md:hidden inline-flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--foreground)]"
            >
              {mobileWeekCollapsed ? (
                <>
                  <ChevronDown className="h-3 w-3" />
                  展開整月
                </>
              ) : (
                <>
                  <ChevronUp className="h-3 w-3" />
                  收合單週
                </>
              )}
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto scrollbar-thin md:overflow-visible">
        {totalSelectedCount === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--muted-foreground)]">
            當日無排程、預扣或協力廠交期
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {visibleSchedules.map((s) => {
              const isSelectedRow = selectedEventKey === `s-${s.id}`;
              return (
              <button
                key={`s-${s.id}`}
                type="button"
                data-keep-selection="true"
                onClick={() => {
                  const idemPrefix = (s.idempotency_key || "").replace(/_\d+$/, "");
                  const mo = (s.shanghua_mo_no || "").trim();
                  const siblings = schedules.filter((other) => {
                    if (other.id === s.id) return true;
                    if (mo && (other.shanghua_mo_no || "").trim() === mo && other.ship_date === s.ship_date) {
                      return true;
                    }
                    if (idemPrefix && other.idempotency_key && other.idempotency_key.replace(/_\d+$/, "") === idemPrefix) {
                      return true;
                    }
                    return false;
                  });
                  onSelectSchedule(s, siblings.length > 0 ? siblings : [s]);
                }}
                className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs transition-colors ${
                  isSelectedRow
                    ? "bg-[var(--site-js1-bg)]"
                    : "hover:bg-[var(--secondary)]/60"
                }`}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="rounded border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-js1-text)]">
                      排程 · {s.factory_code}
                    </span>
                    <span className="font-bold text-[var(--foreground)] truncate">
                      {s.customer_name}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                      {s.shanghua_mo_no || "待補單號"}
                    </span>
                  </div>
                  <div className="truncate text-[11px] text-[var(--secondary-foreground)]">
                    {s.spec_summary || s.spec_note || s.sku || "-"}
                  </div>
                </div>
                <div className="shrink-0 flex items-center gap-2.5 whitespace-nowrap">
                  <span className="font-mono tabular-nums font-bold text-right">
                    {s.main_qty + s.part_qty} {s.unit || "支"}
                  </span>
                  {(() => {
                    const st = getScheduleDisplayStatusBadge({
                      status: s.status,
                      confirmedBy: s.confirmed_by,
                      shippingStatus: s.shipping_status,
                      isVoided: s.is_voided,
                    });
                    return (
                      <span
                        className={`inline-flex w-[56px] shrink-0 items-center justify-center rounded-md border px-1 py-0.5 text-[10px] font-bold leading-tight whitespace-nowrap ${st.badgeClass}`}
                      >
                        {st.label}
                      </span>
                    );
                  })()}
                </div>
              </button>
              );
            })}

            {visibleReservations.map((r) => {
              const isSelectedRow = selectedEventKey === `r-${r.id}`;
              return (
              <button
                key={`r-${r.id}`}
                type="button"
                data-keep-selection="true"
                onClick={() => {
                  const idemPrefix = (r.idempotency_key || "").replace(/_\d+$/, "");
                  const mo = (r.mo_no || "").trim();
                  const so = (r.sales_order_no || "").trim();
                  const siblings = reservations.filter((other) => {
                    if (other.id === r.id) return true;
                    if (idemPrefix && other.idempotency_key && other.idempotency_key.replace(/_\d+$/, "") === idemPrefix) {
                      return true;
                    }
                    if (mo && (other.mo_no || "").trim() === mo && other.due_date === r.due_date) {
                      return true;
                    }
                    if (so && (other.sales_order_no || "").trim() === so && other.due_date === r.due_date) {
                      return true;
                    }
                    return false;
                  });
                  onSelectReservation(r, siblings.length > 0 ? siblings : [r]);
                }}
                className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs transition-colors ${
                  isSelectedRow
                    ? "bg-[var(--site-js1-bg)]"
                    : "hover:bg-[var(--secondary)]/60"
                }`}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="rounded border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-jsh-text)]">
                      預扣 · {SITE_LABELS[r.site_code] || r.site_code}
                    </span>
                    <span className="font-bold text-[var(--foreground)] truncate">
                      {r.customer_project}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                      {r.sales_order_no || r.mo_no || r.sku}
                    </span>
                  </div>
                  <div className="truncate text-[11px] text-[var(--secondary-foreground)]">
                    {r.spec_summary || r.sku}
                  </div>
                </div>
                <div className="shrink-0 flex items-center gap-3">
                  <span className="font-mono font-bold">
                    剩 {r.remaining_qty} / {r.original_qty}
                  </span>
                  <span
                    className={`text-[11px] font-bold ${
                      r.remaining_qty === 0
                        ? "text-[var(--success)]"
                        : "text-[var(--primary)]"
                    }`}
                  >
                    {r.remaining_qty === 0 ? "已取貨" : "進行中"}
                  </span>
                </div>
              </button>
              );
            })}

            {visiblePoGroups.map((grp) => {
              const firstPo = grp.items[0];
              const isSelectedRow = grp.items.some((it) => selectedEventKey === `po-${it.id}`);
              return (
                <button
                  key={`po-${grp.groupKey}`}
                  type="button"
                  data-keep-selection="true"
                  onClick={() => onSelectPo(firstPo, grp.items)}
                  className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs transition-colors ${
                    isSelectedRow
                      ? "bg-[var(--site-js1-bg)]"
                      : "hover:bg-[var(--secondary)]/60"
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="rounded border border-[var(--site-w3-border)] bg-[var(--site-w3-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-w3-text)]">
                        協力 · {grp.supplier_name}
                      </span>
                      <span className="font-mono font-bold text-[var(--foreground)]">
                        {grp.display_po_no}
                      </span>
                      {grp.items.length > 1 && (
                        <span className="rounded bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-js1-text)]">
                          共 {grp.items.length} 項
                        </span>
                      )}
                      {grp.order_type === "急件下訂" && (
                        <span className="text-[10px] font-bold text-[var(--error)]">急件</span>
                      )}
                    </div>
                    <div className="truncate text-[11px] text-[var(--secondary-foreground)]">
                      {grp.items
                        .slice(0, 2)
                        .map((it) => it.spec_summary || it.sku)
                        .join("、")}
                      {grp.items.length > 2 ? ` 等 ${grp.items.length} 項` : ""}
                    </div>
                  </div>
                  <div className="shrink-0 flex items-center gap-3">
                    {grp.items.length === 1 && (
                      <span className="font-mono font-bold">
                        收 {firstPo.received_qty} / {firstPo.ordered_qty} {firstPo.unit || "支"}
                      </span>
                    )}
                    <span
                      className={`text-[11px] font-bold ${
                        grp.is_all_closed
                          ? "text-[var(--success)]"
                          : grp.is_all_confirmed
                          ? "text-[var(--primary)]"
                          : "text-[var(--muted-foreground)]"
                      }`}
                    >
                      {grp.is_all_closed ? "已結案" : grp.is_all_confirmed ? "已接單" : "待確認"}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
        </div>
      </div>
    </div>
  );
}
