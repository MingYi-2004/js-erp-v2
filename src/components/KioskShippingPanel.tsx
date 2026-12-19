"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  CheckCircle2,
  Loader2,
  UserCheck,
  Lock,
  Unlock,
  RotateCcw,
  X,
} from "lucide-react";
import { QuantityInput } from "@/components/QuantityInput";
import { SafeFormModal } from "@/components/SafeFormModal";
import { ShippingFulfillModal, type FulfillTarget } from "@/components/ShippingFulfillModal";
import {
  createDefaultHistoryPeriod,
  HistoryPeriodFilter,
  isDateInHistoryPeriod,
  type HistoryPeriodState,
} from "@/components/HistoryPeriodFilter";
import {
  DEFAULT_SITES,
  getSiteLabel,
  SITE_LABELS,
  type CatalogItem,
  type ReservationItem,
  type SiteCode,
  type SiteItem,
  type TransactionItem,
} from "@/types/erp";

const SITES: SiteCode[] = ["JS1", "JSH", "W3"];
const KIOSK_OPERATORS: string[] = [];

export interface PickupSchedule {
  id: string;
  factory_code: "JS1" | "JSH";
  ship_date: string;
  customer_name: string;
  shanghua_mo_no: string;
  main_qty: number;
  part_qty: number;
  spec_note: string;
  spec_summary?: string;
  unit?: string;
  status: string;
  delivery_method: string;
  sku: string;
  created_at?: string;
  confirmed_at?: string | null;
  updated_at?: string;
}

function parseProjectAndSpec(specNote: string, specSummary?: string) {
  const parts = (specNote || "").split("｜").map((s) => s.trim()).filter(Boolean);
  let projectName = "";
  const rest: string[] = [];
  for (const p of parts) {
    if (p.startsWith("工程:")) {
      projectName = p.replace(/^工程:/, "").trim();
    } else {
      rest.push(p);
    }
  }
  const cleanSpec = specSummary || rest[0] || specNote || "";
  return { projectName, cleanSpec };
}

