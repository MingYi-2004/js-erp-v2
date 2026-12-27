"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Truck,
  CheckCircle2,
  Loader2,
  ArrowRightLeft,
  Pencil,
  RotateCcw,
  AlertTriangle,
  ExternalLink,
  X,
  Building2,
  Plus,
  Phone,
  Camera,
  FolderArchive,
} from "lucide-react";
import dynamic from "next/dynamic";
import { SafeFormModal } from "@/components/SafeFormModal";
import { NoticeDialog } from "@/components/NoticeDialog";
import { ShipmentPhotoSection } from "@/components/ShipmentPhotoSection";
import { LinkedAccessoriesSection } from "@/components/LinkedAccessoriesSection";

const CarrierPhotoArchiveSection = dynamic(
  () =>
    import("@/components/CarrierPhotoArchiveSection").then(
      (m) => m.CarrierPhotoArchiveSection
    ),
  {
    loading: () => (
      <div className="flex items-center justify-center py-10 text-xs text-[var(--muted-foreground)]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        載入照片歸檔工具中...
      </div>
    ),
  }
);
import { useIsPcDevice, useIsPhoneDevice } from "@/lib/deviceCheck";
import { formatDateTimeShort } from "@/lib/taiwanTime";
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
  type CarrierVendorItem,
  type ProductionScheduleItem,
  type ReservationItem,
  type SiteItem,
} from "@/types/erp";

interface CarrierScheduleItem extends ProductionScheduleItem {
  photo_count?: number;
}

interface CarrierDeliveryPanelProps {
  sites: SiteItem[];
  isAdmin?: boolean;
  canOperateCarrier: boolean;
  canViewCarriers?: boolean;
  canManageCarriers?: boolean;
  canExportPhotos?: boolean;
  canSchedule?: boolean;
  canUnship?: boolean;
  operatorName?: string;
  isOnline: boolean;
  refreshSignal: number;
  onChanged: () => void;
  onJumpToBorrowedRepay?: (sourceIds: string[]) => void;
}

