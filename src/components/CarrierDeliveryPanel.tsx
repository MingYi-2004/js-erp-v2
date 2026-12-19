"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Truck,
  CheckCircle2,
  Loader2,
  Camera,
  ArrowRightLeft,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import {
  createDefaultHistoryPeriod,
  HistoryPeriodFilter,
  isDateInHistoryPeriod,
  type HistoryPeriodState,
} from "@/components/HistoryPeriodFilter";
import {
  DEFAULT_SITES,
  getSiteBadgeClass,
  type ProductionScheduleItem,
  type SiteItem,
} from "@/types/erp";

interface CarrierScheduleItem extends ProductionScheduleItem {
  photo_count?: number;
}

interface CarrierDeliveryPanelProps {
  sites: SiteItem[];
  canOperateCarrier: boolean;
  isOnline: boolean;
  refreshSignal: number;
  onChanged: () => void;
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
  isOnline,
  refreshSignal,
  onChanged,
}: CarrierDeliveryPanelProps) {
  const activeSites = sites.length > 0 ? sites : DEFAULT_SITES;
  const [subTab, setSubTab] = useState<"pending" | "shipped">("pending");
  const [historyPeriod, setHistoryPeriod] = useState<HistoryPeriodState>(createDefaultHistoryPeriod);
  const [items, setItems] = useState<CarrierScheduleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const hasLoadedRef = useRef(false);
  const [q, setQ] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // 併車裝車出貨彈窗
  const [shipModalOpen, setShipModalOpen] = useState(false);
  const [shipIds, setShipIds] = useState<string[]>([]);
  const [carrierName, setCarrierName] = useState("");
  const [carrierPlate, setCarrierPlate] = useState("");
  const [shipNote, setShipNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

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
        it.carrier_name || ""
      } ${it.carrier_plate || ""} ${it.carrier_batch_id || ""}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [items, q]);

  const pendingItems = useMemo(
    () => filtered.filter((it) => it.shipping_status !== "shipped"),
    [filtered]
  );
  const shippedAll = useMemo(
    () => filtered.filter((it) => it.shipping_status === "shipped"),
    [filtered]
  );
  const shippedItems = useMemo(
    () =>
      shippedAll.filter((it) =>
        isDateInHistoryPeriod(it.shipped_at || it.ship_date, historyPeriod)
      ),
    [shippedAll, historyPeriod]
  );

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const openShipModal = (ids: string[]) => {
    setShipIds(ids);
    setCarrierName("");
    setCarrierPlate("");
    setShipNote("");
    setShipModalOpen(true);
  };

  const handleConfirmShipBatch = async () => {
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
      const json = (await res.json()) as { ok?: boolean; batchId?: string; error?: string };
      if (!res.ok || !json.ok) {
        setBanner({ kind: "err", text: json.error || "裝車出貨結單失敗" });
        return;
      }
      setShipModalOpen(false);
      setSelectedIds([]);
      setBanner({
        kind: "ok",
        text: `已完成 ${shipIds.length} 筆外車裝車出貨結單${json.batchId ? `（車次 ${json.batchId}）` : ""}`,
      });
      void loadData(true);
      onChanged();
    } finally {
      setSubmitting(false);
    }
  };

  const handleSwitchMethod = async (id: string, target: "外務配送" | "客戶自取") => {
    setBanner(null);
    const res = await fetch("/api/shipping/carrier", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "switch_method", ids: [id], target_method: target }),
    });
    if (res.ok) {
      setBanner({ kind: "ok", text: `已改轉為「${target}」` });
      void loadData(true);
      onChanged();
    }
  };

  const renderList = (rows: CarrierScheduleItem[], isHistory: boolean) => (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
      {rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
          <Truck className="h-7 w-7 opacity-40" />
          <span>{isHistory ? "尚無外車已出貨紀錄" : "目前無已完工待裝車之外車（回頭車）製單"}</span>
        </div>
      ) : (
        <div className="divide-y divide-[var(--border)]">
          {rows.map((it) => {
            const totalQty = it.main_qty + it.part_qty;
            const checked = selectedIds.includes(it.id);
            const photoCount = it.photo_count ?? 0;
            return (
              <div
                key={it.id}
                className={`p-3 space-y-2 text-xs transition-colors ${
                  checked ? "bg-[var(--site-js1-bg)]/50" : "hover:bg-[var(--secondary)]/30"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0 flex-1">
                    {!isHistory && canOperateCarrier && (
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelect(it.id)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--primary)]"
                      />
                    )}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${getSiteBadgeClass(
                            it.factory_code,
                            activeSites
                          )}`}
                        >
                          {it.factory_code}
                        </span>
                        <span className="text-xs font-bold text-[var(--foreground)]">
                          {it.customer_name}
                        </span>
                        <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                          {it.shanghua_mo_no || "待補單號"}
                        </span>
                        {it.carrier_batch_id && (
                          <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--foreground)]">
                            {it.carrier_batch_id}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-semibold text-[var(--foreground)] break-words">
                        {it.spec_summary || it.spec_note || it.sku}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-[var(--muted-foreground)]">
                        <span>
                          數量 <strong className="text-[var(--foreground)]">{totalQty}</strong>{" "}
                          {it.unit || "支"}
                        </span>
                        <span>· 預交 {it.ship_date}</span>
                        {isHistory && it.shipped_at && (
                          <span className="text-[var(--success)] font-semibold">
                            · 裝車出貨 {formatDateTimeShort(it.shipped_at)} ({it.shipped_by})
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {!isHistory && canOperateCarrier && (
                    <div className="shrink-0 flex flex-wrap items-center justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={!isOnline}
                        onClick={() => openShipModal([it.id])}
                        className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        裝車出貨
                      </button>
                      <button
                        type="button"
                        disabled={!isOnline}
                        onClick={() => void handleSwitchMethod(it.id, "外務配送")}
                        title="臨時改由公司外務配送"
                        className="whitespace-nowrap inline-flex items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-[10.5px] font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                      >
                        <ArrowRightLeft className="h-3 w-3" />
                        改外務
                      </button>
                    </div>
                  )}
                </div>

                {/* 車行資訊 ＋ 出貨單照片歸檔預留區（第二階段 Gemini API 掃描配單） */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--background)] px-2.5 py-1.5 text-[10.5px] text-[var(--muted-foreground)]">
                  <div className="truncate">
                    {it.carrier_name || it.carrier_plate ? (
                      <span>
                        外車：{it.carrier_name || "-"}
                        {it.carrier_plate ? ` · ${it.carrier_plate}` : ""}
                        {it.dispatch_note ? ` · ${it.dispatch_note}` : ""}
                      </span>
                    ) : (
                      <span>回頭車／貨運裝車結單（免現場追加減）</span>
                    )}
                  </div>
                  <span className="shrink-0 inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 font-mono text-[10px]">
                    <Camera className="h-3 w-3 text-[var(--primary)]" />
                    出貨單照片 {photoCount} 張（待串接拍照對單）
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-2.5 md:space-y-3">
      {/* 頂部工具列 */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex flex-col md:flex-row md:flex-wrap md:items-center gap-2 shadow-sm md:shadow-none">
          <div className="flex items-center gap-1.5 md:contents">
            <div className="relative flex-1 min-w-0 md:min-w-[180px] md:order-2">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜尋客戶、單號、車行或車牌"
                className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>

            {subTab === "pending" && canOperateCarrier && selectedIds.length > 0 && (
              <button
                type="button"
                onClick={() => openShipModal(selectedIds)}
                className="shrink-0 h-8 md:ml-auto whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 md:px-3 text-xs font-semibold text-[var(--primary-foreground)] md:order-4"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                併車出貨 ({selectedIds.length})
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-1.5 md:contents">
            <div className="inline-flex h-8 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 md:order-1">
              <button
                type="button"
                onClick={() => {
                  setSubTab("pending");
                  setSelectedIds([]);
                }}
                className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 md:px-3 text-xs font-bold transition-colors ${
                  subTab === "pending"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                待裝車 ({pendingItems.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setSubTab("shipped");
                  setSelectedIds([]);
                }}
                className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 md:px-3 text-xs font-bold transition-colors ${
                  subTab === "shipped"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                已出貨紀錄 ({shippedAll.length})
              </button>
            </div>
          </div>
        </div>
      </div>

      {banner && (
        <div
          className={`rounded-xl border px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5 ${
            banner.kind === "ok"
              ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--success)]"
              : "border-[var(--error)] bg-red-50 text-[var(--error)]"
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          <span>{banner.text}</span>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--card)] py-14 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          載入外車配送清單...
        </div>
      ) : subTab === "pending" ? (
        renderList(pendingItems, false)
      ) : (
        <div className="space-y-2.5">
          <HistoryPeriodFilter
            value={historyPeriod}
            onChange={setHistoryPeriod}
            totalCount={shippedAll.length}
            visibleCount={shippedItems.length}
          />
          {renderList(shippedItems, true)}
        </div>
      )}

      {/* 外車裝車出貨結單彈窗（支援多單併車） */}
      <SafeFormModal
        open={shipModalOpen}
        title={shipIds.length > 1 ? `外車併車裝車出貨（共 ${shipIds.length} 單）` : "外車裝車出貨結單"}
        onClose={() => setShipModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setShipModalOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-2 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submitting || !isOnline}
              onClick={() => void handleConfirmShipBatch()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-4 py-2 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              確認裝車出貨結單
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">貨運／回頭車行（選填）</label>
              <input
                type="text"
                value={carrierName}
                onChange={(e) => setCarrierName(e.target.value)}
                placeholder="例如：大榮、新竹、王司機回頭車"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">車牌／司機電話（選填）</label>
              <input
                type="text"
                value={carrierPlate}
                onChange={(e) => setCarrierPlate(e.target.value)}
                placeholder="例如：ABC-1234 / 09xx"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block font-semibold">裝車件數／備註（選填）</label>
            <input
              type="text"
              value={shipNote}
              onChange={(e) => setShipNote(e.target.value)}
              placeholder="例如：共 8 捆、已點交司機簽收"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>
          <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-[11px] text-[var(--muted-foreground)] flex items-center gap-1.5">
            <Camera className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
            <span>出貨單拍照自動配單歸檔（Gemini API）將於下一階段直接整合於本頁。</span>
          </div>
        </div>
      </SafeFormModal>
    </div>
  );
}
