"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Loader2,
  Search,
  AlertTriangle,
  Truck,
  PackagePlus,
  Factory,
  Users,
  MessageSquare,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { QuantityInput } from "@/components/QuantityInput";
import { DatePickerInput } from "@/components/DatePickerInput";
import { getTodayIso } from "@/lib/taiwanTime";
import {
  DEFAULT_SITES,
  getSiteLabel,
  isDefaultJs1Product,
  resolveJs1SiteCode,
  type CatalogItem,
  type NegativeStockAlertItem,
  type SiteCode,
  type SiteItem,
} from "@/types/erp";

type AdjMode = "none" | "stock_add" | "new_schedule" | "borrow_customer" | "notify_planner";

interface BorrowCandidate {
  id: string;
  factory_code: SiteCode;
  ship_date: string;
  customer_name: string;
  shanghua_mo_no: string;
  sku: string;
  total_qty: number;
  borrowed_qty: number;
  available_to_borrow: number;
  status: string;
  spec_summary: string;
  unit: string;
  match_type?: "exact" | "bom_parent" | "bom_child";
  match_hint?: string;
}

export interface FulfillTarget {
  sourceType: "schedule" | "reservation";
  sourceId: string;
  customerName: string;
  moNo?: string;
  sku: string;
  specSummary: string;
  unit: string;
  orderedQty: number;
  siteCode: SiteCode;
  dueDate: string;
}

interface ShippingFulfillModalProps {
  open: boolean;
  channel: "pickup" | "driver" | "carrier";
  target: FulfillTarget | null;
  sites: SiteItem[];
  operators?: string[];
  defaultOperator?: string;
  isOnline: boolean;
  onClose: () => void;
  onSuccess: (summary: string) => void;
  onNegativeStockDetected?: (items: NegativeStockAlertItem[]) => void;
}

