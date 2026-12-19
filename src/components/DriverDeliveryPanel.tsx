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
  MapPin,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { NoticeDialog } from "@/components/NoticeDialog";
import { ShippingFulfillModal, type FulfillTarget } from "@/components/ShippingFulfillModal";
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

type DriverSubTab = "assigned" | "unassigned" | "shipped";

interface DriverDeliveryPanelProps {
  sites: SiteItem[];
  canDispatch: boolean;
  canDriver: boolean;
  operatorName: string;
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

export function DriverDeliveryPanel({
  sites,
  canDispatch,
  canDriver,
  operatorName,
  isOnline,
  refreshSignal,
  onChanged,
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
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // 行政批次派單彈窗
  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [assignIds, setAssignIds] = useState<string[]>([]);
  const [assignDriver, setAssignDriver] = useState("");
  const [assignNote, setAssignNote] = useState("");
  const [assignSaving, setAssignSaving] = useState(false);

  // 配送異常回報彈窗
  const [issueTarget, setIssueTarget] = useState<ProductionScheduleItem | null>(null);

  // 完成配送（含 4 種現場追加減與借調補單）
  const [fulfillTarget, setFulfillTarget] = useState<FulfillTarget | null>(null);

  // 已派單批次完成配送彈窗（同客戶／多品項一次結單）
  const [batchDeliverOpen, setBatchDeliverOpen] = useState(false);
  const [batchDeliverNote, setBatchDeliverNote] = useState("");
  const [batchDeliverBusy, setBatchDeliverBusy] = useState(false);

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
      if (driverFilter && it.assigned_driver !== driverFilter && it.shipped_by !== driverFilter) {
        return false;
      }
      if (!kw) return true;
      const hay = `${it.customer_name} ${it.shanghua_mo_no} ${it.sku} ${it.spec_summary || ""} ${
        it.spec_note || ""
      } ${it.assigned_driver || ""} ${it.dispatch_note || ""}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [items, q, driverFilter]);

  const assignedItems = useMemo(
    () => filteredAll.filter((it) => it.shipping_status === "dispatched"),
    [filteredAll]
  );
  const selectedAssignedItems = useMemo(
    () => assignedItems.filter((it) => selectedIds.includes(it.id)),
    [assignedItems, selectedIds]
  );

  const handleBatchDeliver = async () => {
    if (selectedAssignedItems.length === 0) return;
    setBatchDeliverBusy(true);
    setBanner(null);
    let okCount = 0;
    const errs: string[] = [];
    try {
      for (const it of selectedAssignedItems) {
        const res = await fetch("/api/shipping/fulfill", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "fulfill",
            channel: "driver",
            source_type: "schedule",
            source_id: it.id,
            operator_name: operatorName,
            note: batchDeliverNote.trim(),
            actual_qty: Math.max(1, it.main_qty + it.part_qty),
            adj_mode: "none",
          }),
        });
        const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (res.ok && json.ok) okCount += 1;
        else errs.push(`${it.customer_name} ${it.sku || ""}: ${json.error || "失敗"}`);
      }
      setBatchDeliverOpen(false);
      setBatchDeliverNote("");
      setSelectedIds([]);
      if (errs.length === 0) {
        setBanner({ kind: "ok", text: `已完成批次配送結單共 ${okCount} 筆` });
      } else {
        setBanner({
          kind: "err",
          text: `成功 ${okCount} 筆，失敗 ${errs.length} 筆：${errs[0]}`,
        });
      }
      void loadData(true);
      onChanged();
    } finally {
      setBatchDeliverBusy(false);
    }
  };
  const unassignedItems = useMemo(
    () => filteredAll.filter((it) => it.shipping_status === "ready_dispatch"),
    [filteredAll]
  );
  const shippedAll = useMemo(
    () => filteredAll.filter((it) => it.shipping_status === "shipped"),
    [filteredAll]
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

  const openAssignModal = (ids: string[], prefillDriver = "", prefillNote = "") => {
    setAssignIds(ids);
    setAssignDriver(prefillDriver || drivers[0] || "");
    setAssignNote(prefillNote);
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
          driver_name: assignDriver,
          dispatch_note: assignNote.trim(),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setBanner({ kind: "err", text: json.error || "派單失敗" });
        return;
      }
      setAssignModalOpen(false);
      setSelectedIds([]);
      setBanner({ kind: "ok", text: `已派單 ${assignIds.length} 筆給「${assignDriver}」` });
      void loadData(true);
      onChanged();
    } finally {
      setAssignSaving(false);
    }
  };

  const handleClaim = async (ids: string[]) => {
    if (ids.length === 0) return;
    setBusyId(ids[0]);
    setBanner(null);
    try {
      const res = await fetch("/api/shipping/dispatch", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "claim", ids }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setBanner({ kind: "err", text: json.error || "認領失敗" });
        return;
      }
      setSelectedIds([]);
      setBanner({ kind: "ok", text: `已認領 ${ids.length} 筆配送單，已移至「已派單」` });
      setSubTab("assigned");
      void loadData(true);
      onChanged();
    } finally {
      setBusyId(null);
    }
  };

  const handleUnassign = async (id: string) => {
    setBusyId(id);
    setBanner(null);
    try {
      const res = await fetch("/api/shipping/dispatch", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unassign", id }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setBanner({ kind: "err", text: json.error || "退回失敗" });
        return;
      }
      setBanner({ kind: "ok", text: "已退回至「未派單」" });
      void loadData(true);
      onChanged();
    } finally {
      setBusyId(null);
    }
  };

  const handleReportIssue = async (reason?: string) => {
    if (!issueTarget) return;
    const trimmed = (reason || "").trim();
    if (!trimmed) return;
    const targetId = issueTarget.id;
    setIssueTarget(null);
    setBusyId(targetId);
    try {
      const res = await fetch("/api/shipping/dispatch", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "report_issue", id: targetId, delivery_issue: trimmed }),
      });
      if (res.ok) {
        setBanner({ kind: "ok", text: "已回報配送異常，行政端將即時看到提醒" });
        void loadData(true);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleClearIssue = async (id: string) => {
    setBusyId(id);
    try {
      const res = await fetch("/api/shipping/dispatch", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "clear_issue", id }),
      });
      if (res.ok) void loadData(true);
    } finally {
      setBusyId(null);
    }
  };

  const openDeliverModal = (it: ProductionScheduleItem) => {
    setFulfillTarget({
      sourceType: "schedule",
      sourceId: it.id,
      customerName: it.customer_name,
      moNo: it.shanghua_mo_no || undefined,
      sku: it.sku || "",
      specSummary: it.spec_summary || it.spec_note || it.sku || "",
      unit: it.unit || "支",
      orderedQty: Math.max(1, it.main_qty + it.part_qty),
      siteCode: it.factory_code,
      dueDate: it.ship_date,
    });
  };

  const renderCardList = (rows: ProductionScheduleItem[], mode: DriverSubTab) => (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
      {rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
          <Truck className="h-7 w-7 opacity-40" />
          <span>
            {mode === "assigned"
              ? "目前無已派單待送貨物"
              : mode === "unassigned"
              ? "目前無已完工待派單之外務製單"
              : "查無已送達紀錄"}
          </span>
        </div>
      ) : (
        <div className="divide-y divide-[var(--border)]">
          {rows.map((it) => {
            const totalQty = it.main_qty + it.part_qty;
            const checked = selectedIds.includes(it.id);
            const busy = busyId === it.id;
            return (
              <div
                key={it.id}
                className={`p-3 space-y-2 text-xs transition-colors ${
                  checked ? "bg-[var(--site-js1-bg)]/50" : "hover:bg-[var(--secondary)]/30"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0 flex-1">
                    {(mode === "unassigned" || mode === "assigned") && (canDispatch || canDriver) && (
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
                        {it.assigned_driver && mode !== "unassigned" && (
                          <span className="rounded-full bg-[var(--primary)]/12 px-2 py-0.5 text-[10px] font-bold text-[var(--primary)]">
                            外務：{it.assigned_driver}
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
                        {mode === "shipped" && it.shipped_at && (
                          <span className="text-[var(--success)] font-semibold">
                            · 已送達 {formatDateTimeShort(it.shipped_at)} ({it.shipped_by})
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* 右側操作按鈕 */}
                  <div className="shrink-0 flex flex-wrap items-center justify-end gap-1.5">
                    {mode === "unassigned" && (
                      <>
                        {canDispatch && (
                          <button
                            type="button"
                            disabled={!isOnline || busy}
                            onClick={() => openAssignModal([it.id])}
                            className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
                          >
                            <UserPlus className="h-3 w-3" />
                            派單
                          </button>
                        )}
                        {canDriver && (
                          <button
                            type="button"
                            disabled={!isOnline || busy}
                            onClick={() => void handleClaim([it.id])}
                            className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--site-js1-text)] disabled:opacity-40"
                          >
                            <Hand className="h-3 w-3" />
                            認領
                          </button>
                        )}
                      </>
                    )}

                    {mode === "assigned" && (
                      <>
                        {(canDriver || canDispatch) && (
                          <button
                            type="button"
                            disabled={!isOnline || busy}
                            onClick={() => openDeliverModal(it)}
                            className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-40"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            完成配送
                          </button>
                        )}
                        {(canDriver || canDispatch) && (
                          <button
                            type="button"
                            disabled={!isOnline || busy}
                            onClick={() => setIssueTarget(it)}
                            className="whitespace-nowrap inline-flex items-center gap-0.5 rounded-lg border border-[var(--error)]/60 bg-[var(--background)] px-2 py-1.5 text-[11px] font-semibold text-[var(--error)] hover:bg-red-50"
                          >
                            <AlertTriangle className="h-3 w-3" />
                            異常
                          </button>
                        )}
                        {canDispatch && (
                          <button
                            type="button"
                            disabled={!isOnline || busy}
                            onClick={() =>
                              openAssignModal([it.id], it.assigned_driver || "", it.dispatch_note || "")
                            }
                            className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-[11px] font-medium hover:bg-[var(--secondary)]"
                          >
                            改派
                          </button>
                        )}
                        {(canDispatch || it.assigned_driver === operatorName) && (
                          <button
                            type="button"
                            disabled={!isOnline || busy}
                            onClick={() => void handleUnassign(it.id)}
                            title="退回未派單"
                            className="whitespace-nowrap inline-flex items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                          >
                            <Undo2 className="h-3 w-3" />
                            退回
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* 車趟／工地備註 */}
                {it.dispatch_note && (
                  <div className="flex items-center gap-1.5 rounded-lg bg-[var(--background)] px-2.5 py-1.5 text-[11px] text-[var(--secondary-foreground)]">
                    <MapPin className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
                    <span>{it.dispatch_note}</span>
                  </div>
                )}

                {/* 配送異常警示 */}
                {it.delivery_issue && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--error)] bg-red-50/80 px-2.5 py-1.5 text-[11px] text-[var(--error)]">
                    <span className="inline-flex items-center gap-1 font-bold">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      配送異常：{it.delivery_issue}
                    </span>
                    {canDispatch && (
                      <button
                        type="button"
                        onClick={() => void handleClearIssue(it.id)}
                        className="shrink-0 rounded border border-[var(--error)]/40 bg-white px-2 py-0.5 text-[10px] font-semibold"
                      >
                        解除異常
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-2.5 md:space-y-3">
      {/* 頂部工具列（手機兩排固定；電腦單排） */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex flex-col md:flex-row md:flex-wrap md:items-center gap-2 shadow-sm md:shadow-none">
          <div className="flex items-center gap-1.5 md:contents">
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

            {subTab === "assigned" && selectedAssignedItems.length > 0 && (canDriver || canDispatch) && (
              <div className="flex items-center gap-1 shrink-0 md:order-4 md:ml-auto">
                <button
                  type="button"
                  disabled={!isOnline}
                  onClick={() => {
                    setBatchDeliverNote("");
                    setBatchDeliverOpen(true);
                  }}
                  className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-3 text-xs font-bold text-white disabled:opacity-40"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  批次完成配送 ({selectedAssignedItems.length})
                </button>
              </div>
            )}

            {subTab === "unassigned" && selectedIds.length > 0 && (
              <div className="flex items-center gap-1 shrink-0 md:order-4 md:ml-auto">
                {canDispatch && (
                  <button
                    type="button"
                    onClick={() => openAssignModal(selectedIds)}
                    className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 text-xs font-semibold text-[var(--primary-foreground)]"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    批次派單 ({selectedIds.length})
                  </button>
                )}
                {canDriver && (
                  <button
                    type="button"
                    onClick={() => void handleClaim(selectedIds)}
                    className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-2.5 text-xs font-bold text-[var(--site-js1-text)]"
                  >
                    <Hand className="h-3.5 w-3.5" />
                    認領 ({selectedIds.length})
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-1.5 md:contents">
            <div className="inline-flex h-8 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 md:order-1">
              <button
                type="button"
                onClick={() => {
                  setSubTab("assigned");
                  setSelectedIds([]);
                }}
                className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 text-xs font-bold transition-colors ${
                  subTab === "assigned"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                已派單 ({assignedItems.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setSubTab("unassigned");
                  setSelectedIds([]);
                }}
                className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 text-xs font-bold transition-colors ${
                  subTab === "unassigned"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                未派單 ({unassignedItems.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setSubTab("shipped");
                  setSelectedIds([]);
                }}
                className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 text-xs font-bold transition-colors ${
                  subTab === "shipped"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                已送達 ({shippedAll.length})
              </button>
            </div>

            {canDispatch && drivers.length > 0 && subTab !== "unassigned" && (
              <select
                value={driverFilter}
                onChange={(e) => setDriverFilter(e.target.value)}
                className="h-8 max-w-[112px] md:max-w-none rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs md:order-3"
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
          載入外務配送清單...
        </div>
      ) : subTab === "assigned" ? (
        renderCardList(assignedItems, "assigned")
      ) : subTab === "unassigned" ? (
        renderCardList(unassignedItems, "unassigned")
      ) : (
        <div className="space-y-2.5">
          <HistoryPeriodFilter
            value={historyPeriod}
            onChange={setHistoryPeriod}
            totalCount={shippedAll.length}
            visibleCount={shippedItems.length}
          />
          {renderCardList(shippedItems, "shipped")}
        </div>
      )}

      {/* 行政批次派單彈窗 */}
      <SafeFormModal
        open={assignModalOpen}
        title={`指派外務配送（共 ${assignIds.length} 筆）`}
        onClose={() => setAssignModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setAssignModalOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-2 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={assignSaving || !assignDriver}
              onClick={() => void handleConfirmAssign()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-4 py-2 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {assignSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              確認派單
            </button>
          </>
        }
      >
        <div className="space-y-3.5 text-xs">
          <div>
            <label className="mb-1 block font-semibold">選擇外務同事</label>
            {drivers.length === 0 ? (
              <div className="rounded-lg border border-amber-400 bg-amber-50 p-2.5 text-[11px] text-amber-900">
                尚無可派單的外務同事，請先於「權限管理 → 同事與權限」勾選該同事的「外務配送」權限。
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                {drivers.map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => setAssignDriver(name)}
                    className={`rounded-lg border-2 py-2 px-2 text-xs font-bold transition-all ${
                      assignDriver === name
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
                    }`}
                  >
                    {name}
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

      {/* 批次完成配送確認彈窗 */}
      <SafeFormModal
        open={batchDeliverOpen}
        title={`批次完成配送（共 ${selectedAssignedItems.length} 筆）`}
        maxWidthClass="max-w-md"
        onClose={() => setBatchDeliverOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setBatchDeliverOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={batchDeliverBusy || selectedAssignedItems.length === 0}
              onClick={() => void handleBatchDeliver()}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-4 py-1.5 text-xs font-bold text-white disabled:opacity-40"
            >
              {batchDeliverBusy && <Loader2 className="h-3 w-3 animate-spin" />}
              確認批次送達
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="max-h-48 overflow-y-auto rounded-lg border border-[var(--border)] divide-y divide-[var(--border)] scrollbar-thin">
            {selectedAssignedItems.map((it) => (
              <div key={it.id} className="px-2.5 py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold truncate">
                    {it.customer_name} · {it.shanghua_mo_no || "待補單號"}
                  </div>
                  <div className="text-[11px] text-[var(--muted-foreground)] truncate">
                    {it.spec_summary || it.spec_note || it.sku}
                  </div>
                </div>
                <span className="shrink-0 font-mono font-bold">
                  {it.main_qty + it.part_qty} {it.unit || "支"}
                </span>
              </div>
            ))}
          </div>
          <div>
            <label className="mb-1 block font-semibold">統一配送備註（選填）</label>
            <input
              type="text"
              value={batchDeliverNote}
              onChange={(e) => setBatchDeliverNote(e.target.value)}
              placeholder="例如：工地主任簽收、一次卸貨完成"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>
        </div>
      </SafeFormModal>

      {/* 外務完成配送彈窗（共用 4 種現場追加減 ＋ 借調他客自動補單） */}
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
      />

      {/* 外務配送異常回報 */}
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
    </div>
  );
}
