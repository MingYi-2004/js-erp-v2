"use client";

import React, { useEffect, useState } from "react";
import {
  Search,
  Plus,
  Minus,
  ArrowRightLeft,
  ClipboardCheck,
  Loader2,
  Truck,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { QuantityInput } from "@/components/QuantityInput";
import {
  DEFAULT_SITES,
  getSiteBadgeClass,
  getSiteLabel,
  isDefaultJs1Product,
  resolveJs1SiteCode,
  type BomComponentInfo,
  type CatalogItem,
  type InventoryBalanceRow,
  type NegativeStockAlertItem,
  type SiteCode,
  type SiteItem,
} from "@/types/erp";

type ActionType = "入庫" | "出貨" | "調撥" | "盤點";

interface ActiveResBrief {
  id: string;
  site_code: SiteCode;
  customer_project: string;
  remaining_qty: number;
  due_date: string;
}

interface PendingPoBrief {
  id: string;
  po_no: string;
  supplier_name: string;
  sku: string;
  ordered_qty: number;
  received_qty: number;
  remaining_qty: number;
  due_date: string;
  spec_summary: string;
}

interface StockActionModalProps {
  open: boolean;
  initialSku?: string;
  initialSpec?: string;
  initialNature?: string;
  initialAttribute?: string;
  initialMaterial?: string;
  initialAction?: ActionType;
  initialPurchaseOrderId?: string;
  initialQty?: number;
  isOnline: boolean;
  canApproveAudit?: boolean;
  canStockTx?: boolean;
  canTransfer?: boolean;
  canViewSuppliers?: boolean;
  sites?: SiteItem[];
  operatorName?: string;
  onClose: () => void;
  onSuccess: (sku: string, pendingApproval?: boolean) => void;
  onNegativeStockDetected?: (items: NegativeStockAlertItem[]) => void;
}

function makeIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `act_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function StockActionModal({
  open,
  initialSku = "",
  initialSpec = "",
  initialNature = "",
  initialAttribute = "",
  initialMaterial = "",
  initialAction = "入庫",
  initialPurchaseOrderId = "",
  initialQty = 1,
  isOnline,
  canApproveAudit = false,
  canStockTx = true,
  canTransfer = false,
  canViewSuppliers = false,
  sites,
  operatorName = "",
  onClose,
  onSuccess,
  onNegativeStockDetected,
}: StockActionModalProps) {
  const activeSites = sites && sites.length > 0 ? sites : DEFAULT_SITES;
  const siteCodes = activeSites.map((s) => s.code);
  const [sku, setSku] = useState(initialSku);
  const [specSummary, setSpecSummary] = useState(initialSpec);
  const [skuNature, setSkuNature] = useState(initialNature);
  const [skuAttribute, setSkuAttribute] = useState(initialAttribute);
  const [skuMaterial, setSkuMaterial] = useState(initialMaterial);
  const [unit, setUnit] = useState<string>("");
  const [skuQuery, setSkuQuery] = useState("");
  const [skuResults, setSkuResults] = useState<CatalogItem[]>([]);
  const [searchingSku, setSearchingSku] = useState(false);

  const [action, setAction] = useState<ActionType>(initialAction);
  // 嚴格防呆：廠區預設絕不預選
  const [siteCode, setSiteCode] = useState<SiteCode | null>(null);
  const [targetSiteCode, setTargetSiteCode] = useState<SiteCode | null>(null);
  const [storageLocation, setStorageLocation] = useState<string>("");
  const [reservationId, setReservationId] = useState<string>("");
  const [purchaseOrderId, setPurchaseOrderId] = useState<string>("");
  const [qty, setQty] = useState<number>(1);
  const [note, setNote] = useState<string>("");

  const [siteTotals, setSiteTotals] = useState<Record<SiteCode, number>>({
    JS1: 0,
    JSH: 0,
    W3: 0,
  });
  const [balances, setBalances] = useState<InventoryBalanceRow[]>([]);
  const [bomComponents, setBomComponents] = useState<BomComponentInfo[]>([]);
  const [selectedBomChildSkus, setSelectedBomChildSkus] = useState<string[]>([]);
  const [activeReservations, setActiveReservations] = useState<ActiveResBrief[]>([]);
  const [pendingPos, setPendingPos] = useState<PendingPoBrief[]>([]);

  const [idempotencyKey, setIdempotencyKey] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (!open) return;
    setSku(initialSku);
    setSpecSummary(initialSpec);
    setSkuNature(initialNature);
    setSkuAttribute(initialAttribute);
    setSkuMaterial(initialMaterial);
    setUnit("");
    setSkuQuery("");
    setSkuResults([]);
    setAction(initialAction);
    const js1Code = resolveJs1SiteCode(activeSites);
    const autoJs1 =
      initialAction === "出貨" &&
      Boolean(initialSku) &&
      Boolean(js1Code) &&
      isDefaultJs1Product({
        nature: initialNature,
        attribute: initialAttribute,
        material: initialMaterial,
        spec_summary: initialSpec,
      });
    setSiteCode(autoJs1 ? js1Code : null);
    setTargetSiteCode(null);
    setStorageLocation("");
    setReservationId("");
    setPurchaseOrderId(initialPurchaseOrderId || "");
    setQty(Math.max(1, initialQty || 1));
    setNote("");
    setErrorMsg("");
    setIdempotencyKey(makeIdempotencyKey());

    // 僅在具協力廠檢視／下訂權限時才載入未結案協力廠下訂清單
    if (canViewSuppliers || initialPurchaseOrderId) {
      fetch("/api/purchase-orders?pendingOnly=true", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : { items: [] }))
        .then((j: { items?: PendingPoBrief[] }) => setPendingPos(j.items ?? []))
        .catch(() => setPendingPos([]));
    } else {
      setPendingPos([]);
    }
  }, [open, initialSku, initialSpec, initialNature, initialAttribute, initialMaterial, initialAction, initialPurchaseOrderId, initialQty, canViewSuppliers, activeSites]);

  // 取得該 SKU 三廠即時庫存與進行中預扣單
  useEffect(() => {
    if (!open || !sku) {
      setSiteTotals({ JS1: 0, JSH: 0, W3: 0 });
      setBalances([]);
      setBomComponents([]);
      setSelectedBomChildSkus([]);
      setActiveReservations([]);
      return;
    }
    let cancelled = false;
    fetch(`/api/inventory?sku=${encodeURIComponent(sku)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then(
        (j: {
          js1_qty?: number;
          jsh_qty?: number;
          w3_qty?: number;
          site_quantities?: Record<string, number>;
          site_available_quantities?: Record<string, number>;
          balances?: InventoryBalanceRow[];
          bom_components?: BomComponentInfo[];
          reservations?: ActiveResBrief[];
        }) => {
          if (cancelled) return;
          setSiteTotals({
            JS1: j.site_available_quantities?.JS1 ?? j.js1_qty ?? 0,
            JSH: j.site_available_quantities?.JSH ?? j.jsh_qty ?? 0,
            W3: j.site_available_quantities?.W3 ?? j.w3_qty ?? 0,
            ...(j.site_quantities ?? {}),
            ...(j.site_available_quantities ?? {}),
          });
          setBalances(j.balances ?? []);
          const boms = j.bom_components ?? [];
          setBomComponents(boms);
          setSelectedBomChildSkus(boms.map((b) => b.child_sku));
          setActiveReservations(j.reservations ?? []);
        }
      )
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, sku]);

  // 搜尋 5.6 萬筆型錄
  useEffect(() => {
    if (!open || sku || !skuQuery.trim()) {
      setSkuResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setSearchingSku(true);
      try {
        const res = await fetch(
          `/api/catalog?q=${encodeURIComponent(skuQuery.trim())}&pageSize=12&stockableOnly=true&smartPrefix=true`,
          { cache: "no-store" }
        );
        const json = (await res.json()) as { items?: CatalogItem[] };
        setSkuResults(json.items ?? []);
      } catch {
        setSkuResults([]);
      } finally {
        setSearchingSku(false);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [open, sku, skuQuery]);

  // 切換廠區時帶入儲位與盤點現值
  useEffect(() => {
    if (!siteCode) return;
    const match = balances.find((b) => b.site_code === siteCode);
    if (match) {
      if (match.storage_location) setStorageLocation(match.storage_location);
      if (action === "盤點") setQty(match.on_hand_qty);
    } else if (action === "盤點") {
      setQty(0);
    }
  }, [siteCode, action, balances]);

  const selectedPo = pendingPos.find((p) => p.id === purchaseOrderId) || null;
  const visiblePos = initialSku ? pendingPos.filter((p) => p.sku === initialSku) : pendingPos;

  const isDirty = Boolean(
    siteCode || note.trim() || storageLocation.trim() || purchaseOrderId || (!initialSku && sku)
  );

  const handleSubmit = async () => {
    setErrorMsg("");
    if (!isOnline) {
      setErrorMsg("目前離線，無法寫入資料庫");
      return;
    }
    if (!sku) {
      setErrorMsg("請先選擇產品編號");
      return;
    }
    if (!siteCode) {
      setErrorMsg("請點選異動廠區（JS1 / JSH / 倉庫）");
      return;
    }
    if (action === "調撥" && (!targetSiteCode || targetSiteCode === siteCode)) {
      setErrorMsg("請點選不同的目標廠區");
      return;
    }
    if (!Number.isInteger(qty) || (action !== "盤點" && qty <= 0) || (action === "盤點" && qty < 0)) {
      setErrorMsg("請輸入有效整數數量");
      return;
    }

    if (bomComponents.length > 0 && action === "盤點") {
      setErrorMsg("組合套件不直接記庫存，請針對槽體或蓋板單體分別進行盤點");
      return;
    }
    if (bomComponents.length > 0 && selectedBomChildSkus.length === 0) {
      setErrorMsg("請至少勾選一項單體（槽體或蓋板）");
      return;
    }

    setSubmitting(true);
    try {
      const autoNote =
        action === "入庫" && selectedPo && !note.trim()
          ? `${selectedPo.supplier_name} ${selectedPo.po_no} 入庫`
          : note.trim();

      const res = await fetch("/api/stock/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sku,
          action,
          site_code: siteCode,
          target_site_code: action === "調撥" ? targetSiteCode : undefined,
          qty,
          stock_condition: "成品",
          color_code: "無",
          storage_location: storageLocation.trim(),
          reservation_id: action === "出貨" && reservationId ? reservationId : null,
          purchase_order_id: action === "入庫" && purchaseOrderId ? purchaseOrderId : null,
          operator_name: operatorName,
          note: autoNote,
          idempotency_key: idempotencyKey,
          ...(bomComponents.length > 0 ? { bom_child_skus: selectedBomChildSkus } : {}),
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        pendingApproval?: boolean;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setErrorMsg(json.error || "寫入失敗");
        return;
      }
      onSuccess(sku, Boolean(json.pendingApproval));
      onClose();
      if (action === "出貨" && siteCode && onNegativeStockDetected) {
        const beforeAvail = siteTotals[siteCode] ?? 0;
        const afterAvail = reservationId ? beforeAvail : beforeAvail - qty;
        if (afterAvail < 0) {
          onNegativeStockDetected([
            {
              sku,
              spec_summary: specSummary || sku,
              nature: skuNature,
              attribute: skuAttribute,
              material: skuMaterial,
              site_code: siteCode,
              current_qty: afterAvail,
              shortage_qty: Math.abs(afterAvail),
            },
          ]);
        }
      }
    } catch {
      setErrorMsg("連線失敗，請稍後重試");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeFormModal
      open={open}
      title={sku ? `庫存異動 · ${sku}` : "新增庫存異動"}
      subtitle={specSummary || undefined}
      isDirty={isDirty}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-2 text-xs font-medium text-[var(--foreground)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={submitting || !isOnline || !sku || !siteCode}
            onClick={() => void handleSubmit()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-4 py-2 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {action === "盤點" && !canApproveAudit ? "送出盤點申請" : `確認${action}`}
          </button>
        </>
      }
    >
      <div className="space-y-4 text-xs">
        {/* 1. 異動類型（依權限顯示：canStockTx 控制入出庫／盤點；canTransfer 獨立控制調撥） */}
        {(() => {
          const actions: ActionType[] = [];
          if (canStockTx) actions.push("入庫", "出貨");
          if (canTransfer) actions.push("調撥");
          if (canStockTx) actions.push("盤點");
          if (actions.length === 0) actions.push("入庫");
          const gridClass =
            actions.length === 4
              ? "grid-cols-4"
              : actions.length === 3
              ? "grid-cols-3"
              : actions.length === 2
              ? "grid-cols-2"
              : "grid-cols-1";
          return (
            <div className={`grid gap-1.5 ${gridClass}`}>
              {actions.map((act) => {
            const active = action === act;
            return (
              <button
                key={act}
                type="button"
                onClick={() => {
                  setAction(act);
                  setReservationId("");
                  if (act !== "入庫") setPurchaseOrderId("");
                  if (act === "出貨" && !siteCode && sku) {
                    const js1Code = resolveJs1SiteCode(activeSites);
                    if (
                      js1Code &&
                      isDefaultJs1Product({
                        nature: skuNature,
                        attribute: skuAttribute,
                        material: skuMaterial,
                        spec_summary: specSummary,
                      })
                    ) {
                      setSiteCode(js1Code);
                    }
                  }
                }}
                className={`flex items-center justify-center gap-1 rounded-lg border py-2 text-xs font-semibold transition-colors ${
                  active
                    ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                }`}
              >
                {act === "入庫" && <Plus className="h-3.5 w-3.5" />}
                {act === "出貨" && <Minus className="h-3.5 w-3.5" />}
                {act === "調撥" && <ArrowRightLeft className="h-3.5 w-3.5" />}
                {act === "盤點" && <ClipboardCheck className="h-3.5 w-3.5" />}
                {act}
              </button>
            );
          })}
            </div>
          );
        })()}

        {/* 2. 入庫連結協力廠下訂（支援分批到貨） */}
        {action === "入庫" && (
          <div className="space-y-1.5">
            <label className="flex items-center gap-1 font-semibold text-[var(--foreground)]">
              <Truck className="h-3.5 w-3.5 text-[var(--primary)]" />
              連結協力廠下訂（選填）
            </label>
            <select
              value={purchaseOrderId}
              onChange={(e) => {
                const id = e.target.value;
                setPurchaseOrderId(id);
                const found = pendingPos.find((p) => p.id === id);
                if (found) {
                  setSku(found.sku);
                  setSpecSummary(found.spec_summary);
                  setQty(found.remaining_qty);
                }
              }}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs text-[var(--foreground)]"
            >
              <option value="">
                {visiblePos.length > 0
                  ? `一般入庫（目前有 ${visiblePos.length} 筆待到貨協力廠訂單）`
                  : "一般入庫（尚無待到貨協力廠訂單）"}
              </option>
              {visiblePos.map((po) => (
                <option key={po.id} value={po.id}>
                  {po.supplier_name} · {po.po_no} · {po.sku}（未交 {po.remaining_qty} / 訂{" "}
                  {po.ordered_qty}）
                </option>
              ))}
            </select>
            {selectedPo && (
              <div className="flex items-center justify-between rounded-lg border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-3 py-1.5 text-[11px]">
                <span>
                  已交 {selectedPo.received_qty} / 訂購 {selectedPo.ordered_qty}（尚餘{" "}
                  {selectedPo.remaining_qty}）
                </span>
                {qty < selectedPo.remaining_qty && (
                  <strong className="text-[var(--primary)]">
                    分批入庫（入庫後餘 {selectedPo.remaining_qty - qty}）
                  </strong>
                )}
              </div>
            )}
          </div>
        )}

        {/* 3. 料號選擇（若未預帶） */}
        {!initialSku && (
          <div className="space-y-1.5">
            <label className="block font-semibold text-[var(--foreground)]">產品編號</label>
            {sku ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-3 py-2">
                <div className="min-w-0">
                  <div className="font-mono font-bold text-[var(--foreground)]">{sku}</div>
                  <div className="truncate text-[11px] text-[var(--secondary-foreground)]">
                    {specSummary}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSku("");
                    setSpecSummary("");
                    setSkuNature("");
                    setSkuAttribute("");
                    setSkuMaterial("");
                    setPurchaseOrderId("");
                    setSiteCode(null);
                  }}
                  className="shrink-0 rounded border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px]"
                >
                  重選
                </button>
              </div>
            ) : (
              <div className="relative">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
                  <input
                    type="text"
                    value={skuQuery}
                    onChange={(e) => setSkuQuery(e.target.value)}
                    placeholder="搜尋編號或規格"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-2 pl-8 pr-7 text-xs text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
                  />
                  {searchingSku && (
                    <Loader2 className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-[var(--muted-foreground)]" />
                  )}
                </div>
                {skuResults.length > 0 && (
                  <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-44 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)] shadow-xl scrollbar-thin">
                    {skuResults.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setSku(item.sku);
                          setSpecSummary(item.spec_summary);
                          setSkuNature(item.nature || "");
                          setSkuAttribute(item.attribute || "");
                          setSkuMaterial(item.material || "");
                          setUnit(item.unit || "支");
                          if (action === "出貨" && !siteCode) {
                            const js1Code = resolveJs1SiteCode(activeSites);
                            if (js1Code && isDefaultJs1Product(item)) {
                              setSiteCode(js1Code);
                            }
                          }
                          setSkuResults([]);
                        }}
                        className="w-full px-3 py-2 text-left hover:bg-[var(--secondary)]"
                      >
                        <div className="font-mono font-bold text-[var(--foreground)]">
                          {item.sku}
                        </div>
                        <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                          {item.spec_summary}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* 4. 廠區選擇（預設空白，必選） */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[var(--foreground)]">
              {action === "調撥" ? "來源廠區" : "選擇廠區"}
            </span>
            {!siteCode && (
              <span className="text-[11px] font-medium text-[var(--warning)]">請點選廠區</span>
            )}
          </div>
          <div className="grid grid-cols-3 gap-2">
            {siteCodes.map((s) => {
              const selected = siteCode === s;
              const styleClass = getSiteBadgeClass(s, activeSites);
              return (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setSiteCode(s);
                    if (targetSiteCode === s) setTargetSiteCode(null);
                    if (reservationId) {
                      const linked = activeReservations.find((r) => r.id === reservationId);
                      if (linked && linked.site_code !== s) {
                        setReservationId("");
                      }
                    }
                  }}
                  className={`rounded-lg border-2 px-3 py-2.5 text-center transition-all ${
                    selected
                      ? `${styleClass} ring-2 ring-[var(--primary)]`
                      : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                  }`}
                >
                  <div className="text-xs font-bold">{getSiteLabel(s, activeSites)}</div>
                  <div
                    className={`mt-0.5 font-mono text-sm font-bold ${
                      (siteTotals[s] ?? 0) < 0 ? "text-[var(--error)]" : ""
                    }`}
                  >
                    {siteTotals[s] ?? 0}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 目標廠區（僅調撥） */}
        {action === "調撥" && (
          <div className="space-y-1.5">
            <span className="block font-semibold text-[var(--foreground)]">目標廠區</span>
            <div className="grid grid-cols-3 gap-2">
              {siteCodes.map((s) => {
                const disabled = s === siteCode;
                const selected = targetSiteCode === s;
                return (
                  <button
                    key={s}
                    type="button"
                    disabled={disabled}
                    onClick={() => setTargetSiteCode(s)}
                    className={`rounded-lg border-2 px-3 py-2 text-center text-xs font-bold transition-all disabled:opacity-30 ${
                      selected
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                    }`}
                  >
                    {getSiteLabel(s, activeSites)}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 關聯客戶預扣單（僅出貨） */}
        {action === "出貨" && activeReservations.length > 0 && (
          <div className="space-y-1.5">
            <label className="block font-semibold text-[var(--foreground)]">
              關聯客戶預扣單（選填）
            </label>
            <select
              value={reservationId}
              onChange={(e) => {
                const id = e.target.value;
                setReservationId(id);
                const found = activeReservations.find((r) => r.id === id);
                if (found) {
                  setQty(found.remaining_qty);
                  // 自動對齊該預扣單鎖定廠區，避免跨廠誤扣
                  setSiteCode(found.site_code);
                }
              }}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs text-[var(--foreground)]"
            >
              <option value="">一般出貨（不扣預扣單）</option>
              {activeReservations.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.customer_project} · 剩 {r.remaining_qty} ({getSiteLabel(r.site_code, activeSites)} /{" "}
                  {r.due_date})
                </option>
              ))}
            </select>
          </div>
        )}

        {/* 5. 數量（點擊全選，單位顯示於右側） */}
        <div className="space-y-1.5">
          {bomComponents.length > 0 && (
            <div className="rounded-lg border border-[var(--primary)]/40 bg-[var(--site-js1-bg)] p-2.5 space-y-1.5 text-[11px]">
              <div className="font-bold text-[var(--site-js1-text)]">
                線槽組合套件自動展開（不直接記帳於 {sku}，將落地至以下單體）
              </div>
              {bomComponents.map((comp) => {
                const checked = selectedBomChildSkus.includes(comp.child_sku);
                return (
                  <label
                    key={comp.child_sku}
                    className="flex items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 cursor-pointer"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedBomChildSkus((prev) =>
                            prev.includes(comp.child_sku)
                              ? prev.filter((x) => x !== comp.child_sku)
                              : [...prev, comp.child_sku]
                          )
                        }
                        className="rounded border-[var(--border)] accent-[var(--primary)]"
                      />
                      <div className="min-w-0">
                        <span className="font-mono font-bold text-[var(--foreground)]">
                          {comp.child_sku}
                        </span>
                        <span className="ml-1.5 text-[10px] text-[var(--primary)] font-semibold">
                          {comp.component_role === "cover" ? "蓋板" : "槽體"}
                        </span>
                        <div className="truncate text-[10px] text-[var(--muted-foreground)]">
                          {comp.spec_summary}
                        </div>
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] text-[var(--muted-foreground)]">
                      可用 {comp.available_qty ?? 0}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
          {action === "盤點" && !canApproveAudit && bomComponents.length === 0 && (
            <div className="rounded-lg border border-[var(--warning)]/60 bg-amber-50/70 px-3 py-2 text-[11px] text-[var(--warning)]">
              此盤點修正將送入「盤點審核」清單，待具盤點核准權限的主管核准後才會更新庫存帳面。
            </div>
          )}
          <QuantityInput
            size="md"
            min={action === "盤點" ? 0 : 1}
            value={qty}
            rightLabel={
              action === "盤點"
                ? `盤點實數(${unit || "支/只/片"})`
                : `數量(${unit || "支/只/片"})`
            }
            onChange={setQty}
          />
        </div>

        {/* 6. 儲位與備註（已去除狀態與烤漆色號） */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label className="mb-1 block text-[var(--muted-foreground)]">儲位（選填）</label>
            <input
              type="text"
              value={storageLocation}
              onChange={(e) => setStorageLocation(e.target.value)}
              placeholder="例：A區-3架"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs text-[var(--foreground)]"
            />
          </div>
          <div>
            <label className="mb-1 block text-[var(--muted-foreground)]">備註（選填）</label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="輸入備註"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs text-[var(--foreground)]"
            />
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs font-medium text-[var(--error)]">
            {errorMsg}
          </div>
        )}
      </div>
    </SafeFormModal>
  );
}
