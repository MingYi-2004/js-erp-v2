"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  CheckCircle2,
  Loader2,
  RotateCcw,
  Pencil,
  UserCheck,
  Truck,
  AlertTriangle,
  ExternalLink,
  X,
} from "lucide-react";
import { FolderTabsBar, type FolderTabItem } from "@/components/FolderTabsBar";
import { SafeFormModal } from "@/components/SafeFormModal";
import { NoticeDialog } from "@/components/NoticeDialog";
import { formatShortTime, getTodayIso } from "@/lib/taiwanTime";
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
  formatReservationOrderMetaTag,
  formatScheduleOrderMetaTag,
  getScheduleOrderGroupKey,
  getScheduleOrderOriginLabel,
  groupReservationOrders,
  groupScheduleOrders,
  parseActualShippedQty,
  parseProjectAndSpecText,
  type GroupedReservationOrder,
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
  type TransactionItem,
} from "@/types/erp";

export type PickupSchedule = ProductionScheduleItem;

interface KioskShippingPanelProps {
  isOnline: boolean;
  canShipKiosk?: boolean;
  canUnship?: boolean;
  sites?: SiteItem[];
  operatorName?: string;
  isPublicKiosk?: boolean;
  kioskOperators?: string[];
  refreshSignal?: number;
  selectedReservationId: string | null;
  selectedPickupId: string | null;
  onSelectReservation: (r: ReservationItem | null, groupItems?: ReservationItem[]) => void;
  onSelectPickup: (s: PickupSchedule | null) => void;
  onShipped: (updatedRes?: ReservationItem | null) => void;
  onNegativeStockDetected?: (items: NegativeStockAlertItem[]) => void;
  onJumpToBorrowedRepay?: (sourceIds: string[]) => void;
}

