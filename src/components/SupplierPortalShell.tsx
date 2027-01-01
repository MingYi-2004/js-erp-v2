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
  Package,
} from "lucide-react";
import { FolderTabsBar, type FolderTabItem } from "@/components/FolderTabsBar";
import { MaterialPickupPanel } from "@/components/MaterialPickupPanel";
import { getRestDayInfo } from "@/lib/twHolidays";
import { formatMmDd, getTodayIso } from "@/lib/taiwanTime";
import { YearMonthPopover } from "@/components/YearMonthPopover";
import {
  groupPurchaseOrders,
  type GroupedPurchaseOrder,
} from "@/lib/orderGrouping";
import type { PurchaseOrderItem, SiteItem, SupplierItem } from "@/types/erp";

type PortalMenu = "orders" | "materials" | "calendar";
type OpenOrderTypeTab = "all" | "urgent" | "stock" | "recurring";

const WEEK_HEADERS = ["一", "二", "三", "四", "五", "六", "日"];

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

function formatOrderTypeLabel(orderType?: string | null, isRecurring?: boolean): string {
  if (orderType === "急件下訂") return "急件下訂";
  if (isRecurring) return "定期下訂";
  return "一般庫存";
}

interface SupplierPortalShellProps {
  supplierName: string;
  contactDisplayName?: string;
  canConfirmMaterialPickup?: boolean;
  suppliers: SupplierItem[];
  sites?: SiteItem[];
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
  contactDisplayName,
  canConfirmMaterialPickup = true,
  suppliers,
  sites,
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
  const [openTypeTab, setOpenTypeTab] = useState<OpenOrderTypeTab>("all");
  const [materialReadyCount, setMaterialReadyCount] = useState(0);
  const [livePortalSites, setLivePortalSites] = useState<SiteItem[] | null>(null);
  const [materialRefresh, setMaterialRefresh] = useState(0);
  const [orders, setOrders] = useState<PurchaseOrderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);

  // 置中詳情浮窗（僅顯示協力廠可見資訊，絕不顯示內部備註）
  const [detailGroupKey, setDetailGroupKey] = useState<string | null>(null);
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
      const [poRes, matRes] = await Promise.all([
        fetch(
          `/api/purchase-orders?pendingOnly=false&includeVoided=true&supplier=${encodeURIComponent(
            supplierName
          )}`,
          { cache: "no-store" }
        ),
        fetch(
          `/api/supplier-materials?supplier=${encodeURIComponent(supplierName)}`,
          { cache: "no-store" }
        ).catch(() => null),
      ]);
      if (poRes.status === 401 || matRes?.status === 401) {
        onLogout?.();
        return;
      }
      if (poRes.ok) {
        const json = (await poRes.json()) as { items?: PurchaseOrderItem[] };
        setOrders(json.items ?? []);
      }
      if (matRes && matRes.ok) {
        const matJson = (await matRes.json()) as {
          items?: Array<{ status: string; is_voided: boolean }>;
          sites?: SiteItem[];
        };
        const readyCnt = (matJson.items ?? []).filter(
          (p) => !p.is_voided && p.status === "已備妥待載"
        ).length;
        setMaterialReadyCount(readyCnt);
        if (Array.isArray(matJson.sites) && matJson.sites.length > 0) {
          setLivePortalSites(matJson.sites);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [supplierName, onLogout]);

  useEffect(() => {
    void loadSupplierOrders();
  }, [loadSupplierOrders]);

  const handleConfirmPoGroup = async (grp: GroupedPurchaseOrder) => {
    if (isAdminPreview) return;
    const targetIds = grp.items
      .filter((x) => !x.is_voided && !x.is_confirmed)
      .map((x) => x.id);
    if (targetIds.length === 0) return;
    setConfirmingKey(grp.groupKey);
    try {
      const res = await fetch(`/api/purchase-orders/${encodeURIComponent(targetIds[0])}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "confirm", batch_ids: targetIds }),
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
      setConfirmingKey(null);
    }
  };

  const allGroups = useMemo(() => groupPurchaseOrders(orders), [orders]);

  const openGroups = useMemo(
    () => allGroups.filter((g) => !g.is_all_voided && !g.is_all_closed),
    [allGroups]
  );
  const urgentOpenGroups = useMemo(
    () => openGroups.filter((g) => g.order_type === "急件下訂"),
    [openGroups]
  );
  const recurringOpenGroups = useMemo(
    () => openGroups.filter((g) => g.order_type !== "急件下訂" && g.is_recurring),
    [openGroups]
  );
  const stockOpenGroups = useMemo(
    () => openGroups.filter((g) => g.order_type !== "急件下訂" && !g.is_recurring),
    [openGroups]
  );
  const openTypeFolderTabs = useMemo<FolderTabItem<OpenOrderTypeTab>[]>(
    () => [
      { id: "all", label: "全部" },
      { id: "urgent", label: "急件", count: urgentOpenGroups.length, dotClass: "bg-[var(--error)]" },
      { id: "stock", label: "一般庫存", count: stockOpenGroups.length, dotClass: "bg-[#2563EB]" },
      {
        id: "recurring",
        label: "定期下訂",
        count: recurringOpenGroups.length,
        dotClass: "bg-[#F59E0B]",
      },
    ],
    [urgentOpenGroups.length, stockOpenGroups.length, recurringOpenGroups.length]
  );
  const closedGroups = useMemo(
    () => allGroups.filter((g) => g.is_all_voided || g.is_all_closed),
    [allGroups]
  );
  const pendingConfirmCount = useMemo(
    () => openGroups.filter((g) => !g.is_all_confirmed).length,
    [openGroups]
  );

  const detailGroup = useMemo<GroupedPurchaseOrder | null>(
    () => (detailGroupKey ? allGroups.find((g) => g.groupKey === detailGroupKey) ?? null : null),
    [detailGroupKey, allGroups]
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

  const groupsByDate = useMemo(() => {
    const map = new Map<string, GroupedPurchaseOrder[]>();
    for (const grp of allGroups) {
      if (grp.is_all_voided) continue;
      const arr = map.get(grp.due_date) ?? [];
      arr.push(grp);
      map.set(grp.due_date, arr);
    }
    return map;
  }, [allGroups]);

  const selectedDateGroups = groupsByDate.get(selectedDate) ?? [];
  const filteredOpenGroups =
    openTypeTab === "urgent"
      ? urgentOpenGroups
      : openTypeTab === "stock"
      ? stockOpenGroups
      : openTypeTab === "recurring"
      ? recurringOpenGroups
      : openGroups;
  const visibleGroups = orderTab === "open" ? filteredOpenGroups : closedGroups;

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
    setDetailGroupKey(null);
  };

  const renderStatusOrConfirmBtn = (grp: GroupedPurchaseOrder, stopProp = false) => {
    const isOverdue = !grp.is_all_voided && !grp.is_all_closed && grp.due_date < todayIso;
    if (grp.is_all_voided) {
      return <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">已取消</span>;
    }
    if (grp.is_all_closed) {
      return <span className="text-[11px] font-bold text-[var(--success)]">交貨完成</span>;
    }
    if (grp.is_all_confirmed) {
      return isOverdue ? (
        <span className="text-[11px] font-bold text-[var(--error)]">逾期</span>
      ) : grp.is_partially_received ? (
        <span className="text-[11px] font-bold text-[var(--warning)]">部分交貨</span>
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
          title="協力廠端此處為「整單確認接單」按鈕（管理端預覽唯讀）"
          className="inline-block whitespace-nowrap rounded-md bg-[var(--primary)]/55 px-2.5 py-1 text-[10px] font-bold text-[var(--primary-foreground)]"
        >
          確認接單
        </span>
      );
    }
    return (
      <button
        type="button"
        disabled={confirmingKey === grp.groupKey || !isOnline}
        onClick={(e) => {
          if (stopProp) e.stopPropagation();
          void handleConfirmPoGroup(grp);
        }}
        className="whitespace-nowrap rounded-md bg-[var(--primary)] px-2.5 py-1 text-[10px] font-bold text-[var(--primary-foreground)] disabled:opacity-40"
      >
        {confirmingKey === grp.groupKey ? "處理中" : "確認接單"}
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
              <span className="truncate">
                {contactDisplayName && contactDisplayName !== supplierName
                  ? `${contactDisplayName}（${supplierName}）`
                  : supplierName}
              </span>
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
            onClick={() => setMenu("materials")}
            className={`w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-medium transition-colors ${
              menu === "materials"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--foreground)] hover:bg-[var(--secondary)]"
            }`}
          >
            <span className="flex items-center gap-2.5">
              <Package className="h-4 w-4 shrink-0" />
              <span>待載原料</span>
            </span>
            {materialReadyCount > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                  menu === "materials"
                    ? "bg-white/20 text-white"
                    : "bg-emerald-600 text-white"
                }`}
              >
                {materialReadyCount}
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
              {menu === "orders"
                ? "訂單清單"
                : menu === "materials"
                ? "待載原料"
                : "交付月曆"}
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
              onClick={() => {
                void loadSupplierOrders();
                setMaterialRefresh((n) => n + 1);
              }}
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
                      <span className="md:hidden">進行中 ({openGroups.length})</span>
                      <span className="hidden md:inline">待交貨訂單 ({openGroups.length})</span>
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
                      <span className="md:hidden">歷史 ({closedGroups.length})</span>
                      <span className="hidden md:inline">交貨完成 / 已取消 ({closedGroups.length})</span>
                    </button>
                  </div>
                </div>
              </div>

              {(() => {
                const emptyText =
                  orderTab === "open"
                    ? openTypeTab === "urgent"
                      ? "目前無急件待交貨訂單"
                      : openTypeTab === "stock"
                      ? "目前無一般庫存待交貨訂單"
                      : openTypeTab === "recurring"
                      ? "目前無定期下訂待交貨訂單"
                      : "目前無待交貨訂單"
                    : "尚無交貨完成或已取消訂單";

                const orderBody = loading ? (
                  <div className="flex items-center justify-center py-14 text-xs text-[var(--muted-foreground)]">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    載入中...
                  </div>
                ) : visibleGroups.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
                    <Truck className="h-7 w-7 opacity-40" />
                    <span>{emptyText}</span>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {visibleGroups.map((grp) => {
                      const isOverdue =
                        !grp.is_all_voided && !grp.is_all_closed && grp.due_date < todayIso;
                      const isDelivered = grp.is_all_closed && !grp.is_all_voided;
                      const typeLabel = formatOrderTypeLabel(grp.order_type, grp.is_recurring);
                      const activeList = grp.items.filter((x) => !x.is_voided);
                      const listItems = activeList.length > 0 ? activeList : grp.items;

                      return (
                        <div
                          key={grp.groupKey}
                          role="button"
                          tabIndex={0}
                          onClick={() => setDetailGroupKey(grp.groupKey)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setDetailGroupKey(grp.groupKey);
                            }
                          }}
                          className={`w-full cursor-pointer rounded-xl border border-[var(--border)] p-3 text-left transition-all space-y-2 ${
                            orderTab === "open"
                              ? "bg-[var(--background)] hover:bg-[var(--secondary)]/50"
                              : "bg-[var(--card)] hover:bg-[var(--secondary)]/40"
                          }`}
                        >
                          <div className="space-y-1 border-b border-[var(--border)]/70 pb-2">
                            <div className="flex items-center justify-between gap-2">
                              <div
                                className={`flex items-center gap-1.5 min-w-0 flex-1 ${
                                  grp.is_all_voided ? "doc-voided" : ""
                                }`}
                              >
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
                                {renderStatusOrConfirmBtn(grp, true)}
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted-foreground)]">
                              <div className="min-w-0 truncate">
                                <span className="font-mono">訂 {formatMmDd(grp.created_at)}</span>
                                {grp.supplier_note && <span> · 備註：{grp.supplier_note}</span>}
                              </div>
                              <div className="shrink-0 whitespace-nowrap font-mono">
                                {isDelivered ? (
                                  <span className="font-bold text-[var(--success)]">
                                    交 {formatMmDd(grp.delivered_at || grp.due_date)}
                                  </span>
                                ) : (
                                  <span
                                    className={
                                      isOverdue
                                        ? "font-bold text-[var(--error)]"
                                        : "font-semibold text-[var(--foreground)]"
                                    }
                                  >
                                    預 {formatMmDd(grp.due_date)}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="space-y-1">
                            {listItems.slice(0, 3).map((po) => {
                              const unitLabel = po.unit || "支";
                              const itemDone =
                                !po.is_voided && (po.is_closed || po.received_qty >= po.ordered_qty);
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
                                    <span
                                      className={
                                        itemDone
                                          ? "font-bold text-[var(--success)]"
                                          : "font-bold text-[var(--foreground)]"
                                      }
                                    >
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
                                … 還有 {listItems.length - 3} 項品項，點擊檢視全部
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );

                if (orderTab === "open") {
                  return (
                    <FolderTabsBar
                      tabs={openTypeFolderTabs}
                      activeTab={openTypeTab}
                      onSelect={setOpenTypeTab}
                    >
                      {orderBody}
                    </FolderTabsBar>
                  );
                }

                return (
                  <div className={visibleGroups.length === 0 || loading ? "rounded-xl border border-[var(--border)] bg-[var(--card)]" : ""}>
                    {orderBody}
                  </div>
                );
              })()}
            </>
          ) : menu === "materials" ? (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 md:p-4">
              <MaterialPickupPanel
                mode="supplier"
                supplierName={supplierName}
                sites={livePortalSites && livePortalSites.length > 0 ? livePortalSites : sites}
                isOnline={isOnline}
                isAdminPreview={isAdminPreview}
                canConfirmPickup={canConfirmMaterialPickup}
                refreshSignal={materialRefresh}
                onCountChange={(_a, ready) => setMaterialReadyCount(ready)}
                onChanged={() => {
                  onOrderConfirmed();
                  void loadSupplierOrders();
                }}
                onUnauthorized={onLogout}
              />
            </div>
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
                    const count = groupsByDate.get(cell.iso)?.length ?? 0;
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
                {selectedDateGroups.length === 0 ? (
                  <div className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                    當日無預計交付訂單
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border)]">
                    {selectedDateGroups.map((grp) => {
                      const activeList = grp.items.filter((x) => !x.is_voided);
                      const listItems = activeList.length > 0 ? activeList : grp.items;
                      return (
                        <div
                          key={grp.groupKey}
                          role="button"
                          tabIndex={0}
                          onClick={() => setDetailGroupKey(grp.groupKey)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setDetailGroupKey(grp.groupKey);
                            }
                          }}
                          className="cursor-pointer flex items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-[var(--secondary)]/50 transition-colors"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[10px] text-[var(--muted-foreground)]">訂單編號</span>
                              <span className="font-mono font-bold">{grp.display_po_no}</span>
                              {listItems.length > 1 && (
                                <span className="rounded bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-js1-text)]">
                                  共 {listItems.length} 項
                                </span>
                              )}
                              <span
                                className={`text-[10px] font-bold ${
                                  grp.order_type === "急件下訂"
                                    ? "text-[var(--error)]"
                                    : grp.is_recurring
                                    ? "text-amber-700"
                                    : "text-[var(--muted-foreground)]"
                                }`}
                              >
                                {formatOrderTypeLabel(grp.order_type, grp.is_recurring)}
                              </span>
                            </div>
                            <div className="truncate text-[11px] text-[var(--secondary-foreground)]">
                              {listItems
                                .slice(0, 2)
                                .map((it) => it.spec_summary || it.sku)
                                .join("、")}
                              {listItems.length > 2 ? ` 等 ${listItems.length} 項` : ""}
                            </div>
                          </div>
                          <div className="shrink-0 flex items-center gap-2.5">
                            {listItems.length === 1 && (
                              <span className="font-mono font-bold">
                                {listItems[0].received_qty} / {listItems[0].ordered_qty}{" "}
                                {listItems[0].unit || "支"}
                              </span>
                            )}
                            {renderStatusOrConfirmBtn(grp, true)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
          {/* 非待載原料分頁時靜默同步「已備妥待載」角標數字 */}
          {menu !== "materials" && (
            <div className="hidden">
              <MaterialPickupPanel
                mode="supplier"
                supplierName={supplierName}
                sites={livePortalSites && livePortalSites.length > 0 ? livePortalSites : sites}
                isOnline={isOnline}
                isAdminPreview={isAdminPreview}
                canConfirmPickup={canConfirmMaterialPickup}
                refreshSignal={materialRefresh}
                onCountChange={(_a, ready) => setMaterialReadyCount(ready)}
                onUnauthorized={onLogout}
              />
            </div>
          )}
        </main>
      </div>

      {/* 協力廠專屬置中詳情浮窗（完整顯示三日期、全品項明細與給協力廠備註；絕不外洩公司內部備註） */}
      {detailGroup && (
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
            className="flex w-full max-w-[440px] max-h-[84vh] flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--sidebar)] shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--card)] px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] text-[var(--muted-foreground)]">訂單編號</span>
                  <span
                    className={`font-mono text-xs font-bold text-[var(--foreground)] ${
                      detailGroup.is_all_voided ? "doc-voided" : ""
                    }`}
                  >
                    {detailGroup.display_po_no}
                  </span>
                  {detailGroup.items.length > 1 && (
                    <span className="rounded bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-js1-text)]">
                      共 {detailGroup.items.length} 項
                    </span>
                  )}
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
                      detailGroup.order_type === "急件下訂"
                        ? "text-[var(--error)]"
                        : detailGroup.is_recurring
                        ? "text-amber-700"
                        : "text-[var(--foreground)]"
                    }`}
                  >
                    {formatOrderTypeLabel(detailGroup.order_type, detailGroup.is_recurring)}
                  </span>
                  {renderStatusOrConfirmBtn(detailGroup)}
                </div>

                {/* 三個完整日期：下單日期 / 預計交期 / 交貨完成日 */}
                <div className="grid grid-cols-3 gap-2 border-t border-[var(--border)] pt-2.5 text-center">
                  <div className="rounded-lg bg-[var(--background)] px-1.5 py-1.5">
                    <div className="text-[10px] text-[var(--muted-foreground)]">下單日期</div>
                    <div className="mt-0.5 font-mono text-[11px] font-semibold text-[var(--foreground)]">
                      {formatDateYmd(detailGroup.created_at)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--background)] px-1.5 py-1.5">
                    <div className="text-[10px] text-[var(--muted-foreground)]">預計交期</div>
                    <div className="mt-0.5 font-mono text-[11px] font-semibold text-[var(--foreground)]">
                      {detailGroup.due_date}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--background)] px-1.5 py-1.5">
                    <div className="text-[10px] text-[var(--muted-foreground)]">交貨完成日</div>
                    <div
                      className={`mt-0.5 font-mono text-[11px] font-bold ${
                        detailGroup.is_all_closed && !detailGroup.is_all_voided
                          ? "text-[var(--success)]"
                          : "text-[var(--muted-foreground)]"
                      }`}
                    >
                      {detailGroup.is_all_closed && !detailGroup.is_all_voided
                        ? formatDateYmd(detailGroup.delivered_at || detailGroup.due_date)
                        : "-"}
                    </div>
                  </div>
                </div>

                {/* 品項明細（同單全部展開） */}
                <div className="border-t border-[var(--border)] pt-2.5 space-y-1.5">
                  <div className="text-[10px] font-semibold text-[var(--muted-foreground)]">
                    訂購品項明細（共 {detailGroup.items.length} 項）
                  </div>
                  <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--background)]">
                    {detailGroup.items.map((po) => {
                      const itemDone =
                        !po.is_voided && (po.is_closed || po.received_qty >= po.ordered_qty);
                      return (
                        <div
                          key={po.id}
                          className={`p-2.5 flex items-center justify-between gap-2 ${
                            po.is_voided ? "doc-voided opacity-60" : ""
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-[var(--foreground)] break-words">
                              {po.spec_summary || po.sku}
                            </div>
                            <div className="font-mono text-[10px] text-[var(--muted-foreground)]">
                              {po.sku}
                            </div>
                          </div>
                          <div className="shrink-0 font-mono text-right whitespace-nowrap">
                            <div
                              className={
                                itemDone
                                  ? "font-bold text-[var(--success)]"
                                  : "font-bold text-[var(--foreground)]"
                              }
                            >
                              {po.received_qty} / {po.ordered_qty} {po.unit || "支"}
                            </div>
                            <div className="text-[10px] text-[var(--muted-foreground)]">
                              {po.is_voided
                                ? "已取消"
                                : itemDone
                                ? "已交齊"
                                : po.received_qty > 0
                                ? "部分已交"
                                : "待交貨"}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* 給協力廠備註（完整顯示，絕不包含公司內部備註） */}
                <div className="border-t border-[var(--border)] pt-2.5">
                  <div className="text-[10px] text-[var(--muted-foreground)]">交貨備註</div>
                  <div className="mt-0.5 text-[var(--foreground)] leading-relaxed break-words">
                    {detailGroup.supplier_note || "-"}
                  </div>
                </div>
              </div>

              {!detailGroup.is_all_voided &&
                !detailGroup.is_all_closed &&
                !detailGroup.is_all_confirmed &&
                !isAdminPreview && (
                  <button
                    type="button"
                    disabled={confirmingKey === detailGroup.groupKey || !isOnline}
                    onClick={() => void handleConfirmPoGroup(detailGroup)}
                    className="w-full rounded-lg bg-[var(--primary)] px-4 py-2.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
                  >
                    {confirmingKey === detailGroup.groupKey
                      ? "確認中..."
                      : detailGroup.items.length > 1
                      ? `整單確認接單（共 ${detailGroup.items.filter((x) => !x.is_voided).length} 項）`
                      : "確認接單"}
                  </button>
                )}
            </div>
          </div>
        </div>
      )}

      {/* 手機端極簡 3 格底部導覽（訂單清單 / 待載原料 / 交付月曆） */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 grid grid-cols-3 border-t border-[var(--border)] bg-[var(--card)]">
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
          onClick={() => setMenu("materials")}
          className={`relative flex flex-col items-center justify-center gap-0.5 py-2 text-[11px] font-medium ${
            menu === "materials"
              ? "text-[var(--primary)] font-bold"
              : "text-[var(--muted-foreground)]"
          }`}
        >
          <Package className="h-4 w-4" />
          <span>待載原料</span>
          {materialReadyCount > 0 && (
            <span className="absolute right-4 top-1 rounded-full bg-emerald-600 px-1.5 py-0 font-mono text-[9.5px] font-bold text-white">
              {materialReadyCount}
            </span>
          )}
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