function toYmd(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function getTodayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function isSameLocalDay(iso: string, todayIso: string): boolean {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  const localIso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return localIso === todayIso;
}

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function parseHistoryNote(note: string): { customerName: string; extraNote: string } {
  const parts = (note || "")
    .split(/[｜|]/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return { customerName: "", extraNote: "" };
  const first = parts[0].replace(/^(?:平板出貨|客戶自取)\s*[·・:]\s*/u, "").trim();
  return {
    customerName: first,
    extraNote: parts.slice(1).join("｜"),
  };
}

function makeKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `kiosk_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

interface KioskShippingPanelProps {
  isOnline: boolean;
  canShipKiosk?: boolean;
  sites?: SiteItem[];
  operators?: string[];
  refreshSignal?: number;
  selectedReservationId: string | null;
  selectedPickupId: string | null;
  onSelectReservation: (r: ReservationItem | null) => void;
  onSelectPickup: (s: PickupSchedule | null) => void;
  onShipped: (updatedRes?: ReservationItem | null) => void;
}

export function KioskShippingPanel({
  isOnline,
  canShipKiosk = true,
  sites,
  operators,
  refreshSignal = 0,
  selectedReservationId,
  selectedPickupId,
  onSelectReservation,
  onSelectPickup,
  onShipped,
}: KioskShippingPanelProps) {
  const activeSites = sites && sites.length > 0 ? sites : DEFAULT_SITES;
  const siteCodes = activeSites.map((s) => s.code);
  const operatorChoices =
    operators && operators.length > 0 ? operators : KIOSK_OPERATORS;
  const [mode, setMode] = useState<"reservation" | "pickup" | "history">("reservation");
  const [historyPeriod, setHistoryPeriod] = useState<HistoryPeriodState>(createDefaultHistoryPeriod);

  // 清單：客戶預扣 + 客戶自取 + 取貨紀錄
  const [reservations, setReservations] = useState<ReservationItem[]>([]);
  const [pickupSchedules, setPickupSchedules] = useState<PickupSchedule[]>([]);
  const [pickupHistory, setPickupHistory] = useState<TransactionItem[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const hasLoadedListRef = useRef(false);
  const [searchText, setSearchText] = useState("");

  // 退回（當日沖銷）彈窗狀態：強制選操作人員 + 填原因
  const [returnTarget, setReturnTarget] = useState<TransactionItem | null>(null);
  const [returnOperator, setReturnOperator] = useState("");
  const [returnReason, setReturnReason] = useState("");
  const [returnSubmitting, setReturnSubmitting] = useState(false);
  const [returnError, setReturnError] = useState("");

  // 同客戶／多品項一次勾選批次結單狀態
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [batchOperator, setBatchOperator] = useState("");
  const [batchNote, setBatchNote] = useState("");
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState("");

  const toggleBatchId = (id: string) => {
    setBatchIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  // 當前操作項目
  const [pickedRes, setPickedRes] = useState<ReservationItem | null>(null);
  const [pickedPickup, setPickedPickup] = useState<PickupSchedule | null>(null);

  // 若客戶自取排程尚未綁定料號，允許現場點選料號扣帳
  const [overrideSku, setOverrideSku] = useState("");
  const [overrideSpec, setOverrideSpec] = useState("");
  const [skuSearchText, setSkuSearchText] = useState("");
  const [skuSearchResults, setSkuSearchResults] = useState<CatalogItem[]>([]);

  const [siteTotals, setSiteTotals] = useState<Record<SiteCode, number>>({
    JS1: 0,
    JSH: 0,
    W3: 0,
  });

  // 操作人員（置頂必選）、出貨廠區（預設鎖定單據廠區，可點臨時改廠）、數量與備註
  const [operator, setOperator] = useState<string>("");
  const [siteCode, setSiteCode] = useState<SiteCode | null>(null);
  const [siteUnlocked, setSiteUnlocked] = useState<boolean>(false);
  const [qty, setQty] = useState<number>(1);
  const [note, setNote] = useState<string>("");
  const [idempotencyKey, setIdempotencyKey] = useState<string>(makeKey());

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successBanner, setSuccessBanner] = useState<string>("");
  const [fulfillTarget, setFulfillTarget] = useState<FulfillTarget | null>(null);

  // 置中浮窗左右滑動關閉支援（與全站浮窗一致）
  const [modalSwipeX, setModalSwipeX] = useState(0);
  const modalTouchRef = useRef<{ x: number; y: number; active: boolean } | null>(null);

  const closeShippingModal = useCallback(() => {
    setModalSwipeX(0);
    setPickedRes(null);
    setPickedPickup(null);
    setOverrideSku("");
    setOverrideSpec("");
    setSkuSearchText("");
    setSkuSearchResults([]);
    setErrorMsg("");
    onSelectReservation(null);
    onSelectPickup(null);
  }, [onSelectPickup, onSelectReservation]);

  const activeSku = pickedRes?.sku || pickedPickup?.sku || overrideSku;
  const activeSpec =
    pickedRes?.spec_summary ||
    (pickedPickup ? pickedPickup.spec_note || overrideSpec : "");
  const defaultSite: SiteCode | null =
    pickedRes?.site_code ?? pickedPickup?.factory_code ?? null;

  const loadLists = useCallback(async () => {
    const isInitial = !hasLoadedListRef.current;
    if (isInitial) setLoadingList(true);
    try {
      const [resResp, pickupResp, histResp] = await Promise.all([
        fetch("/api/reservations?activeOnly=true&includeVoided=false", { cache: "no-store" }),
        fetch("/api/schedules/lookup?pickupOnly=true", { cache: "no-store" }),
        fetch("/api/transactions?action=出貨&limit=50", { cache: "no-store" }),
      ]);
      const resJson = (await resResp.json()) as { items?: ReservationItem[] };
      const pickupJson = (await pickupResp.json()) as { items?: PickupSchedule[] };
      const histJson = (await histResp.json()) as { items?: TransactionItem[] };
      setReservations(resJson.items ?? []);
      setPickupSchedules(pickupJson.items ?? []);
      setPickupHistory(histJson.items ?? []);
      hasLoadedListRef.current = true;
    } catch {
      if (isInitial) {
        setReservations([]);
        setPickupSchedules([]);
        setPickupHistory([]);
      }
    } finally {
      if (isInitial) setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    void loadLists();
  }, [loadLists, refreshSignal]);

  // 若外部點空白處取消鎖定，同步清除選取
  useEffect(() => {
    if (!selectedReservationId && pickedRes) setPickedRes(null);
  }, [selectedReservationId, pickedRes]);

  useEffect(() => {
    if (!selectedPickupId && pickedPickup) setPickedPickup(null);
  }, [selectedPickupId, pickedPickup]);

  // 載入該料號各廠庫存
  useEffect(() => {
    if (!activeSku) {
      setSiteTotals({ JS1: 0, JSH: 0, W3: 0 });
      return;
    }
    let cancelled = false;
    fetch(`/api/inventory?sku=${encodeURIComponent(activeSku)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { js1_qty?: number; jsh_qty?: number; w3_qty?: number; site_quantities?: Record<string, number> }) => {
        if (cancelled) return;
        setSiteTotals({
          JS1: j.js1_qty ?? 0,
          JSH: j.jsh_qty ?? 0,
          W3: j.w3_qty ?? 0,
          ...(j.site_quantities ?? {}),
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeSku]);

  // 若客戶自取製單未帶 SKU，供現場快速搜尋料號
  useEffect(() => {
    if (!pickedPickup || pickedPickup.sku || overrideSku || !skuSearchText.trim()) {
      setSkuSearchResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/catalog?q=${encodeURIComponent(skuSearchText.trim())}&pageSize=10&stockableOnly=true`,
          { cache: "no-store" }
        );
        const json = (await res.json()) as { items?: CatalogItem[] };
        setSkuSearchResults(json.items ?? []);
      } catch {
        setSkuSearchResults([]);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [pickedPickup, overrideSku, skuSearchText]);

  const selectReservation = (r: ReservationItem) => {
    setPickedRes(r);
    setPickedPickup(null);
    onSelectReservation(r);
    onSelectPickup(null);
    setOverrideSku("");
    setOverrideSpec("");
    setSkuSearchText("");
    // 預設自動鎖定該預扣單指定的出貨廠區
    setSiteCode(r.site_code);
    setSiteUnlocked(false);
    setQty(r.remaining_qty);
    setNote("");
    setErrorMsg("");
    setSuccessBanner("");
    setIdempotencyKey(makeKey());
  };

  const selectPickup = (s: PickupSchedule) => {
    setPickedPickup(s);
    setPickedRes(null);
    onSelectPickup(s);
    onSelectReservation(null);
    setOverrideSku("");
    setOverrideSpec("");
    setSkuSearchText("");
    setSiteCode(s.factory_code);
    setSiteUnlocked(false);
    setQty(Math.max(1, s.main_qty + s.part_qty));
    setNote("");
    setErrorMsg("");
    setSuccessBanner("");
    setIdempotencyKey(makeKey());
  };

  const handleConfirmShip = async () => {
    setErrorMsg("");
    if (!isOnline) {
      setErrorMsg("目前離線，無法出貨扣帳");
      return;
    }
    if (!activeSku || !siteCode || !operator || qty <= 0) {
      setErrorMsg("請先點選操作人員並確認數量");
      return;
    }

    setSubmitting(true);
    try {
      const noteParts: string[] = [];
      if (pickedRes) {
        noteParts.push(pickedRes.customer_project);
        if (qty > pickedRes.remaining_qty) {
          noteParts.push(`追加+${qty - pickedRes.remaining_qty}`);
        } else if (qty < pickedRes.remaining_qty) {
          noteParts.push(`分批(餘${pickedRes.remaining_qty - qty})`);
        }
      } else if (pickedPickup) {
        noteParts.push(pickedPickup.customer_name);
      }
      if (defaultSite && siteCode !== defaultSite) {
        noteParts.push(`原${SITE_LABELS[defaultSite]}改${SITE_LABELS[siteCode]}出`);
      }
      if (note.trim()) {
        noteParts.push(note.trim());
      }

      const res = await fetch("/api/stock/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sku: activeSku,
          action: "出貨",
          site_code: siteCode,
          qty,
          stock_condition: "成品",
          color_code: "無",
          reservation_id: pickedRes?.id || null,
          operator_name: operator,
          note: noteParts.join("｜"),
          idempotency_key: idempotencyKey,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        reservation?: ReservationItem | null;
      };
      if (!res.ok || !json.ok) {
        setErrorMsg(json.error || "出貨扣帳失敗");
        return;
      }

      setSuccessBanner(
        `已完成出貨：${activeSpec || activeSku}（出貨廠區：${getSiteLabel(siteCode, activeSites)} -${qty}）· 操作人：${operator}`
      );
      const updatedRes =
        pickedRes && json.reservation
          ? { ...pickedRes, ...json.reservation }
          : null;
      onShipped(updatedRes);
      void loadLists();

      // 立即關閉出貨浮窗並重置表單，頂部綠色完成提示保留 3.5 秒
      setModalSwipeX(0);
      setPickedRes(null);
      setPickedPickup(null);
      setOverrideSku("");
      setOverrideSpec("");
      setSiteCode(null);
      setSiteUnlocked(false);
      setQty(1);
      setNote("");
      setIdempotencyKey(makeKey());
      onSelectReservation(null);
      onSelectPickup(null);

      setTimeout(() => {
        setSuccessBanner("");
      }, 3500);
    } catch {
      setErrorMsg("連線失敗，請重試");
    } finally {
      setSubmitting(false);
    }
  };

  const today = useMemo(() => getTodayIso(), []);

  const filteredReservations = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    const list = reservations.filter((r) => {
      if (!kw) return true;
      const hay = `${r.customer_project} ${r.mo_no || ""} ${r.sales_order_no || ""} ${r.sku} ${r.spec_summary || ""}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
    // 逾期單強制置頂，其餘依預定出貨日由近到遠排列
    return [...list].sort((a, b) => {
      const aOver = a.due_date < today ? 0 : 1;
      const bOver = b.due_date < today ? 0 : 1;
      if (aOver !== bOver) return aOver - bOver;
      return a.due_date.localeCompare(b.due_date);
    });
  }, [reservations, searchText, today]);

  const filteredPickups = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    const list = pickupSchedules.filter((s) => {
      if (!kw) return true;
      const hay = `${s.customer_name} ${s.shanghua_mo_no} ${s.sku} ${s.spec_note}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
    // 優先排序：已完成（可取貨）置頂 → 逾期 → 依預定出貨日
    return [...list].sort((a, b) => {
      const aReady = a.status === "已完成" ? 0 : 1;
      const bReady = b.status === "已完成" ? 0 : 1;
      if (aReady !== bReady) return aReady - bReady;
      const aOver = a.ship_date < today ? 0 : 1;
      const bOver = b.ship_date < today ? 0 : 1;
      if (aOver !== bOver) return aOver - bOver;
      return a.ship_date.localeCompare(b.ship_date);
    });
  }, [pickupSchedules, searchText, today]);

  const filteredHistoryAll = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    const list = pickupHistory.filter((tx) => {
      if (!kw) return true;
      const hay = `${tx.sku} ${tx.spec_summary || ""} ${tx.operator_name} ${tx.note}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
    // 有效（未退回）紀錄置頂，已退回紀錄往下推，各自依時間由新到舊排列
    return [...list].sort((a, b) => {
      const ra = a.is_reversed ? 1 : 0;
      const rb = b.is_reversed ? 1 : 0;
      if (ra !== rb) return ra - rb;
      return b.created_at.localeCompare(a.created_at);
    });
  }, [pickupHistory, searchText]);

  const filteredHistory = useMemo(
    () => filteredHistoryAll.filter((tx) => isDateInHistoryPeriod(tx.created_at, historyPeriod)),
    [filteredHistoryAll, historyPeriod]
  );

  const handleConfirmReturn = async () => {
    if (!returnTarget || !returnOperator || !returnReason.trim()) return;
    setReturnError("");
    setReturnSubmitting(true);
    try {
      const res = await fetch("/api/transactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tx_id: returnTarget.id,
          operator_name: returnOperator,
          reason: returnReason.trim(),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setReturnError(json.error || "退回失敗");
        return;
      }
      setReturnTarget(null);
      setReturnOperator("");
      setReturnReason("");
      setSuccessBanner(`已退回並回補庫存：${returnTarget.spec_summary || returnTarget.sku}`);
      onShipped(null);
      void loadLists();
      setTimeout(() => setSuccessBanner(""), 3000);
    } catch {
      setReturnError("連線失敗，請重試");
    } finally {
      setReturnSubmitting(false);
    }
  };

  const toggleSelectReservation = (r: ReservationItem) => {
    if (pickedRes?.id === r.id) {
      setPickedRes(null);
      setPickedPickup(null);
      onSelectReservation(null);
      return;
    }
    selectReservation(r);
  };

  const toggleSelectPickup = (s: PickupSchedule) => {
    onSelectPickup(s);
    onSelectReservation(null);
    setPickedRes(null);
    setPickedPickup(null);
    if (canShipKiosk) {
      setFulfillTarget({
        sourceType: "schedule",
        sourceId: s.id,
        customerName: s.customer_name,
        moNo: s.shanghua_mo_no || undefined,
        sku: s.sku || "",
        specSummary: s.spec_summary || s.spec_note || s.sku || "",
        unit: s.unit || "支",
        orderedQty: Math.max(1, s.main_qty + s.part_qty),
        siteCode: s.factory_code,
        dueDate: s.ship_date,
      });
    }
  };

  const renderShippingModalContent = () => (
    <div data-keep-selection="true" className="space-y-3.5 text-xs">
      {/* 若客戶自取製單尚無 SKU */}
      {pickedPickup && !pickedPickup.sku && !overrideSku && (
        <div className="space-y-1.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              type="text"
              value={skuSearchText}
              onChange={(e) => setSkuSearchText(e.target.value)}
              placeholder="搜尋產品編號"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] py-2 pl-8 pr-3 text-xs"
            />
          </div>
          {skuSearchResults.length > 0 && (
            <div className="max-h-32 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)]">
              {skuSearchResults.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setOverrideSku(c.sku);
                    setOverrideSpec(c.spec_summary);
                    setSkuSearchResults([]);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs hover:bg-[var(--secondary)]"
                >
                  <div className="font-semibold">{c.spec_summary}</div>
                  <div className="font-mono text-[10px] text-[var(--muted-foreground)]">
                    {c.sku}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 1. 選擇操作人員 */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs font-bold">
          <span className="inline-flex items-center gap-1">
            <UserCheck className="h-3.5 w-3.5 text-[var(--primary)]" />
            1. 選擇操作人員
          </span>
          {!operator && <span className="text-[var(--warning)]">必選</span>}
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {operatorChoices.map((name) => (
            <button
              key={name}
              type="button"
              onClick={() => setOperator(name)}
              className={`min-h-[38px] rounded-lg border-2 px-2 text-xs font-bold transition-all whitespace-nowrap truncate ${
                operator === name
                  ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      </div>

      {/* 2. 本次出貨數量 */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs font-bold">
          <span>2. 本次出貨數量</span>
          {pickedRes && (
            <span
              className={`text-[11px] ${
                qty > pickedRes.remaining_qty
                  ? "text-[var(--warning)]"
                  : qty < pickedRes.remaining_qty
                  ? "text-[var(--primary)]"
                  : "text-[var(--success)]"
              }`}
            >
              {qty > pickedRes.remaining_qty
                ? `追加 +${qty - pickedRes.remaining_qty}`
                : qty < pickedRes.remaining_qty
                ? `分批（餘 ${pickedRes.remaining_qty - qty}）`
                : `依單全出（${pickedRes.remaining_qty}）`}
            </span>
          )}
        </div>
        <QuantityInput
          size="md"
          min={1}
          value={qty}
          rightLabel={`數量(${pickedRes?.unit || pickedPickup?.unit || "支/只/片"})`}
          onChange={setQty}
        />
      </div>

      {/* 3. 出貨廠區與備註 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="inline-flex items-center gap-1 font-bold">
            {siteUnlocked ? (
              <Unlock className="h-3.5 w-3.5 text-[var(--warning)]" />
            ) : (
              <Lock className="h-3.5 w-3.5 text-[var(--primary)]" />
            )}
            廠區：{siteCode ? getSiteLabel(siteCode, activeSites) : "未指定"}
            {siteCode && (
              <span
                className={`font-mono text-[11px] ${
                  (siteTotals[siteCode] ?? 0) < 0
                    ? "font-bold text-[var(--error)]"
                    : "font-normal text-[var(--muted-foreground)]"
                }`}
              >
                （現有 {siteTotals[siteCode] ?? 0}）
              </span>
            )}
          </span>
          <button
            type="button"
            onClick={() => setSiteUnlocked((v) => !v)}
            className="rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[10px] font-medium hover:bg-[var(--secondary)]"
          >
            {siteUnlocked ? "鎖回原廠" : "臨時改廠"}
          </button>
        </div>

        {siteUnlocked && (
          <div className="grid grid-cols-3 gap-1.5">
            {siteCodes.map((s) => {
              const selected = siteCode === s;
              const qtyHere = siteTotals[s] ?? 0;
              return (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSiteCode(s)}
                  className={`rounded-lg border-2 px-2 py-1.5 text-center transition-all ${
                    selected
                      ? "border-[var(--primary)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                      : "border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                  }`}
                >
                  <span className="text-xs font-bold">{getSiteLabel(s, activeSites)}</span>{" "}
                  <span
                    className={`font-mono text-xs font-bold ${
                      qtyHere < 0 ? "text-[var(--error)]" : ""
                    }`}
                  >
                    ({qtyHere})
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="備註（選填）"
          className="w-full min-h-[38px] rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
        />
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs font-semibold text-[var(--error)]">
          {errorMsg}
        </div>
      )}

      {/* 送出按鈕 */}
      {canShipKiosk ? (
        <div className="space-y-2">
          <button
            type="button"
            disabled={submitting || !isOnline || !activeSku || !siteCode || !operator || qty <= 0}
            onClick={() => void handleConfirmShip()}
            className="w-full min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 text-xs font-bold text-[var(--primary-foreground)] shadow-sm disabled:opacity-35 transition-opacity whitespace-nowrap"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {isOnline ? "確認正常出貨扣帳" : "離線暫停"}
          </button>
          {pickedRes && (
            <button
              type="button"
              onClick={() => {
                const r = pickedRes;
                closeShippingModal();
                setFulfillTarget({
                  sourceType: "reservation",
                  sourceId: r.id,
                  customerName: r.customer_project,
                  moNo: r.mo_no || r.sales_order_no || undefined,
                  sku: r.sku,
                  specSummary: r.spec_summary || r.sku,
                  unit: r.unit || "支",
                  orderedQty: r.remaining_qty,
                  siteCode: r.site_code,
                  dueDate: r.due_date,
                });
              }}
              className="w-full rounded-lg border border-amber-500/70 bg-amber-50/70 px-3 py-2 text-[11px] font-bold text-amber-900 hover:bg-amber-100/80 transition-colors"
            >
              現場臨時追加減 / 無庫存開排程 / 借調他客補單 →
            </button>
          )}
        </div>
      ) : (
        <div className="w-full min-h-[42px] flex items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--secondary)] px-3 text-xs font-medium text-[var(--muted-foreground)] whitespace-nowrap">
          僅供檢視（無出貨權限）
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-2.5 md:space-y-3">
      {successBanner && (
        <div className="mt-2.5 md:mt-0 flex items-center gap-3 rounded-xl border-2 border-[var(--success)] bg-[var(--site-jsh-bg)] px-4 py-3 text-xs font-bold text-[var(--success)]">
          <CheckCircle2 className="h-5 w-5 shrink-0" />
          <span>{successBanner}</span>
        </div>
      )}

      {/* 頂部全寬切換列與搜尋欄（手機緊貼頂部固定＋實底遮罩、電腦維持單排） */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex flex-col md:flex-row md:flex-wrap md:items-center gap-2 shadow-sm md:shadow-none">
        <div className="flex items-center gap-1.5 md:contents">
          <div className="relative flex-1 min-w-0 md:min-w-[200px] md:order-2">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="搜尋客戶、單號或品名"
              className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 h-8 items-stretch w-full md:w-auto md:inline-flex rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 md:order-1">
          <button
            type="button"
            onClick={() => {
              setMode("reservation");
              setSearchText("");
              setBatchIds([]);
            }}
            className={`whitespace-nowrap inline-flex items-center justify-center rounded-md px-2 md:px-3 text-xs font-bold transition-colors ${
              mode === "reservation"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            臨單自取 ({reservations.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("pickup");
              setSearchText("");
              setBatchIds([]);
            }}
            className={`whitespace-nowrap inline-flex items-center justify-center rounded-md px-2 md:px-3 text-xs font-bold transition-colors ${
              mode === "pickup"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            客戶自取 ({pickupSchedules.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("history");
              setSearchText("");
              setBatchIds([]);
            }}
            className={`whitespace-nowrap inline-flex items-center justify-center rounded-md px-2 md:px-3 text-xs font-bold transition-colors ${
              mode === "history"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            取貨紀錄
          </button>
        </div>

        {canShipKiosk && mode !== "history" && batchIds.length > 0 && (
          <button
            type="button"
            disabled={!isOnline}
            onClick={() => {
              setBatchOperator("");
              setBatchNote("");
              setBatchError("");
              setBatchModalOpen(true);
            }}
            className="h-8 shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-3 text-xs font-bold text-white disabled:opacity-40"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            批次出貨結單 ({batchIds.length})
          </button>
        )}
      </div>
      </div>

      {/* 取貨紀錄：預設顯示近 2 個月，更早歷史可切換指定年月調出 */}
      {mode === "history" && (
        <HistoryPeriodFilter
          value={historyPeriod}
          onChange={setHistoryPeriod}
          totalCount={filteredHistoryAll.length}
          visibleCount={filteredHistory.length}
        />
      )}

      {/* 全寬主視窗：點擊任一列直接在下方展開操作區 */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
        {loadingList ? (
          <div className="py-12 text-center text-xs text-[var(--muted-foreground)]">
            載入中...
          </div>
        ) : mode === "reservation" ? (
          filteredReservations.length === 0 ? (
            <div className="py-12 text-center text-xs text-[var(--muted-foreground)]">
              無待出貨臨單自取
            </div>
          ) : (
            <>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full min-w-[740px] table-fixed text-left text-xs">
                  <colgroup>
                    {canShipKiosk && <col className="w-[38px]" />}
                    <col className="w-[104px]" />
                    <col className="w-[120px]" />
                    <col className="w-[124px]" />
                    <col />
                    <col className="w-[82px]" />
                    <col className="w-[124px]" />
                    <col className="w-[74px]" />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                      {canShipKiosk && <th className="px-2 py-2 text-center" />}
                      <th className="px-3 py-2 font-semibold">預定出貨日</th>
                      <th className="px-3 py-2 font-semibold">客戶名稱</th>
                      <th className="px-3 py-2 font-semibold">單號</th>
                      <th className="px-3 py-2 font-semibold">產品品名</th>
                      <th className="px-2 py-2 text-center font-semibold">出貨廠區</th>
                      <th className="px-2 py-2 font-semibold">
                        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1">
                          <span className="text-right">剩餘</span>
                          <span className="text-center">/</span>
                          <span className="text-left">原訂</span>
                        </div>
                      </th>
                      <th className="px-2 py-2 text-center font-semibold">狀態</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {filteredReservations.map((r) => {
                      const active = pickedRes?.id === r.id;
                      const isOverdue = r.due_date < today;
                      const docNo = [r.sales_order_no, r.mo_no].filter(Boolean).join(" / ") || "-";
                      return (
                          <tr
                            key={r.id}
                            data-keep-selection="true"
                            onClick={() => toggleSelectReservation(r)}
                            className={`cursor-pointer transition-colors ${
                              active || batchIds.includes(r.id)
                                ? "bg-[var(--site-js1-bg)]"
                                : "hover:bg-[var(--secondary)]/60"
                            }`}
                          >
                            {canShipKiosk && (
                              <td
                                className="px-2 py-2.5 text-center"
                                onClick={(ev) => ev.stopPropagation()}
                              >
                                <input
                                  type="checkbox"
                                  checked={batchIds.includes(r.id)}
                                  onChange={() => toggleBatchId(r.id)}
                                  className="h-3.5 w-3.5 accent-[var(--primary)]"
                                />
                              </td>
                            )}
                            <td
                              className={`px-3 py-2.5 font-mono whitespace-nowrap ${
                                isOverdue ? "font-bold text-[var(--error)]" : "text-[var(--foreground)]"
                              }`}
                            >
                              {r.due_date}
                            </td>
                            <td className="px-3 py-2.5 font-bold text-[var(--foreground)] truncate">
                              {r.customer_project}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-[11px] text-[var(--secondary-foreground)] truncate">
                              {docNo}
                            </td>
                            <td className="px-3 py-2.5 min-w-0">
                              <div className="font-semibold text-[var(--foreground)] truncate">
                                {r.spec_summary || r.sku}
                              </div>
                              <div className="font-mono text-[10px] text-[var(--muted-foreground)] truncate">
                                {r.sku}
                              </div>
                            </td>
                            <td className="px-2 py-2.5 text-center whitespace-nowrap">
                              <span
                                className={`inline-block rounded border px-2 py-0.5 text-[11px] font-medium ${
                                  r.site_code === "JS1"
                                    ? "border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                                    : r.site_code === "JSH"
                                    ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--site-jsh-text)]"
                                    : "border-[var(--site-w3-border)] bg-[var(--site-w3-bg)] text-[var(--site-w3-text)]"
                                }`}
                              >
                                {getSiteLabel(r.site_code, activeSites)}
                              </span>
                            </td>
                            <td className="px-2 py-2.5 font-mono whitespace-nowrap">
                              <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1">
                                <strong className="text-right text-[var(--foreground)]">{r.remaining_qty}</strong>
                                <span className="text-center text-[var(--muted-foreground)]">/</span>
                                <span className="text-left text-[var(--muted-foreground)]">{r.original_qty}</span>
                              </div>
                            </td>
                            <td className="px-2 py-2.5 text-center whitespace-nowrap">
                              <span
                                className={`text-[11px] font-bold ${
                                  r.status === "已出完"
                                    ? "text-[var(--success)]"
                                    : isOverdue
                                    ? "text-[var(--error)]"
                                    : r.remaining_qty < r.original_qty
                                    ? "text-[var(--primary)]"
                                    : "text-[var(--muted-foreground)]"
                                }`}
                              >
                                {r.status === "已出完"
                                  ? "已取貨"
                                  : isOverdue
                                  ? "逾期"
                                  : r.remaining_qty < r.original_qty
                                  ? "部分出貨"
                                  : "待出貨"}
                              </span>
                            </td>
                          </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* 手機端展開卡片 */}
              <div className="md:hidden p-2.5 space-y-2">
                {filteredReservations.map((r) => {
                  const active = pickedRes?.id === r.id;
                  const isOverdue = r.due_date < today;
                  const docNo = [r.sales_order_no, r.mo_no].filter(Boolean).join(" / ") || "-";
                  return (
                    <div
                      key={r.id}
                      className={`rounded-xl border-2 overflow-hidden ${
                        active ? "border-[var(--primary)]" : "border-[var(--border)]"
                      }`}
                    >
                      <button
                        type="button"
                        data-keep-selection="true"
                        onClick={() => toggleSelectReservation(r)}
                        className={`w-full p-2.5 text-left ${
                          active ? "bg-[var(--site-js1-bg)]" : "bg-[var(--background)]"
                        }`}
                      >
                        <div className="flex items-stretch justify-between gap-2.5">
                          {canShipKiosk && (
                            <div
                              className="flex items-center pr-1"
                              onClick={(ev) => ev.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                checked={batchIds.includes(r.id)}
                                onChange={() => toggleBatchId(r.id)}
                                className="h-4 w-4 accent-[var(--primary)]"
                              />
                            </div>
                          )}
                          <div className="min-w-0 flex-1 flex flex-col justify-between gap-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-xs font-bold truncate">{r.customer_project}</span>
                              {isOverdue && <span className="text-[10px] font-bold text-[var(--error)]">逾期</span>}
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="font-semibold truncate">{r.spec_summary || r.sku}</span>
                              <span className="shrink-0 font-mono font-bold">
                                剩 {r.remaining_qty} / 原 {r.original_qty}
                              </span>
                            </div>
                            <div className="font-mono text-[10px] text-[var(--muted-foreground)] truncate">
                              單號：{docNo}
                            </div>
                          </div>
                          <div className="shrink-0 flex flex-col items-end justify-between gap-1 border-l border-[var(--border)]/70 pl-2 text-right">
                            <span className="rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 font-mono text-[10px] font-bold">
                              {SITE_LABELS[r.site_code]}
                            </span>
                            <span className={`font-mono text-[10px] ${isOverdue ? "font-bold text-[var(--error)]" : "text-[var(--muted-foreground)]"}`}>
                              {r.due_date}
                            </span>
                          </div>
                        </div>
                      </button>
                    </div>
                  );
                })}
              </div>
            </>
          )
        ) : mode === "history" ? (
          filteredHistory.length === 0 ? (
            <div className="py-12 text-center text-xs text-[var(--muted-foreground)]">
              尚無取貨紀錄
            </div>
          ) : (
            <>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full table-fixed text-left text-xs">
                  <colgroup>
                    <col className="w-[104px]" />
                    <col className="w-[140px]" />
                    <col className="w-[128px]" />
                    <col />
                    <col className="w-[82px]" />
                    <col className="w-[74px]" />
                    <col className="w-[78px]" />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                      <th className="px-3 py-2 font-semibold">取貨時間</th>
                      <th className="px-3 py-2 font-semibold">客戶 / 備註</th>
                      <th className="px-3 py-2 font-semibold">產編 / 執行</th>
                      <th className="px-3 py-2 font-semibold">產品品名</th>
                      <th className="px-2 py-2 text-center font-semibold">出貨廠區</th>
                      <th className="px-2 py-2 text-right font-semibold">數量</th>
                      <th className="px-2 py-2 text-center font-semibold">狀態</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {filteredHistory.map((tx) => {
                      const canReturnToday = !tx.is_reversed && isSameLocalDay(tx.created_at, today);
                      const { customerName, extraNote } = parseHistoryNote(tx.note);
                      return (
                        <tr key={tx.id} className="hover:bg-[var(--secondary)]/40">
                          <td className={`px-3 py-2.5 font-mono text-[11px] whitespace-nowrap ${tx.is_reversed ? "doc-voided" : "text-[var(--muted-foreground)]"}`}>
                            {formatShortTime(tx.created_at)}
                          </td>
                          <td className={`px-3 py-2.5 min-w-0 ${tx.is_reversed ? "doc-voided" : ""}`}>
                            <div className="font-bold text-[var(--foreground)] truncate">
                              {customerName || "現場取貨"}
                            </div>
                            {extraNote && (
                              <div className="truncate text-[10px] text-[var(--muted-foreground)]">
                                {extraNote}
                              </div>
                            )}
                          </td>
                          <td className={`px-3 py-2.5 min-w-0 ${tx.is_reversed ? "doc-voided" : ""}`}>
                            <div className="font-mono text-[11px] text-[var(--foreground)] truncate">
                              {tx.sku}
                            </div>
                            <div className="text-[10px] text-[var(--muted-foreground)] truncate">
                              執行：{tx.operator_name}
                            </div>
                          </td>
                          <td className={`px-3 py-2.5 font-semibold truncate ${tx.is_reversed ? "doc-voided" : "text-[var(--foreground)]"}`}>
                            {tx.spec_summary || tx.sku}
                          </td>
                          <td className="px-2 py-2.5 text-center whitespace-nowrap">
                            <span
                              className={`inline-block rounded border px-2 py-0.5 text-[11px] font-medium ${
                                tx.site_code === "JS1"
                                  ? "border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                                  : tx.site_code === "JSH"
                                  ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--site-jsh-text)]"
                                  : "border-[var(--site-w3-border)] bg-[var(--site-w3-bg)] text-[var(--site-w3-text)]"
                              }`}
                            >
                              {SITE_LABELS[tx.site_code]}
                            </span>
                          </td>
                          <td className={`px-2 py-2.5 text-right font-mono font-bold whitespace-nowrap ${tx.is_reversed ? "doc-voided" : "text-[var(--error)]"}`}>
                            {tx.delta_qty}
                          </td>
                          <td className="px-2 py-2.5 text-center whitespace-nowrap">
                            {tx.is_reversed ? (
                              <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                                已退回
                              </span>
                            ) : canReturnToday ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setReturnTarget(tx);
                                  setReturnOperator("");
                                  setReturnReason("");
                                  setReturnError("");
                                }}
                                className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-[var(--error)] bg-[var(--card)] px-2 py-0.5 text-[10px] font-bold text-[var(--error)] hover:bg-red-50"
                              >
                                <RotateCcw className="h-2.5 w-2.5" />
                                退回
                              </button>
                            ) : (
                              <span className="text-[11px] font-bold text-[var(--success)]">
                                已完成
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* 手機端取貨紀錄卡片 */}
              <div className="md:hidden p-2.5 space-y-2">
                {filteredHistory.map((tx) => {
                  const canReturnToday = !tx.is_reversed && isSameLocalDay(tx.created_at, today);
                  const { customerName, extraNote } = parseHistoryNote(tx.note);
                  return (
                    <div
                      key={tx.id}
                      className="rounded-xl border-2 border-[var(--border)] bg-[var(--background)] p-2.5"
                    >
                      <div className="flex items-stretch justify-between gap-2.5">
                        <div className={`min-w-0 flex-1 flex flex-col justify-between gap-1 ${tx.is_reversed ? "doc-voided" : ""}`}>
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-xs font-bold truncate">{customerName || "現場取貨"}</span>
                            {extraNote && <span className="truncate text-[10px] text-[var(--secondary-foreground)]">{extraNote}</span>}
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-semibold truncate">{tx.spec_summary || tx.sku}</span>
                            <span className="shrink-0 font-mono font-bold text-[var(--error)]">{tx.delta_qty}</span>
                          </div>
                          <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--muted-foreground)]">
                            <span className="truncate">產編：{tx.sku}</span>
                            <span className="shrink-0 font-sans">執行：{tx.operator_name}</span>
                          </div>
                        </div>
                        <div className="shrink-0 flex flex-col items-end justify-between gap-1 border-l border-[var(--border)]/70 pl-2 text-right">
                          <span className="rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 font-mono text-[10px] font-bold">
                            {SITE_LABELS[tx.site_code]}
                          </span>
                          <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                            {formatShortTime(tx.created_at)}
                          </span>
                          {tx.is_reversed ? (
                            <span className="text-[10px] text-[var(--muted-foreground)]">已退回</span>
                          ) : canReturnToday ? (
                            <button
                              type="button"
                              onClick={() => {
                                setReturnTarget(tx);
                                setReturnOperator("");
                                setReturnReason("");
                                setReturnError("");
                              }}
                              className="inline-flex items-center gap-1 rounded border border-[var(--error)] bg-[var(--card)] px-2 py-0.5 text-[10px] font-bold text-[var(--error)]"
                            >
                              <RotateCcw className="h-2.5 w-2.5" />
                              退回
                            </button>
                          ) : (
                            <span className="text-[10px] font-bold text-[var(--success)]">已完成</span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )
        ) : filteredPickups.length === 0 ? (
          <div className="py-12 text-center text-xs text-[var(--muted-foreground)]">
            尚無生管指定「客戶自取」製單
          </div>
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full min-w-[760px] table-fixed text-left text-xs">
                <colgroup>
                  {canShipKiosk && <col className="w-[38px]" />}
                  <col className="w-[104px]" />
                  <col className="w-[152px]" />
                  <col className="w-[116px]" />
                  <col />
                  <col className="w-[82px]" />
                  <col className="w-[88px]" />
                  <col className="w-[126px]" />
                </colgroup>
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                    {canShipKiosk && <th className="px-2 py-2 text-center" />}
                    <th className="px-3 py-2 font-semibold">預排時間</th>
                    <th className="px-3 py-2 font-semibold">客戶 / 工程名稱</th>
                    <th className="px-3 py-2 font-semibold">單號</th>
                    <th className="px-3 py-2 font-semibold">產品品名</th>
                    <th className="px-2 py-2 text-center font-semibold">出貨廠區</th>
                    <th className="px-2 py-2 text-right font-semibold">訂購數量</th>
                    <th className="px-2 py-2 text-center font-semibold">進度狀態</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filteredPickups.map((s) => {
                    const active = pickedPickup?.id === s.id;
                    const isReady = s.status === "已完成";
                    const isOverdue = !isReady && s.ship_date < today;
                    const { projectName, cleanSpec } = parseProjectAndSpec(s.spec_note, s.spec_summary);
                    const statusWord = isReady ? "已完成" : s.status === "待排" ? "待排" : "已接單";
                    const statusDate = isReady
                      ? toYmd(s.updated_at || s.created_at)
                      : s.status === "待排"
                      ? toYmd(s.created_at)
                      : toYmd(s.confirmed_at || s.updated_at || s.created_at);

                    return (
                      <tr
                        key={s.id}
                        data-keep-selection="true"
                        onClick={() => toggleSelectPickup(s)}
                        className={`cursor-pointer transition-colors ${
                          active || batchIds.includes(s.id)
                            ? "bg-[var(--site-js1-bg)]"
                            : "hover:bg-[var(--secondary)]/60"
                        }`}
                      >
                        {canShipKiosk && (
                          <td
                            className="px-2 py-2.5 text-center"
                            onClick={(ev) => ev.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={batchIds.includes(s.id)}
                              onChange={() => toggleBatchId(s.id)}
                              className="h-3.5 w-3.5 accent-[var(--primary)]"
                            />
                          </td>
                        )}
                        <td
                          className={`px-3 py-2.5 font-mono whitespace-nowrap ${
                            isOverdue ? "font-bold text-[var(--error)]" : "text-[var(--foreground)]"
                          }`}
                        >
                          {s.ship_date}
                        </td>
                        <td className="px-3 py-2.5 min-w-0">
                          <div className="font-bold text-[var(--foreground)] truncate">
                            {s.customer_name}
                          </div>
                          {projectName && (
                            <div className="truncate text-[10px] text-[var(--muted-foreground)]">
                              工程名稱：{projectName}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] text-[var(--secondary-foreground)] truncate">
                          {s.shanghua_mo_no || "待補單號"}
                        </td>
                        <td className="px-3 py-2.5 min-w-0">
                          <div className="font-semibold text-[var(--foreground)] truncate">
                            {cleanSpec || s.sku || "-"}
                          </div>
                          {s.sku && (
                            <div className="font-mono text-[10px] text-[var(--muted-foreground)] truncate">
                              {s.sku}
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-2.5 text-center whitespace-nowrap">
                          <span
                            className={`inline-block rounded border px-2 py-0.5 text-[11px] font-medium ${
                              s.factory_code === "JS1"
                                ? "border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                                : "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--site-jsh-text)]"
                            }`}
                          >
                            {s.factory_code}
                          </span>
                        </td>
                        <td className="px-2 py-2.5 text-right font-mono font-bold whitespace-nowrap text-[var(--foreground)]">
                          {s.main_qty + s.part_qty} {s.unit || "支"}
                        </td>
                        <td className="px-2 py-2.5 text-center font-mono text-[11px] whitespace-nowrap text-[var(--muted-foreground)]">
                          <span
                            className={`font-sans font-bold ${
                              isReady
                                ? "text-[var(--success)]"
                                : s.status === "待排"
                                ? "text-[var(--muted-foreground)]"
                                : "text-[var(--primary)]"
                            }`}
                          >
                            {statusWord}
                          </span>{" "}
                          {statusDate}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* 手機端客戶自取展開卡片 */}
            <div className="md:hidden p-2.5 space-y-2">
              {filteredPickups.map((s) => {
                const active = pickedPickup?.id === s.id;
                const isReady = s.status === "已完成";
                const isOverdue = !isReady && s.ship_date < today;
                const { projectName, cleanSpec } = parseProjectAndSpec(s.spec_note, s.spec_summary);
                const statusWord = isReady ? "已完成" : s.status === "待排" ? "待排" : "已接單";
                const statusDate = isReady
                  ? toYmd(s.updated_at || s.created_at)
                  : s.status === "待排"
                  ? toYmd(s.created_at)
                  : toYmd(s.confirmed_at || s.updated_at || s.created_at);

                return (
                  <div
                    key={s.id}
                    className={`rounded-xl border-2 overflow-hidden ${
                      active ? "border-[var(--primary)]" : "border-[var(--border)]"
                    }`}
                  >
                    <button
                      type="button"
                      data-keep-selection="true"
                      onClick={() => toggleSelectPickup(s)}
                      className={`w-full p-2.5 text-left ${
                        active ? "bg-[var(--site-js1-bg)]" : "bg-[var(--background)]"
                      }`}
                    >
                      <div className="flex items-stretch justify-between gap-2.5">
                        {canShipKiosk && (
                          <div
                            className="flex items-center pr-1"
                            onClick={(ev) => ev.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={batchIds.includes(s.id)}
                              onChange={() => toggleBatchId(s.id)}
                              className="h-4 w-4 accent-[var(--primary)]"
                            />
                          </div>
                        )}
                        <div className="min-w-0 flex-1 flex flex-col justify-between gap-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-xs font-bold truncate">{s.customer_name}</span>
                            {projectName && (
                              <span className="truncate text-[10px] text-[var(--secondary-foreground)]">
                                工程名稱：{projectName}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-semibold truncate">{cleanSpec || s.sku || "-"}</span>
                            <span className="shrink-0 font-mono font-bold">
                              {s.main_qty + s.part_qty} {s.unit || "支"}
                            </span>
                          </div>
                          <div className="font-mono text-[10px] text-[var(--muted-foreground)] truncate">
                            單號：{s.shanghua_mo_no || "待補單號"}
                          </div>
                        </div>
                        <div className="shrink-0 flex flex-col items-end justify-between gap-1 border-l border-[var(--border)]/70 pl-2 text-right">
                          <span className="rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 font-mono text-[10px] font-bold">
                            出貨廠區：{s.factory_code}
                          </span>
                          <span className={`font-mono text-[10px] ${isOverdue ? "font-bold text-[var(--error)]" : "text-[var(--muted-foreground)]"}`}>
                            預排時間 {s.ship_date}
                          </span>
                          <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                            <span className={`font-bold ${isReady ? "text-[var(--success)]" : s.status === "待排" ? "text-[var(--muted-foreground)]" : "text-[var(--primary)]"}`}>
                              {statusWord}
                            </span>{" "}
                            {statusDate}
                          </span>
                        </div>
                      </div>
                    </button>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* 統一置中浮出視窗：客戶預扣 / 客戶自取出貨作業（點空白區或左右滑關閉） */}
      {(pickedRes || pickedPickup) && (
        <div
          data-keep-selection="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3.5"
          onClick={closeShippingModal}
        >
          <div
            data-keep-selection="true"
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
                closeShippingModal();
                return;
              }
              setModalSwipeX(0);
            }}
            style={{
              transform: modalSwipeX ? `translateX(${modalSwipeX}px)` : undefined,
              opacity: modalSwipeX ? Math.max(0.35, 1 - Math.abs(modalSwipeX) / 260) : 1,
              transition: modalSwipeX ? "none" : "transform 160ms ease, opacity 160ms ease",
            }}
            className="flex w-full max-w-[440px] max-h-[82vh] flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--sidebar)] shadow-2xl"
          >
            <div className="flex shrink-0 items-start justify-between gap-2 border-b border-[var(--border)] bg-[var(--card)] px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="shrink-0 rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--primary)]">
                    {pickedRes ? "客戶預扣出貨" : "客戶自取出貨"}
                  </span>
                  <span className="text-xs font-bold text-[var(--foreground)] truncate">
                    {pickedRes ? pickedRes.customer_project : pickedPickup?.customer_name}
                  </span>
                </div>
                <div className="mt-1 text-[11px] font-semibold text-[var(--foreground)] truncate">
                  {activeSpec || activeSku || "請選擇料號"}
                </div>
                <div className="mt-0.5 flex items-center gap-2 font-mono text-[10px] text-[var(--muted-foreground)]">
                  <span>{activeSku || "未綁料號"}</span>
                  <span>·</span>
                  <span>{pickedRes ? `出貨日 ${pickedRes.due_date}` : `預排 ${pickedPickup?.ship_date}`}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={closeShippingModal}
                aria-label="關閉出貨視窗"
                className="shrink-0 rounded-lg border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--foreground)] hover:bg-[var(--secondary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 scrollbar-thin">
              {renderShippingModalContent()}
            </div>
          </div>
        </div>
      )}

      <ShippingFulfillModal
        open={Boolean(fulfillTarget)}
        channel="pickup"
        target={fulfillTarget}
        sites={activeSites}
        operators={operatorChoices}
        defaultOperator={operator}
        isOnline={isOnline}
        onClose={() => setFulfillTarget(null)}
        onSuccess={(summary) => {
          setSuccessBanner(summary);
          setFulfillTarget(null);
          onSelectPickup(null);
          onSelectReservation(null);
          void loadLists();
          onShipped(null);
        }}
      />

      {/* 貼心提醒：當日誤點取貨退回視窗（強制選操作人員 + 填退回原因） */}
      <SafeFormModal
        open={Boolean(returnTarget)}
        title="貼心提醒 · 退回取貨紀錄"
        subtitle={
          returnTarget
            ? `${returnTarget.spec_summary || returnTarget.sku}（${SITE_LABELS[returnTarget.site_code]} ${returnTarget.delta_qty}）`
            : undefined
        }
        isDirty={Boolean(returnOperator || returnReason.trim())}
        onClose={() => setReturnTarget(null)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setReturnTarget(null)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-2 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={returnSubmitting || !returnOperator || !returnReason.trim()}
              onClick={() => void handleConfirmReturn()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--error)] px-4 py-2 text-xs font-semibold text-white disabled:opacity-40"
            >
              {returnSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              確認退回補庫
            </button>
          </>
        }
      >
        <div className="space-y-4 text-xs">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between font-semibold">
              <span>1. 選擇退回操作人員</span>
              {!returnOperator && <span className="text-[var(--warning)]">必選</span>}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {operatorChoices.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => setReturnOperator(name)}
                  className={`min-h-[42px] rounded-lg border-2 px-2 text-xs font-bold transition-all ${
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

          <div className="space-y-1.5">
            <div className="flex items-center justify-between font-semibold">
              <span>2. 退回原因</span>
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

      {/* 批次出貨結單確認彈窗（臨單自取／客戶自取多筆一次結單） */}
      <SafeFormModal
        open={batchModalOpen}
        title={`批次出貨結單（共 ${batchIds.length} 筆）`}
        maxWidthClass="max-w-md"
        onClose={() => setBatchModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setBatchModalOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={batchBusy || !batchOperator || batchIds.length === 0}
              onClick={async () => {
                setBatchBusy(true);
                setBatchError("");
                let okCount = 0;
                const errs: string[] = [];
                try {
                  if (mode === "reservation") {
                    const targets = reservations.filter((r) => batchIds.includes(r.id));
                    for (const r of targets) {
                      const res = await fetch("/api/shipping/fulfill", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          action: "fulfill",
                          channel: "pickup",
                          source_type: "reservation",
                          source_id: r.id,
                          operator_name: batchOperator,
                          note: batchNote.trim(),
                          actual_qty: r.remaining_qty,
                          adj_mode: "none",
                        }),
                      });
                      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
                      if (res.ok && json.ok) okCount += 1;
                      else errs.push(`${r.customer_project} ${r.sku}: ${json.error || "失敗"}`);
                    }
                  } else {
                    const targets = pickupSchedules.filter((s) => batchIds.includes(s.id));
                    for (const s of targets) {
                      const res = await fetch("/api/shipping/fulfill", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          action: "fulfill",
                          channel: "pickup",
                          source_type: "schedule",
                          source_id: s.id,
                          operator_name: batchOperator,
                          note: batchNote.trim(),
                          actual_qty: Math.max(1, s.main_qty + s.part_qty),
                          adj_mode: "none",
                        }),
                      });
                      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
                      if (res.ok && json.ok) okCount += 1;
                      else errs.push(`${s.customer_name} ${s.sku}: ${json.error || "失敗"}`);
                    }
                  }
                  if (errs.length > 0) {
                    setBatchError(`成功 ${okCount} 筆，失敗 ${errs.length} 筆：${errs[0]}`);
                  } else {
                    setBatchModalOpen(false);
                    setBatchIds([]);
                    setSuccessBanner(`已完成批次出貨結單共 ${okCount} 筆`);
                    void loadLists();
                    onShipped(null);
                  }
                } finally {
                  setBatchBusy(false);
                }
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-4 py-1.5 text-xs font-bold text-white disabled:opacity-40"
            >
              {batchBusy && <Loader2 className="h-3 w-3 animate-spin" />}
              確認批次結單
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between font-semibold">
              <span>1. 選擇操作人員</span>
              {!batchOperator && <span className="text-[var(--warning)]">必選</span>}
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {operatorChoices.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => setBatchOperator(name)}
                  className={`min-h-[34px] rounded-lg border px-2 text-xs font-bold transition-colors truncate ${
                    batchOperator === name
                      ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
                  }`}
                >
                  {name}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <label className="block font-semibold">2. 統一出貨備註（選填）</label>
            <input
              type="text"
              value={batchNote}
              onChange={(e) => setBatchNote(e.target.value)}
              placeholder="例如：林先生一次載走"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
            />
          </div>

          {batchError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {batchError}
            </div>
          )}
        </div>
      </SafeFormModal>
    </div>
  );
}
