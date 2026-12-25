"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Truck,
  CheckCircle2,
  Loader2,
  UserPlus,
  Hand,
  AlertTriangle,
  Undo2,
  Pencil,
  ExternalLink,
  X,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { NoticeDialog } from "@/components/NoticeDialog";
import { LinkedAccessoriesSection } from "@/components/LinkedAccessoriesSection";
import {
  ShippingFulfillModal,
  type FulfillTarget,
} from "@/components/ShippingFulfillModal";
import {
  createDefaultHistoryPeriod,
  HistoryPeriodFilter,
  isDateInHistoryPeriod,
  type HistoryPeriodState,
} from "@/components/HistoryPeriodFilter";
import {
  formatOrderMmDd,
  formatScheduleOrderMetaTag,
  groupScheduleOrders,
  parseActualShippedQty,
  parseProjectAndSpecText,
  type GroupedScheduleOrder,
} from "@/lib/orderGrouping";
import {
  DEFAULT_SITES,
  getSiteBadgeClass,
  getSiteLabel,
  type NegativeStockAlertItem,
  type ProductionScheduleItem,
  type ReservationItem,
  type SiteItem,
} from "@/types/erp";

interface DriverDeliveryPanelProps {
  sites: SiteItem[];
  canDispatch: boolean;
  canDriver: boolean;
  canUnship?: boolean;
  operatorName: string;
  isOnline: boolean;
  refreshSignal: number;
  onChanged: () => void;
  onNegativeStockDetected?: (items: NegativeStockAlertItem[]) => void;
  onJumpToBorrowedRepay?: (sourceIds: string[]) => void;
}

type DriverSubTab = "assigned" | "unassigned" | "shipped";