function parseVendorPhones(raw?: string | null): string[] {
  return (raw || "")
    .split(/[/、,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatDialHref(phone: string): string {
  const cleaned = phone.replace(/[^0-9+*#]/g, "");
  return `tel:${cleaned || phone}`;
}

export function CarrierDeliveryPanel({
  sites,
  isAdmin = false,
  canOperateCarrier,
  canViewCarriers = false,
  canManageCarriers = false,
  canExportPhotos = false,
  canSchedule = false,
  canUnship = false,
  operatorName = "",
  isOnline,
  refreshSignal,
  onChanged,
  onJumpToBorrowedRepay,
}: CarrierDeliveryPanelProps) {
  const activeSites = sites.length > 0 ? sites : DEFAULT_SITES;
  const isPcDevice = useIsPcDevice();
  const isPhoneDevice = useIsPhoneDevice();
  const canOpenVendorBook = canViewCarriers || canManageCarriers;
  const canAssignCarrier =
    canOperateCarrier || canViewCarriers || canManageCarriers || canSchedule;
  const [subTab, setSubTab] = useState<"pending" | "shipped">("pending");
  const [historyPeriod, setHistoryPeriod] = useState<HistoryPeriodState>(createDefaultHistoryPeriod);
  const [items, setItems] = useState<CarrierScheduleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const hasLoadedRef = useRef(false);
  const [q, setQ] = useState("");
  const [selectedOrderKeys, setSelectedOrderKeys] = useState<string[]>([]);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // 外車廠商檔案庫（權限控管：觀看 / 建立與編輯）
  const [vendors, setVendors] = useState<CarrierVendorItem[]>([]);
  const [vendorsMigrationRequired, setVendorsMigrationRequired] = useState(false);
  const [vendorModalOpen, setVendorModalOpen] = useState(false);
  const [vendorSearch, setVendorSearch] = useState("");
  const [editingVendor, setEditingVendor] = useState<CarrierVendorItem | null>(null);
  const [vendorFormOpen, setVendorFormOpen] = useState(false);
  const [vName, setVName] = useState("");
  const [vContact, setVContact] = useState("");
  const [vPhones, setVPhones] = useState<string[]>([""]);
  const [vPlate, setVPlate] = useState("");
  const [vNote, setVNote] = useState("");
  const [vendorInitialSnap, setVendorInitialSnap] = useState("");
  const [vSaving, setVSaving] = useState(false);
  const [vError, setVError] = useState("");

  // 單據內指派外車廠商草稿
  const [assignCarrierName, setAssignCarrierName] = useState("");
  const [assignCarrierPlate, setAssignCarrierPlate] = useState("");
  const [assignCarrierSaving, setAssignCarrierSaving] = useState(false);

  // 單據核對浮窗（支援逐項勾選 ＋ 指定外車 ＋ 拍照雲端歸檔 ＋ 修改數量追加減／缺貨通知生管課長）
  const [activeOrderKey, setActiveOrderKey] = useState<string | null>(null);
  const [checkedItemIds, setCheckedItemIds] = useState<string[]>([]);
  const [linkedCarrierAccessories, setLinkedCarrierAccessories] = useState<ReservationItem[]>([]);
  const [fulfillTarget, setFulfillTarget] = useState<FulfillTarget | null>(null);

  // 併車裝車出貨彈窗
  const [shipModalOpen, setShipModalOpen] = useState(false);
  const [confirmEmptyCarrierOpen, setConfirmEmptyCarrierOpen] = useState(false);
  const [shipIds, setShipIds] = useState<string[]>([]);
  const [carrierName, setCarrierName] = useState("");
  const [carrierPlate, setCarrierPlate] = useState("");
  const [shipNote, setShipNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [unshipTarget, setUnshipTarget] = useState<GroupedScheduleOrder<CarrierScheduleItem> | null>(null);
  const [photoArchiveOpen, setPhotoArchiveOpen] = useState(false);
  const [switchConfirmTarget, setSwitchConfirmTarget] = useState<{
    order: GroupedScheduleOrder<CarrierScheduleItem>;
    targetMethod: "外務配送" | "客戶自取";
    photoCount: number;
  } | null>(null);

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
        channel: "carrier",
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
      text: `已撤銷「${target.customer_name}」裝車出廠狀態並退回待裝車${extraMsg}`,
    });
    void loadData(true);
    onChanged();
  };

  const historyMonthParam =
    historyPeriod.mode === "month"
      ? `${historyPeriod.year}-${String(historyPeriod.monthIndex + 1).padStart(2, "0")}`
      : "";

  const loadData = useCallback(async (silent = false) => {
    const showSpinner = !silent && !hasLoadedRef.current;
    if (showSpinner) setLoading(true);
    try {
      const url = historyMonthParam
        ? `/api/shipping/carrier?month=${encodeURIComponent(historyMonthParam)}`
        : "/api/shipping/carrier";
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as { items?: CarrierScheduleItem[] };
      setItems(json.items ?? []);
      hasLoadedRef.current = true;
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, [historyMonthParam]);

  const loadVendors = useCallback(async () => {
    if (!canOpenVendorBook) return;
    try {
      const res = await fetch("/api/shipping/carrier-vendors?includeInactive=true", {
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json()) as {
        vendors?: CarrierVendorItem[];
        migrationRequired?: boolean;
      };
      setVendors(json.vendors ?? []);
      setVendorsMigrationRequired(Boolean(json.migrationRequired));
    } catch {
      // ignore
    }
  }, [canOpenVendorBook]);

  useEffect(() => {
    void loadData(hasLoadedRef.current);
    void loadVendors();
  }, [loadData, loadVendors, refreshSignal]);

  const activeVendors = useMemo(() => vendors.filter((v) => v.is_active), [vendors]);
  const filteredVendors = useMemo(() => {
    const kw = vendorSearch.trim().toLowerCase();
    if (!kw) return vendors;
    return vendors.filter((v) =>
      `${v.name} ${v.contact_name} ${v.phone} ${v.default_plate} ${v.note}`
        .toLowerCase()
        .includes(kw)
    );
  }, [vendors, vendorSearch]);

  const openVendorForm = (v?: CarrierVendorItem) => {
    const nextName = v?.name || "";
    const nextContact = v?.contact_name || "";
    const parsedPhones = parseVendorPhones(v?.phone);
    const nextPhones = parsedPhones.length > 0 ? parsedPhones : [""];
    const nextPlate = v?.default_plate || "";
    const nextNote = v?.note || "";
    setEditingVendor(v ?? null);
    setVName(nextName);
    setVContact(nextContact);
    setVPhones(nextPhones);
    setVPlate(nextPlate);
    setVNote(nextNote);
    setVendorInitialSnap(
      JSON.stringify({
        name: nextName.trim(),
        contact: nextContact.trim(),
        plate: nextPlate.trim(),
        phones: nextPhones.map((p) => p.trim()).filter(Boolean),
        note: nextNote.trim(),
      })
    );
    setVError("");
    setVendorFormOpen(true);
  };

  const isVendorDirty = useMemo(() => {
    if (!vendorFormOpen) return false;
    const cur = JSON.stringify({
      name: vName.trim(),
      contact: vContact.trim(),
      plate: vPlate.trim(),
      phones: vPhones.map((p) => p.trim()).filter(Boolean),
      note: vNote.trim(),
    });
    return cur !== vendorInitialSnap;
  }, [vendorFormOpen, vName, vContact, vPlate, vPhones, vNote, vendorInitialSnap]);

  const handleSaveVendor = async () => {
    setVError("");
    if (!vName.trim()) {
      setVError("請填寫外車廠商／車行名稱");
      return;
    }
    const mergedPhones = vPhones
      .map((p) => p.trim())
      .filter(Boolean)
      .join(" / ");
    setVSaving(true);
    try {
      const res = await fetch("/api/shipping/carrier-vendors", {
        method: editingVendor ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(editingVendor ? { id: editingVendor.id } : {}),
          name: vName.trim(),
          contact_name: vContact.trim(),
          phone: mergedPhones,
          default_plate: vPlate.trim(),
          note: vNote.trim(),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setVError(json.error || "儲存失敗");
        return;
      }
      setVendorFormOpen(false);
      setBanner({
        kind: "ok",
        text: editingVendor ? `已更新外車檔案「${vName.trim()}」` : `已新增外車檔案「${vName.trim()}」`,
      });
      void loadVendors();
    } finally {
      setVSaving(false);
    }
  };

  const handleToggleVendorActive = async (v: CarrierVendorItem) => {
    const res = await fetch("/api/shipping/carrier-vendors", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: v.id, is_active: !v.is_active }),
    });
    if (res.ok) {
      void loadVendors();
    }
  };

  const handleAssignCarrierToOrder = async (order: GroupedScheduleOrder<CarrierScheduleItem>) => {
    setAssignCarrierSaving(true);
    setBanner(null);
    try {
      const res = await fetch("/api/shipping/carrier", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "assign_carrier",
          ids: order.items.map((x) => x.id),
          carrier_name: assignCarrierName.trim(),
          carrier_plate: assignCarrierPlate.trim(),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setBanner({ kind: "err", text: json.error || "指派外車失敗" });
        return;
      }
      setBanner({
        kind: "ok",
        text: assignCarrierName.trim()
          ? `已為「${order.customer_name}」指定外車：${assignCarrierName.trim()}${
              assignCarrierPlate.trim() ? `（${assignCarrierPlate.trim()}）` : ""
            }`
          : `已清除「${order.customer_name}」指定外車`,
      });
      void loadData(true);
      onChanged();
    } finally {
      setAssignCarrierSaving(false);
    }
  };

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return items.filter((it) => {
      if (!kw) return true;
      const hay = `${it.customer_name} ${it.shanghua_mo_no} ${it.sku} ${it.spec_summary || ""} ${
        it.spec_note || ""
      } ${it.carrier_name || ""} ${it.carrier_plate || ""} ${it.carrier_batch_id || ""}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [items, q]);

  const pendingOrders = useMemo(
    () => groupScheduleOrders(filtered.filter((it) => it.shipping_status !== "shipped")),
    [filtered]
  );
  const shippedAllOrders = useMemo(
    () => groupScheduleOrders(filtered.filter((it) => it.shipping_status === "shipped")),
    [filtered]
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

  const activeOrder = useMemo<GroupedScheduleOrder<CarrierScheduleItem> | null>(() => {
    if (!activeOrderKey) return null;
    return (
      pendingOrders.find((o) => o.groupKey === activeOrderKey) ??
      shippedOrders.find((o) => o.groupKey === activeOrderKey) ??
      null
    );
  }, [activeOrderKey, pendingOrders, shippedOrders]);

  const toggleOrderSelect = (groupKey: string) => {
    setSelectedOrderKeys((prev) =>
      prev.includes(groupKey) ? prev.filter((x) => x !== groupKey) : [...prev, groupKey]
    );
  };

  const closeOrderModal = () => {
    setActiveOrderKey(null);
    setLinkedCarrierAccessories([]);
  };

  const openShipModal = (ids: string[], keepLinkedAccessories = false) => {
    if (!keepLinkedAccessories) {
      setLinkedCarrierAccessories([]);
    }
    setShipIds(ids);
    const matchedItems = items.filter((x) => ids.includes(x.id));
    const preName = matchedItems.map((x) => (x.carrier_name || "").trim()).find(Boolean) || "";
    const prePlate = matchedItems.map((x) => (x.carrier_plate || "").trim()).find(Boolean) || "";
    setCarrierName(preName);
    setCarrierPlate(prePlate);
    setShipNote("");
    setConfirmEmptyCarrierOpen(false);
    setShipModalOpen(true);
  };

  const resolveCarrierDisplay = useCallback(
    (ord: Pick<GroupedScheduleOrder<CarrierScheduleItem>, "carrier_name" | "carrier_plate">) => {
      const name = (ord.carrier_name || "").trim();
      const plate = (ord.carrier_plate || "").trim();
      const matchedVendor = name
        ? vendors.find((v) => v.name.trim() === name) ?? null
        : null;
      const contact = (matchedVendor?.contact_name || "").trim();
      const phone = (matchedVendor?.phone || "").trim();
      const parts = [name, contact, plate].filter(Boolean);
      return {
        hasAny: Boolean(name || plate),
        name,
        contact,
        phone,
        plate,
        summary: parts.join("/"),
      };
    },
    [vendors]
  );

  const requestConfirmShip = () => {
    if (shipIds.length === 0) return;
    if (!carrierName.trim() && !carrierPlate.trim()) {
      setConfirmEmptyCarrierOpen(true);
      return;
    }
    void executeConfirmShip();
  };

  const executeConfirmShip = async () => {
    if (shipIds.length === 0) return;
    setConfirmEmptyCarrierOpen(false);
    setSubmitting(true);
    setBanner(null);
    try {
      const res = await fetch("/api/shipping/carrier", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "ship_batch",
          ids: shipIds,
          carrier_name: carrierName.trim(),
          carrier_plate: carrierPlate.trim(),
          dispatch_note: shipNote.trim(),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; batch_id?: string };
      if (!res.ok || !json.ok) {
        setBanner({ kind: "err", text: json.error || "外車裝車結單失敗" });
        return;
      }
      // 若有勾選同 OO 單關聯配件預扣，嚴格比對單號歸屬後以單次批次請求正式扣庫結單（防跨單誤扣）
      const shippedMoSet = new Set(
        items
          .filter((x) => shipIds.includes(x.id))
          .map((x) => (x.shanghua_mo_no || "").trim().toUpperCase())
          .filter(Boolean)
      );
      const validAccessories = linkedCarrierAccessories.filter((acc) => {
        const accMo = (acc.mo_no || "").trim().toUpperCase();
        return Boolean(accMo && shippedMoSet.has(accMo));
      });
      let accShippedCount = 0;
      let accErrors: string[] = [];
      if (validAccessories.length > 0) {
        const accRes = await fetch("/api/shipping/fulfill", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "fulfill_batch",
            channel: "carrier",
            operator_name: operatorName,
            note: shipNote.trim(),
            items: validAccessories.map((acc) => ({
              source_type: "reservation" as const,
              source_id: acc.id,
              actual_qty: acc.remaining_qty,
              note: shipNote.trim() || `隨外車裝車 ${acc.mo_no || ""} 一併扣庫`,
              label: acc.spec_summary || acc.sku,
            })),
          }),
        });
        const accJson = (await accRes.json().catch(() => ({}))) as {
          ok?: boolean;
          okCount?: number;
          errors?: string[];
          error?: string;
        };
        accShippedCount = accJson.okCount ?? 0;
        accErrors = accJson.errors ?? (accRes.ok ? [] : [accJson.error || "配件扣庫失敗"]);
      }
      setShipModalOpen(false);
      closeOrderModal();
      setSelectedOrderKeys([]);
      if (accErrors.length > 0) {
        setBanner({
          kind: "err",
          text: `主體外車已裝車出貨（${shipIds.length} 項），但關聯配件有 ${accErrors.length} 項扣庫失敗（成功 ${accShippedCount} 項）：${accErrors[0]}`,
        });
      } else {
        setBanner({
          kind: "ok",
          text: `已完成外車裝車出貨（共 ${shipIds.length} 項${
            accShippedCount > 0 ? `＋配件預扣 ${accShippedCount} 項` : ""
          }${json.batch_id ? ` · ${json.batch_id}` : ""}）`,
        });
      }
      void loadData(true);
      onChanged();
    } finally {
      setSubmitting(false);
    }
  };

  const requestSwitchMethod = (
    order: GroupedScheduleOrder<CarrierScheduleItem>,
    targetMethod: "外務配送" | "客戶自取"
  ) => {
    const photoCount = Math.max(0, ...order.items.map((x) => x.photo_count ?? 0));
    if (photoCount > 0) {
      setSwitchConfirmTarget({ order, targetMethod, photoCount });
      return;
    }
    void handleSwitchMethod(order, targetMethod);
  };

  const handleSwitchMethod = async (
    order: GroupedScheduleOrder<CarrierScheduleItem>,
    targetMethod: "外務配送" | "客戶自取"
  ) => {
    setBanner(null);
    const res = await fetch("/api/shipping/carrier", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "switch_method",
        ids: order.items.map((x) => x.id),
        target_method: targetMethod,
      }),
    });
    const json = (await res.json()) as {
      ok?: boolean;
      error?: string;
      deletedPhotoCount?: number;
    };
    if (!res.ok || !json.ok) {
      setBanner({ kind: "err", text: json.error || "轉單失敗" });
      return;
    }
    setActiveOrderKey(null);
    setBanner({
      kind: "ok",
      text: `已改轉「${targetMethod}」${
        json.deletedPhotoCount ? `（並同步清除 ${json.deletedPhotoCount} 筆已上傳外車照片）` : ""
      }`,
    });
    void loadData(true);
    onChanged();
  };

  const selectedPendingIds = useMemo(
    () =>
      pendingOrders
        .filter((o) => selectedOrderKeys.includes(o.groupKey))
        .flatMap((o) => o.items.map((x) => x.id)),
    [pendingOrders, selectedOrderKeys]
  );

  const visibleOrders = subTab === "pending" ? pendingOrders : shippedOrders;

  return (
    <div className="space-y-2.5 md:space-y-3">
      {/* 頂部工具列 */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex flex-col md:flex-row md:items-center gap-2 shadow-sm md:shadow-none">
          <div className="flex items-center gap-1.5 md:contents">
            <div className="relative flex-1 min-w-0 md:min-w-[140px] md:order-2">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜尋客戶、單號、車行或規格"
                className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>

            {canOpenVendorBook && (
              <button
                type="button"
                onClick={() => {
                  setVendorSearch("");
                  setVendorModalOpen(true);
                  void loadVendors();
                }}
                className="h-8 shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)] md:order-4"
              >
                <Building2 className="h-3.5 w-3.5 text-[var(--primary)]" />
                外車檔案
              </button>
            )}

            {canExportPhotos && isPcDevice && (
              <button
                type="button"
                onClick={() => setPhotoArchiveOpen(true)}
                className="hidden lg:inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)] md:order-5"
              >
                <FolderArchive className="h-3.5 w-3.5 text-[var(--primary)]" />
                下載照片歸檔
              </button>
            )}

            {subTab === "pending" && selectedOrderKeys.length > 0 && canOperateCarrier && (
              <button
                type="button"
                disabled={!isOnline}
                onClick={() => openShipModal(selectedPendingIds)}
                className="h-8 shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-bold text-[var(--primary-foreground)] md:order-3 disabled:opacity-40"
              >
                <Truck className="h-3.5 w-3.5" />
                併車出貨 ({selectedOrderKeys.length} 單)
              </button>
            )}
          </div>

          <div className="inline-flex h-8 shrink-0 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 self-start md:order-1">
            <button
              type="button"
              onClick={() => {
                setSubTab("pending");
                setSelectedOrderKeys([]);
              }}
              className={`whitespace-nowrap inline-flex items-center rounded-md px-3 text-xs font-bold transition-colors ${
                subTab === "pending"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              待裝車出貨 ({pendingOrders.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setSubTab("shipped");
                setSelectedOrderKeys([]);
              }}
              className={`whitespace-nowrap inline-flex items-center rounded-md px-3 text-xs font-bold transition-colors ${
                subTab === "shipped"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              已裝車出廠 ({shippedAllOrders.length})
            </button>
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
          載入外車配送清單...
        </div>
      ) : visibleOrders.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
          <Truck className="h-7 w-7 opacity-40" />
          <span>{subTab === "pending" ? "目前無待裝車之外車配送製單" : "查無已裝車出廠紀錄"}</span>
        </div>
      ) : (
        <div className="space-y-2">
          {visibleOrders.map((ord) => {
            const checked = selectedOrderKeys.includes(ord.groupKey);
            const alreadyShippedCount =
              subTab === "pending" ? shippedCountByGroup.get(ord.groupKey) ?? 0 : 0;
            return (
              <div
                key={ord.groupKey}
                onClick={() => {
                  setActiveOrderKey(ord.groupKey);
                  setCheckedItemIds(ord.items.map((x) => x.id));
                  setLinkedCarrierAccessories([]);
                  setAssignCarrierName(ord.carrier_name || "");
                  setAssignCarrierPlate(ord.carrier_plate || "");
                }}
                className={`cursor-pointer rounded-xl border p-3 space-y-2 transition-colors ${
                  checked
                    ? "border-[var(--primary)] bg-[var(--site-js1-bg)]/45"
                    : "border-[var(--border)] bg-[var(--card)] hover:bg-[var(--secondary)]/35"
                }`}
              >
                {/* 上半層：依手繪排版（第1排：客戶+工程名稱 ｜ 操作人+廠區+狀態；第2排：單號 ｜ 車行/聯絡人/車牌/出廠時間） */}
                {(() => {
                  const photoCount = Math.max(
                    0,
                    ...ord.items.map((x) => Number(x.photo_count ?? 0))
                  );
                  const carrierInfo = resolveCarrierDisplay(ord);
                  const desktopRightParts =
                    subTab === "shipped"
                      ? [
                          carrierInfo.hasAny ? carrierInfo.summary : "外車：未知",
                          ord.shipped_at ? `出廠:${formatDateTimeShort(ord.shipped_at)}` : "",
                        ].filter(Boolean)
                      : [
                          carrierInfo.hasAny ? carrierInfo.summary : "",
                          `交期:${formatOrderMmDd(ord.ship_date)}`,
                        ].filter(Boolean);
                  return (
                    <div className="space-y-1 border-b border-[var(--border)]/70 pb-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          {subTab === "pending" && canOperateCarrier && (
                            <input
                              type="checkbox"
                              checked={checked}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => toggleOrderSelect(ord.groupKey)}
                              className="h-4 w-4 shrink-0 accent-[var(--primary)]"
                            />
                          )}
                          <span className="text-xs font-bold text-[var(--foreground)] truncate">
                            {ord.customer_name}
                          </span>
                          {ord.project_name && (
                            <span className="truncate text-[10.5px] font-medium text-[var(--secondary-foreground)]">
                              工程名稱：{ord.project_name}
                            </span>
                          )}
                          {alreadyShippedCount > 0 && (
                            <span className="shrink-0 rounded border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--site-js1-text)]">
                              分批裝車（已出 {alreadyShippedCount} 項，剩 {ord.items.length} 項）
                            </span>
                          )}
                        </div>

                        <div
                          className="shrink-0 flex items-center gap-1.5 whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {ord.shipped_by && subTab === "shipped" && (
                            <span className="rounded bg-[var(--primary)]/12 px-1.5 py-0.5 text-[10.5px] font-bold text-[var(--primary)]">
                              {ord.shipped_by}
                            </span>
                          )}
                          <span
                            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${getSiteBadgeClass(
                              ord.factory_codes[0] || "JS1",
                              activeSites
                            )}`}
                          >
                            {ord.factory_codes.map((c) => getSiteLabel(c, activeSites)).join("/")}
                          </span>
                          {subTab === "pending" && canOperateCarrier ? (
                            <button
                              type="button"
                              disabled={!isOnline}
                              onClick={() => openShipModal(ord.items.map((x) => x.id))}
                              className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-2.5 text-[11px] font-bold text-white disabled:opacity-40"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              裝車出貨
                            </button>
                          ) : (
                            <span className="rounded border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-2 py-0.5 text-[10px] font-bold text-[var(--success)]">
                              已出貨
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--muted-foreground)]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-mono truncate">
                            單號：{ord.shanghua_mo_no || "待補單號"}
                          </span>
                          {photoCount > 0 && (
                            <span className="shrink-0 inline-flex items-center gap-0.5 rounded bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--site-js1-text)]">
                              <Camera className="h-2.5 w-2.5" />
                              {photoCount}
                            </span>
                          )}
                        </div>

                        {/* 電腦版：完整呈現 車行名稱/聯絡人/車牌/出廠時間（無外車時顯示外車：未知） */}
                        <span className="hidden sm:inline truncate text-right font-mono text-[10.5px] text-[var(--secondary-foreground)]">
                          {desktopRightParts.join(" / ")}
                        </span>

                        {/* 手機版：外部精簡顯示時間，點擊浮窗檢視完整外車資訊 */}
                        <span className="sm:hidden shrink-0 font-mono text-[10px] whitespace-nowrap">
                          {subTab === "shipped" && ord.shipped_at
                            ? `出廠 ${formatDateTimeShort(ord.shipped_at)}`
                            : `交期 ${formatOrderMmDd(ord.ship_date)}`}
                        </span>
                      </div>
                    </div>
                  );
                })()}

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
                          {subTab === "pending" && (it.borrowed_qty ?? 0) > 0 && (
                            <span className="shrink-0 rounded border border-amber-400 bg-amber-50 px-1 py-0.5 text-[9.5px] font-bold text-amber-800">
                              被借調 {it.borrowed_qty}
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

                {subTab === "pending" && ord.total_borrowed_qty > 0 && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="flex items-center justify-between gap-2 rounded-lg border border-amber-400 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-800"
                  >
                    <span className="inline-flex items-center gap-1 min-w-0">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                      <span className="truncate">
                        尚有 {ord.total_borrowed_qty} 件被現場借調（補單製作中，裝車前請核對實品）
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

                {(ord.carrier_name || ord.carrier_plate) && (
                  <div className="rounded-md bg-[var(--background)] px-2 py-1 text-[10px] text-[var(--secondary-foreground)]">
                    {subTab === "pending" ? "指定外車：" : "外車資訊："}
                    {[ord.carrier_name, ord.carrier_plate].filter(Boolean).join(" · ")}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 外車單據詳情浮窗 */}
      <SafeFormModal
        open={Boolean(activeOrder)}
        title={subTab === "pending" ? "外車配送明細" : "已出廠外車明細"}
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
        onClose={closeOrderModal}
        footer={
          activeOrder && (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {subTab === "pending" && canOperateCarrier && (
                  <>
                    <button
                      type="button"
                      disabled={!isOnline}
                      onClick={() => requestSwitchMethod(activeOrder, "外務配送")}
                      className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-semibold hover:bg-[var(--secondary)]"
                    >
                      <ArrowRightLeft className="h-3 w-3" />
                      改轉外務
                    </button>
                    <button
                      type="button"
                      disabled={!isOnline}
                      onClick={() => requestSwitchMethod(activeOrder, "客戶自取")}
                      className="h-8 whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-semibold hover:bg-[var(--secondary)]"
                    >
                      改轉自取
                    </button>
                  </>
                )}
                {subTab === "shipped" && canUnship && (
                  <button
                    type="button"
                    disabled={!isOnline}
                    onClick={() => setUnshipTarget(activeOrder)}
                    className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--error)] bg-[var(--card)] px-2.5 text-xs font-bold text-[var(--error)] hover:bg-red-50 disabled:opacity-40"
                  >
                    <RotateCcw className="h-3 w-3" />
                    撤銷出貨（退回待裝車）
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5 ml-auto">
                {subTab === "pending" && canOperateCarrier ? (
                  <button
                    type="button"
                    disabled={!isOnline || checkedItemIds.length === 0}
                    onClick={() => openShipModal(checkedItemIds, true)}
                    className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-3.5 text-xs font-bold text-white disabled:opacity-40"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    裝車出貨 ({checkedItemIds.length})
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={closeOrderModal}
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
            {/* 生管指定外車廠商（可從已建立之外車檔案快速選取，裝車時自動帶入） */}
            {subTab === "pending" && canAssignCarrier && (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[var(--foreground)] inline-flex items-center gap-1">
                    <Truck className="h-3.5 w-3.5 text-[var(--primary)]" />
                    指定配合外車廠商
                  </span>
                  {canManageCarriers && (
                    <button
                      type="button"
                      onClick={() => openVendorForm()}
                      className="text-[11px] font-semibold text-[var(--primary)] hover:underline"
                    >
                      + 新增外車檔案
                    </button>
                  )}
                </div>

                {canOpenVendorBook && activeVendors.length > 0 && (
                  <select
                    value={
                      activeVendors.find((v) => v.name === assignCarrierName)?.id || ""
                    }
                    onChange={(e) => {
                      const picked = activeVendors.find((v) => v.id === e.target.value);
                      if (picked) {
                        setAssignCarrierName(picked.name);
                        setAssignCarrierPlate(
                          [picked.default_plate, picked.phone].filter(Boolean).join(" / ")
                        );
                      }
                    }}
                    className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-semibold"
                  >
                    <option value="">-- 從外車檔案快速選擇廠商 --</option>
                    {activeVendors.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                        {v.contact_name ? ` (${v.contact_name})` : ""}
                        {v.default_plate ? ` · ${v.default_plate}` : ""}
                      </option>
                    ))}
                  </select>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    autoComplete="off"
                    value={assignCarrierName}
                    onChange={(e) => setAssignCarrierName(e.target.value)}
                    placeholder="車行／廠商名稱"
                    className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs"
                  />
                  <input
                    type="text"
                    autoComplete="off"
                    value={assignCarrierPlate}
                    onChange={(e) => setAssignCarrierPlate(e.target.value)}
                    placeholder="車牌／司機聯絡（選填）"
                    className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={!isOnline || assignCarrierSaving}
                    onClick={() => void handleAssignCarrierToOrder(activeOrder)}
                    className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-[11px] font-bold text-[var(--primary-foreground)] disabled:opacity-40"
                  >
                    {assignCarrierSaving && <Loader2 className="h-3 w-3 animate-spin" />}
                    儲存指定外車
                  </button>
                </div>
              </div>
            )}

            {subTab === "shipped" && (() => {
              const info = resolveCarrierDisplay(activeOrder);
              return (
                <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 text-[11px]">
                  <div>
                    <span className="text-[var(--muted-foreground)]">出貨人員：</span>
                    <strong className="text-[var(--foreground)]">
                      {activeOrder.shipped_by || "-"}
                    </strong>
                  </div>
                  <div className="text-right">
                    <span className="text-[var(--muted-foreground)]">廠區：</span>
                    <strong className="font-mono text-[var(--foreground)]">
                      {activeOrder.factory_codes.map((c) => getSiteLabel(c, activeSites)).join("/")}
                    </strong>
                  </div>
                  <div className="col-span-2">
                    <span className="text-[var(--muted-foreground)]">出廠時間：</span>
                    <strong className="font-mono text-[var(--foreground)]">
                      {activeOrder.shipped_at ? formatDateTimeShort(activeOrder.shipped_at) : "-"}
                    </strong>
                  </div>
                  <div className="col-span-2 border-t border-[var(--border)]/70 pt-1.5">
                    <span className="text-[var(--muted-foreground)]">外車資訊：</span>
                    {info.hasAny ? (
                      <strong className="text-[var(--foreground)]">
                        {[info.name, info.contact, info.phone && !info.plate.includes(info.phone) ? info.phone : "", info.plate]
                          .filter(Boolean)
                          .join(" / ")}
                      </strong>
                    ) : (
                      <strong className="text-[var(--muted-foreground)]">未知</strong>
                    )}
                  </div>
                  {activeOrder.dispatch_note && (
                    <div className="col-span-2 text-[var(--secondary-foreground)]">
                      裝車備註：{activeOrder.dispatch_note}
                    </div>
                  )}
                </div>
              );
            })()}

            {subTab === "pending" && activeOrder.total_borrowed_qty > 0 && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-800">
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
                  <span>
                    欠貨黃標：此單尚有 {activeOrder.total_borrowed_qty} 件被現場借調（補單尚未完工歸還），裝車前請確認實品數量！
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

            <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--card)]">
              {activeOrder.items.map((it) => {
                const { cleanSpec } = parseProjectAndSpecText(it.spec_note, it.spec_summary);
                const isChecked = checkedItemIds.includes(it.id);
                const qty = it.main_qty + it.part_qty;
                const shippedInfo =
                  subTab === "shipped" ? parseActualShippedQty(it.dispatch_note) : null;
                const isReduced = Boolean(
                  shippedInfo && shippedInfo.actualQty !== shippedInfo.orderedQty
                );
                return (
                  <div key={it.id} className="p-2.5 flex items-center justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      {subTab === "pending" && canOperateCarrier && (
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() =>
                            setCheckedItemIds((prev) =>
                              prev.includes(it.id)
                                ? prev.filter((id) => id !== it.id)
                                : [...prev, it.id]
                            )
                          }
                          className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--primary)]"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="font-semibold text-[var(--foreground)] break-words">
                          {cleanSpec || it.sku || "-"}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[var(--muted-foreground)]">
                          <span>
                            {getSiteLabel(it.factory_code, activeSites)} · 交期 {it.ship_date} ·{" "}
                            {isReduced && shippedInfo ? (
                              <strong className="text-amber-800">
                                實出 {shippedInfo.actualQty}（原 {shippedInfo.orderedQty}）{" "}
                                {it.unit || "支"}
                              </strong>
                            ) : (
                              <strong className="text-[var(--foreground)]">
                                {qty} {it.unit || "支"}
                              </strong>
                            )}
                          </span>
                          {isReduced && (
                            <span className="rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 font-sans text-[10px] font-bold text-amber-800">
                              現場減量
                            </span>
                          )}
                          {subTab === "pending" && (it.borrowed_qty ?? 0) > 0 && (
                            <span className="rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 font-sans text-[10px] font-bold text-amber-800">
                              被借調 {it.borrowed_qty} {it.unit || "支"}（補做中）
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    {subTab === "pending" && canOperateCarrier ? (
                      <button
                        type="button"
                        onClick={() =>
                          setFulfillTarget({
                            sourceType: "schedule",
                            sourceId: it.id,
                            customerName: activeOrder.customer_name,
                            moNo: activeOrder.shanghua_mo_no || undefined,
                            sku: it.sku || "",
                            specSummary: cleanSpec || it.sku || "",
                            unit: it.unit || "支",
                            orderedQty: qty,
                            siteCode: it.factory_code,
                            dueDate: it.ship_date,
                          })
                        }
                        className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px] font-semibold hover:bg-[var(--secondary)]"
                      >
                        <Pencil className="h-3 w-3 text-[var(--primary)]" />
                        修改數量
                      </button>
                    ) : (
                      <span className="shrink-0 font-mono font-bold">
                        {isReduced && shippedInfo
                          ? `實出 ${shippedInfo.actualQty}（原 ${shippedInfo.orderedQty}）${it.unit || "支"}`
                          : `${qty} ${it.unit || "支"}`}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {(() => {
              const alreadyShippedCount =
                subTab === "pending" ? shippedCountByGroup.get(activeOrder.groupKey) ?? 0 : 0;
              const partialSelect =
                subTab === "pending" &&
                checkedItemIds.length > 0 &&
                checkedItemIds.length < activeOrder.items.length;
              if (!partialSelect && alreadyShippedCount === 0) return null;
              return (
                <div className="rounded-lg border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--site-js1-text)] space-y-0.5">
                  {alreadyShippedCount > 0 && (
                    <div>
                      ※ 此單屬於「分批裝車」：先前已出廠 {alreadyShippedCount} 項，目前尚餘{" "}
                      {activeOrder.items.length} 項待裝車。
                    </div>
                  )}
                  {partialSelect && (
                    <div>
                      ※ 本次僅勾選 {checkedItemIds.length} / {activeOrder.items.length} 項，未勾選的{" "}
                      {activeOrder.items.length - checkedItemIds.length} 項將保留於待裝車（分車趟裝載）。
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 同 OO 單號關聯配件預扣（隨外車裝車一併扣庫結單） */}
            {subTab === "pending" && canOperateCarrier && (
              <LinkedAccessoriesSection
                moNo={activeOrder.shanghua_mo_no}
                customerName={activeOrder.customer_name}
                operatorName={operatorName}
                sites={activeSites}
                isOnline={isOnline}
                onSelectionChange={setLinkedCarrierAccessories}
              />
            )}

            {/* 裝車出貨拍照與雲端分類資料夾歸檔（待裝車與已出廠皆可拍照／補拍檢視；已出廠照片僅管理者可刪） */}
            <ShipmentPhotoSection
              scheduleIds={activeOrder.items.map((x) => x.id)}
              customerName={activeOrder.customer_name}
              moNo={activeOrder.shanghua_mo_no || ""}
              shipDate={activeOrder.ship_date}
              canUpload={canOperateCarrier || canAssignCarrier}
              canDelete={
                (canOperateCarrier || canAssignCarrier) &&
                (isAdmin ||
                  (subTab !== "shipped" &&
                    !activeOrder.items.some((x) => x.shipping_status === "shipped")))
              }
              isOnline={isOnline}
              onPhotosChanged={(nextCount) => {
                const targetIds = new Set(activeOrder.items.map((x) => x.id));
                setItems((prev) => {
                  const changed = prev.some(
                    (row) => targetIds.has(row.id) && (row.photo_count ?? 0) !== nextCount
                  );
                  if (!changed) return prev;
                  return prev.map((row) =>
                    targetIds.has(row.id) ? { ...row, photo_count: nextCount } : row
                  );
                });
              }}
            />
          </div>
        )}
      </SafeFormModal>

      {/* === 外車單項修改數量（減量入庫／有庫存追加扣庫／庫存不足自動通聯通知生管課長） === */}
      <ShippingFulfillModal
        open={Boolean(fulfillTarget)}
        channel="carrier"
        target={fulfillTarget}
        sites={activeSites}
        defaultOperator={operatorName}
        isOnline={isOnline}
        onClose={() => setFulfillTarget(null)}
        onSuccess={(summary) => {
          setBanner({ kind: "ok", text: summary });
          setFulfillTarget(null);
          closeOrderModal();
          void loadData(true);
          onChanged();
        }}
      />

      {/* 外車裝車出貨彈窗 */}
      <SafeFormModal
        open={shipModalOpen}
        title={`外車裝車出貨（共 ${shipIds.length} 項）`}
        maxWidthClass="max-w-md"
        onClose={() => setShipModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setShipModalOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={requestConfirmShip}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-4 py-1.5 text-xs font-bold text-white disabled:opacity-40"
            >
              {submitting && <Loader2 className="h-3 w-3 animate-spin" />}
              確認裝車出廠
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          {(() => {
            const shipBorrowedSum = items
              .filter((x) => shipIds.includes(x.id))
              .reduce((sum, x) => sum + Math.max(0, Number(x.borrowed_qty ?? 0)), 0);
            if (shipBorrowedSum <= 0) return null;
            return (
              <div className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-800">
                ⚠️ 提醒：所選裝車單據尚有 {shipBorrowedSum} 件被現場借調（補單尚未完工歸還），請確認現場裝車實品無缺件後再結單！
              </div>
            );
          })()}
          {canOpenVendorBook && activeVendors.length > 0 && (
            <div>
              <label className="mb-1 block font-semibold">從外車檔案快選車行</label>
              <select
                value={activeVendors.find((v) => v.name === carrierName)?.id || ""}
                onChange={(e) => {
                  const picked = activeVendors.find((v) => v.id === e.target.value);
                  if (picked) {
                    setCarrierName(picked.name);
                    setCarrierPlate(
                      [picked.default_plate, picked.phone].filter(Boolean).join(" / ")
                    );
                  }
                }}
                className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-semibold"
              >
                <option value="">-- 選擇已建檔之外車廠商 --</option>
                {activeVendors.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                    {v.contact_name ? ` (${v.contact_name})` : ""}
                    {v.default_plate ? ` · ${v.default_plate}` : ""}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className="mb-1 block font-semibold">配合車行／貨運公司（選填）</label>
            <input
              type="text"
              autoComplete="off"
              value={carrierName}
              onChange={(e) => setCarrierName(e.target.value)}
              placeholder="例如：大榮貨運、張先生回頭車"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold">車牌／司機聯絡（選填）</label>
            <input
              type="text"
              autoComplete="off"
              value={carrierPlate}
              onChange={(e) => setCarrierPlate(e.target.value)}
              placeholder="例如：KLA-8888 / 09xx-xxx-xxx"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold">裝車備註（選填）</label>
            <input
              type="text"
              autoComplete="off"
              value={shipNote}
              onChange={(e) => setShipNote(e.target.value)}
              placeholder="例如：已裝車附送貨單"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>
          {shipIds.length > 0 && (() => {
            const firstMatch = items.find((x) => shipIds.includes(x.id));
            return (
              <ShipmentPhotoSection
                scheduleIds={shipIds}
                customerName={
                  shipIds.length > 1
                    ? `${firstMatch?.customer_name || "併車"}等${shipIds.length}項`
                    : firstMatch?.customer_name || "外車出貨"
                }
                moNo={firstMatch?.shanghua_mo_no || ""}
                shipDate={firstMatch?.ship_date || ""}
                canUpload={canOperateCarrier}
                isOnline={isOnline}
                onPhotosChanged={(nextCount) => {
                  const idSet = new Set(shipIds);
                  setItems((prev) => {
                    const changed = prev.some(
                      (row) => idSet.has(row.id) && (row.photo_count ?? 0) !== nextCount
                    );
                    if (!changed) return prev;
                    return prev.map((row) =>
                      idSet.has(row.id) ? { ...row, photo_count: nextCount } : row
                    );
                  });
                }}
              />
            );
          })()}
        </div>
      </SafeFormModal>

      {/* === 外車廠商檔案庫彈窗（權限控管：觀看 / 建立與編輯） === */}
      <SafeFormModal
        open={vendorModalOpen}
        title={`外車廠商檔案 (${vendors.length})`}
        subtitle={canManageCarriers ? "可瀏覽、新增、修改與停用配合外車廠商" : "僅供觀看與選用配合外車廠商"}
        maxWidthClass="max-w-xl"
        closeOnBackdropClick={true}
        onClose={() => setVendorModalOpen(false)}
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <div>
              {canManageCarriers && (
                <button
                  type="button"
                  onClick={() => openVendorForm()}
                  className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-bold text-[var(--primary-foreground)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  新增外車廠商
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setVendorModalOpen(false)}
              className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs"
            >
              關閉
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          {vendorsMigrationRequired && (
            <div className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
              尚未建立外車廠商資料表，請先於 Supabase SQL Editor 執行{" "}
              <code>supabase/migrations/016_carrier_vendors_and_photos.sql</code>。
            </div>
          )}

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              type="text"
              value={vendorSearch}
              onChange={(e) => setVendorSearch(e.target.value)}
              placeholder="搜尋車行名稱、聯絡人、電話或車牌"
              className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs"
            />
          </div>

          {filteredVendors.length === 0 ? (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] py-10 text-center text-xs text-[var(--muted-foreground)]">
              尚未建立外車廠商檔案
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--card)] max-h-[55vh] overflow-y-auto scrollbar-thin">
              {filteredVendors.map((v) => (
                <div
                  key={v.id}
                  className={`p-3 flex items-start justify-between gap-2 ${
                    v.is_active ? "" : "opacity-55"
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-bold text-[var(--foreground)]">{v.name}</span>
                      {!v.is_active && (
                        <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)]">
                          已停用
                        </span>
                      )}
                      {v.default_plate && (
                        <span className="rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                          {v.default_plate}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted-foreground)]">
                      {v.contact_name && <span>聯絡人：{v.contact_name}</span>}
                      {parseVendorPhones(v.phone).map((ph, phIdx) =>
                        isPhoneDevice ? (
                          <a
                            key={`${v.id}_ph_${phIdx}`}
                            href={formatDialHref(ph)}
                            className="inline-flex items-center gap-0.5 font-mono font-semibold text-[var(--primary)] hover:underline"
                          >
                            <Phone className="h-2.5 w-2.5" />
                            {ph}
                          </a>
                        ) : (
                          <span
                            key={`${v.id}_ph_${phIdx}`}
                            className="inline-flex items-center gap-0.5 font-mono font-semibold text-[var(--foreground)] select-text"
                          >
                            <Phone className="h-2.5 w-2.5 text-[var(--muted-foreground)]" />
                            {ph}
                          </span>
                        )
                      )}
                    </div>
                    {v.note && (
                      <div className="text-[11px] text-[var(--secondary-foreground)] break-words">
                        備註：{v.note}
                      </div>
                    )}
                  </div>

                  {canManageCarriers && (
                    <div className="shrink-0 flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openVendorForm(v)}
                        className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px] font-semibold hover:bg-[var(--secondary)]"
                      >
                        編輯
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleVendorActive(v)}
                        className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                      >
                        {v.is_active ? "停用" : "啟用"}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </SafeFormModal>

      {/* === 新增／編輯外車廠商表單 === */}
      <SafeFormModal
        open={vendorFormOpen}
        title={editingVendor ? "編輯外車廠商檔案" : "新增外車廠商檔案"}
        maxWidthClass="max-w-md"
        isDirty={isVendorDirty}
        onClose={() => setVendorFormOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setVendorFormOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={vSaving || !vName.trim()}
              onClick={() => void handleSaveVendor()}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {vSaving && <Loader2 className="h-3 w-3 animate-spin" />}
              儲存外車檔案
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block font-semibold">外車廠商／車行名稱（必填）</label>
            <input
              type="text"
              autoComplete="off"
              value={vName}
              onChange={(e) => setVName(e.target.value)}
              placeholder="例如：大榮貨運、張先生回頭車"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block font-semibold">聯絡人／司機</label>
              <input
                type="text"
                autoComplete="off"
                value={vContact}
                onChange={(e) => setVContact(e.target.value)}
                placeholder="例如：張司機"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">常用車牌（選填）</label>
              <input
                type="text"
                autoComplete="off"
                value={vPlate}
                onChange={(e) => setVPlate(e.target.value)}
                placeholder="例如：KLA-8888"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 font-mono text-xs"
              />
            </div>
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="font-semibold">聯絡電話</label>
              <button
                type="button"
                onClick={() => setVPhones((prev) => [...prev, ""])}
                title="新增一組聯絡電話"
                aria-label="新增聯絡電話"
                className="inline-flex h-6 items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--card)] px-2 text-[11px] font-bold text-[var(--primary)] hover:bg-[var(--secondary)]"
              >
                <Plus className="h-3 w-3" />
                新增電話
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {vPhones.map((ph, idx) => (
                <div key={`vphone_${idx}`} className="relative flex items-center">
                  <input
                    type="tel"
                    autoComplete="off"
                    value={ph}
                    onChange={(e) => {
                      const val = e.target.value;
                      setVPhones((prev) => prev.map((item, i) => (i === idx ? val : item)));
                    }}
                    placeholder={idx === 0 ? "09xx-xxx-xxx" : "第二支電話／市話"}
                    className={`w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-2 pl-2.5 font-mono text-xs ${
                      vPhones.length > 1 ? "pr-7" : "pr-2.5"
                    }`}
                  />
                  {vPhones.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        setVPhones((prev) => prev.filter((_, i) => i !== idx))
                      }
                      aria-label="移除此電話"
                      className="absolute right-1.5 rounded p-0.5 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--error)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
          <div>
            <label className="mb-1 block font-semibold">備註（選填）</label>
            <textarea
              rows={2}
              value={vNote}
              onChange={(e) => setVNote(e.target.value)}
              placeholder="例如：專跑北部、需前一天預約、含尾門"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>
          {vError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {vError}
            </div>
          )}
        </div>
      </SafeFormModal>

      {/* === 授權下載外車拍照分類歸檔 (ZIP + Excel 清冊) === */}
      <SafeFormModal
        open={photoArchiveOpen}
        title="外車出貨照片 · 分類建檔下載"
        subtitle="下載解壓縮即自動依「年月 / 日期_客戶_單號」分類建檔並附 Excel 清冊"
        maxWidthClass="max-w-xl"
        closeOnBackdropClick={true}
        onClose={() => setPhotoArchiveOpen(false)}
        footer={
          <button
            type="button"
            onClick={() => setPhotoArchiveOpen(false)}
            className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs"
          >
            關閉
          </button>
        }
      >
        {photoArchiveOpen && <CarrierPhotoArchiveSection isAdmin={false} embeddedCard={false} />}
      </SafeFormModal>

      {/* === 轉單刪除已上傳照片防呆二次確認 === */}
      <NoticeDialog
        open={Boolean(switchConfirmTarget)}
        mode="confirm"
        title="貼心提醒 · 同步清除外車照片"
        danger
        message={
          switchConfirmTarget
            ? `「${switchConfirmTarget.order.customer_name}」目前已上傳 ${switchConfirmTarget.photoCount} 張外車裝車照。\n\n改轉為「${switchConfirmTarget.targetMethod}」時，系統將同步取消並刪除雲端已上傳的外車照片（若屬併車共用照片則不影響他單），確定要轉單嗎？`
            : ""
        }
        confirmText={`確認改轉${switchConfirmTarget?.targetMethod || ""}`}
        cancelText="取消"
        onConfirm={() => {
          if (!switchConfirmTarget) return;
          const { order, targetMethod } = switchConfirmTarget;
          setSwitchConfirmTarget(null);
          void handleSwitchMethod(order, targetMethod);
        }}
        onCancel={() => setSwitchConfirmTarget(null)}
      />

      {/* === 未填外車資訊二次提醒確認 === */}
      <NoticeDialog
        open={confirmEmptyCarrierOpen}
        mode="confirm"
        title="貼心提醒"
        message="尚未選擇或輸入任何外車資訊（車行／車牌），確定不填入外車資訊並直接完成裝車出廠嗎？（已裝車出廠紀錄之外車欄位將顯示為「未知」）"
        confirmText="不填直接出廠"
        cancelText="返回填寫"
        onConfirm={() => void executeConfirmShip()}
        onCancel={() => setConfirmEmptyCarrierOpen(false)}
      />

      {/* === 撤銷外車裝車出貨 === */}
      <NoticeDialog
        open={Boolean(unshipTarget)}
        mode="prompt"
        title="貼心提醒"
        danger
        message={`確定要撤銷「${unshipTarget?.customer_name || ""} · ${
          unshipTarget?.shanghua_mo_no || "待補單號"
        }」的裝車出廠結單狀態並退回「待裝車出貨」嗎？（相關減量回庫或追加扣庫帳務將一併沖銷還原）`}
        placeholder="請輸入撤銷出貨原因（必填，如誤點裝車出廠）"
        requiredInput
        confirmText="確認撤銷出貨"
        cancelText="取消"
        onConfirm={(val) => void handleConfirmUnship(val)}
        onCancel={() => setUnshipTarget(null)}
      />
    </div>
  );
}
