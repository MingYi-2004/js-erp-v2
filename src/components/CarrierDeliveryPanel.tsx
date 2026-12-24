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
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { NoticeDialog } from "@/components/NoticeDialog";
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
  groupScheduleOrders,
  parseActualShippedQty,
  parseProjectAndSpecText,
  type GroupedScheduleOrder,
} from "@/lib/orderGrouping";
import {
  DEFAULT_SITES,
  getSiteBadgeClass,
  getSiteLabel,
  type ProductionScheduleItem,
  type SiteItem,
} from "@/types/erp";

interface CarrierScheduleItem extends ProductionScheduleItem {
  photo_count?: number;
}

interface CarrierDeliveryPanelProps {
  sites: SiteItem[];
  canOperateCarrier: boolean;
  canUnship?: boolean;
  operatorName?: string;
  isOnline: boolean;
  refreshSignal: number;
  onChanged: () => void;
  onJumpToBorrowedRepay?: (sourceIds: string[]) => void;
}

function formatDateTimeShort(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(
    2,
    "0"
  )} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function CarrierDeliveryPanel({
  sites,
  canOperateCarrier,
  canUnship = false,
  operatorName = "",
  isOnline,
  refreshSignal,
  onChanged,
  onJumpToBorrowedRepay,
}: CarrierDeliveryPanelProps) {
  const activeSites = sites.length > 0 ? sites : DEFAULT_SITES;
  const [subTab, setSubTab] = useState<"pending" | "shipped">("pending");
  const [historyPeriod, setHistoryPeriod] = useState<HistoryPeriodState>(createDefaultHistoryPeriod);
  const [items, setItems] = useState<CarrierScheduleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const hasLoadedRef = useRef(false);
  const [q, setQ] = useState("");
  const [selectedOrderKeys, setSelectedOrderKeys] = useState<string[]>([]);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // 單據核對浮窗（支援逐項勾選 ＋ 修改數量追加減／缺貨通知生管課長）
  const [activeOrderKey, setActiveOrderKey] = useState<string | null>(null);
  const [checkedItemIds, setCheckedItemIds] = useState<string[]>([]);
  const [fulfillTarget, setFulfillTarget] = useState<FulfillTarget | null>(null);

  // 併車裝車出貨彈窗
  const [shipModalOpen, setShipModalOpen] = useState(false);
  const [shipIds, setShipIds] = useState<string[]>([]);
  const [carrierName, setCarrierName] = useState("");
  const [carrierPlate, setCarrierPlate] = useState("");
  const [shipNote, setShipNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [unshipTarget, setUnshipTarget] = useState<GroupedScheduleOrder<CarrierScheduleItem> | null>(null);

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

  const loadData = useCallback(async (silent = false) => {
    const showSpinner = !silent && !hasLoadedRef.current;
    if (showSpinner) setLoading(true);
    try {
      const res = await fetch("/api/shipping/carrier", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as { items?: CarrierScheduleItem[] };
      setItems(json.items ?? []);
      hasLoadedRef.current = true;
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData(hasLoadedRef.current);
  }, [loadData, refreshSignal]);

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

  const openShipModal = (ids: string[]) => {
    setShipIds(ids);
    setCarrierName("");
    setCarrierPlate("");
    setShipNote("");
    setShipModalOpen(true);
  };

  const handleConfirmShip = async () => {
    if (shipIds.length === 0) return;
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
      setShipModalOpen(false);
      setActiveOrderKey(null);
      setSelectedOrderKeys([]);
      setBanner({
        kind: "ok",
        text: `已完成外車裝車出貨（共 ${shipIds.length} 項${json.batch_id ? ` · ${json.batch_id}` : ""}）`,
      });
      void loadData(true);
      onChanged();
    } finally {
      setSubmitting(false);
    }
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
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) {
      setBanner({ kind: "err", text: json.error || "轉單失敗" });
      return;
    }
    setActiveOrderKey(null);
    setBanner({ kind: "ok", text: `已改轉「${targetMethod}」` });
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
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex flex-col md:flex-row md:flex-wrap md:items-center gap-2 shadow-sm md:shadow-none">
          <div className="flex items-center gap-1.5 md:contents">
            <div className="relative flex-1 min-w-0 md:min-w-[160px] md:order-2">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜尋客戶、單號、車行或規格"
                className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>

            {subTab === "pending" && selectedOrderKeys.length > 0 && canOperateCarrier && (
              <button
                type="button"
                disabled={!isOnline}
                onClick={() => openShipModal(selectedPendingIds)}
                className="h-8 shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-bold text-[var(--primary-foreground)] md:order-3 md:ml-auto disabled:opacity-40"
              >
                <Truck className="h-3.5 w-3.5" />
                併車出貨 ({selectedOrderKeys.length} 單)
              </button>
            )}
          </div>

          <div className="inline-flex h-8 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 self-start md:order-1">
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
                }}
                className={`cursor-pointer rounded-xl border p-3 space-y-2 transition-colors ${
                  checked
                    ? "border-[var(--primary)] bg-[var(--site-js1-bg)]/45"
                    : "border-[var(--border)] bg-[var(--card)] hover:bg-[var(--secondary)]/35"
                }`}
              >
                {/* 上半層：單據抬頭 */}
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
                      {alreadyShippedCount > 0 && (
                        <span className="shrink-0 rounded border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--site-js1-text)]">
                          分批裝車（已出 {alreadyShippedCount} 項，剩 {ord.items.length} 項）
                        </span>
                      )}
                      {ord.project_name && (
                        <span className="truncate text-[10px] font-medium text-[var(--secondary-foreground)]">
                          工程：{ord.project_name}
                        </span>
                      )}
                    </div>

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
                          已出廠
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--muted-foreground)]">
                    <span className="truncate">單號：{ord.shanghua_mo_no || "待補單號"}</span>
                    <div className="shrink-0 flex items-center gap-1.5 whitespace-nowrap">
                      {ord.shipped_by && subTab === "shipped" && (
                        <span className="rounded bg-[var(--primary)]/12 px-1.5 py-0.5 font-sans text-[10px] font-bold text-[var(--primary)]">
                          {ord.shipped_by}
                        </span>
                      )}
                      {ord.carrier_batch_id && (
                        <span className="rounded bg-[var(--secondary)] px-1 py-0 text-[9.5px] font-semibold">
                          {ord.carrier_batch_id}
                        </span>
                      )}
                      <span>
                        {subTab === "shipped" && ord.shipped_at
                          ? `出廠 ${formatDateTimeShort(ord.shipped_at)}`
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
                    外車資訊：{[ord.carrier_name, ord.carrier_plate].filter(Boolean).join(" · ")}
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
              } · ${activeOrder.shanghua_mo_no || "待補單號"}`
            : undefined
        }
        maxWidthClass="max-w-lg"
        closeOnBackdropClick={true}
        onClose={() => setActiveOrderKey(null)}
        footer={
          activeOrder && (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {subTab === "pending" && canOperateCarrier && (
                  <>
                    <button
                      type="button"
                      disabled={!isOnline}
                      onClick={() => void handleSwitchMethod(activeOrder, "外務配送")}
                      className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-xs font-semibold hover:bg-[var(--secondary)]"
                    >
                      <ArrowRightLeft className="h-3 w-3" />
                      改轉外務
                    </button>
                    <button
                      type="button"
                      disabled={!isOnline}
                      onClick={() => void handleSwitchMethod(activeOrder, "客戶自取")}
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
                    onClick={() => openShipModal(checkedItemIds)}
                    className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-3.5 text-xs font-bold text-white disabled:opacity-40"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    裝車出貨 ({checkedItemIds.length})
                  </button>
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
          setActiveOrderKey(null);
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
              onClick={() => void handleConfirmShip()}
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
          <div>
            <label className="mb-1 block font-semibold">配合車行／貨運公司（選填）</label>
            <input
              type="text"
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
              value={shipNote}
              onChange={(e) => setShipNote(e.target.value)}
              placeholder="例如：已裝車附送貨單"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>
        </div>
      </SafeFormModal>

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