function formatDateTimeShort(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(
    2,
    "0"
  )} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function DriverDeliveryPanel({
  sites,
  canDispatch,
  canDriver,
  canUnship = false,
  operatorName,
  isOnline,
  refreshSignal,
  onChanged,
  onNegativeStockDetected,
  onJumpToBorrowedRepay,
}: DriverDeliveryPanelProps) {
  const activeSites = sites.length > 0 ? sites : DEFAULT_SITES;
  const [subTab, setSubTab] = useState<DriverSubTab>("assigned");
  const [historyPeriod, setHistoryPeriod] = useState<HistoryPeriodState>(createDefaultHistoryPeriod);
  const [items, setItems] = useState<ProductionScheduleItem[]>([]);
  const [drivers, setDrivers] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const hasLoadedRef = useRef(false);
  const [q, setQ] = useState("");
  const [driverFilter, setDriverFilter] = useState("");
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // 單據核對與配送浮窗（點擊單據卡或外部「完成配送」皆開啟此浮窗）
  const [activeOrderKey, setActiveOrderKey] = useState<string | null>(null);
  const [checkedItemIds, setCheckedItemIds] = useState<string[]>([]);
  const [linkedDriverAccessories, setLinkedDriverAccessories] = useState<ReservationItem[]>([]);
  const [deliverNote, setDeliverNote] = useState("");
  const [confirmDeliverOpen, setConfirmDeliverOpen] = useState(false);
  const [deliverSubmitting, setDeliverSubmitting] = useState(false);

  // 行政派單／改派彈窗
  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [assignIds, setAssignIds] = useState<string[]>([]);
  const [assignTitle, setAssignTitle] = useState("");
  const [assignDriver, setAssignDriver] = useState("");
  const [assignNote, setAssignNote] = useState("");
  const [assignSaving, setAssignSaving] = useState(false);

  // 退回未派單二次確認
  const [unassignTarget, setUnassignTarget] = useState<GroupedScheduleOrder | null>(null);

  // 配送異常回報彈窗
  const [issueTarget, setIssueTarget] = useState<GroupedScheduleOrder | null>(null);

  // 撤銷出貨（退回已派單）確認彈窗
  const [unshipTarget, setUnshipTarget] = useState<GroupedScheduleOrder | null>(null);

  // 單項修改數量／現場 4 種追加減與借調補單彈窗
  const [fulfillTarget, setFulfillTarget] = useState<FulfillTarget | null>(null);

  const handleConfirmUnship = async (reason?: string) => {
    if (!unshipTarget || !reason?.trim()) return;
    const target = unshipTarget;
    setUnshipTarget(null);
    setBanner(null);
    const res = await fetch("/api/shipping/fulfill", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "unship",
        channel: "driver",
        source_ids: target.items.map((x) => x.id),
        reason: reason.trim(),
        operator_name: operatorName,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      voidedSpawnedCount?: number;
      spawnedWarning?: string;
    };
    if (!res.ok || !json.ok) {
      setBanner({ kind: "err", text: json.error || "撤銷出貨失敗" });
      return;
    }
    const extraMsg = [
      json.voidedSpawnedCount
        ? `（已連動自動作廢 ${json.voidedSpawnedCount} 張未完工衍生單）`
        : "",
      json.spawnedWarning ? `⚠️ ${json.spawnedWarning}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    setActiveOrderKey(null);
    setBanner({
      kind: "ok",
      text: `已撤銷「${target.customer_name}」送達狀態並退回已派單${extraMsg}`,
    });
    void loadData(true);
    onChanged();
  };

  const loadData = useCallback(async (silent = false) => {
    const showSpinner = !silent && !hasLoadedRef.current;
    if (showSpinner) setLoading(true);
    try {
      const res = await fetch("/api/shipping/dispatch", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        items?: ProductionScheduleItem[];
        drivers?: string[];
      };
      setItems(json.items ?? []);
      setDrivers(json.drivers ?? []);
      hasLoadedRef.current = true;
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData(hasLoadedRef.current);
  }, [loadData, refreshSignal]);

  const filteredAll = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return items.filter((it) => {
      if (canDispatch && driverFilter && it.assigned_driver !== driverFilter && it.shipped_by !== driverFilter) {
        return false;
      }
      if (!kw) return true;
      const hay = `${it.customer_name} ${it.shanghua_mo_no} ${it.sku} ${it.spec_summary || ""} ${
        it.spec_note || ""
      } ${it.assigned_driver || ""} ${it.dispatch_note || ""}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [items, q, driverFilter, canDispatch]);

  const assignedOrders = useMemo(
    () => groupScheduleOrders(filteredAll.filter((it) => it.shipping_status === "dispatched")),
    [filteredAll]
  );
  const unassignedOrders = useMemo(
    () => groupScheduleOrders(filteredAll.filter((it) => it.shipping_status === "ready_dispatch")),
    [filteredAll]
  );
  const shippedAllOrders = useMemo(
    () => groupScheduleOrders(filteredAll.filter((it) => it.shipping_status === "shipped")),
    [filteredAll]
  );
  const shippedCountByGroup = useMemo(() => {
    const map = new Map<string, number>();
    for (const ord of shippedAllOrders) {
      map.set(ord.groupKey, ord.items.length);
    }
    return map;
  }, [shippedAllOrders]);
  const shippedOrders = useMemo(
    () =>
      shippedAllOrders.filter((ord) =>
        isDateInHistoryPeriod(ord.shipped_at || ord.ship_date, historyPeriod)
      ),
    [shippedAllOrders, historyPeriod]
  );

  const currentOrders =
    subTab === "assigned"
      ? assignedOrders
      : subTab === "unassigned"
      ? unassignedOrders
      : shippedOrders;

  const activeOrder = useMemo(() => {
    if (!activeOrderKey) return null;
    return (
      assignedOrders.find((o) => o.groupKey === activeOrderKey) ??
      unassignedOrders.find((o) => o.groupKey === activeOrderKey) ??
      shippedOrders.find((o) => o.groupKey === activeOrderKey) ??
      null
    );
  }, [activeOrderKey, assignedOrders, unassignedOrders, shippedOrders]);

  const openOrderModal = (order: GroupedScheduleOrder) => {
    setActiveOrderKey(order.groupKey);
    setCheckedItemIds(order.items.map((x) => x.id));
    setLinkedDriverAccessories([]);
    setDeliverNote("");
  };

  const toggleCheckItem = (id: string) => {
    setCheckedItemIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const openAssignModal = (order: GroupedScheduleOrder) => {
    setAssignIds(order.items.map((x) => x.id));
    setAssignTitle(`${order.customer_name} · ${order.shanghua_mo_no || "待補單號"}`);
    setAssignDriver(order.assigned_driver || drivers[0] || "");
    setAssignNote(order.dispatch_note || "");
    setAssignModalOpen(true);
  };

  const handleConfirmAssign = async () => {
    if (!assignDriver || assignIds.length === 0) return;
    setAssignSaving(true);
    setBanner(null);
    try {
      const res = await fetch("/api/shipping/dispatch", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "assign",
          ids: assignIds,
          assigned_driver: assignDriver,
          dispatch_note: assignNote.trim(),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setBanner({ kind: "err", text: json.error || "派單失敗" });
        return;
      }
      setAssignModalOpen(false);
      setActiveOrderKey(null);
      setBanner({ kind: "ok", text: `已指派給 ${assignDriver} 配送` });
      void loadData(true);
      onChanged();
    } finally {
      setAssignSaving(false);
    }
  };

  const handleClaimOrder = async (order: GroupedScheduleOrder) => {
    setBusyKey(order.groupKey);
    setBanner(null);
    try {
      const res = await fetch("/api/shipping/dispatch", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "claim",
          ids: order.items.map((x) => x.id),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setBanner({ kind: "err", text: json.error || "認領失敗" });
        return;
      }
      setActiveOrderKey(null);
      setBanner({ kind: "ok", text: `已認領「${order.customer_name}」至您的已派單清單` });
      void loadData(true);
      onChanged();
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmUnassign = async () => {
    if (!unassignTarget) return;
    const target = unassignTarget;
    setUnassignTarget(null);
    setBusyKey(target.groupKey);
    try {
      const res = await fetch("/api/shipping/dispatch", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "unassign",
          ids: target.items.map((x) => x.id),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setBanner({ kind: "err", text: json.error || "退回失敗" });
        return;
      }
      setActiveOrderKey(null);
      setBanner({ kind: "ok", text: `已將「${target.customer_name}」退回未派單` });
      void loadData(true);
      onChanged();
    } finally {
      setBusyKey(null);
    }
  };

  const handleReportIssue = async (reason?: string) => {
    if (!issueTarget || !reason?.trim()) return;
    const target = issueTarget;
    setIssueTarget(null);
    setBusyKey(target.groupKey);
    try {
      const res = await fetch("/api/shipping/dispatch", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "report_issue",
          ids: target.items.map((x) => x.id),
          delivery_issue: reason.trim(),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setBanner({ kind: "err", text: json.error || "異常回報失敗" });
        return;
      }
      setBanner({ kind: "ok", text: "已回報配送異常" });
      void loadData(true);
      onChanged();
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearIssue = async (order: GroupedScheduleOrder) => {
    setBusyKey(order.groupKey);
    try {
      const res = await fetch("/api/shipping/dispatch", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "clear_issue",
          ids: order.items.map((x) => x.id),
        }),
      });
      if (res.ok) {
        setBanner({ kind: "ok", text: "已解除配送異常標記" });
        void loadData(true);
        onChanged();
      }
    } finally {
      setBusyKey(null);
    }
  };

  const executeConfirmDeliver = async () => {
    if (!activeOrder) return;
    const targets = activeOrder.items.filter((x) => checkedItemIds.includes(x.id));
    if (targets.length === 0) return;
    setConfirmDeliverOpen(false);
    setDeliverSubmitting(true);
    setBanner(null);
    let okCount = 0;
    const errs: string[] = [];
    try {
      for (const it of targets) {
        const res = await fetch("/api/shipping/fulfill", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "fulfill",
            channel: "driver",
            source_type: "schedule",
            source_id: it.id,
            operator_name: operatorName,
            note: deliverNote.trim(),
            actual_qty: Math.max(1, it.main_qty + it.part_qty),
            adj_mode: "none",
          }),
        });
        const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (res.ok && json.ok) okCount += 1;
        else errs.push(`${it.sku || it.spec_summary}: ${json.error || "失敗"}`);
      }
      // 同 OO 單關聯配件預扣一併扣庫結單
      for (const acc of linkedDriverAccessories) {
        const res = await fetch("/api/shipping/fulfill", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "fulfill",
            channel: "driver",
            source_type: "reservation",
            source_id: acc.id,
            operator_name: operatorName,
            note: deliverNote.trim() || `隨外務配送 ${activeOrder.shanghua_mo_no} 一併扣庫`,
            actual_qty: acc.remaining_qty,
            adj_mode: "none",
          }),
        });
        const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (res.ok && json.ok) okCount += 1;
        else errs.push(`配件 ${acc.spec_summary || acc.sku}: ${json.error || "失敗"}`);
      }
      setActiveOrderKey(null);
      setLinkedDriverAccessories([]);
      setDeliverNote("");
      if (errs.length === 0) {
        setBanner({
          kind: "ok",
          text: `「${activeOrder.customer_name}」已完成配送結單（共 ${okCount} 項）`,
        });
      } else {
        setBanner({
          kind: "err",
          text: `成功 ${okCount} 項，失敗 ${errs.length} 項：${errs[0]}`,
        });
      }
      void loadData(true);
      onChanged();
    } finally {
      setDeliverSubmitting(false);
    }
  };

  const openSingleItemEdit = (it: ProductionScheduleItem) => {
    setFulfillTarget({
      sourceType: "schedule",
      sourceId: it.id,
      customerName: it.customer_name,
      moNo: it.shanghua_mo_no || "",
      sku: it.sku || "",
      specSummary: it.spec_summary || it.spec_note || it.sku || "",
      unit: it.unit || "支",
      orderedQty: Math.max(1, it.main_qty + it.part_qty),
      siteCode: it.factory_code,
      dueDate: it.ship_date,
    });
  };

  const activeOrderIsAssigned = Boolean(
    activeOrder && activeOrder.items.every((x) => x.shipping_status === "dispatched")
  );
  const activeOrderIsUnassigned = Boolean(
    activeOrder && activeOrder.items.every((x) => x.shipping_status === "ready_dispatch")
  );
  const activeOrderIsShipped = Boolean(
    activeOrder && activeOrder.items.every((x) => x.shipping_status === "shipped")
  );

  return (
    <div className="space-y-2.5 md:space-y-3">
      {/* 頂部工具列（手機兩排固定；電腦單排） */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex flex-col md:flex-row md:flex-wrap md:items-center gap-2 shadow-sm md:shadow-none">
          <div className="relative flex-1 min-w-0 md:min-w-[160px] md:order-2">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜尋客戶、單號、外務或規格"
              className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs focus:border-[var(--primary)] focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between gap-1.5 md:contents">
            <div className="inline-flex h-8 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 md:order-1">
              <button
                type="button"
                onClick={() => setSubTab("assigned")}
                className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 text-xs font-bold transition-colors ${
                  subTab === "assigned"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                已派單 ({assignedOrders.length})
              </button>
              <button
                type="button"
                onClick={() => setSubTab("unassigned")}
                className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 text-xs font-bold transition-colors ${
                  subTab === "unassigned"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                未派單 ({unassignedOrders.length})
              </button>
              <button
                type="button"
                onClick={() => setSubTab("shipped")}
                className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 text-xs font-bold transition-colors ${
                  subTab === "shipped"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                已送達 ({shippedAllOrders.length})
              </button>
            </div>

            {canDispatch && drivers.length > 0 && subTab !== "unassigned" && (
              <select
                value={driverFilter}
                onChange={(e) => setDriverFilter(e.target.value)}
                className="h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs font-medium md:order-3"
              >
                <option value="">全部外務</option>
                {drivers.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      </div>

      {banner && (
        <div
          className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium ${
            banner.kind === "ok"
              ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--success)]"
              : "border-[var(--error)] bg-red-50 text-[var(--error)]"
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} aria-label="關閉">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {subTab === "shipped" && (
        <HistoryPeriodFilter
          value={historyPeriod}
          onChange={setHistoryPeriod}
          totalCount={shippedAllOrders.length}
          visibleCount={shippedOrders.length}
        />
      )}

      {/* 統一「生產排程標準卡片」單據清單 */}
      {loading ? (
        <div className="flex items-center justify-center py-14 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          載入外務配送清單...
        </div>
      ) : currentOrders.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
          <Truck className="h-7 w-7 opacity-40" />
          <span>
            {subTab === "assigned"
              ? "目前無已派單待送貨物"
              : subTab === "unassigned"
              ? "目前無已完工待派單之外務製單"
              : "查無已送達紀錄"}
          </span>
        </div>
      ) : (
        <div className="space-y-2">
          {currentOrders.map((ord) => {
            const busy = busyKey === ord.groupKey;
            const alreadyShippedCount =
              subTab !== "shipped" ? shippedCountByGroup.get(ord.groupKey) ?? 0 : 0;
            return (
              <div
                key={ord.groupKey}
                onClick={() => openOrderModal(ord)}
                className="cursor-pointer rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 space-y-2 transition-colors hover:bg-[var(--secondary)]/35 active:bg-[var(--secondary)]/50"
              >
                {/* 上半層：單據抬頭（對齊生產排程標準卡片） */}
                <div className="space-y-1 border-b border-[var(--border)]/70 pb-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      <span className="text-xs font-bold text-[var(--foreground)] truncate">
                        {ord.customer_name}
                      </span>
                      {alreadyShippedCount > 0 && (
                        <span className="shrink-0 rounded border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--site-js1-text)]">
                          分批配送（已送 {alreadyShippedCount} 項，剩 {ord.items.length} 項）
                        </span>
                      )}
                      {ord.project_name && (
                        <span className="truncate text-[10px] font-medium text-[var(--secondary-foreground)]">
                          工程：{ord.project_name}
                        </span>
                      )}
                    </div>

                    {/* 右上角（內部／確認端）：廠區標籤 ＋ 單一主操作鈕 */}
                    <div
                      className="shrink-0 flex items-center gap-1.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${getSiteBadgeClass(
                          ord.factory_codes[0] || "JS1",
                          activeSites
                        )}`}
                      >
                        {ord.factory_codes.map((c) => getSiteLabel(c, activeSites)).join("/")}
                      </span>
                      {subTab === "assigned" && (canDriver || canDispatch) && (
                        <button
                          type="button"
                          disabled={!isOnline || busy}
                          onClick={() => openOrderModal(ord)}
                          className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-2.5 text-[11px] font-bold text-white disabled:opacity-40"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          完成配送
                        </button>
                      )}
                      {subTab === "unassigned" && (
                        <>
                          {canDispatch && (
                            <button
                              type="button"
                              disabled={!isOnline || busy}
                              onClick={() => openAssignModal(ord)}
                              className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 text-[11px] font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
                            >
                              <UserPlus className="h-3 w-3" />
                              派單
                            </button>
                          )}
                          {canDriver && (
                            <button
                              type="button"
                              disabled={!isOnline || busy}
                              onClick={() => void handleClaimOrder(ord)}
                              className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-2.5 text-[11px] font-bold text-[var(--site-js1-text)] disabled:opacity-40"
                            >
                              <Hand className="h-3 w-3" />
                              認領
                            </button>
                          )}
                        </>
                      )}
                      {subTab === "shipped" && (
                        <span className="rounded border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-2 py-0.5 text-[10px] font-bold text-[var(--success)]">
                          已送達
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--muted-foreground)]">
                    <span className="truncate">單號：{ord.shanghua_mo_no || "待補單號"}</span>
                    <div className="shrink-0 flex items-center gap-1.5 whitespace-nowrap">
                      {canDispatch && ord.assigned_driver && subTab !== "unassigned" && (
                        <span className="rounded bg-[var(--primary)]/12 px-1.5 py-0.5 font-sans text-[10px] font-bold text-[var(--primary)]">
                          {ord.assigned_driver}
                        </span>
                      )}
                      <span>
                        {subTab === "shipped" && ord.shipped_at
                          ? `送達 ${formatDateTimeShort(ord.shipped_at)}`
                          : `交期 ${formatOrderMmDd(ord.ship_date)}`}
                      </span>
                    </div>
                  </div>
                </div>

                {/* 下半層：同單產品明細（外部最多顯示 3 項，其餘點擊展開） */}
                <div className="space-y-1">
                  {ord.items.slice(0, 3).map((it) => {
                    const { cleanSpec } = parseProjectAndSpecText(it.spec_note, it.spec_summary);
                    const orderedQty = it.main_qty + it.part_qty;
                    const shippedInfo =
                      subTab === "shipped" ? parseActualShippedQty(it.dispatch_note) : null;
                    const isReduced = Boolean(
                      shippedInfo && shippedInfo.actualQty !== shippedInfo.orderedQty
                    );
                    return (
                      <div
                        key={it.id}
                        className="flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="flex items-center gap-1.5 min-w-0 flex-1">
                          <span className="font-semibold text-[var(--foreground)] truncate">
                            {cleanSpec || it.sku || "-"}
                          </span>
                          {isReduced && (
                            <span className="shrink-0 rounded border border-amber-400 bg-amber-50 px-1 py-0.5 text-[9.5px] font-bold text-amber-800">
                              現場減量
                            </span>
                          )}
                          {subTab !== "shipped" && (it.borrowed_qty ?? 0) > 0 && (
                            <span className="shrink-0 rounded border border-amber-400 bg-amber-50 px-1 py-0.5 text-[9.5px] font-bold text-amber-800">
                              被借調 {it.borrowed_qty}
                            </span>
                          )}
                          {it.delivery_issue && subTab !== "shipped" && (
                            <span className="shrink-0 rounded bg-red-100 px-1 py-0.5 text-[9.5px] font-bold text-[var(--error)]">
                              異常
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 font-mono font-bold text-[var(--foreground)] whitespace-nowrap">
                          {isReduced && shippedInfo
                            ? `實出 ${shippedInfo.actualQty}（原 ${shippedInfo.orderedQty}）${it.unit || "支"}`
                            : `${orderedQty} ${it.unit || "支"}`}
                        </span>
                      </div>
                    );
                  })}
                  {ord.items.length > 3 && (
                    <div className="pt-0.5 text-[10px] font-semibold text-[var(--primary)]">
                      … 還有 {ord.items.length - 3} 項品項，點擊檢視全部
                    </div>
                  )}
                </div>

                {subTab !== "shipped" && ord.total_borrowed_qty > 0 && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="flex items-center justify-between gap-2 rounded-lg border border-amber-400 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-800"
                  >
                    <span className="inline-flex items-center gap-1 min-w-0">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                      <span className="truncate">
                        尚有 {ord.total_borrowed_qty} 件被現場借調（補單製作中，出車前請核對實品）
                      </span>
                    </span>
                    {onJumpToBorrowedRepay && (
                      <button
                        type="button"
                        onClick={() =>
                          onJumpToBorrowedRepay(
                            ord.items.filter((x) => (x.borrowed_qty ?? 0) > 0).map((x) => x.id)
                          )
                        }
                        className="shrink-0 whitespace-nowrap inline-flex items-center gap-0.5 rounded border border-amber-500/60 bg-white px-2 py-0.5 text-[10px] font-bold text-amber-900 hover:bg-amber-100"
                      >
                        查看補單
                        <ExternalLink className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                )}

                {ord.dispatch_note && (
                  <div className="rounded-md bg-[var(--background)] px-2 py-1 text-[10px] text-[var(--secondary-foreground)]">
                    派單備註：{ord.dispatch_note}
                  </div>
                )}
                {ord.delivery_issue && subTab !== "shipped" && (
                  <div className="rounded-md border border-[var(--error)]/40 bg-red-50 px-2 py-1 text-[10px] font-semibold text-[var(--error)]">
                    配送異常：{ord.delivery_issue}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* === 單據核對與配送浮窗（逐項勾選核對 ＋ 單項修改數量 ＋ 異常回報 ＋ 退回未派單） === */}
      <SafeFormModal
        open={Boolean(activeOrder)}
        title={
          activeOrderIsAssigned
            ? "核對明細與完成配送"
            : activeOrderIsUnassigned
            ? "未派單出貨明細"
            : "已送達出貨明細"
        }
        subtitle={
          activeOrder
            ? `${activeOrder.customer_name}${
                activeOrder.project_name ? ` · ${activeOrder.project_name}` : ""
              } · ${activeOrder.shanghua_mo_no || "待補單號"} · ${formatScheduleOrderMetaTag(
                activeOrder
              )}`
            : undefined
        }
        maxWidthClass="max-w-lg"
        closeOnBackdropClick={true}
        onClose={() => setActiveOrderKey(null)}
        footer={
          activeOrder && (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {activeOrderIsAssigned && (canDriver || canDispatch) && (
                  <button
                    type="button"
                    disabled={!isOnline}
                    onClick={() => setIssueTarget(activeOrder)}
                    className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--error)]/70 bg-[var(--card)] px-2.5 text-xs font-semibold text-[var(--error)] hover:bg-red-50 disabled:opacity-40"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    異常回報
                  </button>
                )}
                {activeOrderIsAssigned &&
                  (canDispatch || activeOrder.assigned_driver === operatorName) && (
                    <button
                      type="button"
                      disabled={!isOnline}
                      onClick={() => setUnassignTarget(activeOrder)}
                      className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)] disabled:opacity-40"
                    >
                      <Undo2 className="h-3.5 w-3.5" />
                      退回未派單
                    </button>
                  )}
                {activeOrderIsAssigned && canDispatch && (
                  <button
                    type="button"
                    disabled={!isOnline}
                    onClick={() => openAssignModal(activeOrder)}
                    className="h-8 whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-semibold hover:bg-[var(--secondary)]"
                  >
                    改派外務
                  </button>
                )}
                {activeOrderIsShipped && canUnship && (
                  <button
                    type="button"
                    disabled={!isOnline}
                    onClick={() => setUnshipTarget(activeOrder)}
                    className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--error)] bg-[var(--card)] px-2.5 text-xs font-bold text-[var(--error)] hover:bg-red-50 disabled:opacity-40"
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                    撤銷出貨（退回已派單）
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 ml-auto">
                {activeOrderIsAssigned && (canDriver || canDispatch) ? (
                  <button
                    type="button"
                    disabled={!isOnline || deliverSubmitting || checkedItemIds.length === 0}
                    onClick={() => setConfirmDeliverOpen(true)}
                    className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-3.5 text-xs font-bold text-white disabled:opacity-40"
                  >
                    {deliverSubmitting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    完成配送 ({checkedItemIds.length}/{activeOrder.items.length})
                  </button>
                ) : activeOrderIsUnassigned ? (
                  <>
                    {canDispatch && (
                      <button
                        type="button"
                        disabled={!isOnline}
                        onClick={() => openAssignModal(activeOrder)}
                        className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-bold text-[var(--primary-foreground)]"
                      >
                        <UserPlus className="h-3.5 w-3.5" />
                        指派外務
                      </button>
                    )}
                    {canDriver && (
                      <button
                        type="button"
                        disabled={!isOnline}
                        onClick={() => void handleClaimOrder(activeOrder)}
                        className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-3 text-xs font-bold text-[var(--site-js1-text)]"
                      >
                        <Hand className="h-3.5 w-3.5" />
                        自行認領
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveOrderKey(null)}
                    className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs"
                  >
                    關閉
                  </button>
                )}
              </div>
            </div>
          )
        }
      >
        {activeOrder && (
          <div className="space-y-3 text-xs">
            {/* 單據基本資訊 */}
            <div className="grid grid-cols-2 gap-2 rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 text-[11px]">
              <div>
                <span className="text-[var(--muted-foreground)]">廠區：</span>
                <strong className="font-mono">
                  {activeOrder.factory_codes.map((c) => getSiteLabel(c, activeSites)).join(" / ")}
                </strong>
              </div>
              <div className="text-right">
                <span className="text-[var(--muted-foreground)]">預交日：</span>
                <strong className="font-mono">{activeOrder.ship_date}</strong>
              </div>
              {activeOrder.assigned_driver && (
                <div>
                  <span className="text-[var(--muted-foreground)]">指派外務：</span>
                  <strong>{activeOrder.assigned_driver}</strong>
                </div>
              )}
              {activeOrderIsShipped && activeOrder.shipped_at && (
                <div className="text-right text-[var(--success)] font-semibold">
                  送達：{formatDateTimeShort(activeOrder.shipped_at)} ({activeOrder.shipped_by})
                </div>
              )}
              {activeOrder.dispatch_note && (
                <div className="col-span-2 border-t border-[var(--border)]/70 pt-1.5 text-[var(--secondary-foreground)]">
                  派單備註：{activeOrder.dispatch_note}
                </div>
              )}
            </div>

            {!activeOrderIsShipped && activeOrder.total_borrowed_qty > 0 && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-800">
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
                  <span>
                    欠貨黃標：此單尚有 {activeOrder.total_borrowed_qty} 件被現場借調（補單尚未完工歸還），出車／送達前請核對實品或按「修改數量」！
                  </span>
                </span>
                {onJumpToBorrowedRepay && (
                  <button
                    type="button"
                    onClick={() => {
                      const bIds = activeOrder.items
                        .filter((x) => (x.borrowed_qty ?? 0) > 0)
                        .map((x) => x.id);
                      setActiveOrderKey(null);
                      onJumpToBorrowedRepay(bIds);
                    }}
                    className="shrink-0 whitespace-nowrap inline-flex items-center gap-0.5 rounded border border-amber-500/60 bg-white px-2 py-1 text-[10px] font-bold text-amber-900 hover:bg-amber-100"
                  >
                    查看補單
                    <ExternalLink className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            )}

            {activeOrder.delivery_issue && !activeOrderIsShipped && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-[11px] font-semibold text-[var(--error)]">
                <span>配送異常：{activeOrder.delivery_issue}</span>
                {canDispatch && (
                  <button
                    type="button"
                    onClick={() => void handleClearIssue(activeOrder)}
                    className="shrink-0 rounded border border-[var(--error)]/40 bg-white px-2 py-0.5 text-[10px] font-bold"
                  >
                    解除異常
                  </button>
                )}
              </div>
            )}

            {/* 逐項核對清單（左側打勾確認，右側修改數量） */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--foreground)]">
                  品項明細（{activeOrder.items.length} 項）
                  {activeOrderIsAssigned && (
                    <span className="ml-1 font-normal text-[10px] text-[var(--muted-foreground)]">
                      請勾選確認品項無誤
                    </span>
                  )}
                </span>
                {activeOrderIsAssigned && activeOrder.items.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      setCheckedItemIds(
                        checkedItemIds.length === activeOrder.items.length
                          ? []
                          : activeOrder.items.map((x) => x.id)
                      )
                    }
                    className="text-[11px] font-semibold text-[var(--primary)] hover:underline"
                  >
                    {checkedItemIds.length === activeOrder.items.length ? "取消全選" : "全選"}
                  </button>
                )}
              </div>

              <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--card)]">
                {activeOrder.items.map((it) => {
                  const checked = checkedItemIds.includes(it.id);
                  const { cleanSpec } = parseProjectAndSpecText(it.spec_note, it.spec_summary);
                  const orderedQty = it.main_qty + it.part_qty;
                  const shippedInfo = activeOrderIsShipped
                    ? parseActualShippedQty(it.dispatch_note)
                    : null;
                  const isReduced = Boolean(
                    shippedInfo && shippedInfo.actualQty !== shippedInfo.orderedQty
                  );
                  return (
                    <div
                      key={it.id}
                      className={`p-2.5 flex items-center justify-between gap-2 ${
                        activeOrderIsAssigned && checked ? "bg-[var(--site-js1-bg)]/35" : ""
                      }`}
                    >
                      <label className="flex items-start gap-2 min-w-0 flex-1 cursor-pointer">
                        {activeOrderIsAssigned && (
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCheckItem(it.id)}
                            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--primary)]"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--foreground)] break-words">
                            {cleanSpec || it.sku || "-"}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[var(--muted-foreground)]">
                            <span>
                              {getSiteLabel(it.factory_code, activeSites)} ·{" "}
                              {isReduced && shippedInfo ? (
                                <strong className="text-amber-800">
                                  實出 {shippedInfo.actualQty}（原 {shippedInfo.orderedQty}）
                                </strong>
                              ) : (
                                <>
                                  數量{" "}
                                  <strong className="text-[var(--foreground)]">
                                    {orderedQty}
                                  </strong>
                                </>
                              )}{" "}
                              {it.unit || "支"}
                            </span>
                            {isReduced && (
                              <span className="rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 font-sans text-[10px] font-bold text-amber-800">
                                現場減量
                              </span>
                            )}
                            {!activeOrderIsShipped && (it.borrowed_qty ?? 0) > 0 && (
                              <span className="rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 font-sans text-[10px] font-bold text-amber-800">
                                被借調 {it.borrowed_qty} {it.unit || "支"}（補做中）
                              </span>
                            )}
                          </div>
                        </div>
                      </label>

                      {activeOrderIsAssigned && (canDriver || canDispatch) && (
                        <button
                          type="button"
                          onClick={() => openSingleItemEdit(it)}
                          className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)]"
                        >
                          <Pencil className="h-3 w-3 text-[var(--primary)]" />
                          修改數量
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {(() => {
                const alreadyShippedCount = !activeOrderIsShipped
                  ? shippedCountByGroup.get(activeOrder.groupKey) ?? 0
                  : 0;
                const partialSelect =
                  activeOrderIsAssigned &&
                  checkedItemIds.length > 0 &&
                  checkedItemIds.length < activeOrder.items.length;
                if (!partialSelect && alreadyShippedCount === 0) return null;
                return (
                  <div className="rounded-lg border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--site-js1-text)] space-y-0.5">
                    {alreadyShippedCount > 0 && (
                      <div>
                        ※ 此單屬於「分批配送」：先前已送達 {alreadyShippedCount} 項，目前尚餘{" "}
                        {activeOrder.items.length} 項待送。
                      </div>
                    )}
                    {partialSelect && (
                      <div>
                        ※ 本次僅勾選 {checkedItemIds.length} / {activeOrder.items.length} 項，未勾選的{" "}
                        {activeOrder.items.length - checkedItemIds.length} 項將保留於已派單（分車趟配送）。
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* 同 OO 單號關聯配件預扣（隨外務配送主體一併扣庫結單） */}
            {activeOrderIsAssigned && (canDriver || canDispatch) && (
              <LinkedAccessoriesSection
                moNo={activeOrder.shanghua_mo_no}
                customerName={activeOrder.customer_name}
                operatorName={operatorName}
                sites={activeSites}
                isOnline={isOnline}
                onSelectionChange={setLinkedDriverAccessories}
              />
            )}

            {activeOrderIsAssigned && (canDriver || canDispatch) && (
              <div>
                <label className="mb-1 block font-semibold">配送簽收備註（選填）</label>
                <input
                  type="text"
                  value={deliverNote}
                  onChange={(e) => setDeliverNote(e.target.value)}
                  placeholder="例如：工地主任王先生簽收"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
                />
              </div>
            )}
          </div>
        )}
      </SafeFormModal>

      {/* === 行政指派／改派外務彈窗 === */}
      <SafeFormModal
        open={assignModalOpen}
        title="指派外務配送"
        subtitle={assignTitle}
        maxWidthClass="max-w-md"
        onClose={() => setAssignModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setAssignModalOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={assignSaving || !assignDriver}
              onClick={() => void handleConfirmAssign()}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {assignSaving && <Loader2 className="h-3 w-3 animate-spin" />}
              確認派單
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="mb-1.5 block font-semibold">選擇外務同事</label>
            {drivers.length === 0 ? (
              <div className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                尚未設定任何外務人員，請至「權限管理 → 同事與權限」將外務同事設為外務單位或開啟「外務接單」。
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                {drivers.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setAssignDriver(d)}
                    className={`rounded-lg border py-2 px-2.5 text-xs font-bold transition-colors ${
                      assignDriver === d
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
                    }`}
                  >
                    {d}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div>
            <label className="mb-1 block font-semibold">車趟／工地聯絡備註（選填）</label>
            <input
              type="text"
              value={assignNote}
              onChange={(e) => setAssignNote(e.target.value)}
              placeholder="例如：上午先送中科工地、聯絡王主任 09xx-xxx-xxx"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>
        </div>
      </SafeFormModal>

      {/* === 單項修改數量／現場 4 種追加減彈窗 === */}
      <ShippingFulfillModal
        open={Boolean(fulfillTarget)}
        channel="driver"
        target={fulfillTarget}
        sites={activeSites}
        defaultOperator={operatorName}
        isOnline={isOnline}
        onClose={() => setFulfillTarget(null)}
        onSuccess={(summary) => {
          setBanner({ kind: "ok", text: summary });
          setFulfillTarget(null);
          void loadData(true);
          onChanged();
        }}
        onNegativeStockDetected={onNegativeStockDetected}
      />

      {/* === 完成配送二次確認 === */}
      <NoticeDialog
        open={confirmDeliverOpen}
        mode="confirm"
        title="貼心提醒"
        message={(() => {
          const borrowedChecked = activeOrder
            ? activeOrder.items
                .filter((x) => checkedItemIds.includes(x.id))
                .reduce((sum, x) => sum + Math.max(0, Number(x.borrowed_qty ?? 0)), 0)
            : 0;
          const warnPrefix =
            borrowedChecked > 0
              ? `【⚠️ 欠貨黃標提醒：所勾選品項尚有 ${borrowedChecked} 件被借調且補單尚未完工歸還，請確認實品無缺件！】`
              : "";
          return `${warnPrefix}確定「${activeOrder?.customer_name || ""}」已送達並結單所勾選的 ${checkedItemIds.length} 項貨品嗎？`;
        })()}
        confirmText="確認完成配送"
        cancelText="返回核對"
        onConfirm={() => void executeConfirmDeliver()}
        onCancel={() => setConfirmDeliverOpen(false)}
      />

      {/* === 退回未派單確認 === */}
      <NoticeDialog
        open={Boolean(unassignTarget)}
        mode="confirm"
        title="貼心提醒"
        message={`確定要將「${unassignTarget?.customer_name || ""}（${
          unassignTarget?.shanghua_mo_no || "待補單號"
        }）」退回「未派單」清單嗎？`}
        confirmText="確認退回"
        cancelText="取消"
        onConfirm={() => void handleConfirmUnassign()}
        onCancel={() => setUnassignTarget(null)}
      />

      {/* === 配送異常回報 === */}
      <NoticeDialog
        open={Boolean(issueTarget)}
        mode="prompt"
        title="貼心提醒"
        danger
        message={`回報「${issueTarget?.customer_name || ""} · ${
          issueTarget?.shanghua_mo_no || "待補單號"
        }」配送異常：`}
        placeholder="輸入異常原因（如工地無人收貨、改期重送）"
        requiredInput
        confirmText="送出異常"
        cancelText="取消"
        onConfirm={(val) => void handleReportIssue(val)}
        onCancel={() => setIssueTarget(null)}
      />

      {/* === 撤銷出貨（退回已派單） === */}
      <NoticeDialog
        open={Boolean(unshipTarget)}
        mode="prompt"
        title="貼心提醒"
        danger
        message={`確定要撤銷「${unshipTarget?.customer_name || ""} · ${
          unshipTarget?.shanghua_mo_no || "待補單號"
        }」的送達結單狀態並退回「已派單」嗎？（相關減量回庫或追加扣庫帳務將一併沖銷還原）`}
        placeholder="請輸入撤銷出貨原因（必填，如誤點完成配送）"
        requiredInput
        confirmText="確認撤銷出貨"
        cancelText="取消"
        onConfirm={(val) => void handleConfirmUnship(val)}
        onCancel={() => setUnshipTarget(null)}
      />
    </div>
  );
}
