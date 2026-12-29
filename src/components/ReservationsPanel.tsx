"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Plus,
  Loader2,
  ClipboardList,
  Eye,
  EyeOff,
  Folder,
  AlertCircle,
  Trash2,
  Sparkles,
  AlertTriangle,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { NoticeDialog } from "@/components/NoticeDialog";
import { getTodayIso } from "@/lib/taiwanTime";
import { QuantityInput } from "@/components/QuantityInput";
import { DatePickerInput } from "@/components/DatePickerInput";
import {
  createDefaultHistoryPeriod,
  HistoryPeriodFilter,
  isDateInHistoryPeriod,
  type HistoryPeriodState,
} from "@/components/HistoryPeriodFilter";
import { getRestDayInfo } from "@/lib/twHolidays";
import {
  formatOrderMmDd,
  groupReservationOrders,
  type GroupedReservationOrder,
} from "@/lib/orderGrouping";
import {
  DEFAULT_SITES,
  getSiteBadgeClass,
  getSiteLabel,
  isDefaultJs1Product,
  resolveJs1SiteCode,
  SITE_LABELS,
  siteSupportsLine,
  type CatalogItem,
  type NegativeStockAlertItem,
  type ProductionLineType,
  type ReservationItem,
  type SiteCode,
  type SiteItem,
} from "@/types/erp";

interface LineStockInfo {
  js1_qty: number;
  jsh_qty: number;
  w3_qty: number;
  site_available_quantities?: Record<string, number>;
  available_qty: number;
  reserved_qty: number;
}

interface LineScheduleBrief {
  id: string;
  factory_code: "JS1" | "JSH";
  ship_date: string;
  status: string;
  main_qty: number;
  part_qty: number;
  shanghua_mo_no: string;
}

type LineCategoryFilter = "全部" | "線架" | "線槽" | "燈槽" | "配件";
const LINE_CATEGORIES: LineCategoryFilter[] = ["全部", "線架", "線槽", "燈槽", "配件"];

interface ProductLine {
  key: string;
  site_code: SiteCode;
  category: LineCategoryFilter;
  sku: string;
  specSummary: string;
  nature: string;
  attribute: string;
  material: string;
  unit: string;
  qty: number;
  routeMode: "reserve" | "schedule";
  query: string;
  results: CatalogItem[];
  searching: boolean;
  stockInfo: LineStockInfo | null;
  activeSchedules: LineScheduleBrief[];
  loadingStock: boolean;
}

interface ScheduleMatch {
  id: string;
  factory_code: "JS1" | "JSH";
  ship_date: string;
  customer_name: string;
  shanghua_mo_no: string;
  main_qty: number;
  part_qty: number;
  spec_note: string;
  delivery_method: string;
  sku: string;
}

function makeIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `res_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function createEmptyLine(defaultSite: SiteCode = "JS1"): ProductLine {
  return {
    key: `line_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    site_code: defaultSite,
    category: "全部",
    sku: "",
    specSummary: "",
    nature: "",
    attribute: "",
    material: "",
    unit: "",
    qty: 1,
    routeMode: "reserve",
    query: "",
    results: [],
    searching: false,
    stockInfo: null,
    activeSchedules: [],
    loadingStock: false,
  };
}

interface ReservationsPanelProps {
  selectedReservationId: string | null;
  onSelectReservation: (item: ReservationItem, groupItems?: ReservationItem[]) => void;
  isOnline: boolean;
  canReserve?: boolean;
  sites?: SiteItem[];
  operatorName?: string;
  refreshSignal: number;
  onChanged: () => void;
  onScheduleCreated?: () => void;
  onNegativeStockDetected?: (items: NegativeStockAlertItem[]) => void;
  modalOnly?: boolean;
  externalOpenRequest?: { dueDate: string; nonce: number } | null;
  onExternalModalClose?: () => void;
}