function parseHistoryNote(note: string): { customerName: string; extraNote: string } {
  const parts = (note || "")
    .split(/[｜|]/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return { customerName: "", extraNote: "" };
  const first = parts[0].replace(/^(?:平板出貨|客戶自取|臨單自取)\s*[·・:]\s*/u, "").trim();
  return {
    customerName: first,
    extraNote: parts.slice(1).join("｜"),
  };
}

export function KioskShippingPanel({
  isOnline,
  canShipKiosk = true,
  canUnship = false,
  sites,
  operatorName = "",
  isPublicKiosk = false,
  kioskOperators = [],
  refreshSignal = 0,
  onSelectReservation,
  onSelectPickup,
  onShipped,
  onNegativeStockDetected,
  onJumpToBorrowedRepay,
}: KioskShippingPanelProps) {
  const activeSites = sites && sites.length > 0 ? sites : DEFAULT_SITES;
  const [mode, setMode] = useState<
    "reservation" | "reservation_history" | "pickup" | "pickup_history"
  >("reservation");
  const [historyPeriod, setHistoryPeriod] = useState<HistoryPeriodState>(createDefaultHistoryPeriod);

  const [reservations, setReservations] = useState<ReservationItem[]>([]);
  const [pickupSchedules, setPickupSchedules] = useState<PickupSchedule[]>([]);
  const [shippedPickupSchedules, setShippedPickupSchedules] = useState<PickupSchedule[]>([]);
  const [pickupHistory, setPickupHistory] = useState<TransactionItem[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const hasLoadedListRef = useRef(false);
  const historyLoadedRef = useRef(false);
  const [searchText, setSearchText] = useState("");
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // 統一核對與取貨結單浮窗（臨單自取 / 客戶自取共用）
  const [activeResGroupKey, setActiveResGroupKey] = useState<string | null>(null);
  const [activePickupGroupKey, setActivePickupGroupKey] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [linkedPickupAccessories, setLinkedPickupAccessories] = useState<ReservationItem[]>([]);
  const [pickedOperator, setPickedOperator] = useState("");
  const [pickupNote, setPickupNote] = useState("");
  const [confirmShipOpen, setConfirmShipOpen] = useState(false);
  const [convertResTarget, setConvertResTarget] = useState<"外務配送" | "外車配送" | null>(null);
  const [submittingBatch, setSubmittingBatch] = useState(false);
  const [modalError, setModalError] = useState("");

  // 單項修改數量（完整 4 種現場追加減／借調補單）
  const [fulfillTarget, setFulfillTarget] = useState<FulfillTarget | null>(null);

  // 當日退回／撤銷出貨彈窗（支援出貨流水帳沖銷 ＋ 客戶自取排程撤銷出貨）
  const [returnTarget, setReturnTarget] = useState<TransactionItem | null>(null);
  const [unshipPickupTarget, setUnshipPickupTarget] =
    useState<GroupedScheduleOrder<PickupSchedule> | null>(null);
  const [returnOperator, setReturnOperator] = useState("");
  const [returnReason, setReturnReason] = useState("");
  const [returnSubmitting, setReturnSubmitting] = useState(false);
  const [returnError, setReturnError] = useState("");

  const today = useMemo(() => getTodayIso(), []);

  const historyMonthParam =
    historyPeriod.mode === "month"
      ? `${historyPeriod.year}-${String(historyPeriod.monthIndex + 1).padStart(2, "0")}`
      : "";

  const loadHistoryTransactions = useCallback(async () => {
    try {
      const url = historyMonthParam
        ? `/api/transactions?action=${encodeURIComponent("出貨")}&limit=300&month=${encodeURIComponent(historyMonthParam)}`
        : `/api/transactions?action=${encodeURIComponent("出貨")}&limit=150`;
      const histResp = await fetch(url, { cache: "no-store" });
      if (histResp.ok) {
        const histJson = (await histResp.json()) as { items?: TransactionItem[] };
        setPickupHistory(histJson.items ?? []);
        historyLoadedRef.current = true;
      }
    } catch {
      // ignore
    }
  }, [historyMonthParam]);

  const loadLists = useCallback(async (includeHistory = true) => {
    const isInitial = !hasLoadedListRef.current;
    if (isInitial) setLoadingList(true);
    try {
      const shippedPickupUrl = historyMonthParam
        ? `/api/schedules/lookup?shippedPickupOnly=true&month=${encodeURIComponent(historyMonthParam)}`
        : "/api/schedules/lookup?shippedPickupOnly=true";
      const [resResp, pickupResp, shippedPickupResp] = await Promise.all([
        fetch("/api/reservations?activeOnly=true&includeVoided=false", { cache: "no-store" }),
        fetch("/api/schedules/lookup?pickupOnly=true", { cache: "no-store" }),
        fetch(shippedPickupUrl, { cache: "no-store" }),
      ]);
      const resJson = (await resResp.json()) as { items?: ReservationItem[] };
      const pickupJson = (await pickupResp.json()) as { items?: PickupSchedule[] };
      const shippedPickupJson = (await shippedPickupResp.json()) as { items?: PickupSchedule[] };
      setReservations(resJson.items ?? []);
      setPickupSchedules(pickupJson.items ?? []);
      setShippedPickupSchedules(shippedPickupJson.items ?? []);
      hasLoadedListRef.current = true;
      if (includeHistory) {
        await loadHistoryTransactions();
      } else {
        historyLoadedRef.current = false;
      }
    } catch {
      if (isInitial) {
        setReservations([]);
        setPickupSchedules([]);
        setShippedPickupSchedules([]);
        setPickupHistory([]);
      }
    } finally {
      if (isInitial) setLoadingList(false);
    }
  }, [loadHistoryTransactions, historyMonthParam]);

  useEffect(() => {
    void loadLists(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadLists, refreshSignal]);

  useEffect(() => {
    if (mode === "reservation_history" && !historyLoadedRef.current) {
      void loadHistoryTransactions();
    }
  }, [mode, loadHistoryTransactions]);

  const filteredReservations = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    return reservations.filter((r) => {
      if (!kw) return true;
      const hay = `${r.customer_project} ${r.sales_order_no || ""} ${r.mo_no || ""} ${r.sku} ${
        r.spec_summary || ""
      }`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [reservations, searchText]);

  const filteredPickups = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    return pickupSchedules.filter((s) => {
      if (!kw) return true;
      const hay = `${s.customer_name} ${s.shanghua_mo_no || ""} ${s.sku || ""} ${
        s.spec_summary || ""
      } ${s.spec_note || ""}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [pickupSchedules, searchText]);

  const resGroups = useMemo(
    () => groupReservationOrders(filteredReservations),
    [filteredReservations]
  );
  const pickupGroups = useMemo(
    () => groupScheduleOrders(filteredPickups),
    [filteredPickups]
  );

  const filteredHistoryAll = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    return pickupHistory.filter((tx) => {
      if (!kw) return true;
      const hay = `${tx.sku} ${tx.operator_name} ${tx.note} ${tx.site_code}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [pickupHistory, searchText]);

  const filteredHistory = useMemo(
    () =>
      filteredHistoryAll.filter((tx) => isDateInHistoryPeriod(tx.created_at, historyPeriod)),
    [filteredHistoryAll, historyPeriod]
  );

  const shippedPickupAllGroups = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    const matched = shippedPickupSchedules.filter((s) => {
      if (!kw) return true;
      const hay = `${s.customer_name} ${s.shanghua_mo_no || ""} ${s.sku || ""} ${
        s.spec_summary || ""
      } ${s.spec_note || ""} ${s.shipped_by || ""}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
    return groupScheduleOrders(matched);
  }, [shippedPickupSchedules, searchText]);

  const shippedPickupGroups = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    const matched = shippedPickupSchedules.filter((s) => {
      if (!isDateInHistoryPeriod(s.shipped_at || s.ship_date, historyPeriod)) return false;
      if (!kw) return true;
      const hay = `${s.customer_name} ${s.shanghua_mo_no || ""} ${s.sku || ""} ${
        s.spec_summary || ""
      } ${s.spec_note || ""} ${s.shipped_by || ""}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
    return groupScheduleOrders(matched);
  }, [shippedPickupSchedules, searchText, historyPeriod]);

  const kioskFolderTabs = useMemo<
    FolderTabItem<"reservation" | "reservation_history" | "pickup" | "pickup_history">[]
  >(
    () => [
      { id: "reservation", label: "臨單自取", count: resGroups.length, dotClass: "bg-[#2563EB]" },
      {
        id: "reservation_history",
        label: "臨單自取紀錄",
        count: filteredHistoryAll.length,
        dotClass: "bg-[#22C55E]",
      },
      { id: "pickup", label: "排程自取", count: pickupGroups.length, dotClass: "bg-[#F59E0B]" },
      {
        id: "pickup_history",
        label: "排程自取紀錄",
        count: shippedPickupAllGroups.length,
        dotClass: "bg-[#7E22CE]",
      },
    ],
    [
      resGroups.length,
      filteredHistoryAll.length,
      pickupGroups.length,
      shippedPickupAllGroups.length,
    ]
  );

  // 追蹤同單已先取走的品項數（分批取貨提示）
  const shippedPickupCountByGroup = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of shippedPickupSchedules) {
      const gk = getScheduleOrderGroupKey(s);
      map.set(gk, (map.get(gk) ?? 0) + 1);
    }
    return map;
  }, [shippedPickupSchedules]);

  const activeResGroup = useMemo<GroupedReservationOrder | null>(
    () => (activeResGroupKey ? resGroups.find((g) => g.groupKey === activeResGroupKey) ?? null : null),
    [activeResGroupKey, resGroups]
  );

  const activePickupGroup = useMemo<GroupedScheduleOrder<PickupSchedule> | null>(
    () =>
      activePickupGroupKey
        ? pickupGroups.find((g) => g.groupKey === activePickupGroupKey) ?? null
        : null,
    [activePickupGroupKey, pickupGroups]
  );

  const openResGroupModal = (grp: GroupedReservationOrder) => {
    setActivePickupGroupKey(null);
    setActiveResGroupKey(grp.groupKey);
    setCheckedIds(grp.items.map((x) => x.id));
    setPickedOperator(isPublicKiosk ? "" : operatorName);
    setPickupNote("");
    setModalError("");
    onSelectPickup(null);
    onSelectReservation(grp.items[0] ?? null, grp.items);
  };

  const openPickupGroupModal = (grp: GroupedScheduleOrder<PickupSchedule>) => {
    setActiveResGroupKey(null);
    setActivePickupGroupKey(grp.groupKey);
    setCheckedIds(grp.items.map((x) => x.id));
    setPickedOperator(isPublicKiosk ? "" : operatorName);
    setPickupNote("");
    setModalError("");
    onSelectReservation(null);
    onSelectPickup(grp.items[0] ?? null);
  };

  const closeVerifyModal = () => {
    setActiveResGroupKey(null);
    setActivePickupGroupKey(null);
    setCheckedIds([]);
    setLinkedPickupAccessories([]);
    setModalError("");
    onSelectReservation(null);
    onSelectPickup(null);
  };

  const toggleCheckedId = (id: string) => {
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const effectiveOperator = isPublicKiosk ? pickedOperator : operatorName;

  const handleRequestConfirmShip = () => {
    setModalError("");
    if (isPublicKiosk && !effectiveOperator) {
      setModalError("請先點選現場操作人員姓名");
      return;
    }
    if (checkedIds.length === 0) {
      setModalError("請至少勾選一項要結單的貨品");
      return;
    }
    setConfirmShipOpen(true);
  };

  const executeConfirmShip = async () => {
    setConfirmShipOpen(false);
    setSubmittingBatch(true);
    setModalError("");
    setBanner(null);

    try {
      const batchItems: Array<{
        source_type: "schedule" | "reservation";
        source_id: string;
        actual_qty: number;
        note?: string;
        label: string;
      }> = [];

      if (activeResGroup) {
        const targets = activeResGroup.items.filter((x) => checkedIds.includes(x.id));
        for (const r of targets) {
          batchItems.push({
            source_type: "reservation",
            source_id: r.id,
            actual_qty: r.remaining_qty,
            note: pickupNote.trim(),
            label: r.spec_summary || r.sku,
          });
        }
      } else if (activePickupGroup) {
        const targets = activePickupGroup.items.filter((x) => checkedIds.includes(x.id));
        for (const s of targets) {
          batchItems.push({
            source_type: "schedule",
            source_id: s.id,
            actual_qty: Math.max(1, s.main_qty + s.part_qty),
            note: pickupNote.trim(),
            label: s.spec_summary || s.sku || s.customer_name,
          });
        }
        // 同單號關聯配件預扣一併扣庫結單
        for (const acc of linkedPickupAccessories) {
          batchItems.push({
            source_type: "reservation",
            source_id: acc.id,
            actual_qty: acc.remaining_qty,
            note: pickupNote.trim() || `隨主體 ${activePickupGroup.shanghua_mo_no} 一併取貨扣庫`,
            label: `配件 ${acc.spec_summary || acc.sku}`,
          });
        }
      }

      if (batchItems.length === 0) return;

      const res = await fetch("/api/shipping/fulfill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "fulfill_batch",
          channel: "pickup",
          operator_name: effectiveOperator,
          note: pickupNote.trim(),
          items: batchItems,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        okCount?: number;
        errors?: string[];
        error?: string;
      };
      const okCount = json.okCount ?? 0;
      const errs = json.errors ?? (res.ok ? [] : [json.error || "結單失敗"]);

      if (errs.length > 0) {
        setModalError(
          okCount > 0
            ? `成功 ${okCount} 項，失敗 ${errs.length} 項：${errs[0]}`
            : errs[0] || "結單失敗"
        );
      } else {
        const cust = activeResGroup?.customer_project || activePickupGroup?.customer_name || "";
        closeVerifyModal();
        setBanner({
          kind: "ok",
          text: `「${cust}」已完成取貨結單（共 ${okCount} 項 · 操作人：${effectiveOperator}）`,
        });
      }
      void loadLists(true);
      onShipped(null);
    } finally {
      setSubmittingBatch(false);
    }
  };

  const handleSwitchGroupToDriver = async (grp: GroupedScheduleOrder<PickupSchedule>) => {
    setSubmittingBatch(true);
    setModalError("");
    try {
      const res = await fetch("/api/shipping/fulfill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "switch_to_driver",
          source_ids: grp.items.map((s) => s.id),
          operator_name: effectiveOperator || operatorName,
        }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        setModalError(json.error || "改轉外務失敗");
        return;
      }
      closeVerifyModal();
      setBanner({ kind: "ok", text: `「${grp.customer_name}」已改轉為外務配送（待派單）` });
      void loadLists();
      onShipped(null);
    } finally {
      setSubmittingBatch(false);
    }
  };

  const handleRequestConvertResDelivery = (targetMethod: "外務配送" | "外車配送") => {
    setModalError("");
    if (isPublicKiosk && !effectiveOperator) {
      setModalError("請先點選現場操作人員姓名");
      return;
    }
    if (checkedIds.length === 0) {
      setModalError("請至少勾選一項要改轉配送的貨品");
      return;
    }
    setConvertResTarget(targetMethod);
  };

  const executeConvertResDelivery = async () => {
    if (!activeResGroup || !convertResTarget) return;
    const targetMethod = convertResTarget;
    setConvertResTarget(null);
    setSubmittingBatch(true);
    setModalError("");
    setBanner(null);
    try {
      const res = await fetch("/api/shipping/fulfill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "convert_reservation_delivery",
          source_ids: checkedIds,
          target_method: targetMethod,
          operator_name: effectiveOperator || operatorName,
          note: pickupNote.trim(),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        count?: number;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setModalError(json.error || `改轉${targetMethod}失敗`);
        return;
      }
      const cust = activeResGroup.customer_project;
      closeVerifyModal();
      setBanner({
        kind: "ok",
        text: `「${cust}」已將 ${json.count ?? checkedIds.length} 項扣庫備貨並改轉「${targetMethod}」${
          targetMethod === "外務配送" ? "（未派單）" : "（待裝車）"
        }`,
      });
      void loadLists();
      onShipped(null);
    } finally {
      setSubmittingBatch(false);
    }
  };

  const handleConfirmReturn = async () => {
    if (!returnTarget && !unshipPickupTarget) return;
    const op = isPublicKiosk ? returnOperator : operatorName;
    if (!op) {
      setReturnError("請選擇操作人員");
      return;
    }
    if (!returnReason.trim()) {
      setReturnError("請輸入撤銷／退回原因");
      return;
    }
    setReturnSubmitting(true);
    setReturnError("");
    try {
      if (unshipPickupTarget) {
        const res = await fetch("/api/shipping/fulfill", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "unship",
            channel: "pickup",
            source_ids: unshipPickupTarget.items.map((x) => x.id),
            operator_name: op,
            reason: returnReason.trim(),
          }),
        });
        const json = (await res.json()) as {
          ok?: boolean;
          error?: string;
          voidedSpawnedCount?: number;
          spawnedWarning?: string;
        };
        if (!res.ok || !json.ok) {
          setReturnError(json.error || "撤銷取貨失敗");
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
        setUnshipPickupTarget(null);
        setBanner({
          kind: "ok",
          text: `已撤銷「${unshipPickupTarget.customer_name}」取貨結單並退回排程自取清單${extraMsg}`,
        });
        void loadLists();
        onShipped(null);
        return;
      }

      if (!returnTarget) return;
      const res = await fetch("/api/transactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tx_id: returnTarget.id,
          operator_name: op,
          reason: returnReason.trim(),
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        voidedSpawnedCount?: number;
        spawnedWarning?: string;
      };
      if (!res.ok || !json.ok) {
        setReturnError(json.error || "退回失敗");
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
      setReturnTarget(null);
      setBanner({ kind: "ok", text: `已撤銷出貨並還原該筆庫存與單據狀態${extraMsg}` });
      void loadLists();
      onShipped(null);
    } catch {
      setReturnError("連線失敗");
    } finally {
      setReturnSubmitting(false);
    }
  };

  return (
    <div className="space-y-2.5 md:space-y-3">
      {/* 頂部搜尋列（手機固定置頂；頁籤改置於下方資料夾式外框頂端，切換頁籤保留搜尋字） */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex items-center gap-2 shadow-sm md:shadow-none">
          <div className="relative flex-1 min-w-0">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="搜尋客戶、單號或品名"
              className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs focus:border-[var(--primary)] focus:outline-none"
            />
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

      {/* 頁籤式清單（臨單自取 / 臨單自取紀錄 / 排程自取 / 排程自取紀錄） */}
      <FolderTabsBar
        tabs={kioskFolderTabs}
        activeTab={mode}
        onSelect={setMode}
      >
      {loadingList ? (
        <div className="py-14 flex items-center justify-center text-xs text-[var(--muted-foreground)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          載入中...
        </div>
      ) : mode === "reservation" ? (
        resGroups.length === 0 ? (
          <div className="py-14 text-center text-xs text-[var(--muted-foreground)]">
            無待出貨臨單自取
          </div>
        ) : (
          <div className="space-y-2">
            {resGroups.map((grp) => {
              const isOverdue = grp.due_date < today;
              const docNo =
                [grp.sales_order_no, grp.mo_no].filter(Boolean).join(" / ") || "未填單號";
              const creator = grp.items.map((x) => x.created_by).find(Boolean) || "";
              return (
                <div
                  key={grp.groupKey}
                  data-keep-selection="true"
                  onClick={() => openResGroupModal(grp)}
                  className="cursor-pointer rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-2 transition-colors hover:bg-[var(--secondary)]/45 active:bg-[var(--secondary)]/60"
                >
                  <div className="space-y-1 border-b border-[var(--border)]/70 pb-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0 flex-1">
                        <span className="text-xs font-bold text-[var(--foreground)] truncate">
                          {grp.customer_project}
                        </span>
                        {grp.items.some((r) => r.remaining_qty < r.original_qty) && (
                          <span className="shrink-0 rounded border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--site-js1-text)]">
                            分批取貨中
                          </span>
                        )}
                        {isOverdue && (
                          <span className="shrink-0 text-[10px] font-bold text-[var(--error)]">
                            逾期
                          </span>
                        )}
                      </div>
                      <div
                        className="shrink-0 flex items-center gap-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${getSiteBadgeClass(
                            grp.site_codes[0] || "JS1",
                            activeSites
                          )}`}
                        >
                          {grp.site_codes.map((c) => getSiteLabel(c, activeSites)).join("/")}
                        </span>
                        {canShipKiosk && (
                          <button
                            type="button"
                            disabled={!isOnline}
                            onClick={() => openResGroupModal(grp)}
                            className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-2.5 text-[11px] font-bold text-white disabled:opacity-40"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            取貨結單
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--muted-foreground)]">
                      <span className="truncate">單號：{docNo}</span>
                      <div className="shrink-0 flex items-center gap-1.5 whitespace-nowrap">
                        {creator && (
                          <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 font-sans text-[10px] font-semibold text-[var(--foreground)]">
                            {creator}
                          </span>
                        )}
                        <span className={isOverdue ? "font-bold text-[var(--error)]" : ""}>
                          交期 {formatOrderMmDd(grp.due_date)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* 下半層：外部最多顯示 3 項，其餘點進浮窗展開 */}
                  <div className="space-y-1">
                    {grp.items.slice(0, 3).map((r) => (
                      <div
                        key={r.id}
                        className="flex items-center justify-between gap-2 text-[11px]"
                      >
                        <span className="font-semibold text-[var(--foreground)] truncate">
                          {r.spec_summary || r.sku}
                        </span>
                        <span className="shrink-0 font-mono font-bold text-[var(--foreground)] whitespace-nowrap">
                          剩 {r.remaining_qty} / 原 {r.original_qty}
                        </span>
                      </div>
                    ))}
                    {grp.items.length > 3 && (
                      <div className="pt-0.5 text-[10px] font-semibold text-[var(--primary)]">
                        … 還有 {grp.items.length - 3} 項品項，點擊檢視全部
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : mode === "pickup" ? (
        pickupGroups.length === 0 ? (
          <div className="py-14 text-center text-xs text-[var(--muted-foreground)]">
            尚無已完工待取貨之「排程自取」製單
          </div>
        ) : (
          <div className="space-y-2">
            {pickupGroups.map((grp) => {
              const confirmer = grp.items.map((x) => x.confirmed_by).find(Boolean) || "";
              const alreadyShippedCount = shippedPickupCountByGroup.get(grp.groupKey) ?? 0;
              const originLabel = getScheduleOrderOriginLabel(grp);
              return (
                <div
                  key={grp.groupKey}
                  data-keep-selection="true"
                  onClick={() => openPickupGroupModal(grp)}
                  className="cursor-pointer rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-2 transition-colors hover:bg-[var(--secondary)]/45 active:bg-[var(--secondary)]/60"
                >
                  <div className="space-y-1 border-b border-[var(--border)]/70 pb-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0 flex-1">
                        <span className="text-xs font-bold text-[var(--foreground)] truncate">
                          {grp.customer_name}
                        </span>
                        {originLabel !== "排程建單" && (
                          <span className="shrink-0 rounded border border-[var(--border)] bg-[var(--secondary)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--secondary-foreground)]">
                            {originLabel}
                          </span>
                        )}
                        {alreadyShippedCount > 0 && (
                          <span className="shrink-0 rounded border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--site-js1-text)]">
                            分批取貨（已出 {alreadyShippedCount} 項，剩 {grp.items.length} 項）
                          </span>
                        )}
                        {grp.project_name && (
                          <span className="truncate text-[10px] font-medium text-[var(--secondary-foreground)]">
                            工程：{grp.project_name}
                          </span>
                        )}
                      </div>
                      <div
                        className="shrink-0 flex items-center gap-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${getSiteBadgeClass(
                            grp.factory_codes[0] || "JS1",
                            activeSites
                          )}`}
                        >
                          {grp.factory_codes.join("/")}
                        </span>
                        {canShipKiosk && (
                          <button
                            type="button"
                            disabled={!isOnline}
                            onClick={() => openPickupGroupModal(grp)}
                            className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-2.5 text-[11px] font-bold text-white disabled:opacity-40"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            取貨結單
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--muted-foreground)]">
                      <span className="truncate">單號：{grp.shanghua_mo_no || "待補單號"}</span>
                      <div className="shrink-0 flex items-center gap-1.5 whitespace-nowrap">
                        {confirmer && (
                          <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 font-sans text-[10px] font-semibold text-[var(--foreground)]">
                            {confirmer}
                          </span>
                        )}
                        <span>交期 {formatOrderMmDd(grp.ship_date)}</span>
                      </div>
                    </div>
                  </div>

                  {/* 下半層：外部最多顯示 3 項，其餘點進浮窗展開 */}
                  <div className="space-y-1">
                    {grp.items.slice(0, 3).map((s) => {
                      const { cleanSpec } = parseProjectAndSpecText(s.spec_note, s.spec_summary);
                      return (
                        <div
                          key={s.id}
                          className="flex items-center justify-between gap-2 text-[11px]"
                        >
                          <div className="flex items-center gap-1.5 min-w-0 flex-1">
                            <span className="font-semibold text-[var(--foreground)] truncate">
                              {cleanSpec || s.sku || "-"}
                            </span>
                            {(s.borrowed_qty ?? 0) > 0 && (
                              <span className="shrink-0 rounded border border-amber-400 bg-amber-50 px-1 py-0.5 text-[9.5px] font-bold text-amber-800">
                                被借調 {s.borrowed_qty}
                              </span>
                            )}
                          </div>
                          <span className="shrink-0 font-mono font-bold text-[var(--foreground)] whitespace-nowrap">
                            {s.main_qty + s.part_qty} {s.unit || "支"}
                          </span>
                        </div>
                      );
                    })}
                    {grp.items.length > 3 && (
                      <div className="pt-0.5 text-[10px] font-semibold text-[var(--primary)]">
                        … 還有 {grp.items.length - 3} 項品項，點擊檢視全部
                      </div>
                    )}
                  </div>

                  {grp.total_borrowed_qty > 0 && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="flex items-center justify-between gap-2 rounded-lg border border-amber-400 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-800"
                    >
                      <span className="inline-flex items-center gap-1 min-w-0">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                        <span className="truncate">
                          尚有 {grp.total_borrowed_qty} 件被現場借調（補單製作中，取貨前請核對實品）
                        </span>
                      </span>
                      {onJumpToBorrowedRepay && (
                        <button
                          type="button"
                          onClick={() =>
                            onJumpToBorrowedRepay(
                              grp.items.filter((x) => (x.borrowed_qty ?? 0) > 0).map((x) => x.id)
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
                </div>
              );
            })}
          </div>
        )
      ) : mode === "reservation_history" ? (
        <div className="space-y-2.5">
          <HistoryPeriodFilter
            value={historyPeriod}
            onChange={setHistoryPeriod}
            totalCount={filteredHistoryAll.length}
            visibleCount={filteredHistory.length}
          />
          {filteredHistory.length === 0 ? (
            <div className="py-14 text-center text-xs text-[var(--muted-foreground)]">
              尚無臨單自取紀錄
            </div>
          ) : (
            <div className="space-y-2">
              {filteredHistory.map((tx) => {
                const { customerName, extraNote } = parseHistoryNote(tx.note);
                return (
                  <div
                    key={tx.id}
                    className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--border)]/60 pb-1.5">
                      <div className="min-w-0 flex items-center gap-1.5">
                        <span className="shrink-0 rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--secondary-foreground)]">
                          臨單自取
                        </span>
                        <span className={`font-bold truncate ${tx.is_reversed ? "doc-voided" : ""}`}>
                          {customerName || "現場取貨"}
                        </span>
                      </div>
                      <div className="shrink-0 flex items-center gap-1.5 whitespace-nowrap">
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${getSiteBadgeClass(
                            tx.site_code,
                            activeSites
                          )}`}
                        >
                          {getSiteLabel(tx.site_code, activeSites)}
                        </span>
                        {tx.is_reversed ? (
                          <span className="text-[10px] font-semibold text-[var(--muted-foreground)]">
                            已退回
                          </span>
                        ) : canUnship ? (
                          <button
                            type="button"
                            onClick={() => {
                              setUnshipPickupTarget(null);
                              setReturnTarget(tx);
                              setReturnOperator(isPublicKiosk ? "" : operatorName);
                              setReturnReason("");
                              setReturnError("");
                            }}
                            className="inline-flex items-center gap-1 rounded border border-[var(--error)] bg-[var(--card)] px-2 py-0.5 text-[10px] font-bold text-[var(--error)] hover:bg-red-50"
                          >
                            <RotateCcw className="h-2.5 w-2.5" />
                            撤銷出貨
                          </button>
                        ) : (
                          <span className="text-[10px] font-bold text-[var(--success)]">已取貨</span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className={`font-mono truncate ${tx.is_reversed ? "doc-voided" : ""}`}>
                        {tx.spec_summary || tx.sku}
                      </span>
                      <div className="shrink-0 flex items-center gap-1.5 font-mono whitespace-nowrap">
                        <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 font-sans text-[10px] font-semibold">
                          {tx.operator_name}
                        </span>
                        <span className="text-[10px] text-[var(--muted-foreground)]">
                          {formatShortTime(tx.created_at)}
                        </span>
                        <strong className="text-[var(--foreground)]">{Math.abs(tx.delta_qty)}</strong>
                      </div>
                    </div>
                    {extraNote && (
                      <div className="text-[10px] text-[var(--muted-foreground)] truncate">
                        備註：{extraNote}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          <HistoryPeriodFilter
            value={historyPeriod}
            onChange={setHistoryPeriod}
            totalCount={shippedPickupAllGroups.length}
            visibleCount={shippedPickupGroups.length}
          />
          {shippedPickupGroups.length === 0 ? (
            <div className="py-14 text-center text-xs text-[var(--muted-foreground)]">
              尚無排程自取紀錄
            </div>
          ) : (
            <div className="space-y-2">
              {shippedPickupGroups.map((grp) => (
                <div
                  key={`pickup_done_${grp.groupKey}`}
                  className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-[var(--border)]/60 pb-1.5">
                    <div className="min-w-0 flex items-center gap-1.5">
                      <span className="shrink-0 rounded bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-js1-text)]">
                        排程自取
                      </span>
                      <span className="font-bold truncate">
                        {grp.customer_name}
                        {grp.project_name ? ` · ${grp.project_name}` : ""}
                      </span>
                    </div>
                    <div className="shrink-0 flex items-center gap-1.5 whitespace-nowrap">
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${getSiteBadgeClass(
                          grp.factory_codes[0],
                          activeSites
                        )}`}
                      >
                        {grp.factory_codes.join("/")}
                      </span>
                      {canUnship ? (
                        <button
                          type="button"
                          onClick={() => {
                            setReturnTarget(null);
                            setUnshipPickupTarget(grp);
                            setReturnOperator(isPublicKiosk ? "" : operatorName);
                            setReturnReason("");
                            setReturnError("");
                          }}
                          className="inline-flex items-center gap-1 rounded border border-[var(--error)] bg-[var(--card)] px-2 py-0.5 text-[10px] font-bold text-[var(--error)] hover:bg-red-50"
                        >
                          <RotateCcw className="h-2.5 w-2.5" />
                          撤銷出貨
                        </button>
                      ) : (
                        <span className="text-[10px] font-bold text-[var(--success)]">已取貨</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted-foreground)]">
                    <span className="font-mono truncate">
                      單號：{grp.shanghua_mo_no || "待補單號"}
                    </span>
                    <div className="shrink-0 flex items-center gap-1.5 whitespace-nowrap">
                      {grp.shipped_by && (
                        <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 font-sans text-[10px] font-semibold text-[var(--foreground)]">
                          {grp.shipped_by}
                        </span>
                      )}
                      <span className="font-mono text-[10px]">
                        {grp.shipped_at ? formatShortTime(grp.shipped_at) : formatOrderMmDd(grp.ship_date)}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1 pt-0.5">
                    {grp.items.map((it) => {
                      const { cleanSpec } = parseProjectAndSpecText(it.spec_note, it.spec_summary);
                      const orderedQty = it.main_qty + it.part_qty;
                      const shippedInfo = parseActualShippedQty(it.dispatch_note);
                      const isReduced = Boolean(shippedInfo && shippedInfo.actualQty !== shippedInfo.orderedQty);
                      return (
                        <div key={it.id} className="flex items-center justify-between gap-2 text-[11px]">
                          <div className="flex items-center gap-1.5 min-w-0 flex-1">
                            <span className="font-semibold text-[var(--foreground)] truncate">
                              {cleanSpec || it.sku || "-"}
                            </span>
                            {isReduced && (
                              <span className="shrink-0 rounded border border-amber-400 bg-amber-50 px-1 py-0.5 text-[9.5px] font-bold text-amber-800">
                                現場減量
                              </span>
                            )}
                          </div>
                          <strong className="shrink-0 font-mono text-[var(--foreground)] whitespace-nowrap">
                            {isReduced && shippedInfo
                              ? `實出 ${shippedInfo.actualQty}（原 ${shippedInfo.orderedQty}）${it.unit || "支"}`
                              : `${orderedQty} ${it.unit || "支"}`}
                          </strong>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      </FolderTabsBar>

      {/* === 統一取貨核對＆改量浮窗（臨單自取 ＋ 排程自取共用） === */}
      <SafeFormModal
        open={Boolean(activeResGroup || activePickupGroup)}
        title={activeResGroup ? "臨單自取 · 核對與結單" : "排程自取 · 核對與結單"}
        subtitle={
          activeResGroup
            ? `${activeResGroup.customer_project} · ${
                [activeResGroup.sales_order_no, activeResGroup.mo_no].filter(Boolean).join(" / ") ||
                "未填單號"
              } · ${formatReservationOrderMetaTag(activeResGroup)}`
            : activePickupGroup
            ? `${activePickupGroup.customer_name}${
                activePickupGroup.project_name ? ` · ${activePickupGroup.project_name}` : ""
              } · ${activePickupGroup.shanghua_mo_no || "待補單號"} · ${formatScheduleOrderMetaTag(
                activePickupGroup
              )}`
            : undefined
        }
        maxWidthClass="max-w-lg"
        closeOnBackdropClick={!submittingBatch}
        onClose={closeVerifyModal}
        footer={
          (activeResGroup || activePickupGroup) && (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {activePickupGroup && canShipKiosk && (
                  <button
                    type="button"
                    disabled={!isOnline || submittingBatch}
                    onClick={() => void handleSwitchGroupToDriver(activePickupGroup)}
                    className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-semibold hover:bg-[var(--secondary)] disabled:opacity-40"
                  >
                    <Truck className="h-3.5 w-3.5 text-[var(--primary)]" />
                    改轉外務配送
                  </button>
                )}
                {activeResGroup && canShipKiosk && (
                  <>
                    <button
                      type="button"
                      disabled={!isOnline || submittingBatch || checkedIds.length === 0}
                      onClick={() => handleRequestConvertResDelivery("外務配送")}
                      className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-semibold hover:bg-[var(--secondary)] disabled:opacity-40"
                    >
                      <Truck className="h-3.5 w-3.5 text-[var(--primary)]" />
                      改轉外務
                    </button>
                    <button
                      type="button"
                      disabled={!isOnline || submittingBatch || checkedIds.length === 0}
                      onClick={() => handleRequestConvertResDelivery("外車配送")}
                      className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-semibold hover:bg-[var(--secondary)] disabled:opacity-40"
                    >
                      <Truck className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                      改轉外車
                    </button>
                  </>
                )}
              </div>
              <div className="flex items-center gap-1.5 ml-auto">
                <button
                  type="button"
                  onClick={closeVerifyModal}
                  className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs"
                >
                  關閉
                </button>
                {canShipKiosk && (
                  <button
                    type="button"
                    disabled={!isOnline || submittingBatch || checkedIds.length === 0}
                    onClick={handleRequestConfirmShip}
                    className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-3.5 text-xs font-bold text-white disabled:opacity-40"
                  >
                    {submittingBatch ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    確認取貨結單 ({checkedIds.length})
                  </button>
                )}
              </div>
            </div>
          )
        }
      >
        {(activeResGroup || activePickupGroup) && (
          <div className="space-y-3 text-xs">
            {activePickupGroup && activePickupGroup.total_borrowed_qty > 0 && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-800">
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
                  <span>
                    欠貨黃標：此單尚有 {activePickupGroup.total_borrowed_qty} 件被現場借調（補單尚未完工歸還），請確認現場實品數量或按「修改數量」調整！
                  </span>
                </span>
                {onJumpToBorrowedRepay && (
                  <button
                    type="button"
                    onClick={() => {
                      const bIds = activePickupGroup.items
                        .filter((x) => (x.borrowed_qty ?? 0) > 0)
                        .map((x) => x.id);
                      closeVerifyModal();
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
            {/* 第 6 點：個人帳號直接帶本人；「靖聖金屬」公用平板顯示方案 A 篩選人員 */}
            {isPublicKiosk ? (
              <div className="space-y-1.5 rounded-xl border border-[var(--border)] bg-[var(--background)] p-3">
                <div className="flex items-center justify-between font-bold">
                  <span className="inline-flex items-center gap-1">
                    <UserCheck className="h-3.5 w-3.5 text-[var(--primary)]" />
                    選擇現場取貨操作人員
                  </span>
                  {!pickedOperator && <span className="text-[var(--warning)]">必選</span>}
                </div>
                {kioskOperators.length === 0 ? (
                  <div className="text-[11px] text-amber-800">
                    尚未設定具「客戶取貨：可確認出貨」權限之同仁，請聯繫管理者開通。
                  </div>
                ) : (
                  <div className="grid grid-cols-3 gap-1.5">
                    {kioskOperators.map((name) => (
                      <button
                        key={name}
                        type="button"
                        onClick={() => setPickedOperator(name)}
                        className={`min-h-[36px] rounded-lg border px-2 text-xs font-bold transition-colors truncate ${
                          pickedOperator === name
                            ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                            : "border-[var(--border)] bg-[var(--card)] hover:bg-[var(--secondary)]"
                        }`}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-[11px]">
                <span className="text-[var(--muted-foreground)]">操作人員（自動帶入）</span>
                <span className="font-bold text-[var(--foreground)]">{operatorName}</span>
              </div>
            )}

            {/* 同單所有品項核對勾選 ＋ 單項修改數量 */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--foreground)]">
                  品項核對（共 {(activeResGroup?.items.length ?? activePickupGroup?.items.length ?? 0)} 項）
                </span>
                {(() => {
                  const allIds = activeResGroup
                    ? activeResGroup.items.map((x) => x.id)
                    : activePickupGroup
                    ? activePickupGroup.items.map((x) => x.id)
                    : [];
                  if (allIds.length <= 1) return null;
                  const allSelected = checkedIds.length === allIds.length;
                  return (
                    <button
                      type="button"
                      onClick={() => setCheckedIds(allSelected ? [] : allIds)}
                      className="text-[11px] font-semibold text-[var(--primary)] hover:underline"
                    >
                      {allSelected ? "取消全選" : "全選"}
                    </button>
                  );
                })()}
              </div>

              <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--card)]">
                {activeResGroup
                  ? activeResGroup.items.map((r) => {
                      const checked = checkedIds.includes(r.id);
                      return (
                        <div
                          key={r.id}
                          className={`p-2.5 flex items-center justify-between gap-2 ${
                            checked ? "bg-[var(--site-js1-bg)]/35" : ""
                          }`}
                        >
                          <label className="flex items-start gap-2 min-w-0 flex-1 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleCheckedId(r.id)}
                              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--primary)]"
                            />
                            <div className="min-w-0">
                              <div className="font-semibold text-[var(--foreground)] break-words">
                                {r.spec_summary || r.sku}
                              </div>
                              <div className="mt-0.5 font-mono text-[10px] text-[var(--muted-foreground)]">
                                {getSiteLabel(r.site_code, activeSites)} · 剩{" "}
                                <strong className="text-[var(--foreground)]">{r.remaining_qty}</strong>{" "}
                                / 原 {r.original_qty} {r.unit || "支"}
                              </div>
                            </div>
                          </label>
                          {canShipKiosk && (
                            <button
                              type="button"
                              onClick={() =>
                                setFulfillTarget({
                                  sourceType: "reservation",
                                  sourceId: r.id,
                                  customerName: r.customer_project,
                                  moNo: r.mo_no || r.sales_order_no || "",
                                  sku: r.sku,
                                  specSummary: r.spec_summary || r.sku,
                                  unit: r.unit || "支",
                                  orderedQty: r.remaining_qty,
                                  siteCode: r.site_code,
                                  dueDate: r.due_date,
                                })
                              }
                              className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px] font-semibold hover:bg-[var(--secondary)]"
                            >
                              <Pencil className="h-3 w-3 text-[var(--primary)]" />
                              修改數量
                            </button>
                          )}
                        </div>
                      );
                    })
                  : activePickupGroup?.items.map((s) => {
                      const checked = checkedIds.includes(s.id);
                      const { cleanSpec } = parseProjectAndSpecText(s.spec_note, s.spec_summary);
                      return (
                        <div
                          key={s.id}
                          className={`p-2.5 flex items-center justify-between gap-2 ${
                            checked ? "bg-[var(--site-js1-bg)]/35" : ""
                          }`}
                        >
                          <label className="flex items-start gap-2 min-w-0 flex-1 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleCheckedId(s.id)}
                              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--primary)]"
                            />
                            <div className="min-w-0">
                              <div className="font-semibold text-[var(--foreground)] break-words">
                                {cleanSpec || s.sku || "-"}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[var(--muted-foreground)]">
                                <span>
                                  {s.factory_code} · 數量{" "}
                                  <strong className="text-[var(--foreground)]">
                                    {s.main_qty + s.part_qty}
                                  </strong>{" "}
                                  {s.unit || "支"}
                                </span>
                                {(s.borrowed_qty ?? 0) > 0 && (
                                  <span className="rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 font-sans text-[10px] font-bold text-amber-800">
                                    被借調 {s.borrowed_qty} {s.unit || "支"}（補做中）
                                  </span>
                                )}
                              </div>
                            </div>
                          </label>
                          {canShipKiosk && (
                            <button
                              type="button"
                              onClick={() =>
                                setFulfillTarget({
                                  sourceType: "schedule",
                                  sourceId: s.id,
                                  customerName: s.customer_name,
                                  moNo: s.shanghua_mo_no || "",
                                  sku: s.sku || "",
                                  specSummary: cleanSpec || s.sku || "",
                                  unit: s.unit || "支",
                                  orderedQty: Math.max(1, s.main_qty + s.part_qty),
                                  siteCode: s.factory_code,
                                  dueDate: s.ship_date,
                                })
                              }
                              className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px] font-semibold hover:bg-[var(--secondary)]"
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
                const totalInGroup = activeResGroup
                  ? activeResGroup.items.length
                  : activePickupGroup?.items.length ?? 0;
                const alreadyShippedCount = activePickupGroup
                  ? shippedPickupCountByGroup.get(activePickupGroup.groupKey) ?? 0
                  : 0;
                const partialSelect = checkedIds.length > 0 && checkedIds.length < totalInGroup;
                if (!partialSelect && alreadyShippedCount === 0) return null;
                return (
                  <div className="rounded-lg border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--site-js1-text)] space-y-0.5">
                    {alreadyShippedCount > 0 && (
                      <div>
                        ※ 此單屬於「分批取貨」：先前已取走 {alreadyShippedCount} 項，目前尚餘{" "}
                        {totalInGroup} 項待取。
                      </div>
                    )}
                    {partialSelect && (
                      <div>
                        ※ 本次僅勾選 {checkedIds.length} / {totalInGroup} 項，未勾選的{" "}
                        {totalInGroup - checkedIds.length} 項將保留於待取清單（分批取貨）。
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* 同 OO 單號關聯配件預扣（隨客戶自取主體一併扣庫結單） */}
            {activePickupGroup && canShipKiosk && (
              <LinkedAccessoriesSection
                moNo={activePickupGroup.shanghua_mo_no}
                customerName={activePickupGroup.customer_name}
                operatorName={effectiveOperator || operatorName}
                sites={activeSites}
                isOnline={isOnline}
                onSelectionChange={setLinkedPickupAccessories}
              />
            )}

            {canShipKiosk && (
              <div>
                <label className="mb-1 block font-semibold">現場取貨備註（選填）</label>
                <input
                  type="text"
                  value={pickupNote}
                  onChange={(e) => setPickupNote(e.target.value)}
                  placeholder="例如：林先生親領、一次載走"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
                />
              </div>
            )}

            {modalError && (
              <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
                {modalError}
              </div>
            )}
          </div>
        )}
      </SafeFormModal>

      {/* === 單項修改數量（4 種現場追加減／借調補單） === */}
      <ShippingFulfillModal
        open={Boolean(fulfillTarget)}
        channel="pickup"
        target={fulfillTarget}
        sites={activeSites}
        operators={isPublicKiosk ? kioskOperators : undefined}
        defaultOperator={isPublicKiosk ? pickedOperator : operatorName}
        isOnline={isOnline}
        onClose={() => setFulfillTarget(null)}
        onSuccess={(summary) => {
          setBanner({ kind: "ok", text: summary });
          setFulfillTarget(null);
          void loadLists();
          onShipped(null);
        }}
        onNegativeStockDetected={onNegativeStockDetected}
      />

      {/* === 取貨結單二次確認 === */}
      <NoticeDialog
        open={confirmShipOpen}
        mode="confirm"
        title="貼心提醒"
        message={(() => {
          const borrowedChecked = activePickupGroup
            ? activePickupGroup.items
                .filter((x) => checkedIds.includes(x.id))
                .reduce((sum, x) => sum + Math.max(0, Number(x.borrowed_qty ?? 0)), 0)
            : 0;
          const warnPrefix =
            borrowedChecked > 0
              ? `【⚠️ 欠貨黃標提醒：所勾選品項尚有 ${borrowedChecked} 件被借調且補單尚未完工歸還，請確認現場實品無缺件！】`
              : "";
          return `${warnPrefix}確定「${
            activeResGroup?.customer_project || activePickupGroup?.customer_name || ""
          }」已取貨並結單所勾選的 ${checkedIds.length} 項貨品嗎？（操作人員：${effectiveOperator}）`;
        })()}
        confirmText="確認取貨結單"
        cancelText="返回核對"
        onConfirm={() => void executeConfirmShip()}
        onCancel={() => setConfirmShipOpen(false)}
      />

      {/* === 臨單自取改轉外務／外車配送二次確認 === */}
      <NoticeDialog
        open={Boolean(convertResTarget)}
        mode="confirm"
        title="貼心提醒"
        message={`確定將「${activeResGroup?.customer_project || ""}」所勾選的 ${checkedIds.length} 項臨單自取貨品自庫存扣帳備貨，並轉入「${
          convertResTarget === "外務配送" ? "外務配送（未派單）" : "外車配送（待裝車）"
        }」清單嗎？`}
        confirmText={`確認轉入${convertResTarget || ""}`}
        cancelText="返回"
        onConfirm={() => void executeConvertResDelivery()}
        onCancel={() => setConvertResTarget(null)}
      />

      {/* === 撤銷出貨／退回（沖銷還原）彈窗 === */}
      <SafeFormModal
        open={Boolean(returnTarget || unshipPickupTarget)}
        title="撤銷取貨結單（退回待取貨／沖銷還原）"
        subtitle={
          unshipPickupTarget
            ? `${unshipPickupTarget.customer_name} · 共 ${unshipPickupTarget.items.length} 項`
            : returnTarget
            ? `${returnTarget.sku} · 數量 ${Math.abs(returnTarget.delta_qty)}`
            : undefined
        }
        maxWidthClass="max-w-md"
        onClose={() => {
          setReturnTarget(null);
          setUnshipPickupTarget(null);
        }}
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                setReturnTarget(null);
                setUnshipPickupTarget(null);
              }}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={returnSubmitting}
              onClick={() => void handleConfirmReturn()}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--error)] px-4 py-1.5 text-xs font-bold text-white disabled:opacity-40"
            >
              {returnSubmitting && <Loader2 className="h-3 w-3 animate-spin" />}
              確認撤銷出貨
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          {isPublicKiosk ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between font-semibold">
                <span>1. 選擇操作人員</span>
                {!returnOperator && <span className="text-[var(--warning)]">必選</span>}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {kioskOperators.map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => setReturnOperator(name)}
                    className={`min-h-[34px] rounded-lg border px-2 text-xs font-bold transition-colors truncate ${
                      returnOperator === name
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
                    }`}
                  >
                    {name}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-[11px]">
              <span className="text-[var(--muted-foreground)]">操作人員（自動帶入）</span>
              <span className="font-bold">{operatorName}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between font-semibold">
              <span>退回原因</span>
              {!returnReason.trim() && <span className="text-[var(--warning)]">必填</span>}
            </div>
            <input
              type="text"
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
              placeholder="輸入退回原因"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
            />
          </div>

          {returnError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {returnError}
            </div>
          )}
        </div>
      </SafeFormModal>
    </div>
  );
}