export function ShippingFulfillModal({
  open,
  channel,
  target,
  sites,
  operators,
  defaultOperator = "",
  isOnline,
  onClose,
  onSuccess,
  onNegativeStockDetected,
}: ShippingFulfillModalProps) {
  const activeSites = sites.length > 0 ? sites : DEFAULT_SITES;
  const activeFactories = useMemo(
    () => activeSites.filter((s) => s.is_active && s.site_type === "factory"),
    [activeSites]
  );

  const [operator, setOperator] = useState(defaultOperator);
  const [actualQty, setActualQty] = useState(1);
  const [restockReduced, setRestockReduced] = useState(true);
  const [adjMode, setAdjMode] = useState<AdjMode>("none");
  const [adjSku, setAdjSku] = useState("");
  const [adjSpec, setAdjSpec] = useState("");
  const [adjQty, setAdjQty] = useState(1);
  const [adjSite, setAdjSite] = useState<SiteCode>("JS1");
  const [adjShipDate, setAdjShipDate] = useState(getTodayIso());
  const [shipOriginalNow, setShipOriginalNow] = useState(true);
  const [note, setNote] = useState("");

  // 追加規格搜尋（預設同原單規格，可切換其他規格）
  const [changingAdjSku, setChangingAdjSku] = useState(false);
  const [skuQuery, setSkuQuery] = useState("");
  const [skuResults, setSkuResults] = useState<CatalogItem[]>([]);

  // 追加品項即時庫存
  const [adjStock, setAdjStock] = useState<Record<string, number>>({});

  // 可借調之其他客戶製單
  const [borrowCandidates, setBorrowCandidates] = useState<BorrowCandidate[]>([]);
  const [loadingBorrow, setLoadingBorrow] = useState(false);
  const [selectedBorrowId, setSelectedBorrowId] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [switchingToDriver, setSwitchingToDriver] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const initializedKeyRef = useRef<string>("");

  useEffect(() => {
    if (!open || !target) {
      initializedKeyRef.current = "";
      return;
    }
    const key = `${target.sourceType}:${target.sourceId}`;
    if (initializedKeyRef.current === key) return;
    initializedKeyRef.current = key;

    setOperator(operators && operators.length > 0 ? "" : defaultOperator || "");
    setActualQty(Math.max(1, target.orderedQty));
    setRestockReduced(true);
    setAdjMode("none");
    setAdjSku(target.sku);
    setAdjSpec(target.specSummary);
    setAdjQty(1);
    setAdjSite(target.siteCode || activeSites[0]?.code || "JS1");
    setAdjShipDate(target.dueDate || getTodayIso());
    setShipOriginalNow(true);
    setNote("");
    setChangingAdjSku(false);
    setSkuQuery("");
    setSkuResults([]);
    setSelectedBorrowId("");
    setErrorMsg("");
  }, [open, target, defaultOperator, operators, activeSites]);

  // 查詢追加品項各廠可用淨量（方案 A：實物在庫 − 該廠預扣，負數直接顯示紅字）
  useEffect(() => {
    if (!open || !adjSku || (adjMode !== "stock_add" && adjMode !== "notify_planner")) return;
    let cancelled = false;
    fetch(`/api/inventory?sku=${encodeURIComponent(adjSku)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then(
        (j: {
          js1_qty?: number;
          jsh_qty?: number;
          w3_qty?: number;
          site_quantities?: Record<string, number>;
          site_available_quantities?: Record<string, number>;
        }) => {
          if (cancelled) return;
          setAdjStock({
            JS1: j.site_available_quantities?.JS1 ?? j.js1_qty ?? 0,
            JSH: j.site_available_quantities?.JSH ?? j.jsh_qty ?? 0,
            W3: j.site_available_quantities?.W3 ?? j.w3_qty ?? 0,
            ...(j.site_quantities ?? {}),
            ...(j.site_available_quantities ?? {}),
          });
        }
      )
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, adjSku, adjMode]);

  // 查詢可供借調的其他客戶製單
  useEffect(() => {
    if (!open || adjMode !== "borrow_customer") return;
    let cancelled = false;
    setLoadingBorrow(true);
    const params = new URLSearchParams();
    if (adjSku) params.set("sku", adjSku);
    if (target?.sourceType === "schedule" && target.sourceId) {
      params.set("excludeScheduleId", target.sourceId);
    }
    fetch(`/api/shipping/borrow-candidates?${params.toString()}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { items?: BorrowCandidate[] }) => {
        if (cancelled) return;
        const list = j.items ?? [];
        setBorrowCandidates(list);
        if (list.length > 0 && !list.some((x) => x.id === selectedBorrowId)) {
          setSelectedBorrowId(list[0].id);
          setAdjShipDate(list[0].ship_date);
          setAdjQty((prev) =>
            list[0].available_to_borrow > 0 ? Math.min(prev, list[0].available_to_borrow) : prev
          );
        }
      })
      .catch(() => {
        if (!cancelled) setBorrowCandidates([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingBorrow(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, adjMode, adjSku, target, selectedBorrowId]);

  // 搜尋其他追加規格
  useEffect(() => {
    if (!changingAdjSku || !skuQuery.trim()) {
      setSkuResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/catalog?q=${encodeURIComponent(skuQuery.trim())}&pageSize=15&stockableOnly=true&smartPrefix=true`,
          { cache: "no-store" }
        );
        const json = (await res.json()) as { items?: CatalogItem[] };
        setSkuResults(json.items ?? []);
      } catch {
        setSkuResults([]);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [changingAdjSku, skuQuery]);

  if (!target) return null;

  const isSchedule = target.sourceType === "schedule";
  const reducedDiff = isSchedule ? Math.max(0, target.orderedQty - actualQty) : 0;
  const channelTitle =
    channel === "driver"
      ? "外務配送結單"
      : channel === "carrier"
      ? "外車配送改量與結單"
      : isSchedule
      ? "客戶自取出貨"
      : "臨單自取出貨";
  const selectedSiteAvail = adjStock[adjSite] ?? 0;
  const carrierStockInsufficient =
    channel === "carrier" && adjMode === "stock_add" && selectedSiteAvail < adjQty;
  const selectedBorrowCandidate =
    adjMode === "borrow_customer"
      ? borrowCandidates.find((c) => c.id === selectedBorrowId) ?? null
      : null;
  const borrowExceedsAvailable = Boolean(
    selectedBorrowCandidate && adjQty > selectedBorrowCandidate.available_to_borrow
  );

  const handleSubmit = async () => {
    setErrorMsg("");
    if (!isOnline) {
      setErrorMsg("目前離線，無法執行出貨結單");
      return;
    }
    if (operators && operators.length > 0 && !operator) {
      setErrorMsg("請選擇經手操作人員");
      return;
    }
    if (adjMode === "borrow_customer" && !selectedBorrowId) {
      setErrorMsg("請選擇要借調的來源客戶製單");
      return;
    }
    if (borrowExceedsAvailable && selectedBorrowCandidate) {
      setErrorMsg(
        `借調數量（${adjQty}）不可超過「${selectedBorrowCandidate.customer_name}」目前可借餘額（${selectedBorrowCandidate.available_to_borrow} ${selectedBorrowCandidate.unit}）`
      );
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/shipping/fulfill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "fulfill",
          channel,
          source_type: target.sourceType,
          source_id: target.sourceId,
          operator_name: operator || defaultOperator,
          note: note.trim(),
          actual_qty: actualQty,
          restock_reduced_qty: restockReduced,
          adj_mode: adjMode,
          adj_sku: adjSku,
          adj_qty: adjQty,
          adj_site_code: adjSite,
          adj_ship_date: adjShipDate,
          adj_ship_original_now: shipOriginalNow,
          borrow_from_schedule_id: selectedBorrowId || undefined,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        summary?: string;
        error?: string;
        negative_stock_alert?: NegativeStockAlertItem | null;
      };
      if (!res.ok || !json.ok) {
        setErrorMsg(json.error || "出貨結單失敗");
        return;
      }
      onSuccess(json.summary || `${channelTitle}完成`);
      onClose();
      if (json.negative_stock_alert && onNegativeStockDetected) {
        onNegativeStockDetected([json.negative_stock_alert]);
      }
    } catch {
      setErrorMsg("連線失敗，請稍後重試");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSwitchToDriver = async () => {
    if (!target || target.sourceType !== "schedule") return;
    setSwitchingToDriver(true);
    setErrorMsg("");
    try {
      const res = await fetch("/api/shipping/fulfill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "switch_to_driver",
          source_id: target.sourceId,
          operator_name: operator || defaultOperator,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setErrorMsg(json.error || "改轉外務配送失敗");
        return;
      }
      onSuccess(`「${target.customerName}」已改轉為外務配送（待派單）`);
      onClose();
    } catch {
      setErrorMsg("連線失敗");
    } finally {
      setSwitchingToDriver(false);
    }
  };

  return (
    <SafeFormModal
      open={open}
      title={channelTitle}
      subtitle={`${target.customerName}${target.moNo ? ` · ${target.moNo}` : ""}`}
      closeOnBackdropClick={!submitting}
      onClose={onClose}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <div>
            {channel === "pickup" && isSchedule && (
              <button
                type="button"
                disabled={switchingToDriver || submitting || !isOnline}
                onClick={() => void handleSwitchToDriver()}
                className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)] disabled:opacity-40"
              >
                <Truck className="h-3 w-3 text-[var(--primary)]" />
                {switchingToDriver ? "轉單中..." : "改轉外務配送"}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submitting || !isOnline || borrowExceedsAvailable}
              onClick={() => void handleSubmit()}
              className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              確認出貨結單
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-3.5 text-xs">
        {/* 單據摘要 */}
        <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-[var(--foreground)]">{target.customerName}</span>
            <span className="rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 font-mono text-[10px] font-bold">
              {getSiteLabel(target.siteCode, activeSites)} · {target.dueDate}
            </span>
          </div>
          <div className="text-[11px] font-semibold text-[var(--foreground)] break-words">
            {target.specSummary || target.sku}
          </div>
          <div className="font-mono text-[10px] text-[var(--muted-foreground)]">
            {target.sku || "未綁定料號"} · 原單量 {target.orderedQty} {target.unit}
          </div>
        </div>

        {/* 經手人員（僅「靖聖金屬」公用平板登入時顯示方案 A 名單；個人帳號自動對應本人） */}
        {operators && operators.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between font-semibold">
              <span>選擇操作人員</span>
              {!operator && <span className="text-[var(--warning)]">必選</span>}
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {operators.map((op) => (
                <button
                  key={op}
                  type="button"
                  onClick={() => setOperator(op)}
                  className={`min-h-[34px] rounded-lg border px-2 text-xs font-bold transition-colors truncate ${
                    operator === op
                      ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
                  }`}
                >
                  {op}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 原單實出數量（支援減量入回廠房庫存） */}
        <div className="space-y-1.5">
          <label className="block font-semibold">原單實出數量</label>
          <QuantityInput
            size="sm"
            min={0}
            value={actualQty}
            rightLabel={`原訂 ${target.orderedQty} ${target.unit}`}
            onChange={setActualQty}
          />
          {reducedDiff > 0 && target.sku && (
            <label className="flex items-center gap-2 rounded-lg border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--foreground)] cursor-pointer">
              <input
                type="checkbox"
                checked={restockReduced}
                onChange={(e) => setRestockReduced(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--primary)]"
              />
              <span>
                現場減量 <strong>{reducedDiff} {target.unit}</strong> 自動入回{" "}
                <strong>{getSiteLabel(target.siteCode, activeSites)}</strong> 廠房庫存
              </span>
            </label>
          )}
        </div>

        {/* 現場追加減分支（外車配送庫存不足改自動發送通聯給生管課長，不開放直接建排程） */}
        <div className="space-y-2 border-t border-[var(--border)] pt-3">
          <div className="font-semibold text-[var(--foreground)]">
            {channel === "driver"
              ? "配送時是否臨時追加減？"
              : channel === "carrier"
              ? "裝車時是否臨時追加減？"
              : "取貨時是否臨時追加減？"}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {(channel === "carrier"
              ? ([
                  { id: "none", label: "否（正常／減量）", icon: CheckCircle2 },
                  { id: "stock_add", label: "是・有庫存追加", icon: PackagePlus },
                  { id: "notify_planner", label: "是・缺貨通知生管", icon: MessageSquare },
                ] as const)
              : ([
                  { id: "none", label: "否（正常出貨）", icon: CheckCircle2 },
                  { id: "stock_add", label: "是・有庫存追加", icon: PackagePlus },
                  { id: "new_schedule", label: "是・無庫存開排程", icon: Factory },
                  { id: "borrow_customer", label: "是・借調他客並補單", icon: Users },
                ] as const)
            ).map((opt) => {
              const Icon = opt.icon;
              const active = adjMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setAdjMode(opt.id);
                    if (
                      opt.id === "new_schedule" &&
                      !activeFactories.some((f) => f.code === adjSite)
                    ) {
                      setAdjSite(activeFactories[0]?.code || "JS1");
                    }
                  }}
                  className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-left text-[11px] font-bold transition-colors ${
                    active
                      ? opt.id === "borrow_customer" || opt.id === "notify_planner"
                        ? "border-amber-600 bg-amber-600 text-white"
                        : "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 追加細節面板（stock_add / new_schedule / borrow_customer） */}
        {adjMode !== "none" && (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-2.5">
            {/* 追加產品選擇（預設同原單，可改選他規格） */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[11px]">
                  {adjMode === "borrow_customer" ? "借調產品規格" : "追加產品規格"}
                </span>
                <button
                  type="button"
                  onClick={() => setChangingAdjSku((v) => !v)}
                  className="text-[11px] font-semibold text-[var(--primary)] hover:underline"
                >
                  {changingAdjSku ? "維持原規格" : "改選其他規格"}
                </button>
              </div>
              {changingAdjSku ? (
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
                  <input
                    type="text"
                    value={skuQuery}
                    onChange={(e) => setSkuQuery(e.target.value)}
                    placeholder="輸入編號或規格搜尋"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] py-1.5 pl-8 pr-2.5 text-xs"
                  />
                  {skuResults.length > 0 && (
                    <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-40 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)] shadow-xl">
                      {skuResults.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setAdjSku(c.sku);
                            setAdjSpec(c.spec_summary);
                            const js1Code = resolveJs1SiteCode(activeSites);
                            if (isDefaultJs1Product(c) && js1Code) {
                              setAdjSite(js1Code);
                            }
                            setChangingAdjSku(false);
                            setSkuQuery("");
                            setSkuResults([]);
                          }}
                          className="w-full px-2.5 py-1.5 text-left hover:bg-[var(--secondary)]"
                        >
                          <div className="font-mono font-bold">{c.sku}</div>
                          <div className="truncate text-[10px] text-[var(--muted-foreground)]">
                            {c.spec_summary}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px]">
                  <span className="font-mono font-bold">{adjSku || "未設定"}</span>
                  {adjSpec && (
                    <span className="ml-1.5 text-[var(--muted-foreground)]">{adjSpec}</span>
                  )}
                </div>
              )}
            </div>

            {/* 追加數量 */}
            <div className="space-y-1">
              <QuantityInput
                size="sm"
                min={1}
                value={adjQty}
                rightLabel={
                  selectedBorrowCandidate
                    ? `借調上限 ${selectedBorrowCandidate.available_to_borrow} ${selectedBorrowCandidate.unit}`
                    : `追加數量 (${target.unit})`
                }
                onChange={setAdjQty}
              />
              {borrowExceedsAvailable && selectedBorrowCandidate && (
                <div className="rounded-lg border border-[var(--error)] bg-red-50 px-2.5 py-1.5 text-[11px] font-semibold text-[var(--error)]">
                  借調數量（{adjQty}）已超過來源單「{selectedBorrowCandidate.customer_name}」可借餘額（
                  {selectedBorrowCandidate.available_to_borrow} {selectedBorrowCandidate.unit}），請調降數量。
                </div>
              )}
            </div>

            {/* 分支 2：有庫存追加 → 選擇扣帳廠區 */}
            {adjMode === "stock_add" && (
              <div className="space-y-1.5">
                <span className="block text-[11px] font-semibold">扣庫存廠區（顯示各廠可用淨量）</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {activeSites.map((s) => {
                    const availVal = adjStock[s.code] ?? 0;
                    const isSelected = adjSite === s.code;
                    return (
                      <button
                        key={s.code}
                        type="button"
                        onClick={() => setAdjSite(s.code)}
                        className={`rounded-lg border py-1.5 text-center text-[11px] font-bold ${
                          isSelected
                            ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                            : "border-[var(--border)] bg-[var(--card)]"
                        }`}
                      >
                        <div>{s.name}</div>
                        <div
                          className={`font-mono text-[10px] ${
                            availVal < 0
                              ? isSelected
                                ? "text-red-200 font-bold"
                                : "text-[var(--error)] font-bold"
                              : "opacity-85"
                          }`}
                        >
                          可用 {availVal}
                        </div>
                      </button>
                    );
                  })}
                </div>
                {carrierStockInsufficient && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--error)] bg-red-50 px-2.5 py-1.5 text-[11px] text-[var(--error)]">
                    <span>
                      {getSiteLabel(adjSite, activeSites)} 可用庫存不足（現有 {selectedSiteAvail}），外車配送請改通知生管課長
                    </span>
                    <button
                      type="button"
                      onClick={() => setAdjMode("notify_planner")}
                      className="shrink-0 whitespace-nowrap rounded bg-amber-600 px-2 py-0.5 text-[10px] font-bold text-white"
                    >
                      改通知生管
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* 外車專屬分支：庫存不足 → 自動發送通聯給生管課長 */}
            {adjMode === "notify_planner" && (
              <div className="space-y-2">
                <div className="flex items-start gap-1.5 rounded-lg border border-amber-400 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                  <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                  <div className="space-y-0.5">
                    <div className="font-bold">自動發送通聯至「生管課長」</div>
                    <div>
                      寄件人：{operator || defaultOperator || "目前登入同事"} · 希望日期：今日 · 時段：不限
                    </div>
                  </div>
                </div>
                <div className="space-y-1">
                  <span className="block text-[11px] font-semibold">缺貨查詢廠區</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {activeSites.map((s) => {
                      const availVal = adjStock[s.code] ?? 0;
                      const isSelected = adjSite === s.code;
                      return (
                        <button
                          key={s.code}
                          type="button"
                          onClick={() => setAdjSite(s.code)}
                          className={`rounded-lg border py-1.5 text-center text-[11px] font-bold ${
                            isSelected
                              ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                              : "border-[var(--border)] bg-[var(--card)]"
                          }`}
                        >
                          <div>{s.name}</div>
                          <div
                            className={`font-mono text-[10px] ${
                              availVal < 0
                                ? isSelected
                                  ? "text-red-200 font-bold"
                                  : "text-[var(--error)] font-bold"
                                : "opacity-85"
                            }`}
                          >
                            可用 {availVal}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
                <label className="flex items-center gap-2 text-[11px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={shipOriginalNow}
                    onChange={(e) => setShipOriginalNow(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--primary)]"
                  />
                  <span>原單先裝車出廠，僅針對追加缺口發送通聯通知生管</span>
                </label>
              </div>
            )}

            {/* 分支 3：無庫存開排程 */}
            {adjMode === "new_schedule" && (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-0.5 block text-[11px] font-semibold">排程廠區</label>
                    <select
                      value={adjSite}
                      onChange={(e) => setAdjSite(e.target.value as SiteCode)}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2 py-1.5 text-xs font-semibold"
                    >
                      {activeFactories.map((f) => (
                        <option key={f.code} value={f.code}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[11px] font-semibold">預定交期</label>
                    <DatePickerInput value={adjShipDate} onChange={setAdjShipDate} className="py-1.5" />
                  </div>
                </div>
                <label className="flex items-center gap-2 text-[11px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={shipOriginalNow}
                    onChange={(e) => setShipOriginalNow(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--primary)]"
                  />
                  <span>原單先出貨結單，僅追加數量自動開立排程製單</span>
                </label>
              </div>
            )}

            {/* 分支 4：借調其他客戶並自動開補單 */}
            {adjMode === "borrow_customer" && (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 rounded-lg border border-amber-400 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                  <span>
                    系統將自動於被借調客戶單掛上「已被借調」黃標，並同步開立「補還客戶」排程（完工自動消標結單）。
                  </span>
                </div>

                {loadingBorrow ? (
                  <div className="flex items-center justify-center py-4 text-[11px] text-[var(--muted-foreground)]">
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    搜尋同規格可借調客戶單...
                  </div>
                ) : borrowCandidates.length === 0 ? (
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 text-center text-[11px] text-[var(--muted-foreground)]">
                    目前無同規格未出貨之其他客戶製單可借調
                  </div>
                ) : (
                  <div className="max-h-40 overflow-y-auto space-y-1.5 scrollbar-thin">
                    {borrowCandidates.map((c) => {
                      const picked = selectedBorrowId === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setSelectedBorrowId(c.id);
                            setAdjShipDate(c.ship_date);
                            if (c.available_to_borrow > 0 && adjQty > c.available_to_borrow) {
                              setAdjQty(c.available_to_borrow);
                            }
                          }}
                          className={`w-full rounded-lg border p-2 text-left text-[11px] transition-colors ${
                            picked
                              ? "border-amber-600 bg-amber-50"
                              : "border-[var(--border)] bg-[var(--card)] hover:bg-[var(--secondary)]"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-[var(--foreground)] truncate">
                              {c.customer_name}
                              {c.shanghua_mo_no ? ` · ${c.shanghua_mo_no}` : ""}
                            </span>
                            <div className="shrink-0 flex items-center gap-1">
                              {c.match_hint && (
                                <span className="rounded border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--site-js1-text)]">
                                  {c.match_hint}
                                </span>
                              )}
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                  c.status === "已完成"
                                    ? "bg-[var(--site-jsh-bg)] text-[var(--success)]"
                                    : "bg-[var(--secondary)] text-[var(--muted-foreground)]"
                                }`}
                              >
                                {c.status}
                              </span>
                            </div>
                          </div>
                          {c.match_type && c.match_type !== "exact" && (
                            <div className="mt-0.5 truncate text-[10px] text-[var(--secondary-foreground)]">
                              來源品項：<span className="font-mono font-semibold">{c.sku}</span> · {c.spec_summary}
                            </div>
                          )}
                          <div className="mt-0.5 flex items-center justify-between font-mono text-[10px] text-[var(--muted-foreground)]">
                            <span>
                              {c.factory_code} · 交期 {c.ship_date}
                            </span>
                            <span className="font-bold text-[var(--foreground)]">
                              可借 {c.available_to_borrow} / {c.total_qty} {c.unit}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div>
                  <label className="mb-0.5 block text-[11px] font-semibold">
                    補還製單預定完成日（預設對齊原客戶交期）
                  </label>
                  <DatePickerInput value={adjShipDate} onChange={setAdjShipDate} className="py-1.5" />
                </div>
              </div>
            )}
          </div>
        )}

        {/* 備註 */}
        <div>
          <label className="mb-1 block text-[var(--muted-foreground)]">出貨備註（選填）</label>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="輸入取貨人或現場備註"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs"
          />
        </div>

        {errorMsg && (
          <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
            {errorMsg}
          </div>
        )}
      </div>
    </SafeFormModal>
  );
}