export function ReservationsPanel({
  selectedReservationId,
  onSelectReservation,
  isOnline,
  canReserve = true,
  sites,
  operatorName = "",
  refreshSignal,
  onChanged,
  onScheduleCreated,
  onNegativeStockDetected,
  modalOnly = false,
  externalOpenRequest = null,
  onExternalModalClose,
}: ReservationsPanelProps) {
  const activeSites = sites && sites.length > 0 ? sites : DEFAULT_SITES;
  const siteCodes = activeSites.map((s) => s.code);
  const [items, setItems] = useState<ReservationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const hasLoadedRef = useRef(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [q, setQ] = useState("");
  const [resTab, setResTab] = useState<"active" | "history">("active");
  const [historyPeriod, setHistoryPeriod] = useState<HistoryPeriodState>(createDefaultHistoryPeriod);
  const [showVoided, setShowVoided] = useState(true);

  // 新增預扣彈窗狀態（比照新增排程：先填客戶+預定出貨日+單號 → 逐品項選廠區與產編）
  const [modalOpen, setModalOpen] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [moSuffix, setMoSuffix] = useState("");
  const [soSuffix, setSoSuffix] = useState("");
  const [dueDate, setDueDate] = useState(getTodayIso());
  const [lines, setLines] = useState<ProductLine[]>([createEmptyLine("JS1")]);
  const [note, setNote] = useState("");
  const [scheduleMatches, setScheduleMatches] = useState<ScheduleMatch[]>([]);
  const [moConflict, setMoConflict] = useState<{
    exists: boolean;
    schedules: Array<{ id: string; factory_code: string; ship_date: string; customer_name: string; main_qty: number; part_qty: number }>;
    reservations: Array<{ id: string; sku: string; site_code: SiteCode; customer_project: string; original_qty: number }>;
  }>({ exists: false, schedules: [], reservations: [] });
  const [moConfirmOpen, setMoConfirmOpen] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const searchTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const today = useMemo(() => getTodayIso(), []);

  const historyMonthParam =
    historyPeriod.mode === "month"
      ? `${historyPeriod.year}-${String(historyPeriod.monthIndex + 1).padStart(2, "0")}`
      : "";

  const fetchReservations = useCallback(async () => {
    const isInitial = !hasLoadedRef.current;
    if (isInitial) setLoading(true);
    setErrorMsg("");
    try {
      const monthPart = historyMonthParam
        ? `&month=${encodeURIComponent(historyMonthParam)}`
        : "";
      const res = await fetch(
        `/api/reservations?includeVoided=${showVoided ? "true" : "false"}${monthPart}`,
        { cache: "no-store" }
      );
      const json = (await res.json()) as { items?: ReservationItem[]; error?: string };
      if (!res.ok) {
        setErrorMsg(json.error || "讀取預扣單失敗");
        if (isInitial) setItems([]);
        return;
      }
      setItems(json.items ?? []);
      hasLoadedRef.current = true;
    } catch {
      setErrorMsg("連線失敗");
      if (isInitial) setItems([]);
    } finally {
      if (isInitial) setLoading(false);
    }
  }, [showVoided, historyMonthParam]);

  useEffect(() => {
    if (modalOnly) return;
    void fetchReservations();
  }, [fetchReservations, refreshSignal, modalOnly]);

  const fullMoNo = moSuffix.trim() ? `OO${moSuffix.trim()}` : "";
  const fullSoNo = soSuffix.trim() ? `IS${soSuffix.trim()}` : "";

  // 輸入客戶名稱或製造單號時，自動比對生管排程並於製造單號下方提供一鍵帶入
  useEffect(() => {
    if (!modalOpen) return;
    const c = customerName.trim();
    const m = fullMoNo;
    if (c.length < 1 && m.length < 4) {
      setScheduleMatches([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams();
        if (m.length >= 4) params.set("mo", m);
        else if (c.length >= 1) params.set("customer", c);
        const res = await fetch(`/api/schedules/lookup?${params.toString()}`, {
          cache: "no-store",
        });
        const json = (await res.json()) as { items?: ScheduleMatch[] };
        setScheduleMatches(json.items ?? []);
      } catch {
        setScheduleMatches([]);
      }
    }, 260);
    return () => clearTimeout(timer);
  }, [modalOpen, customerName, fullMoNo]);

  // 製造單號雙向防衝突檢查（檢查生管排程與客戶預扣單）
  useEffect(() => {
    if (!modalOpen) return;
    const m = fullMoNo;
    if (m.length < 4) {
      setMoConflict({ exists: false, schedules: [], reservations: [] });
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/mo/check?mo=${encodeURIComponent(m)}`, { cache: "no-store" });
        const json = (await res.json()) as typeof moConflict;
        setMoConflict({
          exists: Boolean(json.exists),
          schedules: json.schedules ?? [],
          reservations: json.reservations ?? [],
        });
      } catch {
        setMoConflict({ exists: false, schedules: [], reservations: [] });
      }
    }, 280);
    return () => clearTimeout(timer);
  }, [modalOpen, fullMoNo]);

  const applyScheduleMatch = (match: ScheduleMatch) => {
    setCustomerName(match.customer_name);
    if (match.shanghua_mo_no) {
      setMoSuffix(match.shanghua_mo_no.replace(/^OO/i, ""));
    }
    if (match.ship_date) setDueDate(match.ship_date);
    if (match.spec_note) {
      setNote((prev) => (prev ? prev : match.spec_note));
    }
    if (match.sku) {
      const qty = Math.max(1, match.main_qty + match.part_qty);
      setLines((prev) => {
        const hasEmpty = prev.length === 1 && !prev[0].sku;
        const newLine: ProductLine = {
          key: `line_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          site_code: match.factory_code,
          category: "全部",
          sku: match.sku,
          specSummary: match.spec_note || match.sku,
          nature: "",
          attribute: "",
          material: "",
          unit: "支",
          qty,
          routeMode: "reserve",
          query: "",
          results: [],
          searching: false,
          stockInfo: null,
          activeSchedules: [],
          loadingStock: false,
        };
        return hasEmpty ? [newLine] : [...prev, newLine];
      });
      void loadLineStockAndSchedule(
        `line_${Date.now()}`,
        match.sku
      );
    }
    setScheduleMatches([]);
  };

  const closeCreateModal = () => {
    setModalOpen(false);
    onExternalModalClose?.();
  };

  const openCreateModal = (presetDueDate?: string) => {
    setCustomerName("");
    setMoSuffix("");
    setSoSuffix("");
    setDueDate(presetDueDate || getTodayIso());
    setLines([createEmptyLine("JS1")]);
    setNote("");
    setScheduleMatches([]);
    setMoConflict({ exists: false, schedules: [], reservations: [] });
    setMoConfirmOpen(false);
    setFormError("");
    setIdempotencyKey(makeIdempotencyKey());
    setModalOpen(true);
  };

  const consumedExternalNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!externalOpenRequest || !canReserve) return;
    if (consumedExternalNonceRef.current === externalOpenRequest.nonce) return;
    consumedExternalNonceRef.current = externalOpenRequest.nonce;
    openCreateModal(externalOpenRequest.dueDate);
  }, [externalOpenRequest, canReserve]);

  const addProductLine = () => {
    setLines((prev) => [
      ...prev,
      createEmptyLine(prev[prev.length - 1]?.site_code || "JS1"),
    ]);
  };

  const removeProductLine = (key: string) => {
    setLines((prev) => (prev.length > 1 ? prev.filter((l) => l.key !== key) : prev));
  };

  const updateLine = (key: string, patch: Partial<ProductLine>) => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const loadLineStockAndSchedule = async (key: string, sku: string) => {
    updateLine(key, { loadingStock: true });
    try {
      const [invRes, schedRes] = await Promise.all([
        fetch(`/api/inventory?sku=${encodeURIComponent(sku)}`, { cache: "no-store" }),
        fetch(`/api/schedules/lookup?sku=${encodeURIComponent(sku)}`, { cache: "no-store" }),
      ]);
      const invJson = invRes.ok
        ? ((await invRes.json()) as Partial<LineStockInfo>)
        : null;
      const schedJson = schedRes.ok
        ? ((await schedRes.json()) as { items?: LineScheduleBrief[] })
        : null;

      setLines((prev) =>
        prev.map((l) =>
          l.key === key || l.sku === sku
            ? {
                ...l,
                loadingStock: false,
                stockInfo: invJson
                  ? {
                      js1_qty: invJson.js1_qty ?? 0,
                      jsh_qty: invJson.jsh_qty ?? 0,
                      w3_qty: invJson.w3_qty ?? 0,
                      site_available_quantities: invJson.site_available_quantities ?? undefined,
                      available_qty: invJson.available_qty ?? 0,
                      reserved_qty: invJson.reserved_qty ?? 0,
                    }
                  : { js1_qty: 0, jsh_qty: 0, w3_qty: 0, available_qty: 0, reserved_qty: 0 },
                activeSchedules: schedJson?.items ?? [],
              }
            : l
        )
      );
    } catch {
      updateLine(key, { loadingStock: false });
    }
  };

  const searchLineSku = (
    key: string,
    queryText: string,
    overrideCategory?: LineCategoryFilter
  ) => {
    const targetLine = lines.find((l) => l.key === key);
    const cat = overrideCategory ?? targetLine?.category ?? "全部";

    updateLine(key, { query: queryText, ...(overrideCategory ? { category: overrideCategory } : {}) });
    const prevTimer = searchTimersRef.current[key];
    if (prevTimer) clearTimeout(prevTimer);

    const trimmed = queryText.trim();
    if (!trimmed) {
      updateLine(key, { results: [], searching: false });
      return;
    }

    searchTimersRef.current[key] = setTimeout(async () => {
      updateLine(key, { searching: true });
      try {
        const params = new URLSearchParams({
          q: trimmed,
          pageSize: "30",
          stockableOnly: "true",
          smartPrefix: "true",
        });
        if (cat === "線架" || cat === "線槽" || cat === "燈槽") {
          params.set("nature", cat);
        } else if (cat === "配件") {
          params.set("attribute", "配件");
        }
        const res = await fetch(`/api/catalog?${params.toString()}`, { cache: "no-store" });
        const json = (await res.json()) as { items?: CatalogItem[] };
        updateLine(key, { results: json.items ?? [], searching: false });
      } catch {
        updateLine(key, { results: [], searching: false });
      }
    }, 250);
  };

  const validLines = lines.filter((l) => l.sku && l.qty > 0);
  const reserveLines = validLines.filter((l) => l.routeMode !== "schedule");
  const scheduleLines = validLines.filter((l) => l.routeMode === "schedule");
  const activeFactories = useMemo(
    () => activeSites.filter((s) => s.is_active && s.site_type === "factory"),
    [activeSites]
  );

  const pickFactoryForLine = (l: ProductLine): SiteCode => {
    const js1Code = resolveJs1SiteCode(activeFactories);
    const isJs1Def = isDefaultJs1Product({
      nature: l.nature,
      attribute: l.attribute,
      material: l.material,
      spec_summary: l.specSummary,
    });
    const lineType: ProductionLineType =
      l.attribute === "配件"
        ? "配件"
        : l.nature === "線架" || l.specSummary.includes("線架")
        ? "線架"
        : l.nature === "燈槽" || l.specSummary.includes("燈槽")
        ? "燈槽"
        : "線槽";
    const curSite = activeFactories.find((f) => f.code === l.site_code);
    if (curSite && siteSupportsLine(curSite, lineType)) return curSite.code;
    if (isJs1Def && js1Code) return js1Code;
    const matched = activeFactories.find((f) => siteSupportsLine(f, lineType));
    return matched?.code || activeFactories[0]?.code || "JS1";
  };

  const executeCreate = async () => {
    setFormError("");
    if (!isOnline) {
      setFormError("目前離線，無法建立訂單");
      return;
    }
    if (!customerName.trim() || !dueDate || validLines.length === 0) {
      setFormError("請填寫客戶名稱、預定出貨日，並選擇至少一項產品");
      return;
    }

    setSubmitting(true);
    try {
      // 1. 有庫存／鎖庫品項 → 建立客戶預扣（安排取貨）
      if (reserveLines.length > 0) {
        const res = await fetch("/api/reservations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            customer_project: customerName.trim(),
            mo_no: fullMoNo,
            sales_order_no: fullSoNo,
            site_code: reserveLines[0].site_code,
            due_date: dueDate,
            items: reserveLines.map((l) => ({
              sku: l.sku,
              qty: l.qty,
              site_code: l.site_code,
            })),
            note: note.trim(),
            created_by: operatorName,
            idempotency_key: idempotencyKey,
          }),
        });
        const json = (await res.json()) as { ok?: boolean; error?: string };
        if (!res.ok || !json.ok) {
          setFormError(json.error || "建立預扣失敗");
          return;
        }
      }

      // 2. 無庫存轉排程品項 → 直接建立生產排程（客戶自取）
      if (scheduleLines.length > 0) {
        const sRes = await fetch("/api/schedules", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            factory_code: pickFactoryForLine(scheduleLines[0]),
            ship_date: dueDate,
            customer_name: customerName.trim(),
            shanghua_mo_no: fullMoNo,
            delivery_method: "客戶自取",
            order_purpose: "customer",
            spec_note: note.trim() ? `臨時訂單轉排程｜${note.trim()}` : "臨時訂單無庫存轉排程",
            items: scheduleLines.map((l) => ({
              sku: l.sku,
              qty: l.qty,
              factory_code: pickFactoryForLine(l),
              attribute: l.attribute,
              spec_summary: l.specSummary,
            })),
            created_by: operatorName,
            idempotency_key: `${idempotencyKey}_sched`,
          }),
        });
        const sJson = (await sRes.json()) as { ok?: boolean; error?: string };
        if (!sRes.ok || !sJson.ok) {
          setFormError(sJson.error || "轉入生產排程失敗");
          return;
        }
        onScheduleCreated?.();
      }

      closeCreateModal();
      onChanged();
      if (!modalOnly) void fetchReservations();

      // 偵測本次預扣送出後是否有負數庫存品項 → 跳出「是否建立排程？」提醒浮窗
      if (reserveLines.length > 0 && onNegativeStockDetected) {
        const negAlerts: NegativeStockAlertItem[] = [];
        for (const l of reserveLines) {
          const si = l.stockInfo;
          const siteAvailBefore = si
            ? si.site_available_quantities?.[l.site_code] ??
              (l.site_code === "JS1"
                ? si.js1_qty
                : l.site_code === "JSH"
                ? si.jsh_qty
                : si.w3_qty)
            : 0;
          const afterQty = siteAvailBefore - l.qty;
          if (afterQty < 0) {
            negAlerts.push({
              sku: l.sku,
              spec_summary: l.specSummary || l.sku,
              unit: l.unit || "支",
              nature: l.nature,
              attribute: l.attribute,
              material: l.material,
              site_code: l.site_code,
              current_qty: afterQty,
              shortage_qty: Math.abs(afterQty),
              customer_name: customerName.trim(),
              mo_no: fullMoNo,
            });
          }
        }
        if (negAlerts.length > 0) {
          onNegativeStockDetected(negAlerts);
        }
      }
    } catch {
      setFormError("連線失敗");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreate = () => {
    if (moConflict.exists) {
      setMoConfirmOpen(true);
      return;
    }
    void executeCreate();
  };

  // 排序：未作廢逾期置頂 → 進行中 → 已出完 → 已作廢
  const filteredAndSorted = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const list = items.filter((r) => {
      if (!kw) return true;
      const hay = `${r.sku} ${r.customer_project} ${r.mo_no || ""} ${r.sales_order_no || ""} ${r.spec_summary || ""} ${r.note}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });

    const rank = (r: ReservationItem) => {
      if (r.is_voided) return 3;
      if (r.remaining_qty === 0 || r.status === "已出完") return 2;
      if (r.due_date < today) return 0;
      return 1;
    };

    return [...list].sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      return a.due_date.localeCompare(b.due_date);
    });
  }, [items, q, today]);

  const activeReservations = useMemo(
    () =>
      filteredAndSorted.filter(
        (r) => !r.is_voided && r.remaining_qty > 0 && r.status !== "已出完"
      ),
    [filteredAndSorted]
  );

  const historyReservationsAll = useMemo(
    () =>
      filteredAndSorted.filter(
        (r) => r.is_voided || r.remaining_qty === 0 || r.status === "已出完"
      ),
    [filteredAndSorted]
  );

  const historyReservations = useMemo(
    () =>
      historyReservationsAll.filter((r) =>
        isDateInHistoryPeriod(r.due_date || r.created_at, historyPeriod)
      ),
    [historyReservationsAll, historyPeriod]
  );

  const activeGroups = useMemo(
    () => groupReservationOrders(activeReservations),
    [activeReservations]
  );
  const historyAllGroups = useMemo(
    () => groupReservationOrders(historyReservationsAll),
    [historyReservationsAll]
  );
  const historyGroups = useMemo(
    () => groupReservationOrders(historyReservations),
    [historyReservations]
  );

  const renderReservationOrderCards = (
    groups: GroupedReservationOrder[],
    isHistory: boolean
  ) => (
    <div className="space-y-2">
      {groups.map((grp) => {
        const primary = grp.items[0];
        const allVoided = grp.items.every((x) => x.is_voided);
        const isOverdue = !isHistory && !allVoided && grp.due_date < today;
        const selected = grp.items.some((x) => x.id === selectedReservationId);
        const docNo =
          [grp.sales_order_no, grp.mo_no].filter(Boolean).join(" / ") || "未填單號";
        const creator = grp.items.map((x) => x.created_by).find(Boolean) || "";
        return (
          <button
            key={grp.groupKey}
            type="button"
            data-keep-selection="true"
            onClick={() => onSelectReservation(primary, grp.items)}
            className={`w-full rounded-xl border p-3 text-left transition-colors space-y-2 ${
              selected
                ? "border-[var(--primary)] bg-[var(--site-js1-bg)]/45 ring-1 ring-inset ring-[var(--primary)]"
                : "border-[var(--border)] bg-[var(--card)] hover:bg-[var(--secondary)]/40"
            }`}
          >
            {/* 上半層：左客戶端、右內部／確認端（人員姓名移至日期左邊） */}
            <div
              className={`space-y-1 border-b border-[var(--border)]/70 pb-2 ${
                allVoided ? "doc-voided" : ""
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[var(--foreground)] truncate">
                  {grp.customer_project}
                </span>
                <div className="shrink-0 flex items-center gap-1.5 whitespace-nowrap">
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${getSiteBadgeClass(
                      grp.site_codes[0] || "JS1",
                      activeSites
                    )}`}
                  >
                    {grp.site_codes.map((c) => getSiteLabel(c, activeSites)).join("/")}
                  </span>
                  <span
                    className={`text-[10.5px] font-bold ${
                      allVoided
                        ? "text-[var(--muted-foreground)]"
                        : isHistory
                        ? "text-[var(--success)]"
                        : isOverdue
                        ? "text-[var(--error)]"
                        : "text-[var(--primary)]"
                    }`}
                  >
                    {allVoided
                      ? "已作廢"
                      : isHistory
                      ? "已取貨"
                      : isOverdue
                      ? "逾期"
                      : "進行中"}
                  </span>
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

            {/* 下半層：同單產品明細（外部最多顯示 3 項，其餘點進詳情展開） */}
            <div className="space-y-1">
              {grp.items.slice(0, 3).map((r) => {
                const avail = r.site_available_qty ?? -r.remaining_qty;
                const isNeg = !isHistory && !r.is_voided && avail < 0;
                return (
                  <div
                    key={r.id}
                    className={`flex items-center justify-between gap-2 text-[11px] ${
                      r.is_voided ? "doc-voided" : ""
                    }`}
                  >
                    <span className="font-semibold text-[var(--foreground)] truncate">
                      {r.spec_summary || r.sku}
                    </span>
                    <div className="shrink-0 flex items-center gap-1.5 font-mono whitespace-nowrap">
                      {isNeg && (
                        <span className="rounded bg-red-100 px-1 py-0.5 font-sans text-[9.5px] font-bold text-[var(--error)]">
                          缺貨
                        </span>
                      )}
                      <span className="font-bold text-[var(--foreground)]">
                        {isHistory
                          ? `${r.original_qty} ${r.unit || "支"}`
                          : `剩 ${r.remaining_qty} / 原 ${r.original_qty}`}
                      </span>
                    </div>
                  </div>
                );
              })}
              {grp.items.length > 3 && (
                <div className="pt-0.5 text-[10px] font-semibold text-[var(--primary)]">
                  … 還有 {grp.items.length - 3} 項品項，點擊檢視全部
                </div>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );

  const isDirty = Boolean(
    customerName.trim() ||
      moSuffix.trim() ||
      soSuffix.trim() ||
      note.trim() ||
      lines.some((l) => l.sku || l.query.trim())
  );

  return (
    <div className={modalOnly ? "" : "space-y-2.5 md:space-y-3"}>
      {!modalOnly && (
        <>
      {/* 頂部工具列（手機緊貼頂部固定＋實底遮罩、電腦維持單排） */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex flex-col md:flex-row md:flex-wrap md:items-center gap-2 shadow-sm md:shadow-none">
        <div className="flex items-center gap-1.5 md:contents">
          <div className="relative flex-1 min-w-0 md:min-w-[180px] md:order-2">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜尋客戶、單號或編號"
              className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
            />
          </div>

          {canReserve && (
            <button
              type="button"
              onClick={() => openCreateModal()}
              className="hidden md:inline-flex shrink-0 h-8 whitespace-nowrap items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-foreground)] md:order-5"
            >
              <Plus className="h-3.5 w-3.5" />
              新增預扣
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-1.5 md:contents">
          <div className="inline-flex h-8 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 md:order-1">
            <button
              type="button"
              onClick={() => setResTab("active")}
              className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 md:px-3 text-xs font-bold transition-colors ${
                resTab === "active"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <span className="md:hidden">進行中 ({activeGroups.length})</span>
              <span className="hidden md:inline">進行中預扣單 ({activeGroups.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setResTab("history")}
              className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 md:px-3 text-xs font-bold transition-colors ${
                resTab === "history"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <span className="md:hidden">歷史 ({historyAllGroups.length})</span>
              <span className="hidden md:inline">已取貨 / 已作廢 ({historyAllGroups.length})</span>
            </button>
          </div>

          {resTab === "history" && (
            <button
              type="button"
              onClick={() => setShowVoided((v) => !v)}
              aria-label={showVoided ? "顯示已作廢" : "隱藏已作廢"}
              title={showVoided ? "目前顯示已作廢（點此隱藏）" : "目前隱藏已作廢（點此顯示）"}
              className={`shrink-0 h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border px-2 md:px-2.5 text-xs font-medium transition-colors md:order-3 ${
                showVoided
                  ? "border-[var(--primary)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                  : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              {showVoided ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              <Folder className="h-3.5 w-3.5 md:hidden" />
              <span className="hidden md:inline">{showVoided ? "顯示已作廢" : "隱藏已作廢"}</span>
            </button>
          )}
        </div>
      </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-[var(--error)] bg-red-50 px-4 py-2.5 text-xs text-[var(--error)]">
          {errorMsg}
        </div>
      )}

      {/* 清單（依書籤頁切換） */}
      {loading ? (
        <div className="flex items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--card)] py-14 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          載入中...
        </div>
      ) : resTab === "active" ? (
        activeGroups.length === 0 ? (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
            <ClipboardList className="h-7 w-7 opacity-40" />
            <span>目前無待取貨預扣單</span>
          </div>
        ) : (
          renderReservationOrderCards(activeGroups, false)
        )
      ) : (
        <div className="space-y-2.5">
          <HistoryPeriodFilter
            value={historyPeriod}
            onChange={setHistoryPeriod}
            totalCount={historyAllGroups.length}
            visibleCount={historyGroups.length}
          />
          {historyGroups.length === 0 ? (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
              <ClipboardList className="h-7 w-7 opacity-40" />
              <span>尚無已取貨或已作廢紀錄</span>
            </div>
          ) : (
            renderReservationOrderCards(historyGroups, true)
          )}
        </div>
      )}
        </>
      )}

      {/* 新增預扣彈窗（比照新增排程統一版型） */}
      <SafeFormModal
        open={modalOpen}
        title="新增預扣"
        isDirty={isDirty}
        onClose={closeCreateModal}
        footer={
          <div className="flex w-full items-center justify-between gap-3">
            <div className="flex-1 text-center">
              {(() => {
                const rest = getRestDayInfo(dueDate);
                return rest.isRestDay ? (
                  <span className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-bold text-[var(--error)]">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    預定出貨為休息日（{rest.label}）
                  </span>
                ) : null;
              })()}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={closeCreateModal}
                className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-[11px] font-medium"
              >
                取消
              </button>
              <button
                type="button"
                disabled={
                  submitting ||
                  !isOnline ||
                  !customerName.trim() ||
                  validLines.length === 0
                }
                onClick={handleCreate}
                className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
              >
                {submitting && <Loader2 className="h-3 w-3 animate-spin" />}
                {reserveLines.length > 0 && scheduleLines.length > 0
                  ? `預扣 ${reserveLines.length} · 轉排程 ${scheduleLines.length}`
                  : scheduleLines.length > 0
                  ? `無庫存轉排程 (${scheduleLines.length} 項)`
                  : `建立預扣 (${reserveLines.length} 項)`}
              </button>
            </div>
          </div>
        }
      >
        <div className="min-h-[460px] space-y-4 text-xs pb-16">
          {/* 1. 第 1 列：客戶名稱（左） + 預定出貨日（右） */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold text-[var(--foreground)]">客戶名稱</label>
              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="輸入客戶名稱"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-[var(--foreground)]">
                預定出貨日
              </label>
              <DatePickerInput value={dueDate} onChange={setDueDate} />
            </div>
          </div>

          {/* 2. 第 2 列：製造單號 OO（左） + 銷貨單號 IS（右） */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold text-[var(--foreground)]">
                製造單號（選填）
              </label>
              <div className="flex items-center overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--background)] focus-within:border-[var(--primary)]">
                <span className="border-r border-[var(--border)] bg-[var(--secondary)] px-2.5 py-2 font-mono text-xs font-bold text-[var(--foreground)]">
                  OO
                </span>
                <input
                  type="text"
                  value={moSuffix}
                  onChange={(e) =>
                    setMoSuffix(e.target.value.replace(/^OO/i, "").replace(/\s+/g, ""))
                  }
                  placeholder="1151213001"
                  className="w-full bg-transparent px-2.5 py-2 font-mono text-xs focus:outline-none"
                />
              </div>
              {/* 輸入客戶名稱時，自動帶出生管排程已建立的製造單號 */}
              {scheduleMatches.length > 0 && (
                <div className="mt-1.5 rounded-lg border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] p-2 space-y-1">
                  <div className="flex items-center gap-1 text-[10px] font-bold text-[var(--site-js1-text)]">
                    <Sparkles className="h-3 w-3" />
                    生產排程製造單號（點選帶入）
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {scheduleMatches.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => applyScheduleMatch(m)}
                        className="rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--foreground)] hover:border-[var(--primary)]"
                      >
                        {m.shanghua_mo_no || `${m.factory_code} ${m.ship_date}`}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div>
              <label className="mb-1 block font-semibold text-[var(--foreground)]">
                銷貨單號（選填）
              </label>
              <div className="flex items-center overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--background)] focus-within:border-[var(--primary)]">
                <span className="border-r border-[var(--border)] bg-[var(--secondary)] px-2.5 py-2 font-mono text-xs font-bold text-[var(--foreground)]">
                  IS
                </span>
                <input
                  type="text"
                  value={soSuffix}
                  onChange={(e) =>
                    setSoSuffix(e.target.value.replace(/^IS/i, "").replace(/\s+/g, ""))
                  }
                  placeholder="1151213001"
                  className="w-full bg-transparent px-2.5 py-2 font-mono text-xs focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* 製造單號重複警示 */}
          {moConflict.exists && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50/80 p-2.5 space-y-1 text-[11px] text-[var(--error)]">
              <div className="flex items-center gap-1 font-bold">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                此製造單號（{fullMoNo}）已建立，請確認是否重複下單：
              </div>
              {moConflict.schedules.map((s) => (
                <div key={s.id} className="pl-4 text-[var(--foreground)]">
                  · 生產排程：{s.customer_name}（{s.factory_code} · {s.ship_date} · 排產{" "}
                  {s.main_qty + s.part_qty}）
                </div>
              ))}
              {moConflict.reservations.map((r) => (
                <div key={r.id} className="pl-4 text-[var(--foreground)]">
                  · 客戶預扣：{r.customer_project}（{r.sku} · {SITE_LABELS[r.site_code]} · 訂單量{" "}
                  {r.original_qty}）
                </div>
              ))}
            </div>
          )}

          {/* 3. 多樣產品編號（比照新增排程：逐品項選 JS1/JSH/倉庫 + 產編 + 數量） */}
          <div className="space-y-2 border-t border-[var(--border)] pt-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--foreground)]">
                產品編號 ({lines.length})
              </span>
              <button
                type="button"
                onClick={addProductLine}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-2.5 py-1 text-[11px] font-bold text-[var(--site-js1-text)] hover:opacity-90"
              >
                <Plus className="h-3.5 w-3.5" />
                新增產品
              </button>
            </div>

            <div className="space-y-2.5">
              {lines.map((line, idx) => (
                <div
                  key={line.key}
                  className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-2.5 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                        品項 #{idx + 1}
                      </span>
                      <div className="inline-flex flex-wrap rounded-md border border-[var(--border)] bg-[var(--card)] p-0.5">
                        {siteCodes.map((s) => (
                          <button
                            key={s}
                            type="button"
                            onClick={() => updateLine(line.key, { site_code: s })}
                            className={`rounded px-2 py-0.5 text-[10px] font-bold transition-colors ${
                              line.site_code === s
                                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                            }`}
                          >
                            {getSiteLabel(s, activeSites)}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {!line.sku && (
                        <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--card)] p-0.5">
                          {LINE_CATEGORIES.map((cat) => (
                            <button
                              key={cat}
                              type="button"
                              onClick={() => {
                                const js1Code = resolveJs1SiteCode(activeSites);
                                const sitePatch =
                                  cat === "配件" && js1Code ? { site_code: js1Code } : {};
                                if (line.query.trim()) {
                                  if (sitePatch.site_code) updateLine(line.key, sitePatch);
                                  searchLineSku(line.key, line.query, cat);
                                } else {
                                  updateLine(line.key, { category: cat, ...sitePatch });
                                }
                              }}
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                                line.category === cat
                                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                              }`}
                            >
                              {cat}
                            </button>
                          ))}
                        </div>
                      )}
                      {lines.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeProductLine(line.key)}
                          className="ml-1 inline-flex items-center gap-0.5 text-[11px] text-[var(--error)] hover:underline"
                        >
                          <Trash2 className="h-3 w-3" />
                          移除
                        </button>
                      )}
                    </div>
                  </div>

                  {line.sku ? (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--primary)] bg-[var(--card)] px-2.5 py-1.5">
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-[var(--foreground)]">
                          {line.sku}
                        </div>
                        <div className="truncate text-[11px] text-[var(--secondary-foreground)]">
                          {line.specSummary}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          updateLine(line.key, {
                            sku: "",
                            specSummary: "",
                            nature: "",
                            attribute: "",
                            material: "",
                            unit: "",
                            query: "",
                            results: [],
                            stockInfo: null,
                            activeSchedules: [],
                          })
                        }
                        className="shrink-0 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px]"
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
                          value={line.query}
                          onChange={(e) => searchLineSku(line.key, e.target.value)}
                          placeholder="搜尋編號或規格"
                          className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] py-1.5 pl-8 pr-7 text-xs focus:border-[var(--primary)] focus:outline-none"
                        />
                        {line.searching && (
                          <Loader2 className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-[var(--muted-foreground)]" />
                        )}
                      </div>
                      {line.results.length > 0 && (
                        <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-48 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)] shadow-xl scrollbar-thin">
                          {line.results.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => {
                                const js1Code = resolveJs1SiteCode(activeSites);
                                updateLine(line.key, {
                                  sku: item.sku,
                                  specSummary: item.spec_summary,
                                  nature: item.nature || "",
                                  attribute: item.attribute || "",
                                  material: item.material || "",
                                  unit: item.unit || "支",
                                  ...(isDefaultJs1Product(item) && js1Code
                                    ? { site_code: js1Code }
                                    : {}),
                                  routeMode: "reserve",
                                  results: [],
                                });
                                void loadLineStockAndSchedule(line.key, item.sku);
                              }}
                              className="w-full px-2.5 py-1.5 text-left hover:bg-[var(--secondary)]"
                            >
                              <div className="font-mono font-bold">{item.sku}</div>
                              <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                                {item.spec_summary}
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 該品項數量（單位顯示於右側） */}
                  <QuantityInput
                    size="sm"
                    min={1}
                    value={line.qty}
                    rightLabel={line.unit ? `數量(${line.unit})` : "數量(支/只/片)"}
                    onChange={(nextQty) => updateLine(line.key, { qty: nextQty })}
                  />

                  {/* 即時庫存量、不足警告與生管排程製作進度 */}
                  {line.sku && (
                    <div className="space-y-1 pt-0.5">
                      {line.loadingStock ? (
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          查詢庫存中...
                        </div>
                      ) : line.stockInfo ? (() => {
                        const siteAvailMap = line.stockInfo.site_available_quantities;
                        const js1Disp = siteAvailMap?.JS1 ?? line.stockInfo.js1_qty;
                        const jshDisp = siteAvailMap?.JSH ?? line.stockInfo.jsh_qty;
                        const w3Disp = siteAvailMap?.W3 ?? line.stockInfo.w3_qty;
                        const siteQty =
                          siteAvailMap?.[line.site_code] ??
                          (line.site_code === "JS1"
                            ? line.stockInfo.js1_qty
                            : line.site_code === "JSH"
                            ? line.stockInfo.jsh_qty
                            : line.stockInfo.w3_qty);
                        const afterQty = siteQty - line.qty;
                        const isShort = afterQty < 0;
                        const shortage = Math.abs(afterQty);
                        return (
                          <div className="space-y-1.5">
                            <div
                              className={`flex flex-wrap items-center justify-between gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                                isShort
                                  ? "border-[var(--error)] bg-red-50/80 text-[var(--error)]"
                                  : "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--foreground)]"
                              }`}
                            >
                              <span className="font-mono">
                                JS1:<strong className={js1Disp < 0 ? "text-[var(--error)]" : ""}>{js1Disp}</strong> · JSH:
                                <strong className={jshDisp < 0 ? "text-[var(--error)]" : ""}>{jshDisp}</strong> · 倉庫:
                                <strong className={w3Disp < 0 ? "text-[var(--error)]" : ""}>{w3Disp}</strong>（總可用{" "}
                                <strong className={line.stockInfo.available_qty < 0 ? "text-[var(--error)]" : ""}>
                                  {line.stockInfo.available_qty}
                                </strong>
                                ）
                              </span>
                              {isShort ? (
                                <strong className="inline-flex items-center gap-1 font-bold">
                                  <AlertCircle className="h-3 w-3" />
                                  {SITE_LABELS[line.site_code] || line.site_code} 預扣後為負數（-{shortage}）
                                </strong>
                              ) : (
                                <span className="font-semibold text-[var(--success)]">庫存充足</span>
                              )}
                            </div>
                            {/* 臨時訂單分流：有庫存鎖庫安排取貨 ／ 無庫存一鍵轉入排程製作 */}
                            {(isShort || line.routeMode === "schedule") && (
                              <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px]">
                                <span className="text-[var(--muted-foreground)] font-medium">
                                  本品項分流：
                                </span>
                                <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--background)] p-0.5">
                                  <button
                                    type="button"
                                    onClick={() => updateLine(line.key, { routeMode: "reserve" })}
                                    className={`whitespace-nowrap rounded px-2 py-0.5 text-[10.5px] font-bold transition-colors ${
                                      line.routeMode !== "schedule"
                                        ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                                        : "text-[var(--muted-foreground)]"
                                    }`}
                                  >
                                    預扣待取
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => updateLine(line.key, { routeMode: "schedule" })}
                                    className={`whitespace-nowrap rounded px-2 py-0.5 text-[10.5px] font-bold transition-colors ${
                                      line.routeMode === "schedule"
                                        ? "bg-amber-600 text-white"
                                        : "text-[var(--muted-foreground)]"
                                    }`}
                                  >
                                    無庫存轉排程製作
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })() : null}

                      {line.activeSchedules.length > 0 && (
                        <div className="rounded-lg border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-2.5 py-1 text-[11px] text-[var(--site-js1-text)]">
                          {line.activeSchedules.slice(0, 2).map((sc) => (
                            <div key={sc.id} className="truncate">
                              生管製作中：{sc.factory_code} {sc.ship_date} · {sc.status}（排產{" "}
                              {sc.main_qty + sc.part_qty}）
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* 4. 備註 */}
          <div>
            <label className="mb-1 block text-[var(--muted-foreground)]">備註（選填）</label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="輸入備註"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>

          {formError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {formError}
            </div>
          )}
        </div>
      </SafeFormModal>

      <NoticeDialog
        open={moConfirmOpen}
        mode="confirm"
        title="貼心提醒"
        message={`製造單號「${fullMoNo}」已存在於系統中，確定要重複建立（例如同單號拆廠或補建）嗎？`}
        confirmText="仍要建立"
        cancelText="取消"
        danger
        onConfirm={() => {
          setMoConfirmOpen(false);
          void executeCreate();
        }}
        onCancel={() => setMoConfirmOpen(false)}
      />
      {/* 手機端左下角懸浮「新增預扣」按鈕 */}
      {!modalOnly && canReserve && (
        <button
          type="button"
          onClick={() => openCreateModal()}
          className="md:hidden fixed left-3 mobile-fab-bottom z-30 inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 py-3 text-xs font-bold text-[var(--primary-foreground)] shadow-lg active:scale-95 transition-transform"
        >
          <Plus className="h-4 w-4" />
          新增預扣
        </button>
      )}
    </div>
  );
}
