"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { detectIsPcBrowser } from "@/lib/deviceCheck";
import { formatMmDd as formatMmDdShared } from "@/lib/taiwanTime";
import {
  Plus,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Loader2,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  Search,
  Check,
  Trash2,
  AlertCircle,
  LayoutList,
  Grid3X3,
  X,
  MessageSquare,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { NoticeDialog } from "@/components/NoticeDialog";
import { QuantityInput } from "@/components/QuantityInput";
import { DatePickerInput } from "@/components/DatePickerInput";
import { getRestDayInfo } from "@/lib/twHolidays";
import {
  getNextScheduleStep,
  getScheduleDisplayStatusBadge,
  getScheduleStageIndex,
  isScheduleCompleted,
} from "@/lib/scheduleStatus";
import {
  ACTIVE_DELIVERY_METHODS,
  DEFAULT_SITES,
  getSiteBadgeClass,
  getSiteLabel,
  isDefaultJs1Product,
  normalizeDeliveryMethod,
  resolveJs1SiteCode,
  SITE_LABELS,
  siteSupportsLine,
  type CatalogItem,
  type DeliveryMethod,
  type DispatchAssignmentItem,
  type DispatchLineType,
  type ProductionLineType,
  type ProductionScheduleItem,
  type SiteCode,
  type SiteItem,
} from "@/types/erp";

function inferProductLineType(
  nature?: string | null,
  attribute?: string | null,
  specText?: string | null
): ProductionLineType {
  if (attribute === "配件") return "配件";
  const hay = `${nature || ""} ${specText || ""}`;
  if (nature === "線架" || hay.includes("線架")) return "線架";
  if (nature === "燈槽" || hay.includes("燈槽")) return "燈槽";
  return "線槽";
}

function resolveDefaultFactoryForLine(
  lineType: ProductionLineType,
  currentFactory: SiteCode,
  factories: SiteItem[]
): SiteCode {
  const curSite = factories.find((f) => f.code === currentFactory);
  if (curSite && siteSupportsLine(curSite, lineType)) return currentFactory;
  const matched = factories.find((f) => siteSupportsLine(f, lineType));
  return matched ? matched.code : currentFactory;
}

const WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"];
type LineCategoryFilter = "全部" | "線架" | "線槽" | "燈槽" | "配件";
const LINE_CATEGORIES: LineCategoryFilter[] = ["全部", "線架", "線槽", "燈槽", "配件"];

interface ScheduleProductLine {
  key: string;
  factoryCode: SiteCode;
  category: LineCategoryFilter;
  sku: string;
  specSummary: string;
  nature: string;
  attribute: string;
  material: string;
  unit: string;
  qty: number;
  query: string;
  results: CatalogItem[];
  searching: boolean;
}

function createEmptyLine(defaultFactory: SiteCode = "JS1"): ScheduleProductLine {
  return {
    key: `sl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    factoryCode: defaultFactory,
    category: "全部",
    sku: "",
    specSummary: "",
    nature: "",
    attribute: "",
    material: "",
    unit: "",
    qty: 1,
    query: "",
    results: [],
    searching: false,
  };
}

interface ScheduleOrderGroup {
  groupKey: string;
  customer_name: string;
  ship_date: string;
  shanghua_mo_no: string;
  delivery_method: DeliveryMethod;
  created_at: string;
  items: ProductionScheduleItem[];
}

function getScheduleGroupKey(item: ProductionScheduleItem): string {
  if (item.borrowed_from_schedule_id || item.order_purpose === "repay_customer") {
    return `repay:${item.id}`;
  }
  const idem = (item.idempotency_key || "").trim();
  const m = /^(.+)_\d+$/.exec(idem);
  if (m) return `grp:${m[1]}`;
  if (item.shanghua_mo_no) return `mo:${item.shanghua_mo_no}__${item.ship_date}`;
  return `id:${item.id}`;
}

function groupSchedulesByOrder(list: ProductionScheduleItem[]): ScheduleOrderGroup[] {
  const map = new Map<string, ScheduleOrderGroup>();
  for (const item of list) {
    const gk = getScheduleGroupKey(item);
    const existing = map.get(gk);
    if (existing) {
      existing.items.push(item);
      if (!existing.shanghua_mo_no && item.shanghua_mo_no) {
        existing.shanghua_mo_no = item.shanghua_mo_no;
      }
      if (item.delivery_method && item.delivery_method !== existing.delivery_method) {
        if (item.delivery_method === "客戶自取" || item.delivery_method === "補單製作") {
          existing.delivery_method = normalizeDeliveryMethod(item.delivery_method);
        }
      }
    } else {
      map.set(gk, {
        groupKey: gk,
        customer_name: item.customer_name,
        ship_date: item.ship_date,
        shanghua_mo_no: item.shanghua_mo_no,
        delivery_method: normalizeDeliveryMethod(item.delivery_method),
        created_at: item.created_at,
        items: [item],
      });
    }
  }
  return Array.from(map.values());
}

type ScheduleProgressTab =
  | "all"
  | "pending"
  | "wip"
  | "done"
  | "dispatched_shipped"
  | "voided";

const SCHEDULE_PROGRESS_TABS: Array<{
  id: ScheduleProgressTab;
  label: string;
  dotClass?: string;
}> = [
  { id: "all", label: "全部" },
  { id: "pending", label: "待接單", dotClass: "bg-[#8C887C]" },
  { id: "wip", label: "製作中", dotClass: "bg-[#F59E0B]" },
  { id: "done", label: "製作完成", dotClass: "bg-[#22C55E]" },
  { id: "dispatched_shipped", label: "已派單&已出貨", dotClass: "bg-[#7E22CE]" },
  { id: "voided", label: "已作廢", dotClass: "bg-[#A39E93]" },
];

function matchesScheduleProgressItem(
  item: ProductionScheduleItem,
  tab: ScheduleProgressTab
): boolean {
  if (tab === "all") return true;
  if (tab === "voided") return Boolean(item.is_voided);
  if (item.is_voided) return false;
  if (tab === "dispatched_shipped") {
    return item.shipping_status === "dispatched" || item.shipping_status === "shipped";
  }
  if (item.shipping_status === "dispatched" || item.shipping_status === "shipped") {
    return false;
  }
  const stage = getScheduleStageIndex(item.status, item.confirmed_by);
  if (tab === "pending") return stage === 0;
  if (tab === "wip") return stage === 1;
  return stage === 2;
}

/**
 * 依進度頁籤篩選「整張製造單」：
 * - 全部：顯示全部品項（含已作廢）
 * - 已作廢：只要該單含任一已作廢品項即整張顯示
 * - 其餘 4 個進度頁籤：只要該單含任一符合該進度之未作廢品項，即整張顯示該單所有未作廢品項
 */
function filterScheduleGroupsByProgressTab(
  groups: ScheduleOrderGroup[],
  tab: ScheduleProgressTab
): ScheduleOrderGroup[] {
  if (tab === "all") return groups;
  if (tab === "voided") {
    return groups.filter((grp) => grp.items.some((it) => Boolean(it.is_voided)));
  }
  return groups
    .map((grp) => {
      const activeItems = grp.items.filter((it) => !it.is_voided);
      if (!activeItems.some((it) => matchesScheduleProgressItem(it, tab))) {
        return null;
      }
      return { ...grp, items: activeItems };
    })
    .filter((g): g is ScheduleOrderGroup => g !== null);
}

function formatMmDd(iso?: string | null): string {
  return formatMmDdShared(iso, "");
}

const ELBOW_PATTERN =
  /水平90|垂直90|45°|45L|45U|45D|L型|T型|U型|D型|X型|垂直上T|垂直下T|右側彎通|左側彎通|平行上T|平行下T|彎頭|三通|十字/;

function summarizeFourBuckets(rows: ProductionScheduleItem[]) {
  let rackMain = 0;
  let rackElbow = 0;
  let trayMain = 0;
  let trayElbow = 0;
  for (const r of rows) {
    if (r.is_voided) continue;
    const qty = r.main_qty + r.part_qty;
    const hay = `${r.spec_summary || ""} ${r.spec_note || ""}`.toUpperCase();
    const isElbow = r.attribute === "彎頭" || ELBOW_PATTERN.test(hay);
    const isRack = r.nature === "線架" || hay.includes("線架");
    if (isRack) {
      if (isElbow) rackElbow += qty;
      else rackMain += qty;
    } else {
      if (isElbow) trayElbow += qty;
      else trayMain += qty;
    }
  }
  return { rackMain, rackElbow, trayMain, trayElbow };
}

function formatIso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function getMondayOfOffset(weekOffset: number): Date {
  const now = new Date();
  const day = now.getDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMonday + weekOffset * 7);
}

function addDays(base: Date, days: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
}

function makeKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `sched_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function parseProjectAndSpec(specNote: string, specSummary?: string | null): {
  projectName: string;
  cleanSpec: string;
} {
  const parts = (specNote || "")
    .split("｜")
    .map((p) => p.trim())
    .filter(Boolean);
  let projectName = "";
  const specParts: string[] = [];
  for (const p of parts) {
    if (p.startsWith("工程:")) {
      projectName = p.slice(3).trim();
    } else {
      specParts.push(p);
    }
  }
  const cleanSpec = (specSummary || "").trim() || specParts[0] || "";
  return { projectName, cleanSpec };
}

interface MatchedMoPreview {
  group_key: string;
  schedule_ids: string[];
  customer_name: string;
  factory_code: string;
  ship_date: string;
  mo_no: string;
  po_no?: string;
  color_code?: string;
  excel_customer?: string;
  excel_due_date?: string;
  missing_schedule_count?: number;
  missing_accessory_count?: number;
}

interface MissingSchedulePreview {
  key: string;
  mo_no: string;
  customer_name: string;
  ship_date: string;
  delivery_method: string;
  factory_code: string;
  sku: string;
  spec_summary: string;
  attribute: string;
  unit: string;
  qty: number;
  po_no: string;
  color_code: string;
  group_prefix: string;
  is_catalog_matched: boolean;
}

interface MissingAccessoryPreview {
  key: string;
  mo_no: string;
  customer_name: string;
  due_date: string;
  site_code: string;
  sku: string;
  spec_summary: string;
  unit: string;
  qty: number;
  default_supplier: string;
  default_site_available: number;
  total_company_available: number;
  site_available_map: Record<string, number>;
  light_status: "ok" | "transfer" | "shortage";
  po_no: string;
}

interface DiscrepancyMoPreview {
  group_key: string;
  schedule_ids: string[];
  customer_name: string;
  factory_code: string;
  ship_date: string;
  suggested_mo_no: string;
  candidate_mo_nos: string[];
  reason: string;
  excel_due_date?: string;
}

interface SchedulesPanelProps {
  selectedScheduleId: string | null;
  focusDate?: string | null;
  defaultFactoryScope?: "ALL" | "JS1" | "JSH" | "W3";
  defaultLineScope?: "ALL" | "線槽" | "線架" | "燈槽" | "配件";
  isAdmin?: boolean;
  canSchedule?: boolean;
  canConfirmMo?: boolean;
  dispatchAssignments?: DispatchAssignmentItem[];
  sites?: SiteItem[];
  onSelectSchedule: (item: ProductionScheduleItem, groupItems?: ProductionScheduleItem[]) => void;
  isOnline: boolean;
  operatorName?: string;
  refreshSignal: number;
  onChanged: () => void;
  prefillItem?: {
    sku: string;
    spec_summary: string;
    nature?: string;
    attribute?: string;
    material?: string;
    unit?: string;
    qty?: number;
    site_code?: SiteCode;
    customer_name?: string;
    mo_no?: string;
    items?: Array<{
      sku: string;
      spec_summary: string;
      nature?: string;
      attribute?: string;
      material?: string;
      unit?: string;
      qty?: number;
      site_code?: SiteCode;
    }>;
    nonce: number;
  } | null;
  onConsumedPrefill?: () => void;
  onSubTabChange?: (tab: "weekly" | "pending_mo" | "leader") => void;
  modalOnly?: boolean;
  externalOpenRequest?: {
    shipDate: string;
    orderPurpose?: "customer" | "restock";
    nonce: number;
  } | null;
  onExternalModalClose?: () => void;
}

export function SchedulesPanel({
  selectedScheduleId,
  focusDate,
  defaultFactoryScope = "ALL",
  defaultLineScope = "ALL",
  isAdmin = false,
  canSchedule = true,
  canConfirmMo = true,
  dispatchAssignments = [],
  sites,
  onSelectSchedule,
  isOnline,
  operatorName = "",
  refreshSignal,
  onChanged,
  prefillItem = null,
  onConsumedPrefill,
  onSubTabChange,
  modalOnly = false,
  externalOpenRequest = null,
  onExternalModalClose,
}: SchedulesPanelProps) {
  const activeFactories = useMemo(() => {
    const list = (sites && sites.length > 0 ? sites : DEFAULT_SITES).filter(
      (s) => s.is_active && s.site_type === "factory"
    );
    return list.length > 0 ? list : DEFAULT_SITES.filter((s) => s.site_type === "factory");
  }, [sites]);
  const factoryCodes = useMemo(() => activeFactories.map((f) => f.code), [activeFactories]);
  const [subTab, setSubTab] = useState<"weekly" | "pending_mo" | "leader">("weekly");
  useEffect(() => {
    onSubTabChange?.(subTab);
  }, [subTab, onSubTabChange]);
  const [weeklyViewMode, setWeeklyViewMode] = useState<"list" | "matrix">("list");
  const [matrixCollapsed, setMatrixCollapsed] = useState<Record<string, boolean>>({});
  const [matrixFocus, setMatrixFocus] = useState<{
    kind: "線架" | "線槽";
    factory: string;
    date: string;
    label: string;
  } | null>(null);
  const [matrixModalSwipeX, setMatrixModalSwipeX] = useState(0);
  const matrixModalTouchRef = useRef<{ x: number; y: number; active: boolean } | null>(null);
  const [weekOffset, setWeekOffset] = useState(0);

  // 若從廠房庫存預覽跳轉而來，自動切換到該製單所在的週次
  useEffect(() => {
    if (!focusDate) return;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(focusDate);
    if (!m) return;
    const target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const thisMon = getMondayOfOffset(0);
    const diffDays = Math.floor((target.getTime() - thisMon.getTime()) / (1000 * 60 * 60 * 24));
    const offset = Math.floor(diffDays / 7);
    setWeekOffset(offset);
    setSubTab("weekly");
  }, [focusDate]);
  const [factoryFilter, setFactoryFilter] = useState<string>(
    defaultFactoryScope === "JS1" || defaultFactoryScope === "JSH" ? defaultFactoryScope : ""
  );
  const [lineFilter, setLineFilter] = useState<"全部產線" | "線槽" | "線架" | "燈槽" | "配件">(
    defaultLineScope !== "ALL" ? defaultLineScope : "全部產線"
  );
  const [weeklyProgressTab, setWeeklyProgressTab] = useState<ScheduleProgressTab>("all");
  const [leaderProgressTab, setLeaderProgressTab] = useState<ScheduleProgressTab>("all");
  const [searchText, setSearchText] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchText.trim());
    }, 220);
    return () => clearTimeout(timer);
  }, [searchText]);

  const isCrossWeekSearch = debouncedSearch.length > 0;

  const [weekItems, setWeekItems] = useState<ProductionScheduleItem[]>([]);
  const [pendingMoItems, setPendingMoItems] = useState<ProductionScheduleItem[]>([]);
  const [issueAlertItems, setIssueAlertItems] = useState<ProductionScheduleItem[]>([]);
  const [dismissedAlertKeys, setDismissedAlertKeys] = useState<string[]>([]);
  const [alertSwipeX, setAlertSwipeX] = useState<Record<string, number>>({});
  const alertTouchRef = useRef<{ key: string; x: number; y: number; active: boolean } | null>(null);
  const [advancingId, setAdvancingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const lastQuerySigRef = useRef("");

  const dismissedStorageKey = `js_erp_v2_dismissed_issue_alerts_${operatorName || "planner"}`;

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(dismissedStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          setDismissedAlertKeys(parsed.filter((x): x is string => typeof x === "string"));
        }
      }
    } catch {
      // ignore
    }
  }, [dismissedStorageKey]);

  const dismissIssueAlert = useCallback(
    (alertKey: string) => {
      setDismissedAlertKeys((prev) => {
        if (prev.includes(alertKey)) return prev;
        const next = [...prev.slice(-199), alertKey];
        try {
          window.localStorage.setItem(dismissedStorageKey, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
      setAlertSwipeX((prev) => {
        const next = { ...prev };
        delete next[alertKey];
        return next;
      });
    },
    [dismissedStorageKey]
  );

  // 生管異常提醒：跨週抓取未完工異常單，啟動／手動重整時載入，之後每 2 小時自動檢查一次（不常態重複打擾）
  const fetchIssueAlerts = useCallback(async () => {
    if (!isAdmin && !canSchedule) {
      setIssueAlertItems([]);
      return;
    }
    try {
      const res = await fetch("/api/schedules?issuesOnly=true", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as { items?: ProductionScheduleItem[] };
      setIssueAlertItems(json.items ?? []);
    } catch {
      // ignore
    }
  }, [isAdmin, canSchedule]);

  useEffect(() => {
    if (modalOnly) return;
    void fetchIssueAlerts();
    if (!isAdmin && !canSchedule) return;
    // 僅電腦版設 2 小時背景定時檢查；手機與平板維持 0 背景定時器（依賴下拉重整或開啟頁面更新）
    if (!detectIsPcBrowser()) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void fetchIssueAlerts();
    }, 2 * 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [fetchIssueAlerts, refreshSignal, isAdmin, canSchedule, modalOnly]);

  const visibleIssueAlerts = useMemo(() => {
    const groups = groupSchedulesByOrder(issueAlertItems);
    const dismissedSet = new Set(dismissedAlertKeys);
    return groups
      .map((grp) => {
        const latestUpdated = grp.items
          .map((it) => it.updated_at || it.created_at || "")
          .sort()
          .pop() || "";
        const alertKey = `${grp.groupKey}::${latestUpdated}`;
        const project =
          grp.items
            .map((it) => parseProjectAndSpec(it.spec_note, it.spec_summary).projectName)
            .find(Boolean) || "";
        return { grp, alertKey, project };
      })
      .filter((entry) => !dismissedSet.has(entry.alertKey));
  }, [issueAlertItems, dismissedAlertKeys]);

  // 完整每週 7 天（週一～週日），徹底杜絕週末幽靈單
  const weekDays = useMemo(() => {
    const mon = getMondayOfOffset(weekOffset);
    return Array.from({ length: 7 }, (_, i) => {
      const d = addDays(mon, i);
      const iso = formatIso(d);
      const rest = getRestDayInfo(iso);
      return {
        iso,
        rest,
        label: `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")} (${WEEKDAY_NAMES[d.getDay()]})`,
      };
    });
  }, [weekOffset]);

  const weekStartIso = weekDays[0].iso;
  const weekEndIso = weekDays[6].iso;

  const displayDays = useMemo(() => {
    if (!isCrossWeekSearch) return weekDays;
    const uniqueDates = Array.from(
      new Set(weekItems.map((i) => i.ship_date).filter(Boolean))
    ).sort((a, b) => b.localeCompare(a));
    return uniqueDates.map((iso) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
      const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(iso);
      const rest = getRestDayInfo(iso);
      const weekday = Number.isNaN(d.getTime()) ? "" : WEEKDAY_NAMES[d.getDay()];
      return {
        iso,
        rest,
        label: m ? `${m[1]}/${m[2]}/${m[3]}${weekday ? ` (${weekday})` : ""}` : iso,
      };
    });
  }, [isCrossWeekSearch, weekDays, weekItems]);

  const fetchSchedules = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setErrorMsg("");
    try {
      const params = new URLSearchParams({
        includeVoided: "true",
      });
      if (debouncedSearch) {
        params.set("q", debouncedSearch);
      } else {
        params.set("weekStart", weekStartIso);
        params.set("weekEnd", weekEndIso);
      }
      if (factoryFilter) params.set("factory", factoryFilter);

      const [weekRes, pendingRes] = await Promise.all([
        fetch(`/api/schedules?${params.toString()}`, { cache: "no-store" }),
        fetch("/api/schedules?pendingMoOnly=true&includeVoided=false", { cache: "no-store" }),
      ]);

      const weekJson = (await weekRes.json()) as { items?: ProductionScheduleItem[]; error?: string };
      const pendingJson = (await pendingRes.json()) as { items?: ProductionScheduleItem[] };

      if (!weekRes.ok) {
        setErrorMsg(weekJson.error || "讀取排程失敗");
        if (!silent) setWeekItems([]);
      } else {
        setWeekItems(weekJson.items ?? []);
      }
      setPendingMoItems(pendingJson.items ?? []);
    } catch {
      setErrorMsg("連線失敗");
      if (!silent) setWeekItems([]);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [weekStartIso, weekEndIso, factoryFilter, debouncedSearch]);

  useEffect(() => {
    if (modalOnly) return;
    const querySig = `${weekStartIso}|${weekEndIso}|${factoryFilter}|${debouncedSearch}`;
    const isSilentRefresh = lastQuerySigRef.current === querySig;
    lastQuerySigRef.current = querySig;
    void fetchSchedules(isSilentRefresh);
  }, [fetchSchedules, refreshSignal, weekStartIso, weekEndIso, factoryFilter, debouncedSearch, modalOnly]);

  // 組長看板共用過濾條件（供頁籤計數與渲染一致計算）
  const classifyItemLine = useCallback((item: ProductionScheduleItem): DispatchLineType => {
    const hay = `${item.nature || ""} ${item.spec_summary || ""} ${item.spec_note || ""}`;
    if (item.attribute === "配件") return "配件";
    if (item.nature === "線架" || hay.includes("線架")) return "線架";
    if (item.nature === "燈槽" || hay.includes("燈槽")) return "燈槽";
    return "線槽";
  }, []);

  const canConfirmItemByDispatch = useCallback(
    (item: ProductionScheduleItem): boolean => {
      if (isAdmin) return canConfirmMo;
      const lineType = classifyItemLine(item);
      const rule = dispatchAssignments.find(
        (d) => d.factory_code === item.factory_code && d.line_type === lineType
      );
      if (rule && rule.staff_names.length > 0) {
        return rule.staff_names.includes(operatorName);
      }
      return canConfirmMo;
    },
    [isAdmin, canConfirmMo, classifyItemLine, dispatchAssignments, operatorName]
  );

  const userHasExplicitDispatch = useMemo(
    () => !isAdmin && dispatchAssignments.some((d) => d.staff_names.includes(operatorName)),
    [isAdmin, dispatchAssignments, operatorName]
  );

  const matchesLineFilter = useCallback(
    (item: ProductionScheduleItem): boolean => {
      if (lineFilter === "全部產線") return true;
      return lineFilter === "配件"
        ? item.attribute === "配件" || item.part_qty > 0
        : item.nature === lineFilter || (item.spec_note || "").includes(lineFilter);
    },
    [lineFilter]
  );

  // 週排程各進度頁籤之製造單張數（跨週搜尋時同步以搜尋結果計數）
  const weeklyTabCounts = useMemo<Record<ScheduleProgressTab, number>>(() => {
    const counts: Record<ScheduleProgressTab, number> = {
      all: 0,
      pending: 0,
      wip: 0,
      done: 0,
      dispatched_shipped: 0,
      voided: 0,
    };
    const codes = factoryFilter ? [factoryFilter] : factoryCodes;
    for (const day of displayDays) {
      const dayRows = weekItems.filter((i) => i.ship_date === day.iso);
      for (const code of codes) {
        const fRows = dayRows.filter((r) => r.factory_code === code);
        if (fRows.length === 0) continue;
        const baseGroups = groupSchedulesByOrder(fRows);
        for (const tab of SCHEDULE_PROGRESS_TABS) {
          counts[tab.id] += filterScheduleGroupsByProgressTab(baseGroups, tab.id).length;
        }
      }
    }
    return counts;
  }, [displayDays, weekItems, factoryFilter, factoryCodes]);

  // 組長看板各進度頁籤之製造單張數（連動廠區／派工／產線／跨週搜尋）
  const leaderTabCounts = useMemo<Record<ScheduleProgressTab, number>>(() => {
    const counts: Record<ScheduleProgressTab, number> = {
      all: 0,
      pending: 0,
      wip: 0,
      done: 0,
      dispatched_shipped: 0,
      voided: 0,
    };
    const codes = factoryFilter ? [factoryFilter] : factoryCodes;
    for (const day of displayDays) {
      const dayRows = weekItems.filter((i) => i.ship_date === day.iso);
      for (const code of codes) {
        const fRows = dayRows.filter((r) => r.factory_code === code);
        if (fRows.length === 0) continue;
        const baseGroups = groupSchedulesByOrder(fRows).filter((grp) => {
          if (userHasExplicitDispatch && !grp.items.some((i) => canConfirmItemByDispatch(i))) {
            return false;
          }
          return grp.items.some(matchesLineFilter);
        });
        if (baseGroups.length === 0) continue;
        for (const tab of SCHEDULE_PROGRESS_TABS) {
          counts[tab.id] += filterScheduleGroupsByProgressTab(baseGroups, tab.id).length;
        }
      }
    }
    return counts;
  }, [
    displayDays,
    weekItems,
    factoryFilter,
    factoryCodes,
    userHasExplicitDispatch,
    canConfirmItemByDispatch,
    matchesLineFilter,
  ]);

  const renderProgressTabsBar = (
    activeTab: ScheduleProgressTab,
    onSelect: (tab: ScheduleProgressTab) => void,
    counts: Record<ScheduleProgressTab, number>
  ) => (
    <div className="flex w-full items-stretch sm:items-end gap-0.5 sm:gap-1 px-0 sm:px-0.5 -mb-px relative z-10 overflow-x-auto scrollbar-none">
      {SCHEDULE_PROGRESS_TABS.map((tab) => {
        const active = tab.id === activeTab;
        const showCount = tab.id !== "all";
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onSelect(tab.id)}
            className={`flex-auto sm:flex-none whitespace-nowrap flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 rounded-t-lg sm:rounded-t-xl border px-1 sm:px-3.5 py-1 sm:py-2 text-[10.5px] sm:text-xs leading-tight transition-colors ${
              active
                ? "border-[var(--border)] border-b-[var(--card)] bg-[var(--card)] font-bold text-[var(--primary)] shadow-sm"
                : "border-transparent bg-[var(--secondary)]/85 font-semibold text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)]"
            }`}
          >
            {tab.dotClass && (
              <span className={`hidden sm:inline-block h-1.5 w-1.5 shrink-0 rounded-full ${tab.dotClass}`} />
            )}
            <span>{tab.label}</span>
            {showCount && (
              <span className="inline-flex items-center gap-0.5 sm:contents">
                {tab.dotClass && (
                  <span className={`sm:hidden h-1.5 w-1.5 shrink-0 rounded-full ${tab.dotClass}`} />
                )}
                <span
                  className={`rounded-full px-1 sm:px-1.5 py-0 font-mono text-[9.5px] sm:text-[10px] leading-[14px] sm:leading-4 ${
                    active
                      ? "bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                      : "bg-[var(--background)] text-[var(--muted-foreground)]"
                  }`}
                >
                  {counts[tab.id]}
                </span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  // === 新增排程彈窗（支援多品項，自動依產編屬性歸類主體／彎頭）===
  const [createOpen, setCreateOpen] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [projectName, setProjectName] = useState("");
  const [shipDate, setShipDate] = useState(formatIso(new Date()));
  const [factoryCode, setFactoryCode] = useState<SiteCode>("JS1");
  const [orderPurpose, setOrderPurpose] = useState<"customer" | "restock">("customer");
  const [deliveryMethod, setDeliveryMethod] = useState<DeliveryMethod>("客戶自取");
  const [moSuffix, setMoSuffix] = useState("");
  const [lines, setLines] = useState<ScheduleProductLine[]>([createEmptyLine()]);
  const [specNote, setSpecNote] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const searchTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const shipDateRestInfo = useMemo(() => getRestDayInfo(shipDate), [shipDate]);
  const fullMoNo = moSuffix.trim() ? `OO${moSuffix.trim()}` : "";

  // 製造單號雙向防重複
  const [moConflict, setMoConflict] = useState<{
    exists: boolean;
    schedules: Array<{ id: string; factory_code: string; ship_date: string; customer_name: string }>;
    reservations: Array<{ id: string; sku: string; site_code: SiteCode; customer_project: string }>;
  }>({ exists: false, schedules: [], reservations: [] });
  const [moConfirmOpen, setMoConfirmOpen] = useState(false);

  useEffect(() => {
    if (!createOpen) return;
    if (fullMoNo.length < 4) {
      setMoConflict({ exists: false, schedules: [], reservations: [] });
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/mo/check?mo=${encodeURIComponent(fullMoNo)}`, {
          cache: "no-store",
        });
        const json = (await res.json()) as typeof moConflict;
        setMoConflict({
          exists: Boolean(json.exists),
          schedules: json.schedules ?? [],
          reservations: json.reservations ?? [],
        });
      } catch {
        setMoConflict({ exists: false, schedules: [], reservations: [] });
      }
    }, 260);
    return () => clearTimeout(timer);
  }, [createOpen, fullMoNo]);

  const closeCreateModal = () => {
    setCreateOpen(false);
    onExternalModalClose?.();
  };

  const openCreateModal = (opts?: { shipDate?: string; orderPurpose?: "customer" | "restock" }) => {
    const firstFactory = factoryCodes[0] || "JS1";
    const nextPurpose = opts?.orderPurpose ?? "customer";
    setCustomerName(nextPurpose === "restock" ? "廠內備庫" : "");
    setProjectName("");
    setShipDate(opts?.shipDate || formatIso(new Date()));
    setFactoryCode(firstFactory);
    setOrderPurpose(nextPurpose);
    setDeliveryMethod(nextPurpose === "restock" ? "補單製作" : "客戶自取");
    setMoSuffix("");
    setLines([createEmptyLine(firstFactory)]);
    setSpecNote("");
    setMoConflict({ exists: false, schedules: [], reservations: [] });
    setMoConfirmOpen(false);
    setFormError("");
    setIdempotencyKey(makeKey());
    setCreateOpen(true);
  };

  const consumedExternalNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!externalOpenRequest || !canSchedule) return;
    if (consumedExternalNonceRef.current === externalOpenRequest.nonce) return;
    consumedExternalNonceRef.current = externalOpenRequest.nonce;
    openCreateModal({
      shipDate: externalOpenRequest.shipDate,
      orderPurpose: externalOpenRequest.orderPurpose ?? "customer",
    });
  }, [externalOpenRequest, canSchedule]);

  // 從「產編查詢／廠房庫存／負數庫存提醒」一鍵加入排程（支援單項或多項帶入，並可選製造單或庫存單）
  const consumedPrefillNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!prefillItem || !canSchedule) return;
    if (consumedPrefillNonceRef.current === prefillItem.nonce) return;
    consumedPrefillNonceRef.current = prefillItem.nonce;

    const firstFactory = factoryCodes[0] || "JS1";
    const js1Code = resolveJs1SiteCode(activeFactories);
    const batch =
      prefillItem.items && prefillItem.items.length > 0
        ? prefillItem.items
        : [
            {
              sku: prefillItem.sku,
              spec_summary: prefillItem.spec_summary,
              nature: prefillItem.nature,
              attribute: prefillItem.attribute,
              material: prefillItem.material,
              unit: prefillItem.unit,
              qty: prefillItem.qty,
              site_code: prefillItem.site_code,
            },
          ];

    const builtLines: ScheduleProductLine[] = batch.map((item, idx) => {
      const inferredLine = inferProductLineType(
        item.nature,
        item.attribute,
        item.spec_summary
      );
      const forceJs1 = isDefaultJs1Product(item) && Boolean(js1Code);
      const preferredFac = forceJs1
        ? js1Code!
        : item.site_code && factoryCodes.includes(item.site_code)
        ? item.site_code
        : resolveDefaultFactoryForLine(inferredLine, firstFactory, activeFactories);
      return {
        key: `sl_${Date.now()}_prefill_${idx}`,
        factoryCode: preferredFac,
        category: "全部",
        sku: item.sku,
        specSummary: item.spec_summary || item.sku,
        nature: item.nature || "",
        attribute: item.attribute || "",
        material: item.material || "",
        unit: item.unit || "支",
        qty: Math.max(1, Math.floor(item.qty || 1)),
        query: "",
        results: [],
        searching: false,
      };
    });

    setSubTab("weekly");
    setOrderPurpose("customer");
    setCustomerName(prefillItem.customer_name || "");
    setProjectName("");
    setShipDate(formatIso(new Date()));
    setFactoryCode(builtLines[0]?.factoryCode || firstFactory);
    setDeliveryMethod("客戶自取");
    setMoSuffix((prefillItem.mo_no || "").replace(/^OO/i, ""));
    setLines(builtLines.length > 0 ? builtLines : [createEmptyLine(firstFactory)]);
    setSpecNote("");
    setMoConflict({ exists: false, schedules: [], reservations: [] });
    setMoConfirmOpen(false);
    setFormError("");
    setIdempotencyKey(makeKey());
    setCreateOpen(true);
    onConsumedPrefill?.();
  }, [prefillItem, canSchedule, factoryCodes, activeFactories, onConsumedPrefill]);

  const updateLine = (key: string, patch: Partial<ScheduleProductLine>) => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const addLine = () =>
    setLines((prev) => {
      const lastFac = prev[prev.length - 1]?.factoryCode ?? factoryCodes[0] ?? "JS1";
      return [...prev, createEmptyLine(lastFac)];
    });
  const removeLine = (key: string) =>
    setLines((prev) => (prev.length > 1 ? prev.filter((l) => l.key !== key) : prev));

  const searchLineSku = (
    key: string,
    queryText: string,
    overrideCategory?: LineCategoryFilter
  ) => {
    const target = lines.find((l) => l.key === key);
    const cat = overrideCategory ?? target?.category ?? "全部";
    updateLine(key, {
      query: queryText,
      ...(overrideCategory ? { category: overrideCategory } : {}),
    });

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

  const executeCreate = async () => {
    setFormError("");
    if (!isOnline) {
      setFormError("目前離線，無法建立排程");
      return;
    }
    if (!shipDate || validLines.length === 0 || (orderPurpose === "customer" && !customerName.trim())) {
      setFormError(
        orderPurpose === "restock"
          ? "請選擇預定交期與至少一項產品與數量"
          : "請填寫客戶名稱、預定出貨日，並選擇至少一項產品與數量"
      );
      return;
    }
    const effectiveCustomer =
      orderPurpose === "restock" ? customerName.trim() || "廠內備庫" : customerName.trim();
    const effectiveDelivery: DeliveryMethod =
      orderPurpose === "restock" ? "補單製作" : deliveryMethod;
    setSubmitting(true);
    try {
      const res = await fetch("/api/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          factory_code: factoryCode,
          ship_date: shipDate,
          customer_name: effectiveCustomer,
          shanghua_mo_no: fullMoNo,
          order_purpose: orderPurpose,
          items: validLines.map((l) => ({
            sku: l.sku,
            qty: l.qty,
            factory_code: l.factoryCode,
            attribute: l.attribute,
            spec_summary: l.specSummary,
          })),
          spec_note: [projectName.trim() ? `工程:${projectName.trim()}` : "", specNote.trim()]
            .filter(Boolean)
            .join("｜"),
          delivery_method: effectiveDelivery,
          created_by: operatorName,
          idempotency_key: idempotencyKey,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setFormError(json.error || "建立失敗");
        return;
      }
      closeCreateModal();
      onChanged();
      if (!modalOnly) void fetchSchedules();
    } catch {
      setFormError("連線失敗");
    } finally {
      setSubmitting(false);
    }
  };

  // === 待補單號工作台 ===
  const fileInputRef = useRef<HTMLInputElement>(null);
  const moInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [moDrafts, setMoDrafts] = useState<Record<string, string>>({});
  const [savingMoId, setSavingMoId] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState("");
  const [importPreview, setImportPreview] = useState<{
    parsedCount: number;
    defaultAccessorySite: string;
    activeSites: Array<{ code: string; name: string }>;
    matched: MatchedMoPreview[];
    missingSchedules: MissingSchedulePreview[];
    missingAccessories: MissingAccessoryPreview[];
    discrepancies: DiscrepancyMoPreview[];
  } | null>(null);
  const [selectedMissingSchedKeys, setSelectedMissingSchedKeys] = useState<string[]>([]);
  const [missingSchedFactories, setMissingSchedFactories] = useState<Record<string, string>>({});
  const [selectedMissingAccKeys, setSelectedMissingAccKeys] = useState<string[]>([]);
  const [notifyingAccKey, setNotifyingAccKey] = useState<string | null>(null);
  const [notifiedAccKeys, setNotifiedAccKeys] = useState<string[]>([]);
  const [discrepancyMap, setDiscrepancyMap] = useState<Record<string, DiscrepancyMoPreview>>({});
  const [importTip, setImportTip] = useState("");

  const handleExcelUpload = async (file: File) => {
    setImportBusy(true);
    setImportError("");
    setImportPreview(null);
    setImportTip("");
    setNotifiedAccKeys([]);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/schedules/import-mo", {
        method: "POST",
        body: fd,
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        parsedCount?: number;
        defaultAccessorySite?: string;
        activeSites?: Array<{ code: string; name: string }>;
        matched?: MatchedMoPreview[];
        missingSchedules?: MissingSchedulePreview[];
        missingAccessories?: MissingAccessoryPreview[];
        discrepancies?: DiscrepancyMoPreview[];
      };
      if (!res.ok || !json.ok) {
        setImportError(json.error || "Excel 解析失敗");
        return;
      }
      const nextDiscrepancies = json.discrepancies ?? [];
      const nextMap: Record<string, DiscrepancyMoPreview> = {};
      for (const d of nextDiscrepancies) {
        nextMap[d.group_key] = d;
      }
      const msList = json.missingSchedules ?? [];
      const maList = json.missingAccessories ?? [];
      setDiscrepancyMap(nextMap);
      setSelectedMissingSchedKeys(msList.map((x) => x.key));
      const facMap: Record<string, string> = {};
      for (const ms of msList) facMap[ms.key] = ms.factory_code;
      setMissingSchedFactories(facMap);
      setSelectedMissingAccKeys(maList.map((x) => x.key));
      setImportPreview({
        parsedCount: json.parsedCount ?? 0,
        defaultAccessorySite: json.defaultAccessorySite || "JS1",
        activeSites: json.activeSites ?? [],
        matched: json.matched ?? [],
        missingSchedules: msList,
        missingAccessories: maList,
        discrepancies: nextDiscrepancies,
      });
    } catch {
      setImportError("上傳失敗，請重試");
    } finally {
      setImportBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleNotifyAdminShortage = async (acc: MissingAccessoryPreview) => {
    setNotifyingAccKey(acc.key);
    try {
      const siteLines = (importPreview?.activeSites ?? [])
        .map((s) => `${s.name}: ${acc.site_available_map[s.code] ?? 0}`)
        .join(" / ");
      const actionHint =
        acc.light_status === "transfer"
          ? "預設出貨廠不足但他廠有貨，請注意調撥至出貨廠"
          : "全公司可用庫存不足，請注意排單或向協力廠下訂";
      const content = [
        `【庫存不足提醒（請注意排單或調撥）】`,
        `單據：${acc.customer_name}（製單 ${acc.mo_no}｜預交 ${acc.due_date}${
          acc.po_no ? `｜PO:${acc.po_no}` : ""
        }）`,
        `品項：${acc.spec_summary}（${acc.sku}）`,
        `需求數量：${acc.qty} ${acc.unit}`,
        `各廠即時可用：${siteLines || `${acc.site_code}: ${acc.default_site_available}`}（合計 ${acc.total_company_available}）`,
        `建議處理：${actionHint}`,
      ].join("\n");

      const res = await fetch("/api/comms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "message",
          sender_name: operatorName || "生管",
          recipient_names: ["陳明義"],
          content,
          ref_type: "SCHEDULE",
          ref_id: acc.mo_no,
          ref_label: `${acc.mo_no} · ${acc.sku}`,
          due_date: acc.due_date || null,
          due_period: "不限",
        }),
      });
      if (res.ok) {
        setNotifiedAccKeys((prev) => (prev.includes(acc.key) ? prev : [...prev, acc.key]));
        setImportTip(`已發送通聯通知 @陳明義：${acc.customer_name} · ${acc.sku} 庫存不足`);
      }
    } finally {
      setNotifyingAccKey(null);
    }
  };

  const handleCommitMatchedMos = async () => {
    if (!importPreview) return;
    const chosenMissingScheds = importPreview.missingSchedules.filter((x) =>
      selectedMissingSchedKeys.includes(x.key)
    );
    const chosenMissingAccs = importPreview.missingAccessories.filter((x) =>
      selectedMissingAccKeys.includes(x.key)
    );
    if (
      importPreview.matched.length === 0 &&
      chosenMissingScheds.length === 0 &&
      chosenMissingAccs.length === 0
    ) {
      return;
    }
    setImportBusy(true);
    setImportError("");
    try {
      const res = await fetch("/api/schedules/import-mo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "commit",
          matches: importPreview.matched.map((m) => ({
            schedule_ids: m.schedule_ids,
            mo_no: m.mo_no,
            po_no: m.po_no || "",
            color_code: m.color_code || "",
          })),
          missing_schedules: chosenMissingScheds.map((ms) => ({
            mo_no: ms.mo_no,
            customer_name: ms.customer_name,
            ship_date: ms.ship_date,
            delivery_method: ms.delivery_method,
            factory_code: missingSchedFactories[ms.key] || ms.factory_code,
            sku: ms.sku,
            spec_summary: ms.spec_summary,
            attribute: ms.attribute,
            qty: ms.qty,
            po_no: ms.po_no,
            color_code: ms.color_code,
            group_prefix: ms.group_prefix,
          })),
          missing_accessories: chosenMissingAccs.map((ma) => ({
            mo_no: ma.mo_no,
            customer_name: ma.customer_name,
            due_date: ma.due_date,
            site_code: ma.site_code,
            sku: ma.sku,
            qty: ma.qty,
            po_no: ma.po_no,
          })),
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        updatedCount?: number;
        createdScheduleCount?: number;
        createdAccessoryCount?: number;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setImportError(json.error || "批次寫入失敗");
        return;
      }
      const doneParts: string[] = [];
      if ((json.updatedCount ?? 0) > 0) doneParts.push(`補齊單號 ${json.updatedCount} 張`);
      if ((json.createdScheduleCount ?? 0) > 0) {
        doneParts.push(`補建漏項排程 ${json.createdScheduleCount} 筆`);
      }
      if ((json.createdAccessoryCount ?? 0) > 0) {
        doneParts.push(
          `建立配件預扣 ${json.createdAccessoryCount} 筆（${importPreview.defaultAccessorySite}）`
        );
      }
      const remainWarn =
        importPreview.discrepancies.length > 0
          ? `；另有 ${importPreview.discrepancies.length} 單有誤差待下方人工確認`
          : "";
      setImportTip(`已完成：${doneParts.join("、") || "無異動"}${remainWarn}`);
      setImportPreview((prev) =>
        prev
          ? {
              ...prev,
              matched: [],
              missingSchedules: prev.missingSchedules.filter(
                (x) => !selectedMissingSchedKeys.includes(x.key)
              ),
              missingAccessories: prev.missingAccessories.filter(
                (x) => !selectedMissingAccKeys.includes(x.key)
              ),
            }
          : null
      );
      setSelectedMissingSchedKeys([]);
      setSelectedMissingAccKeys([]);
      onChanged();
      void fetchSchedules();
    } catch {
      setImportError("寫入失敗");
    } finally {
      setImportBusy(false);
    }
  };

  const pendingMoGroups = useMemo(() => {
    const allPending = groupSchedulesByOrder(pendingMoItems);
    const kw = searchText.trim().toLowerCase();
    if (!kw) return allPending;
    const tokens = kw.split(/\s+/).filter(Boolean);
    return allPending.filter((grp) => {
      const hay = `${grp.customer_name} ${grp.ship_date} ${grp.items
        .map((i) => `${i.factory_code} ${i.sku} ${i.spec_summary || ""} ${i.spec_note || ""}`)
        .join(" ")}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [pendingMoItems, searchText]);

  const handleRapidSaveMoGroup = async (group: ScheduleOrderGroup, idx: number) => {
    const raw = (moDrafts[group.groupKey] || "").trim().replace(/^OO/i, "");
    if (!raw) return;
    const moVal = `OO${raw}`;
    setSavingMoId(group.groupKey);
    try {
      await Promise.all(
        group.items.map((it) =>
          fetch(`/api/schedules/${encodeURIComponent(it.id)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "update", shanghua_mo_no: moVal }),
          })
        )
      );
      setMoDrafts((prev) => {
        const next = { ...prev };
        delete next[group.groupKey];
        return next;
      });
      setDiscrepancyMap((prev) => {
        if (!prev[group.groupKey]) return prev;
        const next = { ...prev };
        delete next[group.groupKey];
        return next;
      });
      const nextGroup = pendingMoGroups[idx + 1];
      if (nextGroup && moInputRefs.current[nextGroup.groupKey]) {
        moInputRefs.current[nextGroup.groupKey]?.focus();
      }
      onChanged();
      void fetchSchedules();
    } finally {
      setSavingMoId(null);
    }
  };

  // === 組長看板（統一三階段推進：0 秒樂觀即時變色，背景同步資料庫，失敗自動回彈）===
  const handleLeaderAdvance = async (item: ProductionScheduleItem) => {
    const step = getNextScheduleStep(item.status, item.confirmed_by);
    if (!step || advancingId === item.id) return;
    setAdvancingId(item.id);
    setErrorMsg("");

    const prevSnapshot: ProductionScheduleItem = { ...item };
    const optimisticPatch: Partial<ProductionScheduleItem> =
      step.action === "confirm"
        ? {
            status: "已確認接單",
            confirmed_by: operatorName || item.confirmed_by || "現場組長",
            confirmed_at: new Date().toISOString(),
          }
        : {
            status: step.dbStatus,
            confirmed_by: item.confirmed_by || operatorName || "現場組長",
            ...(step.dbStatus === "已完成"
              ? { produced_main_qty: item.main_qty, produced_part_qty: item.part_qty }
              : {}),
          };

    const applyLocalPatch = (patch: Partial<ProductionScheduleItem>) => {
      const updater = (cur: ProductionScheduleItem) =>
        cur.id === item.id
          ? {
              ...cur,
              ...patch,
              nature: cur.nature,
              attribute: cur.attribute,
              unit: cur.unit,
              spec_summary: cur.spec_summary,
            }
          : cur;
      setWeekItems((prev) => prev.map(updater));
      setPendingMoItems((prev) => prev.map(updater));
    };

    // 0ms 隨手動立即變色
    applyLocalPatch(optimisticPatch);

    try {
      const res =
        step.action === "confirm"
          ? await fetch(`/api/schedules/${encodeURIComponent(item.id)}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "confirm", operator_name: operatorName }),
            })
          : await fetch(`/api/schedules/${encodeURIComponent(item.id)}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "report",
                status: step.dbStatus,
                ...(step.dbStatus === "已完成"
                  ? { produced_main_qty: item.main_qty, produced_part_qty: item.part_qty }
                  : {}),
              }),
            });

      const json = (await res.json()) as {
        ok?: boolean;
        item?: Partial<ProductionScheduleItem>;
        error?: string;
      };
      if (res.ok && json.ok && json.item) {
        applyLocalPatch(json.item);
        if (step.dbStatus === "已完成") {
          onChanged();
        }
        if (item.has_issue) {
          void fetchIssueAlerts();
        }
      } else {
        applyLocalPatch(prevSnapshot);
        setErrorMsg(json.error || "狀態更新失敗，已還原");
      }
    } catch {
      applyLocalPatch(prevSnapshot);
      setErrorMsg("連線失敗，狀態已還原，請稍後重試");
    } finally {
      setAdvancingId(null);
    }
  };

  const isCreateDirty = Boolean(
    customerName.trim() ||
      projectName.trim() ||
      moSuffix.trim() ||
      specNote.trim() ||
      lines.some((l) => l.sku || l.query.trim())
  );

  return (
    <div className={modalOnly ? "" : "space-y-2.5 md:space-y-3"}>
      {!modalOnly && (
        <>
      {/* 頂部切換列（手機緊貼頂部固定＋實底遮罩、取消手機待補單號） */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 shadow-sm md:shadow-none">
        {/* 手機版（方案 B）：第 1 排 左搜尋(約60%)＋右週期(約40%)；第 2 排 週排/組長＋廠區下拉＋清單矩陣/產線 */}
        <div className="md:hidden space-y-2">
          {/* 第 1 排：搜尋欄（跨週全排程搜尋）＋ 週期切換 */}
          <div className="flex items-center gap-1.5 w-full">
            <div className="relative flex-1 min-w-0">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="搜尋客戶、單號或品名"
                className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-7 pr-6 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
              {searchText && (
                <button
                  type="button"
                  onClick={() => setSearchText("")}
                  aria-label="清除搜尋"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            <div className="inline-flex h-8 shrink-0 items-stretch">
              <button
                type="button"
                onClick={() => {
                  if (searchText) setSearchText("");
                  setWeekOffset((w) => w - 1);
                }}
                aria-label="上一週"
                className="shrink-0 inline-flex items-center justify-center rounded-l-lg border border-[var(--border)] bg-[var(--background)] px-1.5 hover:bg-[var(--secondary)]"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (searchText) setSearchText("");
                  setWeekOffset(0);
                }}
                title={isCrossWeekSearch ? "點擊清除搜尋並回到本週" : "回到本週"}
                className={`inline-flex items-center justify-center border-y border-[var(--border)] px-1.5 font-mono text-[11px] font-semibold whitespace-nowrap transition-colors ${
                  isCrossWeekSearch
                    ? "bg-[var(--secondary)] text-[var(--muted-foreground)]"
                    : "bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                }`}
              >
                {weekStartIso.slice(5)}~{weekEndIso.slice(5)}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (searchText) setSearchText("");
                  setWeekOffset((w) => w + 1);
                }}
                aria-label="下一週"
                className="shrink-0 inline-flex items-center justify-center rounded-r-lg border border-[var(--border)] bg-[var(--background)] px-1.5 hover:bg-[var(--secondary)]"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* 第 2 排：週排/組長 ＋ 全部廠區下拉 ＋ 清單矩陣(或產線下拉) */}
          {subTab !== "pending_mo" && (
            <div className="flex items-center gap-1.5 w-full">
              <div className="inline-flex h-8 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setSubTab("weekly")}
                  className={`whitespace-nowrap inline-flex items-center rounded-md px-2 text-xs font-bold transition-colors ${
                    subTab !== "leader"
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "text-[var(--muted-foreground)]"
                  }`}
                >
                  週排
                </button>
                <button
                  type="button"
                  onClick={() => setSubTab("leader")}
                  className={`whitespace-nowrap inline-flex items-center rounded-md px-2 text-xs font-bold transition-colors ${
                    subTab === "leader"
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "text-[var(--muted-foreground)]"
                  }`}
                >
                  組長
                </button>
              </div>

              <select
                aria-label="切換廠區"
                value={factoryFilter}
                onChange={(e) => setFactoryFilter(e.target.value)}
                className="flex-1 min-w-0 h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs font-medium text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
              >
                <option value="">全部廠區</option>
                {factoryCodes.map((f) => (
                  <option key={f} value={f}>
                    {getSiteLabel(f, activeFactories)}
                  </option>
                ))}
              </select>

              {subTab === "weekly" ? (
                <div className="grid grid-cols-2 shrink-0 h-8 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
                  <button
                    type="button"
                    onClick={() => setWeeklyViewMode("list")}
                    className={`whitespace-nowrap inline-flex items-center justify-center gap-1 rounded-md px-2 text-xs font-medium ${
                      weeklyViewMode === "list"
                        ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "text-[var(--muted-foreground)]"
                    }`}
                  >
                    <LayoutList className="h-3 w-3" />
                    清單
                  </button>
                  <button
                    type="button"
                    onClick={() => setWeeklyViewMode("matrix")}
                    className={`whitespace-nowrap inline-flex items-center justify-center gap-1 rounded-md px-2 text-xs font-medium ${
                      weeklyViewMode === "matrix"
                        ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "text-[var(--muted-foreground)]"
                    }`}
                  >
                    <Grid3X3 className="h-3 w-3" />
                    矩陣
                  </button>
                </div>
              ) : (
                <select
                  aria-label="切換產線"
                  value={lineFilter}
                  onChange={(e) =>
                    setLineFilter(e.target.value as "全部產線" | "線槽" | "線架" | "燈槽" | "配件")
                  }
                  className="flex-1 min-w-0 h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs font-medium text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
                >
                  {(["全部產線", "線槽", "線架", "燈槽", "配件"] as const).map((ln) => (
                    <option key={ln} value={ln}>
                      {ln === "全部產線" ? "產線：全部" : `產線：${ln}`}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
        </div>

        {/* 平板端（md~xl 雙排）與 PC 端（xl+ 單排）：最左側為跨週搜尋欄，既有按鈕往右排列 */}
        <div className="hidden md:block">
          <div className="flex flex-col xl:flex-row xl:items-center gap-2 xl:gap-1.5 text-xs">
            {/* 第 1 排（平板） / 單排元素 1,2,3,6（PC） */}
            <div className="flex items-center gap-1.5 xl:contents">
              <div className="relative flex-1 min-w-[150px] xl:flex-none xl:w-[215px] xl:order-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="搜尋客戶、工程、單號或品名"
                  className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-6 text-xs focus:border-[var(--primary)] focus:outline-none"
                />
                {searchText && (
                  <button
                    type="button"
                    onClick={() => setSearchText("")}
                    aria-label="清除搜尋"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {subTab !== "pending_mo" && (
                <div className="inline-flex h-8 items-stretch shrink-0 xl:order-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (searchText) setSearchText("");
                      setWeekOffset((w) => w - 1);
                    }}
                    aria-label="上一週"
                    className="inline-flex items-center justify-center rounded-l-lg border border-[var(--border)] bg-[var(--background)] px-2 hover:bg-[var(--secondary)]"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (searchText) setSearchText("");
                      setWeekOffset(0);
                    }}
                    title={isCrossWeekSearch ? "點擊清除搜尋並回到本週" : "回到本週"}
                    className={`inline-flex items-center border-y border-[var(--border)] px-2.5 font-mono text-xs font-semibold whitespace-nowrap transition-colors ${
                      isCrossWeekSearch
                        ? "bg-[var(--secondary)] text-[var(--muted-foreground)]"
                        : "bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                    }`}
                  >
                    {weekStartIso.slice(5)}~{weekEndIso.slice(5)}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (searchText) setSearchText("");
                      setWeekOffset((w) => w + 1);
                    }}
                    aria-label="下一週"
                    className="inline-flex items-center justify-center rounded-r-lg border border-[var(--border)] bg-[var(--background)] px-2 hover:bg-[var(--secondary)]"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              <div className="inline-flex h-8 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 shrink-0 xl:order-3">
                <button
                  type="button"
                  onClick={() => setSubTab("weekly")}
                  className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 text-xs font-bold transition-colors ${
                    subTab === "weekly"
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  }`}
                >
                  週排程
                </button>
                <button
                  type="button"
                  onClick={() => setSubTab("pending_mo")}
                  className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 text-xs font-bold transition-colors ${
                    subTab === "pending_mo"
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  }`}
                >
                  待補({pendingMoGroups.length})
                </button>
                <button
                  type="button"
                  onClick={() => setSubTab("leader")}
                  className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 text-xs font-bold transition-colors ${
                    subTab === "leader"
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  }`}
                >
                  組長看板
                </button>
              </div>

              <div className="ml-auto flex items-center gap-1.5 shrink-0 xl:order-6">
                {canSchedule && (
                  <button
                    type="button"
                    onClick={() => openCreateModal()}
                    className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-foreground)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新增排程
                  </button>
                )}
              </div>
            </div>

            {/* 第 2 排（平板） / 單排元素 4,5（PC）：週排＝廠區+清單矩陣；組長＝廠區+產線下拉 */}
            {subTab !== "pending_mo" && (
              <div className="flex items-center gap-1.5 xl:contents">
                <div className="inline-flex h-8 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 shrink-0 xl:order-4">
                  {["", ...factoryCodes].map((f) => (
                    <button
                      key={f || "ALL"}
                      type="button"
                      onClick={() => setFactoryFilter(f)}
                      className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 text-xs font-medium transition-colors ${
                        factoryFilter === f
                          ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                      }`}
                    >
                      {f ? getSiteLabel(f, activeFactories) : "全部"}
                    </button>
                  ))}
                </div>

                {subTab === "weekly" ? (
                  <div className="grid w-[108px] h-8 items-stretch grid-cols-2 rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 shrink-0 xl:order-5">
                    <button
                      type="button"
                      onClick={() => setWeeklyViewMode("list")}
                      className={`whitespace-nowrap inline-flex items-center justify-center gap-0.5 rounded-md text-xs font-medium ${
                        weeklyViewMode === "list"
                          ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                      }`}
                    >
                      <LayoutList className="h-3 w-3" />
                      清單
                    </button>
                    <button
                      type="button"
                      onClick={() => setWeeklyViewMode("matrix")}
                      className={`whitespace-nowrap inline-flex items-center justify-center gap-0.5 rounded-md text-xs font-medium ${
                        weeklyViewMode === "matrix"
                          ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                      }`}
                    >
                      <Grid3X3 className="h-3 w-3" />
                      矩陣
                    </button>
                  </div>
                ) : (
                  <select
                    aria-label="切換產線"
                    value={lineFilter}
                    onChange={(e) =>
                      setLineFilter(e.target.value as "全部產線" | "線槽" | "線架" | "燈槽" | "配件")
                    }
                    className="h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-medium text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none shrink-0 xl:order-5"
                  >
                    {(["全部產線", "線槽", "線架", "燈槽", "配件"] as const).map((ln) => (
                      <option key={ln} value={ln}>
                        {ln === "全部產線" ? "產線：全部" : `產線：${ln}`}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      </div>

      {/* 生管端週排頂部異常回報簡易浮窗提醒（PC 按 X 關閉、手機可左右滑掉或按 X；滑掉後不再顯示） */}
      {subTab === "weekly" && (isAdmin || canSchedule) && visibleIssueAlerts.length > 0 && (
        <div className="space-y-1.5">
          {visibleIssueAlerts.map(({ grp, alertKey, project }) => {
            const dx = alertSwipeX[alertKey] ?? 0;
            const summaryParts = [
              grp.customer_name,
              project || "",
              grp.shanghua_mo_no || "待補單號",
              "異常回報",
            ].filter(Boolean);
            return (
              <div
                key={alertKey}
                onTouchStart={(e) => {
                  const t = e.touches[0];
                  if (!t) return;
                  alertTouchRef.current = { key: alertKey, x: t.clientX, y: t.clientY, active: false };
                }}
                onTouchMove={(e) => {
                  const st = alertTouchRef.current;
                  const t = e.touches[0];
                  if (!st || st.key !== alertKey || !t) return;
                  const deltaX = t.clientX - st.x;
                  const deltaY = t.clientY - st.y;
                  if (!st.active) {
                    if (Math.abs(deltaX) > 14 && Math.abs(deltaX) > Math.abs(deltaY) * 1.3) {
                      st.active = true;
                    } else {
                      return;
                    }
                  }
                  setAlertSwipeX((prev) => ({ ...prev, [alertKey]: deltaX }));
                }}
                onTouchEnd={() => {
                  const st = alertTouchRef.current;
                  alertTouchRef.current = null;
                  if (st?.key === alertKey && st.active && Math.abs(dx) > 64) {
                    dismissIssueAlert(alertKey);
                    return;
                  }
                  setAlertSwipeX((prev) => {
                    if (!(alertKey in prev)) return prev;
                    const next = { ...prev };
                    delete next[alertKey];
                    return next;
                  });
                }}
                style={{
                  transform: dx ? `translateX(${dx}px)` : undefined,
                  opacity: dx ? Math.max(0.25, 1 - Math.abs(dx) / 200) : 1,
                  transition: dx ? "none" : "transform 160ms ease, opacity 160ms ease",
                }}
                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--error)]/70 bg-red-50/95 px-3 py-2 text-xs shadow-sm"
              >
                <button
                  type="button"
                  data-keep-selection="true"
                  onClick={() => {
                    const primary = grp.items[0];
                    if (!primary) return;
                    const siblings = weekItems.filter((w) => getScheduleGroupKey(w) === grp.groupKey);
                    onSelectSchedule(primary, siblings.length > 0 ? siblings : grp.items);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--error)]" />
                  <span className="truncate font-semibold text-[var(--error)]">
                    {summaryParts.join(" / ")}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label="關閉此異常提醒"
                  title="關閉（不再顯示）"
                  onClick={() => dismissIssueAlert(alertKey)}
                  className="shrink-0 rounded-md p-1 text-[var(--error)]/80 hover:bg-red-100 hover:text-[var(--error)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-[var(--error)] bg-red-50 px-4 py-2.5 text-xs text-[var(--error)]">
          {errorMsg}
        </div>
      )}

      {/* === 視圖 1：雙廠週排程（進度頁籤＋清單 / 上下雙表矩陣：上線架、下線槽）=== */}
      {subTab === "weekly" && (
        <div className="pt-1">
          {renderProgressTabsBar(weeklyProgressTab, setWeeklyProgressTab, weeklyTabCounts)}
          <div
            className={`rounded-xl rounded-tl-none border border-[var(--border)] bg-[var(--card)] p-2 sm:p-2.5 space-y-2.5 ${
              weeklyProgressTab === "voided" ? "rounded-tr-none sm:rounded-tr-xl" : ""
            }`}
          >
        {loading ? (
          <div className="flex items-center justify-center py-14 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            載入中...
          </div>
        ) : weeklyViewMode === "matrix" ? (
          <div className="space-y-4">
            {isCrossWeekSearch && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-3 py-2 text-xs">
                <span className="text-[var(--site-js1-text)]">
                  跨週搜尋「<strong>{debouncedSearch}</strong>」共命中{" "}
                  <strong className="font-mono">{weeklyTabCounts[weeklyProgressTab]}</strong>{" "}
                  張製單（矩陣僅統計本週日期，切換清單可看完整跨週結果）
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setWeeklyViewMode("list")}
                    className="rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary-foreground)]"
                  >
                    切回清單檢視
                  </button>
                  <button
                    type="button"
                    onClick={() => setSearchText("")}
                    className="rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-medium text-[var(--foreground)] hover:bg-[var(--secondary)]"
                  >
                    清除回本週
                  </button>
                </div>
              </div>
            )}
            {(["線架", "線槽"] as const).map((lineKind) => {
              const matrixBaseRows =
                weeklyProgressTab === "all"
                  ? weekItems
                  : weekItems.filter((r) => matchesScheduleProgressItem(r, weeklyProgressTab));
              const kindRows = matrixBaseRows.filter((r) => {
                const hay = `${r.spec_summary || ""} ${r.spec_note || ""}`;
                const isRack = r.nature === "線架" || hay.includes("線架");
                return lineKind === "線架" ? isRack : !isRack;
              });

              const baseFactories: string[] = factoryFilter ? [factoryFilter] : factoryCodes;
              const factories: string[] = factoryFilter
                ? baseFactories
                : baseFactories.filter((code) => {
                    const siteObj = activeFactories.find((s) => s.code === code);
                    const hasExisting = kindRows.some(
                      (r) => (weeklyProgressTab === "voided" || !r.is_voided) && r.factory_code === code
                    );
                    if (hasExisting) return true;
                    if (lineKind === "線架") return siteSupportsLine(siteObj, "線架");
                    return (
                      siteSupportsLine(siteObj, "線槽") || siteSupportsLine(siteObj, "燈槽")
                    );
                  });
              const displayFactories = factories.length > 0 ? factories : baseFactories;

              const calcCell = (rows: ProductionScheduleItem[]) => {
                let main = 0;
                let elbow = 0;
                for (const r of rows) {
                  if (weeklyProgressTab !== "voided" && r.is_voided) continue;
                  const qty = r.main_qty + r.part_qty;
                  const hay = `${r.spec_summary || ""} ${r.spec_note || ""}`.toUpperCase();
                  const isElbow = r.attribute === "彎頭" || ELBOW_PATTERN.test(hay);
                  if (isElbow) elbow += qty;
                  else main += qty;
                }
                return { main, elbow };
              };

              const weekTotal = calcCell(kindRows);
              const isCollapsed = Boolean(matrixCollapsed[lineKind]);

              return (
                <div
                  key={lineKind}
                  className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setMatrixCollapsed((prev) => ({ ...prev, [lineKind]: !prev[lineKind] }))
                    }
                    className="w-full flex items-center justify-between border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-left text-xs hover:bg-[var(--sidebar)] transition-colors"
                  >
                    <span className="font-bold text-[var(--foreground)]">
                      {lineKind} · 週產量矩陣
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                        主 <strong className="text-[var(--foreground)]">{weekTotal.main}</strong>{" "}
                        ／ 彎 <strong className="text-[var(--foreground)]">{weekTotal.elbow}</strong>
                      </span>
                      {isCollapsed ? (
                        <ChevronRight className="h-4 w-4 text-[var(--muted-foreground)]" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-[var(--muted-foreground)]" />
                      )}
                    </div>
                  </button>

                  {!isCollapsed && (
                    <>
                      {/* 手機版：直立向 7 列（週一→週日）免橫滑直觀對照 */}
                      <div className="md:hidden">
                        <table className="w-full table-fixed text-left text-[11px] border-collapse">
                          <thead>
                            <tr className="border-b border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]">
                              <th className="w-[88px] px-2.5 py-2 font-semibold border-r border-[var(--border)]">
                                日期
                              </th>
                              {displayFactories.map((fac) => (
                                <th
                                  key={fac}
                                  className="px-1.5 py-2 text-center font-semibold border-r last:border-r-0 border-[var(--border)]"
                                >
                                  <span
                                    className={`inline-block rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${getSiteBadgeClass(
                                      fac,
                                      activeFactories
                                    )}`}
                                  >
                                    {getSiteLabel(fac, activeFactories)}
                                  </span>
                                  <span className="ml-1 text-[10px] font-normal text-[var(--muted-foreground)]">
                                    主/彎
                                  </span>
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border)]">
                            {weekDays.map((day) => {
                              const isDayFocused =
                                matrixFocus?.kind === lineKind &&
                                matrixFocus?.date === day.iso &&
                                matrixFocus?.factory === "ALL";
                              return (
                                <tr
                                  key={day.iso}
                                  className={day.rest.isRestDay ? "bg-red-50/25" : ""}
                                >
                                  <td className="px-2 py-1.5 border-r border-[var(--border)]">
                                    <button
                                      type="button"
                                      data-keep-selection="true"
                                      onClick={() =>
                                        setMatrixFocus((prev) =>
                                          prev &&
                                          prev.kind === lineKind &&
                                          prev.factory === "ALL" &&
                                          prev.date === day.iso
                                            ? null
                                            : {
                                                kind: lineKind,
                                                factory: "ALL",
                                                date: day.iso,
                                                label: day.label,
                                              }
                                        )
                                      }
                                      className={`w-full rounded px-1 py-1 text-left font-mono text-[11px] font-semibold whitespace-nowrap ${
                                        isDayFocused
                                          ? "bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                                          : day.rest.isRestDay
                                          ? "text-[var(--error)]"
                                          : "text-[var(--foreground)]"
                                      }`}
                                    >
                                      {day.label}
                                    </button>
                                  </td>
                                  {displayFactories.map((fac) => {
                                    const cellRows = kindRows.filter(
                                      (r) => r.factory_code === fac && r.ship_date === day.iso
                                    );
                                    const cellSum = calcCell(cellRows);
                                    const isFocused =
                                      matrixFocus?.kind === lineKind &&
                                      matrixFocus?.date === day.iso &&
                                      (matrixFocus?.factory === fac || matrixFocus?.factory === "ALL");
                                    const hasQty = cellSum.main > 0 || cellSum.elbow > 0;
                                    return (
                                      <td
                                        key={fac}
                                        className="p-1 border-r last:border-r-0 border-[var(--border)] text-center"
                                      >
                                        <button
                                          type="button"
                                          data-keep-selection="true"
                                          onClick={() =>
                                            setMatrixFocus((prev) =>
                                              prev &&
                                              prev.kind === lineKind &&
                                              prev.factory === fac &&
                                              prev.date === day.iso
                                                ? null
                                                : {
                                                    kind: lineKind,
                                                    factory: fac,
                                                    date: day.iso,
                                                    label: day.label,
                                                  }
                                            )
                                          }
                                          className={`w-full rounded-md py-1.5 px-1 font-mono text-[11px] transition-colors ${
                                            isFocused
                                              ? "bg-[var(--site-js1-bg)] ring-1 ring-[var(--primary)] text-[var(--site-js1-text)] font-bold"
                                              : hasQty
                                              ? "bg-[var(--background)] hover:bg-[var(--secondary)] text-[var(--foreground)]"
                                              : "text-[var(--muted-foreground)]/40"
                                          }`}
                                        >
                                          {cellRows.length === 0 ? (
                                            "-"
                                          ) : (
                                            <span>
                                              主<strong>{cellSum.main}</strong> / 彎<strong>{cellSum.elbow}</strong>
                                            </span>
                                          )}
                                        </button>
                                      </td>
                                    );
                                  })}
                                </tr>
                              );
                            })}

                            {/* 本週合計列 */}
                            <tr className="bg-[var(--secondary)]/60 font-mono text-[11px] font-semibold">
                              <td className="px-2.5 py-2 font-sans text-[var(--foreground)] border-r border-[var(--border)]">
                                本週合計
                              </td>
                              {displayFactories.map((fac) => {
                                const facTotal = calcCell(
                                  kindRows.filter((r) => r.factory_code === fac)
                                );
                                return (
                                  <td
                                    key={fac}
                                    className="px-1.5 py-2 text-center border-r last:border-r-0 border-[var(--border)] text-[var(--foreground)]"
                                  >
                                    主<strong>{facTotal.main}</strong> / 彎<strong>{facTotal.elbow}</strong>
                                  </td>
                                );
                              })}
                            </tr>
                          </tbody>
                        </table>
                      </div>

                      {/* 電腦與平板版：維持橫向 7 日週矩陣 */}
                      <div className="hidden md:block overflow-x-auto">
                        <table className="w-full text-left text-[11px] border-collapse">
                          <thead>
                            <tr className="border-b border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]">
                              <th className="w-14 px-2 py-2 font-semibold border-r border-[var(--border)]">
                                廠區
                              </th>
                              {weekDays.map((day) => (
                                <th
                                  key={day.iso}
                                  onClick={() =>
                                    setMatrixFocus({
                                      kind: lineKind,
                                      factory: "ALL",
                                      date: day.iso,
                                      label: day.label,
                                    })
                                  }
                                  className={`cursor-pointer px-1.5 py-2 font-mono font-semibold text-center border-r border-[var(--border)] hover:bg-[var(--secondary)] ${
                                    day.rest.isRestDay ? "text-[var(--error)] bg-red-50/40" : ""
                                  }`}
                                >
                                  {day.label}
                                </th>
                              ))}
                              <th className="w-20 px-2 py-2 font-semibold text-center bg-[var(--secondary)]/60">
                                本週合計
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border)]">
                            {displayFactories.map((fac) => {
                              const facAll = kindRows.filter((r) => r.factory_code === fac);
                              const facTotal = calcCell(facAll);
                              return (
                                <tr key={fac}>
                                  <td className="px-2 py-2 font-bold border-r border-[var(--border)] bg-[var(--background)]/60">
                                    <span
                                      className={`inline-block rounded border px-1.5 py-0.5 font-mono text-[10px] ${getSiteBadgeClass(
                                        fac,
                                        activeFactories
                                      )}`}
                                    >
                                      {getSiteLabel(fac, activeFactories)}
                                    </span>
                                  </td>

                                  {weekDays.map((day) => {
                                    const cellRows = facAll.filter((r) => r.ship_date === day.iso);
                                    const cellSum = calcCell(cellRows);
                                    const isFocused =
                                      matrixFocus?.kind === lineKind &&
                                      matrixFocus?.date === day.iso &&
                                      (matrixFocus?.factory === fac || matrixFocus?.factory === "ALL");
                                    const hasQty = cellSum.main > 0 || cellSum.elbow > 0;
                                    return (
                                      <td
                                        key={day.iso}
                                        className={`p-1 border-r border-[var(--border)] text-center ${
                                          day.rest.isRestDay ? "bg-red-50/20" : ""
                                        }`}
                                      >
                                        <button
                                          type="button"
                                          data-keep-selection="true"
                                          onClick={() =>
                                            setMatrixFocus((prev) =>
                                              prev &&
                                              prev.kind === lineKind &&
                                              prev.factory === fac &&
                                              prev.date === day.iso
                                                ? null
                                                : {
                                                    kind: lineKind,
                                                    factory: fac,
                                                    date: day.iso,
                                                    label: day.label,
                                                  }
                                            )
                                          }
                                          className={`w-full rounded-md py-1.5 px-1 font-mono transition-colors ${
                                            isFocused
                                              ? "bg-[var(--site-js1-bg)] ring-1 ring-[var(--primary)] text-[var(--site-js1-text)] font-bold"
                                              : hasQty
                                              ? "bg-[var(--background)] hover:bg-[var(--secondary)] text-[var(--foreground)]"
                                              : "text-[var(--muted-foreground)]/40 hover:bg-[var(--secondary)]/50"
                                          }`}
                                        >
                                          {cellRows.length === 0 ? (
                                            "-"
                                          ) : (
                                            <div className="leading-tight">
                                              <div>
                                                主<strong>{cellSum.main}</strong>
                                              </div>
                                              <div>
                                                彎<strong>{cellSum.elbow}</strong>
                                              </div>
                                            </div>
                                          )}
                                        </button>
                                      </td>
                                    );
                                  })}

                                  <td className="px-2 py-2 text-center font-mono bg-[var(--secondary)]/40 leading-tight">
                                    <div>
                                      主<strong>{facTotal.main}</strong>
                                    </div>
                                    <div>
                                      彎<strong>{facTotal.elbow}</strong>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}

                            {/* 雙廠合計列 */}
                            <tr className="bg-[var(--secondary)]/50 font-mono text-[10px] font-semibold">
                              <td className="px-2 py-2 font-sans text-[var(--foreground)] border-r border-[var(--border)]">
                                合計
                              </td>
                              {weekDays.map((day) => {
                                const daySum = calcCell(kindRows.filter((r) => r.ship_date === day.iso));
                                return (
                                  <td
                                    key={day.iso}
                                    onClick={() =>
                                      setMatrixFocus({
                                        kind: lineKind,
                                        factory: "ALL",
                                        date: day.iso,
                                        label: day.label,
                                      })
                                    }
                                    className="cursor-pointer px-1 py-2 text-center border-r border-[var(--border)] hover:bg-[var(--secondary)]"
                                  >
                                    {daySum.main === 0 && daySum.elbow === 0 ? (
                                      <span className="text-[var(--muted-foreground)]/40">-</span>
                                    ) : (
                                      <span>
                                        主{daySum.main}/彎{daySum.elbow}
                                      </span>
                                    )}
                                  </td>
                                );
                              })}
                              <td className="px-2 py-2 text-center font-bold text-[var(--foreground)]">
                                主{weekTotal.main}/彎{weekTotal.elbow}
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>
              );
            })}

            {/* 點擊矩陣某日後，以置中浮出視窗顯示該時段合併製造單明細（點任一單即開詳情） */}
            {matrixFocus && (() => {
              const focusRows = weekItems.filter((r) => {
                if (r.ship_date !== matrixFocus.date) return false;
                if (matrixFocus.factory !== "ALL" && r.factory_code !== matrixFocus.factory) {
                  return false;
                }
                const hay = `${r.spec_summary || ""} ${r.spec_note || ""}`;
                const isRack = r.nature === "線架" || hay.includes("線架");
                return matrixFocus.kind === "線架" ? isRack : !isRack;
              });
              const focusGroups = filterScheduleGroupsByProgressTab(
                groupSchedulesByOrder(focusRows),
                weeklyProgressTab
              );
              const closeMatrixModal = () => {
                setMatrixModalSwipeX(0);
                setMatrixFocus(null);
              };
              return (
                <div
                  data-keep-selection="true"
                  className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3.5"
                  onClick={closeMatrixModal}
                >
                  <div
                    data-keep-selection="true"
                    onClick={(e) => e.stopPropagation()}
                    onTouchStart={(e) => {
                      const t = e.touches[0];
                      if (!t) return;
                      matrixModalTouchRef.current = { x: t.clientX, y: t.clientY, active: false };
                    }}
                    onTouchMove={(e) => {
                      const st = matrixModalTouchRef.current;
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
                      setMatrixModalSwipeX(dx);
                    }}
                    onTouchEnd={() => {
                      const st = matrixModalTouchRef.current;
                      matrixModalTouchRef.current = null;
                      if (st?.active && Math.abs(matrixModalSwipeX) > 72) {
                        closeMatrixModal();
                        return;
                      }
                      setMatrixModalSwipeX(0);
                    }}
                    style={{
                      transform: matrixModalSwipeX ? `translateX(${matrixModalSwipeX}px)` : undefined,
                      opacity: matrixModalSwipeX ? Math.max(0.35, 1 - Math.abs(matrixModalSwipeX) / 260) : 1,
                      transition: matrixModalSwipeX ? "none" : "transform 160ms ease, opacity 160ms ease",
                    }}
                    className="flex w-full max-w-[440px] max-h-[80vh] flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--sidebar)] shadow-2xl"
                  >
                    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--card)] px-4 py-3">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-[var(--foreground)] truncate">
                          {matrixFocus.label} · {matrixFocus.kind}
                          {matrixFocus.factory !== "ALL" ? ` · ${matrixFocus.factory}` : ""}
                        </div>
                        <div className="text-[10px] text-[var(--muted-foreground)]">
                          點選製造單檢視詳情 · 左右滑或點空白關閉
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={closeMatrixModal}
                        aria-label="關閉明細"
                        className="shrink-0 rounded-lg border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--foreground)] hover:bg-[var(--secondary)]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="flex-1 overflow-y-auto p-3 space-y-2 scrollbar-thin">
                      {focusGroups.length === 0 ? (
                        <div className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                          該時段尚無排程
                        </div>
                      ) : (
                        focusGroups.map((grp) => {
                          const primary = grp.items[0];
                          const fullSiblings = weekItems.filter(
                            (w) => getScheduleGroupKey(w) === grp.groupKey
                          );
                          const grpProject =
                            grp.items
                              .map((it) => parseProjectAndSpec(it.spec_note, it.spec_summary).projectName)
                              .find(Boolean) || "";
                          const grpFactories = Array.from(new Set(grp.items.map((it) => it.factory_code)));
                          const allVoided = grp.items.every((it) => it.is_voided);
                          const selected = grp.items.some((it) => it.id === selectedScheduleId);
                          return (
                            <button
                              key={grp.groupKey}
                              type="button"
                              data-keep-selection="true"
                              onClick={() => {
                                closeMatrixModal();
                                onSelectSchedule(primary, fullSiblings.length > 0 ? fullSiblings : grp.items);
                              }}
                              className={`w-full rounded-xl border-2 p-2.5 text-left transition-all space-y-1.5 ${
                                selected
                                  ? "border-[var(--primary)] bg-[var(--site-js1-bg)]"
                                  : "border-[var(--border)] bg-[var(--card)] hover:bg-[var(--secondary)]"
                              }`}
                            >
                              {/* 第一排：公司名 / 工程名 / 單號 / 交期 / 自取or送貨 */}
                              <div className={`border-b border-[var(--border)]/60 pb-1.5 space-y-0.5 ${allVoided ? "doc-voided" : ""}`}>
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="text-xs font-bold text-[var(--foreground)] truncate">
                                      {grp.customer_name}
                                    </span>
                                    {grpProject && (
                                      <span className="truncate text-[10px] font-medium text-[var(--secondary-foreground)]">
                                        工程：{grpProject}
                                      </span>
                                    )}
                                  </div>
                                  <span className="shrink-0 whitespace-nowrap rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--foreground)]">
                                    {grpFactories.join("/")} · {normalizeDeliveryMethod(grp.delivery_method)}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--muted-foreground)]">
                                  <span className="truncate">
                                    單號：{grp.shanghua_mo_no || "待補單號"}
                                  </span>
                                  <span className="shrink-0 whitespace-nowrap">
                                    交期 {formatMmDd(grp.ship_date)}
                                  </span>
                                </div>
                              </div>

                              {/* 第二排起：該單產品明細（外部最多 3 項，其餘點進詳情展開） */}
                              <div className="space-y-1">
                                {grp.items.slice(0, 3).map((r) => {
                                  const { cleanSpec } = parseProjectAndSpec(r.spec_note, r.spec_summary);
                                  return (
                                    <div
                                      key={r.id}
                                      className={`flex items-center justify-between gap-2 text-[11px] ${
                                        r.is_voided ? "doc-voided" : ""
                                      }`}
                                    >
                                      <div className="flex items-center gap-1 min-w-0 flex-1">
                                        <span className="font-semibold text-[var(--foreground)] truncate">
                                          {cleanSpec || "-"}
                                        </span>
                                        {!r.is_voided && (r.borrowed_qty ?? 0) > 0 && (
                                          <span className="shrink-0 rounded border border-amber-400 bg-amber-50 px-1 py-0.5 text-[9.5px] font-bold text-amber-800">
                                            被借調 {r.borrowed_qty}
                                          </span>
                                        )}
                                        {!r.is_voided &&
                                          (r.order_purpose === "repay_customer" ||
                                            Boolean(r.borrowed_from_schedule_id)) && (
                                            <span className="shrink-0 rounded border border-amber-400 bg-amber-50 px-1 py-0.5 text-[9.5px] font-bold text-amber-800">
                                              借調補還
                                            </span>
                                          )}
                                        {r.has_issue && !r.is_voided && (
                                          <span className="shrink-0 text-[10px] font-bold text-[var(--error)]">
                                            異常
                                          </span>
                                        )}
                                      </div>
                                      <div className="shrink-0 flex items-center gap-2 whitespace-nowrap">
                                        <span className="font-mono tabular-nums font-bold text-[var(--foreground)] text-right">
                                          {r.main_qty + r.part_qty} {r.unit || "支"}
                                        </span>
                                        {(() => {
                                          const st = getScheduleDisplayStatusBadge({
                                            status: r.status,
                                            confirmedBy: r.confirmed_by,
                                            shippingStatus: r.shipping_status,
                                            isVoided: r.is_voided,
                                          });
                                          return (
                                            <span
                                              className={`inline-flex w-[56px] shrink-0 items-center justify-center rounded-md border px-1 py-0.5 text-[10px] font-bold leading-tight whitespace-nowrap ${st.badgeClass}`}
                                            >
                                              {st.label}
                                            </span>
                                          );
                                        })()}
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
                        })
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        ) : (() => {
          const dayBlocks = displayDays.map((day) => {
            const dayRows = weekItems.filter((i) => i.ship_date === day.iso);

            const factoriesToShow: Array<{
              code: string;
              groups: ScheduleOrderGroup[];
              summary: ReturnType<typeof summarizeFourBuckets>;
            }> = (factoryFilter ? [factoryFilter] : factoryCodes).map((code) => {
              const fRows = dayRows.filter((r) => r.factory_code === code);
              const groups = filterScheduleGroupsByProgressTab(
                groupSchedulesByOrder(fRows),
                weeklyProgressTab
              );
              return {
                code,
                groups,
                summary: summarizeFourBuckets(groups.flatMap((g) => g.items)),
              };
            });

            return { day, factoriesToShow };
          });

          const visibleDayBlocks =
            !isCrossWeekSearch && weeklyProgressTab === "all"
              ? dayBlocks
              : dayBlocks.filter((b) => b.factoriesToShow.some((f) => f.groups.length > 0));

          const crossWeekBanner = isCrossWeekSearch ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-3 py-2 text-xs">
              <span className="text-[var(--site-js1-text)]">
                跨週搜尋「<strong>{debouncedSearch}</strong>」：目前篩選共{" "}
                <strong className="font-mono">{weeklyTabCounts[weeklyProgressTab]}</strong> 張製單
                （依交期由新到舊排列）
              </span>
              <button
                type="button"
                onClick={() => setSearchText("")}
                className="shrink-0 rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)]"
              >
                清除返回本週
              </button>
            </div>
          ) : null;

          if (visibleDayBlocks.length === 0) {
            const activeLabel =
              SCHEDULE_PROGRESS_TABS.find((t) => t.id === weeklyProgressTab)?.label || "";
            return (
              <div className="space-y-2.5">
                {crossWeekBanner}
                <div className="py-12 text-center text-xs text-[var(--muted-foreground)]">
                  {isCrossWeekSearch
                    ? `跨週查無符合「${debouncedSearch}」的${weeklyProgressTab === "all" ? "" : `「${activeLabel}」`}製單`
                    : `本週目前無「${activeLabel}」製單`}
                </div>
              </div>
            );
          }

          return (
            <div className="space-y-2.5">
              {crossWeekBanner}
              {visibleDayBlocks.map(({ day, factoriesToShow }) => (
                <div
                  key={day.iso}
                  className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden"
                >
                  <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span
                        className={`font-mono font-bold ${
                          day.rest.isRestDay ? "text-[var(--error)]" : "text-[var(--foreground)]"
                        }`}
                      >
                        {day.label}
                      </span>
                      {day.rest.isRestDay && (
                        <span className="rounded border border-[var(--error)]/40 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--error)]">
                          {day.rest.holidayName || "休息日"}
                        </span>
                      )}
                    </div>
                  </div>

                  <div
                    className={`grid grid-cols-1 ${
                      factoriesToShow.length >= 3
                        ? "lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-[var(--border)]"
                        : factoriesToShow.length === 2
                        ? "lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[var(--border)]"
                        : ""
                    }`}
                  >
                    {factoriesToShow.map((fac) => {
                      const facSite = activeFactories.find((s) => s.code === fac.code);
                      const showRackStat =
                        siteSupportsLine(facSite, "線架") ||
                        fac.summary.rackMain > 0 ||
                        fac.summary.rackElbow > 0;
                      const showTrayStat =
                        siteSupportsLine(facSite, "線槽") ||
                        siteSupportsLine(facSite, "燈槽") ||
                        fac.summary.trayMain > 0 ||
                        fac.summary.trayElbow > 0;
                      return (
                      <div key={fac.code} className="p-2.5 space-y-1.5">
                        <div className="flex items-center justify-between px-1 text-[11px]">
                          <span
                            className={`rounded border px-2 py-0.5 font-bold ${getSiteBadgeClass(
                              fac.code,
                              activeFactories
                            )}`}
                          >
                            {getSiteLabel(fac.code, activeFactories)}
                          </span>
                          <span
                            className="font-mono text-[11px] text-[var(--muted-foreground)]"
                            title={`線架主體 ${fac.summary.rackMain} / 線架彎頭 ${fac.summary.rackElbow} / 線槽主體 ${fac.summary.trayMain} / 線槽彎頭 ${fac.summary.trayElbow}`}
                          >
                            {showRackStat && (
                              <>
                                線架 主<strong className="text-[var(--foreground)]">{fac.summary.rackMain}</strong>/彎
                                <strong className="text-[var(--foreground)]">{fac.summary.rackElbow}</strong>
                              </>
                            )}
                            {showRackStat && showTrayStat && " ｜ "}
                            {showTrayStat && (
                              <>
                                線槽 主<strong className="text-[var(--foreground)]">{fac.summary.trayMain}</strong>/彎
                                <strong className="text-[var(--foreground)]">{fac.summary.trayElbow}</strong>
                              </>
                            )}
                          </span>
                        </div>

                        {fac.groups.length === 0 ? (
                          <div className="py-2 text-center text-[11px] text-[var(--muted-foreground)]/60">
                            尚無排程
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            {fac.groups.map((grp) => {
                              const primary = grp.items[0];
                              const fullSiblings = weekItems.filter(
                                (w) => getScheduleGroupKey(w) === grp.groupKey
                              );
                              const selected = grp.items.some((it) => it.id === selectedScheduleId);
                              const allVoided = grp.items.every((it) => it.is_voided);
                              const grpProject =
                                grp.items
                                  .map((it) => parseProjectAndSpec(it.spec_note, it.spec_summary).projectName)
                                  .find(Boolean) || "";
                              return (
                                <button
                                  key={grp.groupKey}
                                  type="button"
                                  data-keep-selection="true"
                                  onClick={() =>
                                    onSelectSchedule(
                                      primary,
                                      fullSiblings.length > 0 ? fullSiblings : grp.items
                                    )
                                  }
                                  className={`w-full rounded-xl border-2 p-2.5 text-left transition-all space-y-1.5 ${
                                    selected
                                      ? "border-[var(--primary)] bg-[var(--site-js1-bg)]"
                                      : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
                                  }`}
                                >
                                  {/* 第一排：公司名 / 工程名 / 單號 / 交期 / 自取or送貨（電腦單排、手機精簡兩行防擠壓） */}
                                  <div
                                    className={`border-b border-[var(--border)]/60 pb-1.5 ${
                                      allVoided ? "doc-voided" : ""
                                    }`}
                                  >
                                    {/* 電腦端單排 */}
                                    <div className="hidden sm:flex items-center justify-between gap-2">
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="text-xs font-bold text-[var(--foreground)] truncate">
                                          {grp.customer_name}
                                        </span>
                                        {grpProject && (
                                          <span className="truncate text-[10px] font-medium text-[var(--secondary-foreground)]">
                                            工程名稱：{grpProject}
                                          </span>
                                        )}
                                        <span className="shrink-0 font-mono text-[10px] text-[var(--muted-foreground)]">
                                          {grp.shanghua_mo_no || "待補單號"}
                                        </span>
                                        <span className="shrink-0 font-mono text-[10px] text-[var(--muted-foreground)]">
                                          交 {formatMmDd(grp.ship_date)}
                                        </span>
                                      </div>
                                      <span className="shrink-0 whitespace-nowrap rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--foreground)]">
                                        {normalizeDeliveryMethod(grp.delivery_method)}
                                      </span>
                                    </div>

                                    {/* 手機端緊湊兩行 */}
                                    <div className="sm:hidden space-y-0.5">
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                          <span className="text-xs font-bold text-[var(--foreground)] truncate">
                                            {grp.customer_name}
                                          </span>
                                          {grpProject && (
                                            <span className="truncate text-[10px] font-medium text-[var(--secondary-foreground)]">
                                              工程：{grpProject}
                                            </span>
                                          )}
                                        </div>
                                        <span className="shrink-0 whitespace-nowrap rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--foreground)]">
                                          {normalizeDeliveryMethod(grp.delivery_method)}
                                        </span>
                                      </div>
                                      <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--muted-foreground)]">
                                        <span className="truncate">
                                          單號：{grp.shanghua_mo_no || "待補單號"}
                                        </span>
                                        <span className="shrink-0 whitespace-nowrap">
                                          交期 {formatMmDd(grp.ship_date)}
                                        </span>
                                      </div>
                                    </div>
                                  </div>

                                  {/* 第二排起：同張製造單品項（外部最多 3 項，其餘點進詳情展開） */}
                                  <div className="space-y-1">
                                    {grp.items.slice(0, 3).map((r) => {
                                      const { cleanSpec } = parseProjectAndSpec(r.spec_note, r.spec_summary);
                                      return (
                                        <div
                                          key={r.id}
                                          className={`flex items-center justify-between gap-2 text-[11px] ${
                                            r.is_voided ? "doc-voided" : ""
                                          }`}
                                        >
                                          <div className="flex items-center gap-1 min-w-0 flex-1">
                                            <span className="font-semibold text-[var(--foreground)] truncate">
                                              {r.original_ship_date ? `[原${r.original_ship_date.slice(5)}] ` : ""}
                                              {cleanSpec || "-"}
                                            </span>
                                            {!r.is_voided && (r.borrowed_qty ?? 0) > 0 && (
                                              <span className="shrink-0 rounded border border-amber-400 bg-amber-50 px-1 py-0.5 text-[9.5px] font-bold text-amber-800">
                                                被借調 {r.borrowed_qty}
                                              </span>
                                            )}
                                            {!r.is_voided &&
                                              (r.order_purpose === "repay_customer" ||
                                                Boolean(r.borrowed_from_schedule_id)) && (
                                                <span className="shrink-0 rounded border border-amber-400 bg-amber-50 px-1 py-0.5 text-[9.5px] font-bold text-amber-800">
                                                  借調補還
                                                </span>
                                              )}
                                            {r.has_issue && !r.is_voided && (
                                              <span className="shrink-0 text-[10px] font-bold text-[var(--error)]">
                                                異常
                                              </span>
                                            )}
                                          </div>
                                          <div className="shrink-0 flex items-center gap-2 whitespace-nowrap">
                                            <span className="font-mono tabular-nums font-bold text-[var(--foreground)] text-right">
                                              {r.main_qty + r.part_qty} {r.unit || "支"}
                                            </span>
                                            {(() => {
                                              const st = getScheduleDisplayStatusBadge({
                                                status: r.status,
                                                confirmedBy: r.confirmed_by,
                                                shippingStatus: r.shipping_status,
                                                isVoided: r.is_voided,
                                              });
                                              return (
                                                <span
                                                  className={`inline-flex w-[56px] shrink-0 items-center justify-center rounded-md border px-1 py-0.5 text-[10px] font-bold leading-tight whitespace-nowrap ${st.badgeClass}`}
                                                >
                                                  {st.label}
                                                </span>
                                              );
                                            })()}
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
                        )}
                      </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          );
        })()}
          </div>
        </div>
      )}

      {/* === 視圖 2：待補單號工作台 === */}
      {subTab === "pending_mo" && (
        <div className="space-y-3">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleExcelUpload(file);
                }}
              />
              <button
                type="button"
                disabled={importBusy}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3.5 py-2 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
              >
                {importBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                )}
                上傳Excel.xlsx檔
              </button>
              <span className="text-xs text-[var(--muted-foreground)]">
                上傳上華訂購單日報表（.xlsx）自動比對，或於下方逐單輸入後按 Enter 寫入
              </span>
            </div>

            {importTip && (
              <div className="flex items-center gap-1.5 rounded-lg border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-3 py-2 text-xs font-semibold text-[var(--success)]">
                <CheckCircle2 className="h-4 w-4" />
                {importTip}
              </div>
            )}

            {importError && (
              <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
                {importError}
              </div>
            )}

            {importPreview && (
              <div className="rounded-xl border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] p-3 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="font-bold text-[var(--site-js1-text)]">
                      解析報表 {importPreview.parsedCount} 張訂單：精準配對 {importPreview.matched.length} 單
                      {importPreview.missingSchedules.length > 0 && (
                        <span className="ml-2 text-[var(--primary)]">
                          · 同單漏填排程 {importPreview.missingSchedules.length} 項
                        </span>
                      )}
                      {importPreview.missingAccessories.length > 0 && (
                        <span className="ml-2 text-[var(--success)]">
                          · 關聯配件預扣 {importPreview.missingAccessories.length} 項
                        </span>
                      )}
                      {importPreview.discrepancies.length > 0 && (
                        <span className="ml-2 text-[var(--error)]">
                          · 誤差待確認 {importPreview.discrepancies.length} 單
                        </span>
                      )}
                    </div>
                    {importPreview.discrepancies.length > 0 && (
                      <div className="text-[11px] text-[var(--secondary-foreground)]">
                        出現誤差之單據已於下方標註「請確認製單號碼」並以灰色顯示報表 OO 單號提醒。
                      </div>
                    )}
                  </div>
                  {(importPreview.matched.length > 0 ||
                    selectedMissingSchedKeys.length > 0 ||
                    selectedMissingAccKeys.length > 0) && (
                    <button
                      type="button"
                      disabled={importBusy}
                      onClick={() => void handleCommitMatchedMos()}
                      className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
                    >
                      <Check className="h-3.5 w-3.5" />
                      一鍵寫入（單號 {importPreview.matched.length} / 補項 {selectedMissingSchedKeys.length} / 配件 {selectedMissingAccKeys.length}）
                    </button>
                  )}
                </div>

                {/* 1. 精準配對之單號（含自動抓取之 DS4 PO 與 CR 粉體色號） */}
                {importPreview.matched.length > 0 && (
                  <div className="space-y-1 max-h-36 overflow-y-auto scrollbar-thin">
                    <div className="text-[11px] font-bold text-[var(--site-js1-text)]">
                      1. 精準配對單號 ({importPreview.matched.length})
                    </div>
                    {importPreview.matched.map((m) => (
                      <div
                        key={m.group_key}
                        className="flex flex-wrap items-center justify-between gap-2 rounded bg-[var(--card)] px-2.5 py-1.5 font-mono text-[11px]"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 font-sans">
                          <span className="font-semibold">
                            {m.customer_name}（{m.factory_code} · 預交 {m.excel_due_date || m.ship_date}）
                          </span>
                          {m.po_no && (
                            <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 font-mono text-[10px] font-bold">
                              PO:{m.po_no}
                            </span>
                          )}
                          {m.color_code && (
                            <span className="rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                              粉體:{m.color_code}
                            </span>
                          )}
                        </div>
                        <strong className="text-[var(--primary)]">{m.mo_no}</strong>
                      </div>
                    ))}
                  </div>
                )}

                {/* 2. 同張製造單漏填之自製主體／彎頭品項（可勾選＋切換廠區一併補齊） */}
                {importPreview.missingSchedules.length > 0 && (
                  <div className="space-y-1.5 border-t border-[var(--site-js1-border)] pt-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-[var(--foreground)]">
                        2. 同單漏填自製排程品項（勾選後將自動合併回原製造單卡片）
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedMissingSchedKeys(
                            selectedMissingSchedKeys.length === importPreview.missingSchedules.length
                              ? []
                              : importPreview.missingSchedules.map((x) => x.key)
                          )
                        }
                        className="text-[11px] font-semibold text-[var(--primary)] hover:underline"
                      >
                        {selectedMissingSchedKeys.length === importPreview.missingSchedules.length
                          ? "取消全選"
                          : "全選"}
                      </button>
                    </div>
                    <div className="space-y-1 max-h-48 overflow-y-auto scrollbar-thin">
                      {importPreview.missingSchedules.map((ms) => {
                        const checked = selectedMissingSchedKeys.includes(ms.key);
                        return (
                          <div
                            key={ms.key}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px]"
                          >
                            <label className="flex items-start gap-2 min-w-0 flex-1 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setSelectedMissingSchedKeys((prev) =>
                                    prev.includes(ms.key)
                                      ? prev.filter((k) => k !== ms.key)
                                      : [...prev, ms.key]
                                  )
                                }
                                className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--primary)]"
                              />
                              <div className="min-w-0">
                                <div className="font-semibold text-[var(--foreground)] break-words">
                                  {ms.spec_summary}
                                  {!ms.is_catalog_matched && (
                                    <span className="ml-1.5 rounded bg-amber-100 px-1 py-0.5 text-[9.5px] font-bold text-amber-800">
                                      特製／未建檔
                                    </span>
                                  )}
                                </div>
                                <div className="font-mono text-[10px] text-[var(--muted-foreground)]">
                                  {ms.customer_name} · {ms.mo_no} · {ms.sku || "00"} · 預交 {ms.ship_date}
                                </div>
                              </div>
                            </label>
                            <div className="shrink-0 flex items-center gap-1.5">
                              <select
                                value={missingSchedFactories[ms.key] || ms.factory_code}
                                onChange={(e) =>
                                  setMissingSchedFactories((prev) => ({
                                    ...prev,
                                    [ms.key]: e.target.value,
                                  }))
                                }
                                className="h-7 rounded border border-[var(--border)] bg-[var(--background)] px-1.5 font-mono text-[10.5px] font-bold"
                              >
                                {factoryCodes.map((fc) => (
                                  <option key={fc} value={fc}>
                                    {getSiteLabel(fc, activeFactories)}
                                  </option>
                                ))}
                              </select>
                              <strong className="font-mono whitespace-nowrap">
                                {ms.qty} {ms.unit}
                              </strong>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 3. 同單關聯配件（方案 A：轉預設配件廠預扣 ＋ 雙層庫存亮燈 ＋ 一鍵通聯 @陳明義） */}
                {importPreview.missingAccessories.length > 0 && (
                  <div className="space-y-1.5 border-t border-[var(--site-js1-border)] pt-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-[var(--foreground)]">
                        3. 關聯配件自動轉預扣（預設鎖定 {importPreview.defaultAccessorySite}，出貨時隨主體一併扣庫）
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedMissingAccKeys(
                            selectedMissingAccKeys.length === importPreview.missingAccessories.length
                              ? []
                              : importPreview.missingAccessories.map((x) => x.key)
                          )
                        }
                        className="text-[11px] font-semibold text-[var(--primary)] hover:underline"
                      >
                        {selectedMissingAccKeys.length === importPreview.missingAccessories.length
                          ? "取消全選"
                          : "全選"}
                      </button>
                    </div>
                    <div className="space-y-1 max-h-56 overflow-y-auto scrollbar-thin">
                      {importPreview.missingAccessories.map((ma) => {
                        const checked = selectedMissingAccKeys.includes(ma.key);
                        const isNotified = notifiedAccKeys.includes(ma.key);
                        const siteText = importPreview.activeSites
                          .map((s) => `${s.name}:${ma.site_available_map[s.code] ?? 0}`)
                          .join(" / ");
                        return (
                          <div
                            key={ma.key}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px]"
                          >
                            <label className="flex items-start gap-2 min-w-0 flex-1 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setSelectedMissingAccKeys((prev) =>
                                    prev.includes(ma.key)
                                      ? prev.filter((k) => k !== ma.key)
                                      : [...prev, ma.key]
                                  )
                                }
                                className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--primary)]"
                              />
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-semibold text-[var(--foreground)]">
                                    {ma.spec_summary}
                                  </span>
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold ${
                                      ma.light_status === "ok"
                                        ? "bg-[var(--site-jsh-bg)] text-[var(--success)]"
                                        : ma.light_status === "transfer"
                                        ? "border border-amber-400 bg-amber-50 text-amber-800"
                                        : "bg-red-100 text-[var(--error)]"
                                    }`}
                                  >
                                    {ma.light_status === "ok"
                                      ? `🟢 ${ma.site_code} 充足`
                                      : ma.light_status === "transfer"
                                      ? `🟠 ${ma.site_code} 不足（他廠有貨）`
                                      : "🔴 全公司不足"}
                                  </span>
                                </div>
                                <div className="mt-0.5 font-mono text-[10px] text-[var(--muted-foreground)]">
                                  {ma.customer_name} · {ma.mo_no} · {ma.sku} · 各廠可用 [{siteText}]
                                </div>
                              </div>
                            </label>

                            <div className="shrink-0 flex items-center gap-1.5">
                              <strong className="font-mono whitespace-nowrap">
                                {ma.qty} {ma.unit}
                              </strong>
                              {ma.light_status !== "ok" && (
                                <button
                                  type="button"
                                  disabled={notifyingAccKey === ma.key || isNotified}
                                  onClick={() => void handleNotifyAdminShortage(ma)}
                                  className={`whitespace-nowrap inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-bold ${
                                    isNotified
                                      ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--success)]"
                                      : "border-amber-500 bg-amber-50 text-amber-900 hover:bg-amber-100"
                                  } disabled:opacity-70`}
                                >
                                  {notifyingAccKey === ma.key ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : isNotified ? (
                                    <Check className="h-3 w-3" />
                                  ) : (
                                    <MessageSquare className="h-3 w-3" />
                                  )}
                                  {isNotified ? "已通聯" : "@陳明義"}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
            {pendingMoGroups.length === 0 ? (
              <div className="py-12 text-center text-xs text-[var(--muted-foreground)]">
                所有排程均已完成單號填寫
              </div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                    <th className="px-3 py-2.5 font-semibold">預定出貨日</th>
                    <th className="px-2.5 py-2.5 font-semibold">廠區</th>
                    <th className="px-3 py-2.5 font-semibold">客戶與品項明細</th>
                    <th className="px-3 py-2.5 font-semibold">輸入製造單號（Enter 一次寫入整單）</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {pendingMoGroups.map((group, idx) => {
                    const factories = Array.from(new Set(group.items.map((i) => i.factory_code)));
                    const disc = discrepancyMap[group.groupKey];
                    const suggestedSuffix = disc
                      ? disc.suggested_mo_no.replace(/^OO/i, "")
                      : "";
                    return (
                      <tr
                        key={group.groupKey}
                        className={disc ? "bg-amber-50/50 hover:bg-amber-50/80" : "hover:bg-[var(--secondary)]/40"}
                      >
                        <td className="px-3 py-2.5 font-mono whitespace-nowrap align-top">
                          {group.ship_date}
                        </td>
                        <td className="px-2.5 py-2.5 font-bold whitespace-nowrap align-top">
                          {factories.join(" / ")}
                        </td>
                        <td className="px-3 py-2.5 align-top space-y-1">
                          <div className="font-bold text-[var(--foreground)]">
                            {group.customer_name}
                            <span className="ml-1.5 text-[10px] font-normal text-[var(--muted-foreground)]">
                              ({group.items.length} 項)
                            </span>
                          </div>
                          <div className="space-y-0.5">
                            {group.items.map((it) => (
                              <div
                                key={it.id}
                                className="text-[11px] text-[var(--secondary-foreground)] truncate max-w-xs"
                              >
                                <span className="font-mono font-semibold text-[var(--foreground)]">
                                  [{it.factory_code}]
                                </span>{" "}
                                {it.spec_summary || it.spec_note || it.sku} ×{" "}
                                <strong className="font-mono">
                                  {it.main_qty + it.part_qty}
                                </strong>
                              </div>
                            ))}
                          </div>
                          {disc && (
                            <div className="pt-1 text-[11px] leading-snug">
                              <span className="font-bold text-[var(--error)]">請確認製單號碼：</span>
                              <span className="font-mono text-[var(--muted-foreground)]">
                                {disc.candidate_mo_nos.join(" / ")}
                              </span>
                              <div className="text-[10px] text-[var(--warning)]">
                                {disc.reason}
                              </div>
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <div className="flex items-center gap-1.5 max-w-[240px]">
                            <div
                              className={`flex flex-1 items-center overflow-hidden rounded-lg border bg-[var(--background)] focus-within:border-[var(--primary)] ${
                                disc ? "border-[var(--warning)]" : "border-[var(--border)]"
                              }`}
                            >
                              <span className="border-r border-[var(--border)] bg-[var(--secondary)] px-2 py-1.5 font-mono text-[11px] font-bold">
                                OO
                              </span>
                              <input
                                ref={(el) => {
                                  moInputRefs.current[group.groupKey] = el;
                                }}
                                type="text"
                                value={moDrafts[group.groupKey] || ""}
                                onChange={(e) =>
                                  setMoDrafts((prev) => ({
                                    ...prev,
                                    [group.groupKey]: e.target.value
                                      .replace(/^OO/i, "")
                                      .replace(/\s+/g, ""),
                                  }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    void handleRapidSaveMoGroup(group, idx);
                                  }
                                }}
                                placeholder={suggestedSuffix}
                                className="w-full bg-transparent px-2 py-1.5 font-mono text-xs placeholder:text-[var(--muted-foreground)]/60 focus:outline-none"
                              />
                            </div>
                            <button
                              type="button"
                              disabled={
                                savingMoId === group.groupKey ||
                                !(moDrafts[group.groupKey] || "").trim()
                              }
                              onClick={() => void handleRapidSaveMoGroup(group, idx)}
                              className="rounded-lg bg-[var(--primary)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--primary-foreground)] disabled:opacity-35"
                            >
                              儲存
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* === 視圖 3：現場組長看板（進度頁籤＋卡片尺寸與排版完全比照週排程）=== */}
      {subTab === "leader" && (
        <div className="pt-1">
          {renderProgressTabsBar(leaderProgressTab, setLeaderProgressTab, leaderTabCounts)}
          <div
            className={`rounded-xl rounded-tl-none border border-[var(--border)] bg-[var(--card)] p-2 sm:p-2.5 space-y-2.5 ${
              leaderProgressTab === "voided" ? "rounded-tr-none sm:rounded-tr-xl" : ""
            }`}
          >
        {loading ? (
          <div className="flex items-center justify-center py-14 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            載入中...
          </div>
        ) : (() => {
          const dayBlocks = displayDays.map((day) => {
            const allDayRows = weekItems.filter((i) => i.ship_date === day.iso);

            const factoriesToShow = (factoryFilter ? [factoryFilter] : factoryCodes).map((code) => {
              const facRows = allDayRows.filter((r) => r.factory_code === code);
              const baseGroups = groupSchedulesByOrder(facRows).filter((grp) => {
                if (userHasExplicitDispatch && !grp.items.some((i) => canConfirmItemByDispatch(i))) {
                  return false;
                }
                return grp.items.some(matchesLineFilter);
              });
              const groups = filterScheduleGroupsByProgressTab(baseGroups, leaderProgressTab);
              return {
                code,
                groups,
                summary: summarizeFourBuckets(groups.flatMap((g) => g.items)),
              };
            });

            return { day, factoriesToShow };
          });

          const visibleDayBlocks =
            !isCrossWeekSearch && leaderProgressTab === "all"
              ? dayBlocks
              : dayBlocks.filter((b) => b.factoriesToShow.some((f) => f.groups.length > 0));

          const leaderCrossWeekBanner = isCrossWeekSearch ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-3 py-2 text-xs">
              <span className="text-[var(--site-js1-text)]">
                跨週搜尋「<strong>{debouncedSearch}</strong>」：目前篩選共{" "}
                <strong className="font-mono">{leaderTabCounts[leaderProgressTab]}</strong> 張製單
                （依交期由新到舊排列）
              </span>
              <button
                type="button"
                onClick={() => setSearchText("")}
                className="shrink-0 rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)]"
              >
                清除返回本週
              </button>
            </div>
          ) : null;

          if (visibleDayBlocks.length === 0) {
            const activeLabel =
              SCHEDULE_PROGRESS_TABS.find((t) => t.id === leaderProgressTab)?.label || "";
            return (
              <div className="space-y-2.5">
                {leaderCrossWeekBanner}
                <div className="py-12 text-center text-xs text-[var(--muted-foreground)]">
                  {isCrossWeekSearch
                    ? `跨週查無符合「${debouncedSearch}」的${leaderProgressTab === "all" ? "" : `「${activeLabel}」`}製單`
                    : `本週目前無「${activeLabel}」製單`}
                </div>
              </div>
            );
          }

          return (
        <div className="space-y-2.5">
          {leaderCrossWeekBanner}
          {visibleDayBlocks.map(({ day, factoriesToShow }) => (
              <div
                key={day.iso}
                className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden"
              >
                <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span
                      className={`font-mono font-bold ${
                        day.rest.isRestDay ? "text-[var(--error)]" : "text-[var(--foreground)]"
                      }`}
                    >
                      {day.label}
                    </span>
                    {day.rest.isRestDay && (
                      <span className="rounded border border-[var(--error)]/40 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--error)]">
                        {day.rest.holidayName || "休息日"}
                      </span>
                    )}
                  </div>
                </div>

                <div
                  className={`grid grid-cols-1 ${
                    factoriesToShow.length >= 3
                      ? "lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-[var(--border)]"
                      : factoriesToShow.length === 2
                      ? "lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[var(--border)]"
                      : ""
                  }`}
                >
                  {factoriesToShow.map((fac) => {
                    const facSite = activeFactories.find((s) => s.code === fac.code);
                    const showRackStat =
                      siteSupportsLine(facSite, "線架") ||
                      fac.summary.rackMain > 0 ||
                      fac.summary.rackElbow > 0;
                    const showTrayStat =
                      siteSupportsLine(facSite, "線槽") ||
                      siteSupportsLine(facSite, "燈槽") ||
                      fac.summary.trayMain > 0 ||
                      fac.summary.trayElbow > 0;
                    return (
                    <div key={fac.code} className="p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between px-1 text-[11px]">
                        <span
                          className={`rounded border px-2 py-0.5 font-bold ${getSiteBadgeClass(
                            fac.code,
                            activeFactories
                          )}`}
                        >
                          {getSiteLabel(fac.code, activeFactories)}
                        </span>
                        <span
                          className="font-mono text-[11px] text-[var(--muted-foreground)]"
                          title={`線架主體 ${fac.summary.rackMain} / 線架彎頭 ${fac.summary.rackElbow} / 線槽主體 ${fac.summary.trayMain} / 線槽彎頭 ${fac.summary.trayElbow}`}
                        >
                          {showRackStat && (
                            <>
                              線架 主<strong className="text-[var(--foreground)]">{fac.summary.rackMain}</strong>/彎
                              <strong className="text-[var(--foreground)]">{fac.summary.rackElbow}</strong>
                            </>
                          )}
                          {showRackStat && showTrayStat && " ｜ "}
                          {showTrayStat && (
                            <>
                              線槽 主<strong className="text-[var(--foreground)]">{fac.summary.trayMain}</strong>/彎
                              <strong className="text-[var(--foreground)]">{fac.summary.trayElbow}</strong>
                            </>
                          )}
                        </span>
                      </div>

                      {fac.groups.length === 0 ? (
                        <div className="py-2 text-center text-[11px] text-[var(--muted-foreground)]/60">
                          尚無排程
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          {fac.groups.map((grp) => {
                            const primary = grp.items[0];
                            const fullSiblings = weekItems.filter(
                              (w) => getScheduleGroupKey(w) === grp.groupKey
                            );
                            const selected = grp.items.some((it) => it.id === selectedScheduleId);
                            const allVoided = grp.items.every((it) => it.is_voided);
                            const activeItems = grp.items.filter((it) => !it.is_voided);
                            const allDone =
                              !allVoided &&
                              activeItems.length > 0 &&
                              activeItems.every((it) => isScheduleCompleted(it.status));
                            const grpProject =
                              grp.items
                                .map((it) => parseProjectAndSpec(it.spec_note, it.spec_summary).projectName)
                                .find(Boolean) || "";
                            return (
                              <div
                                key={grp.groupKey}
                                role="button"
                                tabIndex={0}
                                data-keep-selection="true"
                                onClick={() =>
                                  onSelectSchedule(
                                    primary,
                                    fullSiblings.length > 0 ? fullSiblings : grp.items
                                  )
                                }
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    onSelectSchedule(
                                      primary,
                                      fullSiblings.length > 0 ? fullSiblings : grp.items
                                    );
                                  }
                                }}
                                className={`w-full cursor-pointer rounded-xl border-2 p-2.5 text-left transition-all space-y-1.5 ${
                                  selected
                                    ? "border-[var(--primary)] bg-[var(--site-js1-bg)]"
                                    : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
                                }`}
                              >
                                {/* 第一排：比照週排（電腦單排、手機精簡兩行） */}
                                <div
                                  className={`border-b border-[var(--border)]/60 pb-1.5 ${
                                    allVoided ? "doc-voided" : ""
                                  }`}
                                >
                                  <div className="hidden sm:flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2 min-w-0">
                                      <span className="text-xs font-bold text-[var(--foreground)] truncate">
                                        {grp.customer_name}
                                      </span>
                                      {grpProject && (
                                        <span className="truncate text-[10px] font-medium text-[var(--secondary-foreground)]">
                                          工程名稱：{grpProject}
                                        </span>
                                      )}
                                      <span className="shrink-0 font-mono text-[10px] text-[var(--muted-foreground)]">
                                        {grp.shanghua_mo_no || "待補單號"}
                                      </span>
                                      <span className="shrink-0 font-mono text-[10px] text-[var(--muted-foreground)]">
                                        交 {formatMmDd(grp.ship_date)}
                                      </span>
                                      {allDone && (
                                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
                                      )}
                                    </div>
                                    <span className="shrink-0 whitespace-nowrap rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--foreground)]">
                                      {normalizeDeliveryMethod(grp.delivery_method)}
                                    </span>
                                  </div>

                                  <div className="sm:hidden space-y-0.5">
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <span className="text-xs font-bold text-[var(--foreground)] truncate">
                                          {grp.customer_name}
                                        </span>
                                        {grpProject && (
                                          <span className="truncate text-[10px] font-medium text-[var(--secondary-foreground)]">
                                            工程：{grpProject}
                                          </span>
                                        )}
                                      </div>
                                      <span className="shrink-0 whitespace-nowrap rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--foreground)]">
                                        {normalizeDeliveryMethod(grp.delivery_method)}
                                      </span>
                                    </div>
                                    <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--muted-foreground)]">
                                      <span className="truncate">
                                        單號：{grp.shanghua_mo_no || "待補單號"}
                                      </span>
                                      <span className="shrink-0 inline-flex items-center gap-1 whitespace-nowrap">
                                        {allDone && (
                                          <CheckCircle2 className="h-3 w-3 text-[var(--success)]" />
                                        )}
                                        交期 {formatMmDd(grp.ship_date)}
                                      </span>
                                    </div>
                                  </div>
                                </div>

                                {/* 第二排起：比照週排程緊湊排版（左側單行截斷｜右側靠右數量＋同寬推進按鈕／膠囊） */}
                                <div className="space-y-1">
                                  {grp.items.map((item) => {
                                    const { cleanSpec } = parseProjectAndSpec(
                                      item.spec_note,
                                      item.spec_summary
                                    );
                                    const canOperate = canConfirmItemByDispatch(item);
                                    const nextStep = getNextScheduleStep(
                                      item.status,
                                      item.confirmed_by
                                    );
                                    const isBusy = advancingId === item.id;
                                    return (
                                      <div
                                        key={item.id}
                                        className={`flex items-center justify-between gap-2 text-[11px] ${
                                          item.is_voided ? "doc-voided" : ""
                                        }`}
                                      >
                                        <div className="flex items-center gap-1 min-w-0 flex-1">
                                          <span className="font-semibold text-[var(--foreground)] truncate">
                                            {item.original_ship_date
                                              ? `[原${item.original_ship_date.slice(5)}] `
                                              : ""}
                                            {cleanSpec || "-"}
                                          </span>
                                          {!item.is_voided && (item.borrowed_qty ?? 0) > 0 && (
                                            <span className="shrink-0 rounded border border-amber-400 bg-amber-50 px-1 py-0.5 text-[9.5px] font-bold text-amber-800">
                                              被借調 {item.borrowed_qty}
                                            </span>
                                          )}
                                          {!item.is_voided &&
                                            (item.order_purpose === "repay_customer" ||
                                              Boolean(item.borrowed_from_schedule_id)) && (
                                              <span className="shrink-0 rounded border border-amber-400 bg-amber-50 px-1 py-0.5 text-[9.5px] font-bold text-amber-800">
                                                借調補還
                                              </span>
                                            )}
                                          {item.has_issue &&
                                            !item.is_voided &&
                                            !isScheduleCompleted(item.status) && (
                                              <span className="shrink-0 text-[10px] font-bold text-[var(--error)]">
                                                異常
                                              </span>
                                            )}
                                        </div>

                                        <div className="shrink-0 flex items-center gap-2 whitespace-nowrap">
                                          <span className="font-mono tabular-nums font-bold text-[var(--foreground)] text-right">
                                            {item.main_qty + item.part_qty} {item.unit || "支"}
                                          </span>
                                          {canOperate &&
                                          nextStep &&
                                          !item.is_voided &&
                                          item.shipping_status !== "shipped" &&
                                          item.shipping_status !== "dispatched" ? (
                                            <button
                                              type="button"
                                              disabled={isBusy}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                void handleLeaderAdvance(item);
                                              }}
                                              className={`inline-flex w-[56px] shrink-0 items-center justify-center rounded-md px-1 py-0.5 text-[10px] font-bold leading-tight whitespace-nowrap transition-colors disabled:opacity-40 ${nextStep.buttonClass}`}
                                            >
                                              {isBusy ? "..." : nextStep.label}
                                            </button>
                                          ) : (() => {
                                            const st = getScheduleDisplayStatusBadge({
                                              status: item.status,
                                              confirmedBy: item.confirmed_by,
                                              shippingStatus: item.shipping_status,
                                              isVoided: item.is_voided,
                                              shippedLabel: "已出貨",
                                            });
                                            return (
                                              <span
                                                className={`inline-flex w-[56px] shrink-0 items-center justify-center rounded-md border px-1 py-0.5 text-[10px] font-bold leading-tight whitespace-nowrap ${st.badgeClass}`}
                                              >
                                                {st.label}
                                              </span>
                                            );
                                          })()}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                    );
                  })}
                </div>
              </div>
          ))}
        </div>
          );
        })()}
          </div>
        </div>
      )}
        </>
      )}

      {/* === 新增排程彈窗（標題右方切換配送方式 + 底部正中央顯示休息日提醒）=== */}
      <SafeFormModal
        open={createOpen}
        title="新增排程"
        headerExtra={
          <div className="inline-flex flex-wrap items-center gap-1.5">
            <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
              <button
                type="button"
                onClick={() => {
                  setOrderPurpose("customer");
                  if (customerName === "廠內備庫") setCustomerName("");
                }}
                className={`whitespace-nowrap rounded-md px-2 py-1 text-[10.5px] font-bold transition-colors ${
                  orderPurpose === "customer"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                製造單
              </button>
              <button
                type="button"
                onClick={() => {
                  setOrderPurpose("restock");
                  setDeliveryMethod("補單製作");
                  if (!customerName.trim()) setCustomerName("廠內備庫");
                }}
                className={`whitespace-nowrap rounded-md px-2 py-1 text-[10.5px] font-bold transition-colors ${
                  orderPurpose === "restock"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                庫存單
              </button>
            </div>
            {orderPurpose === "customer" && (
              <div className="inline-flex flex-wrap rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
                {ACTIVE_DELIVERY_METHODS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      setDeliveryMethod(m);
                      if (m === "補單製作" && !customerName.trim()) {
                        setCustomerName("廠內備庫");
                      }
                    }}
                    className={`whitespace-nowrap rounded-md px-2 py-1 text-[10.5px] font-bold transition-colors ${
                      deliveryMethod === m
                        ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}
          </div>
        }
        isDirty={isCreateDirty}
        onClose={closeCreateModal}
        footer={
          <div className="flex w-full items-center justify-between gap-3">
            <div className="flex-1 text-center">
              {shipDateRestInfo.isRestDay && (
                <span className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-bold text-[var(--error)]">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  預定出貨為休息日（{shipDateRestInfo.label}）
                </span>
              )}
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
                  (orderPurpose === "customer" && !customerName.trim()) ||
                  validLines.length === 0
                }
                onClick={() => {
                  if (moConflict.exists) {
                    setMoConfirmOpen(true);
                    return;
                  }
                  void executeCreate();
                }}
                className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
              >
                {submitting && <Loader2 className="h-3 w-3 animate-spin" />}
                建立排程 ({validLines.length} 項)
              </button>
            </div>
          </div>
        }
      >
        <div className="min-h-[460px] space-y-4 text-xs pb-16">
          {/* 第 1 列：客戶名稱（左） + 工程名稱（右，選填） */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">客戶名稱</label>
              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="輸入客戶名稱"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">工程名稱（選填）</label>
              <input
                type="text"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="輸入工程名稱"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>
          </div>

          {/* 第 2 列：製造單號 OO（左，選填） + 預定出貨日（右） */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">製造單號（選填）</label>
              <div className="flex items-center overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--background)] focus-within:border-[var(--primary)]">
                <span className="border-r border-[var(--border)] bg-[var(--secondary)] px-2.5 py-2 font-mono text-xs font-bold">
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
            </div>
            <div>
              <label className="mb-1 block font-semibold">預定出貨日</label>
              <DatePickerInput value={shipDate} onChange={setShipDate} />
            </div>
          </div>

          {moConflict.exists && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50/80 p-2.5 space-y-1 text-[11px] text-[var(--error)]">
              <div className="flex items-center gap-1 font-bold">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                此製造單號（{fullMoNo}）已建立，請確認是否為同單拆廠：
              </div>
              {moConflict.schedules.map((s) => (
                <div key={s.id} className="pl-4 text-[var(--foreground)]">
                  · 生產排程：{s.customer_name}（{s.factory_code} · {s.ship_date}）
                </div>
              ))}
              {moConflict.reservations.map((r) => (
                <div key={r.id} className="pl-4 text-[var(--foreground)]">
                  · 客戶預扣：{r.customer_project}（{r.sku} · {SITE_LABELS[r.site_code]}）
                </div>
              ))}
            </div>
          )}

          {/* 第 4 列：多品項產品編號清單（自動歸類主體／另件，只需填一格必填數量） */}
          <div className="space-y-2 border-t border-[var(--border)] pt-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--foreground)]">
                產品編號 ({lines.length})
              </span>
              <button
                type="button"
                onClick={addLine}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-2.5 py-1 text-[11px] font-bold text-[var(--site-js1-text)] hover:opacity-90"
              >
                <Plus className="h-3.5 w-3.5" />
                新增產品
              </button>
            </div>

            <div className="space-y-2.5">
              {lines.map((line, idx) => {
                const detectedLineType: ProductionLineType | null = line.sku
                  ? inferProductLineType(line.nature, line.attribute, line.specSummary)
                  : line.category !== "全部"
                  ? line.category
                  : null;
                const chosenSiteObj = activeFactories.find((f) => f.code === line.factoryCode);
                const isCrossFactorySupport = Boolean(
                  detectedLineType &&
                    chosenSiteObj &&
                    !siteSupportsLine(chosenSiteObj, detectedLineType)
                );
                return (
                <div
                  key={line.key}
                  className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-2.5 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                        品項 #{idx + 1}
                      </span>
                      {/* 每個品項獨立選擇生產廠區（依製作內容自動帶入，並支援臨時跨廠改選） */}
                      <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--card)] p-0.5">
                        {factoryCodes.map((f) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => updateLine(line.key, { factoryCode: f })}
                            className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold transition-colors ${
                              line.factoryCode === f
                                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                            }`}
                          >
                            {getSiteLabel(f, activeFactories)}
                          </button>
                        ))}
                      </div>
                      {line.attribute && (
                        <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] text-[var(--foreground)]">
                          {line.attribute}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      {!line.sku && (
                        <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--card)] p-0.5">
                          {LINE_CATEGORIES.map((cat) => (
                            <button
                              key={cat}
                              type="button"
                              onClick={() => {
                                const js1Code = resolveJs1SiteCode(activeFactories);
                                const autoFac =
                                  cat === "配件" && js1Code
                                    ? js1Code
                                    : cat !== "全部"
                                    ? resolveDefaultFactoryForLine(
                                        cat,
                                        line.factoryCode,
                                        activeFactories
                                      )
                                    : line.factoryCode;
                                if (line.query.trim()) {
                                  updateLine(line.key, { factoryCode: autoFac });
                                  searchLineSku(line.key, line.query, cat);
                                } else {
                                  updateLine(line.key, { category: cat, factoryCode: autoFac });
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
                          onClick={() => removeLine(line.key)}
                          className="ml-1 inline-flex items-center gap-0.5 text-[11px] text-[var(--error)] hover:underline"
                        >
                          <Trash2 className="h-3 w-3" />
                          移除
                        </button>
                      )}
                    </div>
                  </div>

                  {isCrossFactorySupport && detectedLineType && (
                    <div className="flex items-center gap-1 rounded-md border border-[var(--warning)]/60 bg-amber-50/80 px-2 py-1 text-[10.5px] font-medium text-[var(--warning)]">
                      <AlertCircle className="h-3 w-3 shrink-0" />
                      <span>
                        提醒：{getSiteLabel(line.factoryCode, activeFactories)} 目前未勾選「{detectedLineType}」產線（跨廠支援仍可建單）
                      </span>
                    </div>
                  )}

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
                                const js1Code = resolveJs1SiteCode(activeFactories);
                                const prodLine = inferProductLineType(
                                  item.nature,
                                  item.attribute,
                                  item.spec_summary
                                );
                                const nextFac =
                                  isDefaultJs1Product(item) && js1Code
                                    ? js1Code
                                    : resolveDefaultFactoryForLine(
                                        prodLine,
                                        line.factoryCode,
                                        activeFactories
                                      );
                                updateLine(line.key, {
                                  sku: item.sku,
                                  specSummary: item.spec_summary,
                                  nature: item.nature || "",
                                  attribute: item.attribute,
                                  material: item.material || "",
                                  unit: item.unit || "支",
                                  factoryCode: nextFac,
                                  results: [],
                                });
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

                  {/* 必填單一數量欄（單位顯示於右側） */}
                  <QuantityInput
                    size="sm"
                    min={1}
                    value={line.qty}
                    rightLabel={line.unit ? `數量(${line.unit})` : "數量(支/只/片)"}
                    onChange={(nextQty) => updateLine(line.key, { qty: nextQty })}
                  />
                </div>
                );
              })}
            </div>
          </div>

          {/* 規格備註 */}
          <div>
            <label className="mb-1 block text-[var(--muted-foreground)]">備註（選填）</label>
            <input
              type="text"
              value={specNote}
              onChange={(e) => setSpecNote(e.target.value)}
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

      {/* 製造單號重複確認 */}
      <NoticeDialog
        open={moConfirmOpen}
        mode="confirm"
        title="貼心提醒"
        message={`製造單號「${fullMoNo}」已存在，確定要建立（如拆廠排產）嗎？`}
        confirmText="仍要建立"
        cancelText="取消"
        danger
        onConfirm={() => {
          setMoConfirmOpen(false);
          void executeCreate();
        }}
        onCancel={() => setMoConfirmOpen(false)}
      />
      {/* 手機端左下角懸浮「新增排程」按鈕 */}
      {!modalOnly && canSchedule && (
        <button
          type="button"
          onClick={() => openCreateModal()}
          className="md:hidden fixed left-3 mobile-fab-bottom z-30 inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 py-3 text-xs font-bold text-[var(--primary-foreground)] shadow-lg active:scale-95 transition-transform"
        >
          <Plus className="h-4 w-4" />
          新增排程
        </button>
      )}
    </div>
  );
}
