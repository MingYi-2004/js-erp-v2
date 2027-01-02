"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { formatDateTimeShort } from "@/lib/taiwanTime";
import {
  Calendar,
  Factory,
  Search,
  Package,
  ClipboardList,
  Truck,
  MessageSquare,
  Tablet,
  ShieldCheck,
  ShieldAlert,
  PanelRightClose,
  PanelRightOpen,
  Wifi,
  WifiOff,
  X,
  StickyNote,
  User,
  Clock,
  ArrowRightLeft,
  RotateCcw,
  Ban,
  ChevronRight,
  Pencil,
  Loader2,
  Menu,
  Smartphone,
  ArrowUp,
  ArrowDown,
  Pin,
  Check,
  RefreshCw,
  Home,
  AlertTriangle,
  Maximize2,
  Minimize2,
  Layers,
  Navigation,
  PackageCheck,
  ClipboardCheck,
  History,
  ExternalLink,
  GripVertical,
} from "lucide-react";
import { DocumentAuditHistoryCard } from "@/components/DocumentAuditHistoryCard";
import { CommsRecipientInput } from "@/components/CommsRecipientInput";
import { detectIsPcBrowser, useIsPhoneDevice } from "@/lib/deviceCheck";
import {
  getNextScheduleStep,
  getPrevScheduleStep,
  getScheduleDisplayStatusBadge,
  getScheduleStatusLabel,
  getScheduleStatusTextClass,
  isScheduleCompleted,
} from "@/lib/scheduleStatus";
import { extractBasePoNo } from "@/lib/orderGrouping";
import { compareSheetSizeLabel, isStandardSheetSize, parseSheetSize } from "@/lib/sheetSize";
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
  type ActiveInventoryItem,
  type BomComponentInfo,
  type CatalogItem,
  type CustomInventoryItem,
  type DeliveryMethod,
  type DispatchAssignmentItem,
  type DispatchLineType,
  type InventoryBalanceRow,
  type NavTabId,
  type NegativeStockAlertItem,
  type ProductionLineType,
  type ProductionScheduleItem,
  type PurchaseOrderItem,
  type ReservationItem,
  type SiteCode,
  type SiteItem,
  type StaffMemberItem,
  type TransactionItem,
} from "@/types/erp";
import { CatalogLookupPanel } from "@/components/CatalogLookupPanel";
import { InventoryPanel } from "@/components/InventoryPanel";
import { SchedulesPanel } from "@/components/SchedulesPanel";
import { ReservationsPanel } from "@/components/ReservationsPanel";
import { KioskShippingPanel, type PickupSchedule } from "@/components/KioskShippingPanel";
import { CalendarPanel } from "@/components/CalendarPanel";
import { SuppliersPanel } from "@/components/SuppliersPanel";
import { CommsPanel } from "@/components/CommsPanel";
import { LoginScreen } from "@/components/LoginScreen";

function DynamicModuleLoading({ label }: { label: string }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] py-14 flex items-center justify-center text-xs text-[var(--muted-foreground)]">
      <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--primary)]" />
      載入{label}模組中...
    </div>
  );
}

const StocktakePanel = dynamic(
  () => import("@/components/StocktakePanel").then((m) => m.StocktakePanel),
  { loading: () => <DynamicModuleLoading label="半年度盤點" /> }
);
const AuditLogsPanel = dynamic(
  () => import("@/components/AuditLogsPanel").then((m) => m.AuditLogsPanel),
  { loading: () => <DynamicModuleLoading label="稽核紀錄" /> }
);
const AdminPanel = dynamic(
  () => import("@/components/AdminPanel").then((m) => m.AdminPanel),
  { loading: () => <DynamicModuleLoading label="權限管理" /> }
);
const SupplierPortalShell = dynamic(
  () => import("@/components/SupplierPortalShell").then((m) => m.SupplierPortalShell),
  { loading: () => <DynamicModuleLoading label="協力廠專區" /> }
);
import { PasswordModal } from "@/components/PasswordModal";
import type { SessionPayload } from "@/lib/auth";
import { StockActionModal } from "@/components/StockActionModal";
import { SkuRecurringPoCard } from "@/components/SkuRecurringPoCard";
import { SkuStockPlanCard } from "@/components/SkuStockPlanCard";
import { StockReplenishPanel } from "@/components/StockReplenishPanel";
import { DriverDeliveryPanel } from "@/components/DriverDeliveryPanel";
import { CarrierDeliveryPanel } from "@/components/CarrierDeliveryPanel";
import { SafeFormModal } from "@/components/SafeFormModal";
import { NoticeDialog } from "@/components/NoticeDialog";
import { QuantityInput } from "@/components/QuantityInput";
import { DatePickerInput } from "@/components/DatePickerInput";
import { getRestDayInfo } from "@/lib/twHolidays";

interface NavItem {
  id: NavTabId;
  label: string;
  mobileLabel?: string;
  icon: React.ComponentType<{ className?: string }>;
  stageTag?: string;
  showInMobileBar?: boolean;
}

interface SupplierOption {
  id: string;
  name: string;
  supplier_type: string;
}

interface ColleagueOption {
  id: string;
  name: string;
  department: string;
  jobTitle?: string;
}

interface PendingPoInfo {
  id: string;
  po_no: string;
  supplier_name: string;
  ordered_qty: number;
  received_qty: number;
  due_date: string;
}

interface LiveSkuStock {
  is_bom_kit?: boolean;
  bom_components?: BomComponentInfo[];
  js1_qty: number;
  jsh_qty: number;
  w3_qty: number;
  site_quantities?: Record<string, number>;
  site_available_quantities?: Record<string, number>;
  total_on_hand: number;
  safety_stock: number;
  reserved_qty: number;
  available_qty: number;
  in_transit_qty?: number;
  balances: InventoryBalanceRow[];
  reservations?: ReservationItem[];
  pending_pos?: PendingPoInfo[];
  custom_variants?: CustomInventoryItem[];
}

const NAV_ITEMS: NavItem[] = [
  { id: "catalog", label: "產編查詢", mobileLabel: "產編", icon: Search, showInMobileBar: true },
  { id: "inventory", label: "廠房庫存", mobileLabel: "庫存", icon: Package, showInMobileBar: true },
  { id: "stocktake", label: "半年度盤點", mobileLabel: "盤點", icon: ClipboardCheck },
  { id: "calendar", label: "整合月曆", mobileLabel: "月曆", icon: Calendar, showInMobileBar: true },
  { id: "schedules", label: "生產排程", mobileLabel: "排程", icon: Factory, showInMobileBar: true },
  { id: "stock_plan", label: "備庫排程", mobileLabel: "備庫", icon: Layers },
  { id: "reservations", label: "客戶預扣", mobileLabel: "預扣", icon: ClipboardList },
  { id: "kiosk", label: "客戶取貨", mobileLabel: "取貨", icon: Tablet },
  { id: "driver_delivery", label: "外務配送", mobileLabel: "外務", icon: Navigation },
  { id: "carrier_delivery", label: "外車配送", mobileLabel: "外車", icon: Truck },
  { id: "suppliers", label: "協力廠下訂", mobileLabel: "協力", icon: PackageCheck },
  { id: "comms", label: "通聯與備忘", mobileLabel: "通聯", icon: MessageSquare, showInMobileBar: true },
  { id: "audit_logs", label: "稽核紀錄", mobileLabel: "稽核", icon: History },
  { id: "admin", label: "權限管理", mobileLabel: "權限", icon: ShieldCheck },
];

const DEFAULT_MOBILE_BAR_IDS: NavTabId[] = ["catalog", "inventory", "calendar", "schedules", "comms"];
const MAX_MOBILE_BAR_ITEMS = 5;

const RIGHT_PANEL_KEY = "js_erp_v2_right_panel_open";
const RIGHT_PANEL_WIDTH_KEY = "js_erp_v2_right_panel_width";
const RIGHT_PANEL_MIN_WIDTH = 300;
const RIGHT_PANEL_DEFAULT_WIDTH = 384;
const BASIC_VISIBLE_TABS: NavTabId[] = ["catalog", "calendar", "comms"];
const PC_AUTO_SYNC_COOLDOWN_MS = 2 * 60 * 1000;
const PTR_THRESHOLD_PX = 54;

type SkuDetailCardId =
  | "stock"
  | "schedules"
  | "supplier_pos"
  | "reservations"
  | "plan"
  | "transactions";

// 預設排列：生管製作中置於備庫排程固定清單上方（PC／平板可自由上下拖拉自訂；手機維持此固定順序）
const DEFAULT_SKU_DETAIL_ORDER: SkuDetailCardId[] = [
  "stock",
  "schedules",
  "supplier_pos",
  "reservations",
  "plan",
  "transactions",
];

function normalizeSkuDetailOrder(raw: unknown): SkuDetailCardId[] {
  if (!Array.isArray(raw)) return [...DEFAULT_SKU_DETAIL_ORDER];
  const validSet = new Set<SkuDetailCardId>(DEFAULT_SKU_DETAIL_ORDER);
  const out: SkuDetailCardId[] = [];
  for (const item of raw) {
    if (typeof item === "string" && validSet.has(item as SkuDetailCardId)) {
      const id = item as SkuDetailCardId;
      if (!out.includes(id)) out.push(id);
    }
  }
  for (const defId of DEFAULT_SKU_DETAIL_ORDER) {
    if (!out.includes(defId)) out.push(defId);
  }
  return out;
}

function getTaiwanTodayDisplay(): string {
  const now = new Date();
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const w = weekdays[now.getDay()];
  return `${y}/${m}/${d} (${w})`;
}

function getNowTimeDisplay(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  return `${y}/${m}/${d} ${hh}:${mm}`;
}

function formatDateYmd(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const SCHEDULE_ELBOW_RE =
  /水平90|垂直90|45°|45L|45U|45D|L型|T型|U型|D型|X型|垂直上T|垂直下T|右側彎通|左側彎通|平行上T|平行下T|彎頭|三通|十字/;

function isElbowScheduleItem(item: ProductionScheduleItem): boolean {
  const hay = `${item.spec_summary || ""} ${item.spec_note || ""}`.toUpperCase();
  return item.attribute === "彎頭" || SCHEDULE_ELBOW_RE.test(hay);
}

const AUTO_SPEC_PREFIX_RE = /^(鋁製|黑?鐵製|鍍鋅製|不鏽鋼製|線架|線槽|燈槽|配件)[\s/]/;

function parseScheduleSpecMeta(specNote: string, specSummary?: string | null) {
  const parts = (specNote || "")
    .split("｜")
    .map((p) => p.trim())
    .filter(Boolean);
  let projectName = "";
  const rest: string[] = [];
  for (const p of parts) {
    if (p.startsWith("工程:")) {
      projectName = p.slice(3).trim();
    } else {
      rest.push(p);
    }
  }
  const trimmedSummary = (specSummary || "").trim();
  const cleanSpec = trimmedSummary || rest[0] || "";
  const noteParts = rest.filter((p, idx) => {
    if (p === cleanSpec) return false;
    // 建立排程時會自動將當時產品規格快照存入第一段，不視為使用者手填備註
    if (idx === 0 && trimmedSummary && AUTO_SPEC_PREFIX_RE.test(p)) return false;
    return true;
  });
  const extraNote = noteParts.join("｜");
  return { projectName, cleanSpec, extraNote };
}

export function ErpAppShell() {
  const [activeTab, setActiveTab] = useState<NavTabId>("calendar");
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [rightPanelWidth, setRightPanelWidth] = useState<number>(RIGHT_PANEL_DEFAULT_WIDTH);
  const [isResizingRightPanel, setIsResizingRightPanel] = useState(false);
  const rightPanelWidthRef = useRef<number>(RIGHT_PANEL_DEFAULT_WIDTH);
  rightPanelWidthRef.current = rightPanelWidth;
  const [isStandalonePwa, setIsStandalonePwa] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [todayText, setTodayText] = useState("");
  const [pendingComms, setPendingComms] = useState(0);
  const [pendingMemos, setPendingMemos] = useState(0);

  const [authLoading, setAuthLoading] = useState(true);
  const [sessionUser, setSessionUser] = useState<SessionPayload | null>(null);
  const [currentAccountHasPassword, setCurrentAccountHasPassword] = useState(false);
  const [passwordStatusReady, setPasswordStatusReady] = useState(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [passwordModalTab, setPasswordModalTab] = useState<"password" | "security">("password");
  const [activeAdminLockCount, setActiveAdminLockCount] = useState(0);
  const promptedNoPwdUserRef = useRef<string | null>(null);
  const isPhoneDevice = useIsPhoneDevice();

  // 廠房庫存／產編右側詳情卡片順序（PC／平板可自由拖拉調整並個人記憶；手機維持固定預設順序）
  const [skuCardOrder, setSkuCardOrder] = useState<SkuDetailCardId[]>(DEFAULT_SKU_DETAIL_ORDER);
  const [draggingSkuCardId, setDraggingSkuCardId] = useState<SkuDetailCardId | null>(null);
  const latestSkuCardOrderRef = useRef<SkuDetailCardId[]>(DEFAULT_SKU_DETAIL_ORDER);
  latestSkuCardOrderRef.current = skuCardOrder;

  // 點擊廠房庫存「排單 +N/筆」或「預扣 N/筆」時，展開右側詳情並捲動高亮對應清單
  const [skuScheduleFocusTarget, setSkuScheduleFocusTarget] = useState<{
    sku: string;
    nonce: number;
  } | null>(null);
  const [skuScheduleHighlight, setSkuScheduleHighlight] = useState(false);
  const skuSchedulesCardRef = useRef<HTMLDivElement | null>(null);
  const skuSupplierPoCardRef = useRef<HTMLDivElement | null>(null);

  const [skuReservationFocusTarget, setSkuReservationFocusTarget] = useState<{
    sku: string;
    nonce: number;
  } | null>(null);
  const [skuReservationHighlight, setSkuReservationHighlight] = useState(false);
  const skuReservationsCardRef = useRef<HTMLDivElement | null>(null);

  // 僅於點擊「排程製作」或「進行中預扣」詳細單據時，於廠房庫存左側同步亮色標記該單據對應單體（套件 A 則槽體 B ＋ 蓋板 C 同框亮色）
  const [linkedHighlightSkus, setLinkedHighlightSkus] = useState<string[]>([]);

  const currentUserName = sessionUser?.display_name || "";
  const isMasterAdminAccount =
    sessionUser?.kind === "staff" && currentUserName.trim() === "陳明義";
  const isAdminAccount = Boolean(sessionUser?.is_admin);
  const canEditSupplier = Boolean(sessionUser?.is_admin || sessionUser?.can_manage_catalog);
  const canVoidDocs = Boolean(sessionUser?.is_admin || sessionUser?.can_void_docs);
  const canSchedule = Boolean(sessionUser?.is_admin || sessionUser?.can_schedule);
  const canConfirmMo = Boolean(sessionUser?.can_confirm_mo);
  const canOrderSupplier = Boolean(sessionUser?.is_admin || sessionUser?.can_order_supplier);
  const canPrepareMaterial = Boolean(sessionUser?.is_admin || sessionUser?.can_prepare_material);
  const canApproveAudit = Boolean(sessionUser?.is_admin || sessionUser?.can_approve_audit);
  const canReverseTx = Boolean(sessionUser?.is_admin || sessionUser?.can_reverse_tx);
  const canStockTx = Boolean(sessionUser?.is_admin || sessionUser?.can_stock_tx);
  const canTransfer = Boolean(sessionUser?.is_admin || sessionUser?.can_transfer);
  const canStockPlan = Boolean(
    sessionUser?.is_admin || sessionUser?.can_stock_plan || sessionUser?.can_schedule
  );
  const canReserve = Boolean(sessionUser?.is_admin || sessionUser?.can_reserve);
  const canShipKiosk = Boolean(sessionUser?.is_admin || sessionUser?.can_ship_kiosk);
  const canDispatch = Boolean(sessionUser?.is_admin || sessionUser?.can_dispatch);
  const canDriver = Boolean(sessionUser?.is_admin || sessionUser?.can_driver);
  const canExternalCarrier = Boolean(
    sessionUser?.is_admin || sessionUser?.can_external_carrier || sessionUser?.can_ship_kiosk
  );
  const canViewCarriers = Boolean(
    sessionUser?.is_admin || sessionUser?.can_view_carriers || sessionUser?.can_manage_carriers
  );
  const canManageCarriers = Boolean(sessionUser?.is_admin || sessionUser?.can_manage_carriers);
  const canExportCarrierPhotos = Boolean(
    sessionUser?.is_admin || sessionUser?.can_export_carrier_photos
  );
  const canExportStocktake = Boolean(
    sessionUser?.is_admin || sessionUser?.can_export_stocktake
  );
  const canUnship = Boolean(sessionUser?.is_admin || sessionUser?.can_unship);
  const canAnnounce = Boolean(sessionUser?.is_admin || sessionUser?.can_announce);

  const visibleNavItems = NAV_ITEMS.filter((item) => {
    if (item.id === "admin") return false;
    if (isAdminAccount) return true;
    const allowed = sessionUser?.visible_tabs;
    if (!Array.isArray(allowed)) {
      return BASIC_VISIBLE_TABS.includes(item.id);
    }
    return allowed.includes(item.id);
  });

  const canViewSchedules = isAdminAccount || visibleNavItems.some((i) => i.id === "schedules");
  const canViewReservations = isAdminAccount || visibleNavItems.some((i) => i.id === "reservations");
  const canViewKiosk = isAdminAccount || visibleNavItems.some((i) => i.id === "kiosk");
  const canViewSuppliers = isAdminAccount || visibleNavItems.some((i) => i.id === "suppliers");

  useEffect(() => {
    if (!sessionUser || sessionUser.kind !== "staff") return;
    if (activeTab === "admin") {
      if (!isAdminAccount && visibleNavItems[0]) {
        setActiveTab(visibleNavItems[0].id);
      }
      return;
    }
    if (
      !isAdminAccount &&
      Array.isArray(sessionUser.visible_tabs) &&
      !sessionUser.visible_tabs.includes(activeTab) &&
      visibleNavItems[0]
    ) {
      setActiveTab(visibleNavItems[0].id);
    }
  }, [sessionUser, isAdminAccount, activeTab, visibleNavItems]);

  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [selectedItem, setSelectedItem] = useState<CatalogItem | null>(null);
  const [selectedInvItem, setSelectedInvItem] = useState<ActiveInventoryItem | null>(null);
  const [selectedReservation, setSelectedReservation] = useState<ReservationItem | null>(null);
  const [selectedReservationGroup, setSelectedReservationGroup] = useState<ReservationItem[]>([]);
  const [selectedSchedule, setSelectedSchedule] = useState<ProductionScheduleItem | null>(null);
  const [selectedScheduleGroup, setSelectedScheduleGroup] = useState<ProductionScheduleItem[]>([]);
  const [borrowLinks, setBorrowLinks] = useState<{
    repayItems: ProductionScheduleItem[];
    sourceItems: ProductionScheduleItem[];
  }>({ repayItems: [], sourceItems: [] });
  const [scheduleSubTab, setScheduleSubTab] = useState<"weekly" | "pending_mo" | "leader">("weekly");
  const [selectedPo, setSelectedPo] = useState<PurchaseOrderItem | null>(null);
  const [selectedPoGroup, setSelectedPoGroup] = useState<PurchaseOrderItem[]>([]);
  const [poPrefillItem, setPoPrefillItem] = useState<{
    sku: string;
    spec_summary: string;
    unit: string;
    default_supplier?: string | null;
    nonce: number;
  } | null>(null);
  const [schedPrefillItem, setSchedPrefillItem] = useState<{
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
  } | null>(null);
  const [negativeStockAlerts, setNegativeStockAlerts] = useState<NegativeStockAlertItem[]>([]);
  const [supplierPortalName, setSupplierPortalName] = useState<string | null>(null);
  const [previewSchedule, setPreviewSchedule] = useState<ProductionScheduleItem | null>(null);
  const [previewReservation, setPreviewReservation] = useState<{
    item: ReservationItem;
    specSummary: string;
    unit: string;
  } | null>(null);
  const [scheduleFocusDate, setScheduleFocusDate] = useState<string | null>(null);
  const [selectedPickup, setSelectedPickup] = useState<PickupSchedule | null>(null);
  const [reservationHistory, setReservationHistory] = useState<TransactionItem[]>([]);
  const [commsInitialTab, setCommsInitialTab] = useState<"messages" | "memos">("messages");
  const [commsInitialTabNonce, setCommsInitialTabNonce] = useState(0);
  const [liveStaff, setLiveStaff] = useState<StaffMemberItem[]>([]);
  const [dispatchAssignments, setDispatchAssignments] = useState<DispatchAssignmentItem[]>([]);
  const [liveSites, setLiveSites] = useState<SiteItem[]>(DEFAULT_SITES);
  const activeSites = useMemo(
    () => (liveSites.filter((s) => s.is_active).length > 0 ? liveSites.filter((s) => s.is_active) : DEFAULT_SITES),
    [liveSites]
  );
  const [orgRefreshSignal, setOrgRefreshSignal] = useState(0);
  const [supplierRefreshSignal, setSupplierRefreshSignal] = useState(0);
  const [commsRefreshSignal, setCommsRefreshSignal] = useState(0);
  const [auditLogsRefreshSignal, setAuditLogsRefreshSignal] = useState(0);
  const [calendarRefreshSignal, setCalendarRefreshSignal] = useState(0);
  // 整合月曆：點選項目於右側詳情欄檢視（不跳轉頁面）＋ 點擊新增排程四選一與共用下單浮窗狀態
  const [calendarDetailKind, setCalendarDetailKind] = useState<
    "schedule" | "reservation" | "po" | null
  >(null);
  const [calendarPickerDate, setCalendarPickerDate] = useState<string | null>(null);
  const [calendarSchedReq, setCalendarSchedReq] = useState<{
    shipDate: string;
    orderPurpose?: "customer" | "restock";
    nonce: number;
  } | null>(null);
  const [calendarStockPlanDate, setCalendarStockPlanDate] = useState<string | null>(null);
  const [calendarResReq, setCalendarResReq] = useState<{
    dueDate: string;
    nonce: number;
  } | null>(null);
  const [calendarPoReq, setCalendarPoReq] = useState<{
    dueDate: string;
    nonce: number;
  } | null>(null);
  const [commsSending, setCommsSending] = useState(false);

  // 即時單筆 SKU 庫存、生管製作進度與流水帳（供右側詳情欄顯示）
  const [liveStock, setLiveStock] = useState<LiveSkuStock | null>(null);
  const [skuSchedules, setSkuSchedules] = useState<ProductionScheduleItem[]>([]);
  const [skuTransactions, setSkuTransactions] = useState<TransactionItem[]>([]);
  const [safetyDraft, setSafetyDraft] = useState<string>("");
  const [savingSafety, setSavingSafety] = useState(false);

  const [savingSupplier, setSavingSupplier] = useState(false);
  const [supplierSavedTip, setSupplierSavedTip] = useState("");
  const [catalogRefreshSignal, setCatalogRefreshSignal] = useState(0);
  const [inventoryRefreshSignal, setInventoryRefreshSignal] = useState(0);
  const [stocktakeRefreshSignal, setStocktakeRefreshSignal] = useState(0);
  const [reservationRefreshSignal, setReservationRefreshSignal] = useState(0);
  const [scheduleRefreshSignal, setScheduleRefreshSignal] = useState(0);
  const [stockPlanRefreshSignal, setStockPlanRefreshSignal] = useState(0);
  const [kioskRefreshSignal, setKioskRefreshSignal] = useState(0);
  const [driverRefreshSignal, setDriverRefreshSignal] = useState(0);
  const [carrierRefreshSignal, setCarrierRefreshSignal] = useState(0);
  const [globalRefreshing, setGlobalRefreshing] = useState(false);

  // 記錄最後同步時間（供電腦版切回視窗超過 2 分鐘自動靜默更新判斷）
  const lastSyncAtRef = useRef<number>(Date.now());
  const activeTabRef = useRef<NavTabId>(activeTab);
  activeTabRef.current = activeTab;
  const focusedSkuRef = useRef<string | null>(null);

  // 手機／平板端：頂部下拉靜默更新（Pull-to-Refresh，僅於清單置頂且無彈窗時啟用）
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const [ptrDistance, setPtrDistance] = useState(0);
  const [ptrRefreshing, setPtrRefreshing] = useState(false);
  const ptrDistanceRef = useRef(0);
  const ptrTouchRef = useRef<{
    startX: number;
    startY: number;
    armed: boolean;
    pulling: boolean;
  } | null>(null);

  useEffect(() => {
    lastSyncAtRef.current = Date.now();
  }, [activeTab]);

  const bumpTabRefreshSignal = useCallback((tab: NavTabId) => {
    if (tab === "catalog") setCatalogRefreshSignal((n) => n + 1);
    else if (tab === "inventory") setInventoryRefreshSignal((n) => n + 1);
    else if (tab === "stocktake") setStocktakeRefreshSignal((n) => n + 1);
    else if (tab === "calendar") setCalendarRefreshSignal((n) => n + 1);
    else if (tab === "schedules") setScheduleRefreshSignal((n) => n + 1);
    else if (tab === "stock_plan") setStockPlanRefreshSignal((n) => n + 1);
    else if (tab === "reservations") setReservationRefreshSignal((n) => n + 1);
    else if (tab === "kiosk") setKioskRefreshSignal((n) => n + 1);
    else if (tab === "driver_delivery") setDriverRefreshSignal((n) => n + 1);
    else if (tab === "carrier_delivery") setCarrierRefreshSignal((n) => n + 1);
    else if (tab === "suppliers") setSupplierRefreshSignal((n) => n + 1);
    else if (tab === "comms") setCommsRefreshSignal((n) => n + 1);
    else if (tab === "audit_logs") setAuditLogsRefreshSignal((n) => n + 1);
    else if (tab === "admin") setOrgRefreshSignal((n) => n + 1);
  }, []);

  const handleGlobalRefresh = () => {
    setGlobalRefreshing(true);
    lastSyncAtRef.current = Date.now();
    void refreshAuthSession();
    refreshSummaryCounts();
    setOrgRefreshSignal((n) => n + 1);
    bumpTabRefreshSignal(activeTab);
    if (focusedSkuRef.current) {
      void loadSkuLiveDetails(focusedSkuRef.current);
    }
    window.setTimeout(() => setGlobalRefreshing(false), 600);
  };

  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // 手機端：自訂底部 5 格快捷列（依帳號開放權限上限動態計算，展開選單永遠維持系統順序）
  const [mobileBarIds, setMobileBarIds] = useState<NavTabId[] | null>(null);
  const [editingQuickBar, setEditingQuickBar] = useState(false);
  const [quickBarTip, setQuickBarTip] = useState("");

  // 個人預設開啟首頁（全站預設為整合月曆 calendar，手機與電腦端各自可調整）
  const [homeTab, setHomeTab] = useState<NavTabId>("calendar");
  const [editingDesktopHome, setEditingDesktopHome] = useState(false);
  const appliedHomeUserRef = useRef<string | null>(null);

  // 手機端：置中詳情浮窗左右滑動關閉手勢
  const [detailSwipeX, setDetailSwipeX] = useState(0);
  const detailTouchRef = useRef<{ x: number; y: number; active: boolean } | null>(null);

  // 手機端：防誤滑退出（連續兩次滑動返回，第一次顯示「再次滑動退出」）
  const [exitToastVisible, setExitToastVisible] = useState(false);
  const exitArmedRef = useRef(false);
  const exitTimerRef = useRef<number | null>(null);
  const overlayStateRef = useRef({
    mobileSheetOpen: false,
    mobileNavOpen: false,
    previewScheduleOpen: false,
    previewReservationOpen: false,
  });

  useEffect(() => {
    overlayStateRef.current = {
      mobileSheetOpen,
      mobileNavOpen,
      previewScheduleOpen: Boolean(previewSchedule),
      previewReservationOpen: Boolean(previewReservation),
    };
  }, [mobileSheetOpen, mobileNavOpen, previewSchedule, previewReservation]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    // 放入哨兵歷史紀錄，攔截第一次左/右滑動返回
    try {
      window.history.pushState({ jsErpExitGuard: true }, "", window.location.href);
    } catch {
      // ignore
    }

    const onPopState = () => {
      const ov = overlayStateRef.current;
      if (ov.previewScheduleOpen) {
        setPreviewSchedule(null);
        setLinkedHighlightSkus([]);
        try {
          window.history.pushState({ jsErpExitGuard: true }, "", window.location.href);
        } catch {
          // ignore
        }
        return;
      }
      if (ov.previewReservationOpen) {
        setPreviewReservation(null);
        setLinkedHighlightSkus([]);
        try {
          window.history.pushState({ jsErpExitGuard: true }, "", window.location.href);
        } catch {
          // ignore
        }
        return;
      }
      if (ov.mobileSheetOpen) {
        setMobileSheetOpen(false);
        try {
          window.history.pushState({ jsErpExitGuard: true }, "", window.location.href);
        } catch {
          // ignore
        }
        return;
      }
      if (ov.mobileNavOpen) {
        setMobileNavOpen(false);
        setEditingQuickBar(false);
        try {
          window.history.pushState({ jsErpExitGuard: true }, "", window.location.href);
        } catch {
          // ignore
        }
        return;
      }

      if (exitArmedRef.current) {
        if (exitTimerRef.current) window.clearTimeout(exitTimerRef.current);
        exitArmedRef.current = false;
        setExitToastVisible(false);
        window.history.back();
        return;
      }

      exitArmedRef.current = true;
      setExitToastVisible(true);
      try {
        window.history.pushState({ jsErpExitGuard: true }, "", window.location.href);
      } catch {
        // ignore
      }
      if (exitTimerRef.current) window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = window.setTimeout(() => {
        exitArmedRef.current = false;
        setExitToastVisible(false);
      }, 2200);
    };

    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
      if (exitTimerRef.current) window.clearTimeout(exitTimerRef.current);
    };
  }, []);

  const mobileBarStorageKey = `js_erp_v2_mobile_bar_${sessionUser?.id || sessionUser?.display_name || "default"}`;
  const homeTabStorageKey = `js_erp_v2_home_tab_${sessionUser?.id || sessionUser?.display_name || "default"}`;

  useEffect(() => {
    if (!sessionUser || sessionUser.kind !== "staff") {
      appliedHomeUserRef.current = null;
      return;
    }
    const userSig = sessionUser.id || sessionUser.display_name;
    let resolvedHome: NavTabId = "calendar";
    try {
      const raw = window.localStorage.getItem(homeTabStorageKey);
      if (raw && raw !== "admin" && NAV_ITEMS.some((n) => n.id === raw)) {
        resolvedHome = raw as NavTabId;
      }
    } catch {
      // ignore
    }
    setHomeTab(resolvedHome);

    // 每次重新開啟 APP 或切換帳號登入時，自動導向該員工設定的首頁（預設整合月曆；權限管理不可設為首頁）
    if (appliedHomeUserRef.current !== userSig) {
      appliedHomeUserRef.current = userSig;
      const canEnter = visibleNavItems.some((v) => v.id === resolvedHome);
      if (canEnter) {
        setActiveTab(resolvedHome);
      } else if (visibleNavItems.some((v) => v.id === "calendar")) {
        setActiveTab("calendar");
      } else if (visibleNavItems[0]) {
        setActiveTab(visibleNavItems[0].id);
      }
    }
  }, [sessionUser, homeTabStorageKey, visibleNavItems]);

  const saveHomeTab = (nextHome: NavTabId) => {
    if (nextHome === "admin") return;
    setHomeTab(nextHome);
    try {
      window.localStorage.setItem(homeTabStorageKey, nextHome);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(mobileBarStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed) && parsed.length > 0) {
          const valid = parsed
            .filter(
              (id): id is NavTabId =>
                typeof id === "string" &&
                id !== "admin" &&
                NAV_ITEMS.some((n) => n.id === id)
            )
            .slice(0, MAX_MOBILE_BAR_ITEMS);
          if (valid.length > 0) {
            setMobileBarIds(valid);
            return;
          }
        }
      }
    } catch {
      // ignore
    }
    setMobileBarIds(null);
  }, [mobileBarStorageKey]);

  // 權限管理不加入底部快捷列
  const availableQuickNavItems = useMemo(
    () => visibleNavItems.filter((i) => i.id !== "admin"),
    [visibleNavItems]
  );

  const maxMobileBarSlots = Math.min(MAX_MOBILE_BAR_ITEMS, availableQuickNavItems.length);

  const mobileBarItems = useMemo(() => {
    const allowedMap = new Map(availableQuickNavItems.map((item) => [item.id, item]));
    const picked: NavItem[] = [];
    if (mobileBarIds) {
      for (const id of mobileBarIds) {
        const found = allowedMap.get(id);
        if (found && !picked.some((p) => p.id === id)) {
          picked.push(found);
        }
        if (picked.length >= maxMobileBarSlots) break;
      }
    } else {
      // 未自訂時：優先從預設清單中取該員工有權限的頁面，不足則自動依開放清單補滿至上限（最多 5 格）
      for (const id of DEFAULT_MOBILE_BAR_IDS) {
        const found = allowedMap.get(id);
        if (found && !picked.some((p) => p.id === id)) {
          picked.push(found);
        }
        if (picked.length >= maxMobileBarSlots) break;
      }
      for (const item of availableQuickNavItems) {
        if (picked.length >= maxMobileBarSlots) break;
        if (!picked.some((p) => p.id === item.id)) {
          picked.push(item);
        }
      }
    }
    if (picked.length === 0) {
      return availableQuickNavItems.slice(0, maxMobileBarSlots);
    }
    return picked;
  }, [availableQuickNavItems, mobileBarIds, maxMobileBarSlots]);

  const saveMobileBarIds = (next: NavTabId[]) => {
    setMobileBarIds(next);
    try {
      window.localStorage.setItem(mobileBarStorageKey, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const togglePinQuickBarItem = (id: NavTabId) => {
    if (id === "admin") return;
    setQuickBarTip("");
    const current = mobileBarItems.map((i) => i.id);
    if (current.includes(id)) {
      if (current.length <= 1) {
        setQuickBarTip("至少需保留 1 組快捷");
        return;
      }
      saveMobileBarIds(current.filter((x) => x !== id));
      return;
    }
    if (current.length >= maxMobileBarSlots) {
      setQuickBarTip(`最多 ${maxMobileBarSlots} 組，請先取消一組`);
      return;
    }
    saveMobileBarIds([...current, id]);
  };

  const moveQuickBarItem = (id: NavTabId, dir: -1 | 1) => {
    const current = mobileBarItems.map((i) => i.id);
    const idx = current.indexOf(id);
    if (idx < 0) return;
    const target = idx + dir;
    if (target < 0 || target >= current.length) return;
    const next = [...current];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    saveMobileBarIds(next);
  };

  // 庫存異動彈窗狀態
  const [stockModalOpen, setStockModalOpen] = useState(false);
  const [stockModalSku, setStockModalSku] = useState("");
  const [stockModalSpec, setStockModalSpec] = useState("");
  const [stockModalAction, setStockModalAction] = useState<"入庫" | "出貨" | "調撥" | "盤點">("入庫");
  const [stockModalPoId, setStockModalPoId] = useState("");
  const [stockModalQty, setStockModalQty] = useState(1);
  const [stockModalSheetSize, setStockModalSheetSize] = useState("");

  // 修改預扣單彈窗狀態
  const [editResOpen, setEditResOpen] = useState(false);
  const [editResQty, setEditResQty] = useState(1);
  const [editResDueDate, setEditResDueDate] = useState("");
  const [editResSite, setEditResSite] = useState<SiteCode>("JS1");
  const [editResMoSuffix, setEditResMoSuffix] = useState("");
  const [editResSoSuffix, setEditResSoSuffix] = useState("");
  const [editResNote, setEditResNote] = useState("");
  const [editResSaving, setEditResSaving] = useState(false);
  const [editResError, setEditResError] = useState("");

  // 修改協力廠訂單彈窗狀態
  const [editPoOpen, setEditPoOpen] = useState(false);
  const [editPoTarget, setEditPoTarget] = useState<PurchaseOrderItem | null>(null);
  const [editPoGroupItems, setEditPoGroupItems] = useState<PurchaseOrderItem[]>([]);
  const [editPoOrderDate, setEditPoOrderDate] = useState("");
  const [editPoDueDate, setEditPoDueDate] = useState("");
  const [editPoOrderType, setEditPoOrderType] = useState<"一般庫存下訂" | "急件下訂">("一般庫存下訂");
  const [editPoSupplierNote, setEditPoSupplierNote] = useState("");
  const [editPoInternalNote, setEditPoInternalNote] = useState("");
  const [editPoItemQtys, setEditPoItemQtys] = useState<Record<string, number>>({});
  const [editPoSaving, setEditPoSaving] = useState(false);
  const [editPoError, setEditPoError] = useState("");

  // 同事通聯表單狀態
  const [commsModalOpen, setCommsModalOpen] = useState(false);
  const [assignedAtText, setAssignedAtText] = useState("");
  const [commsDueDate, setCommsDueDate] = useState("");
  const [commsDuePeriod, setCommsDuePeriod] = useState<"不限" | "上午" | "下午" | "指定時間">("不限");
  const [commsDueTime, setCommsDueTime] = useState("14:00");
  const [commsRecipients, setCommsRecipients] = useState<string[]>([]);
  const [commsIsBroadcast, setCommsIsBroadcast] = useState(false);
  const [commsRecipientQuery, setCommsRecipientQuery] = useState("");
  const [commsDraft, setCommsDraft] = useState("");

  // 修改生管排程彈窗狀態（完整對齊新增生管排程介面）
  const [editSchedOpen, setEditSchedOpen] = useState(false);
  const [editSchedCustomer, setEditSchedCustomer] = useState("");
  const [editSchedProject, setEditSchedProject] = useState("");
  const [editSchedDate, setEditSchedDate] = useState("");
  const [editSchedFactory, setEditSchedFactory] = useState<SiteCode>("JS1");
  const [editSchedDelivery, setEditSchedDelivery] = useState<DeliveryMethod>("外務配送");
  const [editSchedMoSuffix, setEditSchedMoSuffix] = useState("");
  const [editSchedSku, setEditSchedSku] = useState("");
  const [editSchedSpec, setEditSchedSpec] = useState("");
  const [editSchedNature, setEditSchedNature] = useState("");
  const [editSchedAttr, setEditSchedAttr] = useState("");
  const [editSchedUnit, setEditSchedUnit] = useState("支");
  const [editSchedQty, setEditSchedQty] = useState(1);
  const [editSchedSkuQuery, setEditSchedSkuQuery] = useState("");
  const [editSchedSkuResults, setEditSchedSkuResults] = useState<CatalogItem[]>([]);
  const [editSchedNote, setEditSchedNote] = useState("");
  const [editSchedSelectedIds, setEditSchedSelectedIds] = useState<string[]>([]);
  const [editSchedSaving, setEditSchedSaving] = useState(false);
  const [editSchedError, setEditSchedError] = useState("");

  // 統一「貼心提醒」彈窗狀態（徹底取代瀏覽器原生 confirm / prompt / alert）
  const [noticeState, setNoticeState] = useState<{
    open: boolean;
    mode: "confirm" | "prompt" | "alert";
    message: string;
    confirmText?: string;
    cancelText?: string;
    placeholder?: string;
    requiredInput?: boolean;
    danger?: boolean;
    onConfirm: (val?: string) => void;
  }>({
    open: false,
    mode: "alert",
    message: "",
    onConfirm: () => {},
  });

  const closeNotice = () => setNoticeState((prev) => ({ ...prev, open: false }));

  useEffect(() => {
    setTodayText(getTaiwanTodayDisplay());
    try {
      const saved = window.localStorage.getItem(RIGHT_PANEL_KEY);
      if (saved === "false") setRightPanelOpen(false);
      const savedW = Number(window.localStorage.getItem(RIGHT_PANEL_WIDTH_KEY));
      const maxW = Math.max(RIGHT_PANEL_MIN_WIDTH, Math.floor(window.innerWidth / 3));
      if (Number.isFinite(savedW) && savedW >= RIGHT_PANEL_MIN_WIDTH) {
        setRightPanelWidth(Math.min(maxW, Math.round(savedW)));
      } else {
        setRightPanelWidth(Math.min(maxW, RIGHT_PANEL_DEFAULT_WIDTH));
      }
    } catch {
      // ignore
    }

    const onWindowResize = () => {
      const maxW = Math.max(RIGHT_PANEL_MIN_WIDTH, Math.floor(window.innerWidth / 3));
      setRightPanelWidth((prev) => Math.max(RIGHT_PANEL_MIN_WIDTH, Math.min(maxW, prev)));
    };
    window.addEventListener("resize", onWindowResize);

    // 註冊 PWA Service Worker 與偵測滿屏狀態（保留 Chrome 原生「安裝應用程式／加到主畫面」支援）
    const standaloneNow =
      window.matchMedia?.("(display-mode: standalone)")?.matches ||
      Boolean((window.navigator as { standalone?: boolean }).standalone);
    setIsStandalonePwa(standaloneNow);
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    const onAppInstalled = () => {
      setIsStandalonePwa(true);
    };
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    window.addEventListener("appinstalled", onAppInstalled);
    document.addEventListener("fullscreenchange", onFullscreenChange);

    setIsOnline(navigator.onLine);
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    return () => {
      window.removeEventListener("resize", onWindowResize);
      window.removeEventListener("appinstalled", onAppInstalled);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  const refreshAuthSession = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/session", { cache: "no-store" });
      const json = (await res.json()) as {
        authenticated?: boolean;
        user?: SessionPayload | null;
        hasPassword?: boolean;
        activeAdminLockCount?: number;
      };
      const nextUser = json.authenticated && json.user ? json.user : null;
      setSessionUser((prev) =>
        JSON.stringify(prev) === JSON.stringify(nextUser) ? prev : nextUser
      );
      setCurrentAccountHasPassword(Boolean(json.hasPassword));
      setPasswordStatusReady(Boolean(nextUser));
      setActiveAdminLockCount(
        nextUser && nextUser.kind === "staff" && nextUser.display_name.trim() === "陳明義"
          ? Number(json.activeAdminLockCount ?? 0)
          : 0
      );
    } catch {
      // ignore
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuthSession();
  }, [refreshAuthSession, orgRefreshSignal]);

  // 尚未設定個人密碼的同事與協力廠（排除公用帳號「靖聖金屬」）：每次上線自動跳出密碼設定提醒
  useEffect(() => {
    if (!sessionUser || !passwordStatusReady) return;
    const displayName = (sessionUser.display_name || "").trim();
    if (!displayName || displayName === "靖聖金屬") return;
    if (currentAccountHasPassword) {
      promptedNoPwdUserRef.current = null;
      return;
    }
    const userKey = `${sessionUser.kind}:${sessionUser.id}`;
    if (promptedNoPwdUserRef.current !== userKey) {
      promptedNoPwdUserRef.current = userKey;
      setPasswordModalOpen(true);
    }
  }, [sessionUser, passwordStatusReady, currentAccountHasPassword]);

  const sessionUserId = sessionUser?.id ?? null;
  const sessionUserKind = sessionUser?.kind ?? null;

  const refreshSummaryCounts = useCallback(() => {
    fetch("/api/summary", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { pendingComms?: number; pendingMemos?: number }) => {
        setPendingComms(j.pendingComms ?? 0);
        setPendingMemos(j.pendingMemos ?? 0);
      })
      .catch(() => {});
  }, []);

  const handleLogout = async () => {
    await fetch("/api/auth/session", { method: "DELETE" });
    setSupplierPortalName(null);
    setSessionUser(null);
    setCurrentAccountHasPassword(false);
    setPasswordStatusReady(false);
    setActiveAdminLockCount(0);
    setPasswordModalTab("password");
    promptedNoPwdUserRef.current = null;
    setPasswordModalOpen(false);
    setSelectedItem(null);
    setSelectedInvItem(null);
    setSelectedReservation(null);
    setSelectedSchedule(null);
    setSelectedScheduleGroup([]);
    setSelectedPo(null);
    setSelectedPickup(null);
    setPreviewSchedule(null);
    setMobileSheetOpen(false);
    setMobileNavOpen(false);
    setLiveStock(null);
    setSkuSchedules([]);
    setSkuTransactions([]);
    setLiveStaff([]);
    setDispatchAssignments([]);
    setSuppliers([]);
    setPendingComms(0);
    setPendingMemos(0);
    setEditingDesktopHome(false);
    appliedHomeUserRef.current = null;
    setActiveTab("calendar");
    void refreshAuthSession();
  };

  const needsSuppliersMeta = Boolean(
    isAdminAccount ||
      canViewSuppliers ||
      canOrderSupplier ||
      canEditSupplier ||
      visibleNavItems.some((i) => i.id === "catalog" || i.id === "inventory")
  );

  useEffect(() => {
    if (!sessionUserId || sessionUserKind !== "staff") return;
    refreshSummaryCounts();
    fetch("/api/admin/org", { cache: "no-store" })
      .then((r) => r.json())
      .then(
        (j: {
          staff?: StaffMemberItem[];
          dispatchAssignments?: DispatchAssignmentItem[];
        }) => {
          const nextStaff = (j.staff ?? []).filter((s) => s.is_active);
          const nextAssign = j.dispatchAssignments ?? [];
          setLiveStaff((prev) =>
            JSON.stringify(prev) === JSON.stringify(nextStaff) ? prev : nextStaff
          );
          setDispatchAssignments((prev) =>
            JSON.stringify(prev) === JSON.stringify(nextAssign) ? prev : nextAssign
          );
        }
      )
      .catch(() => {});
    if (needsSuppliersMeta) {
      fetch("/api/suppliers", { cache: "no-store" })
        .then((r) => r.json())
        .then((j: { suppliers?: SupplierOption[] }) => {
          const nextSup = j.suppliers ?? [];
          setSuppliers((prev) =>
            JSON.stringify(prev) === JSON.stringify(nextSup) ? prev : nextSup
          );
        })
        .catch(() => {});
    }
    fetch("/api/admin/sites", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { sites?: SiteItem[] }) => {
        if (Array.isArray(j.sites) && j.sites.length > 0) {
          const nextSites = j.sites;
          setLiveSites((prev) =>
            JSON.stringify(prev) === JSON.stringify(nextSites) ? prev : nextSites
          );
        }
      })
      .catch(() => {});
  }, [
    sessionUserId,
    sessionUserKind,
    needsSuppliersMeta,
    orgRefreshSignal,
    supplierRefreshSignal,
    refreshSummaryCounts,
  ]);

  const focusedSku =
    activeTab === "catalog"
      ? selectedItem?.sku ?? null
      : activeTab === "inventory"
      ? selectedInvItem?.sku ?? null
      : activeTab === "reservations" ||
        activeTab === "kiosk" ||
        (activeTab === "calendar" && calendarDetailKind === "reservation")
      ? selectedReservation?.sku ?? selectedPickup?.sku ?? null
      : null;
  focusedSkuRef.current = focusedSku;

  const loadSkuLiveDetails = useCallback(async (sku: string) => {
    try {
      const [invRes, txRes, schedRes] = await Promise.all([
        fetch(`/api/inventory?sku=${encodeURIComponent(sku)}`, { cache: "no-store" }),
        fetch(`/api/transactions?sku=${encodeURIComponent(sku)}&limit=8`, { cache: "no-store" }),
        fetch(`/api/schedules/lookup?sku=${encodeURIComponent(sku)}`, { cache: "no-store" }),
      ]);
      if (invRes.ok) {
        const invJson = (await invRes.json()) as LiveSkuStock;
        setLiveStock(invJson);
        setSafetyDraft(String(invJson.safety_stock ?? 0));
      }
      if (txRes.ok) {
        const txJson = (await txRes.json()) as { items?: TransactionItem[] };
        setSkuTransactions(txJson.items ?? []);
      }
      if (schedRes.ok) {
        const schedJson = (await schedRes.json()) as { items?: ProductionScheduleItem[] };
        setSkuSchedules(schedJson.items ?? []);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!focusedSku) {
      setLiveStock(null);
      setSkuTransactions([]);
      setSkuSchedules([]);
      return;
    }
    void loadSkuLiveDetails(focusedSku);
  }, [focusedSku, inventoryRefreshSignal, loadSkuLiveDetails]);

  // 靜默同步目前開啟頁籤與登入／待辦狀態（不轉圈、不重設捲軸位置）
  const syncCurrentTabSilently = useCallback(() => {
    lastSyncAtRef.current = Date.now();
    void refreshAuthSession();
    refreshSummaryCounts();
    bumpTabRefreshSignal(activeTabRef.current);
    if (focusedSkuRef.current) {
      void loadSkuLiveDetails(focusedSkuRef.current);
    }
  }, [refreshAuthSession, refreshSummaryCounts, bumpTabRefreshSignal, loadSkuLiveDetails]);

  // 電腦版專屬：移除閒置定時輪詢（0 背景請求），僅在切回視窗且距上次同步超過 2 分鐘、無開啟彈窗時自動靜默同步
  useEffect(() => {
    if (!sessionUserId) return;
    const onFocusOrVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (!detectIsPcBrowser()) return;
      if (Date.now() - lastSyncAtRef.current < PC_AUTO_SYNC_COOLDOWN_MS) return;
      if (document.querySelector('[aria-modal="true"], [role="dialog"]')) return;
      syncCurrentTabSilently();
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [sessionUserId, syncCurrentTabSilently]);

  // 手機／平板端專屬：頂部下拉靜默更新（Pull-to-Refresh）防誤觸判斷
  const canStartPullToRefresh = (target: EventTarget | null): boolean => {
    if (detectIsPcBrowser() || ptrRefreshing) return false;
    if (mobileSheetOpen || mobileNavOpen || Boolean(previewSchedule)) return false;
    if ((mainScrollRef.current?.scrollTop ?? 0) > 2 || window.scrollY > 2) return false;
    if (document.querySelector('[aria-modal="true"], [role="dialog"]')) return false;

    let el = target as HTMLElement | null;
    while (el && el !== mainScrollRef.current && el !== document.body) {
      const tag = el.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return false;
      if (el.getAttribute("data-no-ptr") === "true") return false;
      if (el.scrollTop > 2) return false;
      el = el.parentElement;
    }
    return true;
  };

  const handleMainTouchStart = (e: React.TouchEvent<HTMLElement>) => {
    if (e.touches.length !== 1 || !canStartPullToRefresh(e.target)) {
      ptrTouchRef.current = null;
      return;
    }
    const t = e.touches[0];
    ptrTouchRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      armed: true,
      pulling: false,
    };
  };

  const handleMainTouchMove = (e: React.TouchEvent<HTMLElement>) => {
    const st = ptrTouchRef.current;
    if (!st || !st.armed || e.touches.length !== 1) return;
    if ((mainScrollRef.current?.scrollTop ?? 0) > 2 || window.scrollY > 2) {
      st.armed = false;
      if (ptrDistanceRef.current > 0) {
        ptrDistanceRef.current = 0;
        setPtrDistance(0);
      }
      return;
    }
    const t = e.touches[0];
    const dy = t.clientY - st.startY;
    const dx = Math.abs(t.clientX - st.startX);

    if (dy <= 0) {
      if (st.pulling && ptrDistanceRef.current > 0) {
        ptrDistanceRef.current = 0;
        setPtrDistance(0);
      }
      return;
    }

    if (!st.pulling) {
      if (dy < 14) return;
      if (dx > dy * 0.8) {
        st.armed = false;
        return;
      }
      st.pulling = true;
    }

    const damped = Math.min(82, Math.round((dy - 14) * 0.48));
    if (damped !== ptrDistanceRef.current) {
      ptrDistanceRef.current = damped;
      setPtrDistance(damped);
    }
  };

  const handleMainTouchEnd = () => {
    const st = ptrTouchRef.current;
    ptrTouchRef.current = null;
    const dist = ptrDistanceRef.current;
    ptrDistanceRef.current = 0;

    if (st?.pulling && dist >= PTR_THRESHOLD_PX && !ptrRefreshing) {
      setPtrRefreshing(true);
      setPtrDistance(40);
      syncCurrentTabSilently();
      window.setTimeout(() => {
        setPtrRefreshing(false);
        setPtrDistance(0);
      }, 650);
    } else if (dist > 0) {
      setPtrDistance(0);
    }
  };

  // 載入該排程單雙向借調關聯（原客戶單 ↔ 借調補還製單，供一鍵雙向跳轉與即時查看補單進度）
  const selectedScheduleGroupSig = useMemo(() => {
    if (!selectedSchedule) return "";
    const ids =
      selectedScheduleGroup.length > 0 &&
      selectedScheduleGroup.some((x) => x.id === selectedSchedule.id)
        ? selectedScheduleGroup.map((x) => x.id)
        : [selectedSchedule.id];
    return Array.from(new Set(ids)).join(",");
  }, [selectedSchedule, selectedScheduleGroup]);

  useEffect(() => {
    if (!selectedScheduleGroupSig) {
      setBorrowLinks({ repayItems: [], sourceItems: [] });
      return;
    }
    let cancelled = false;
    fetch(
      `/api/schedules/lookup?borrowLinksFor=${encodeURIComponent(selectedScheduleGroupSig)}`,
      { cache: "no-store" }
    )
      .then((r) => r.json())
      .then(
        (j: {
          repayItems?: ProductionScheduleItem[];
          sourceItems?: ProductionScheduleItem[];
        }) => {
          if (!cancelled) {
            setBorrowLinks({
              repayItems: j.repayItems ?? [],
              sourceItems: j.sourceItems ?? [],
            });
          }
        }
      )
      .catch(() => {
        if (!cancelled) {
          setBorrowLinks({ repayItems: [], sourceItems: [] });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedScheduleGroupSig, scheduleRefreshSignal]);

  const jumpToLinkedSchedule = useCallback((target: ProductionScheduleItem) => {
    setScheduleFocusDate(target.ship_date);
    setSelectedSchedule(target);
    setSelectedScheduleGroup([target]);
    setActiveTab("schedules");
    setMobileSheetOpen(true);
  }, []);

  const handleJumpToBorrowedRepay = useCallback(
    async (sourceIds: string[]) => {
      if (!canViewSchedules || sourceIds.length === 0) return;
      try {
        const res = await fetch(
          `/api/schedules/lookup?borrowLinksFor=${encodeURIComponent(sourceIds.join(","))}`,
          { cache: "no-store" }
        );
        const json = (await res.json()) as {
          repayItems?: ProductionScheduleItem[];
        };
        const activeRepay =
          (json.repayItems ?? []).find((r) => !r.is_voided && r.status !== "已完成") ??
          (json.repayItems ?? [])[0];
        if (activeRepay) {
          jumpToLinkedSchedule(activeRepay);
          return;
        }
      } catch {
        // fallback to schedules tab
      }
      setActiveTab("schedules");
    },
    [canViewSchedules, jumpToLinkedSchedule]
  );

  // 載入該預扣單的歷次出貨／異動歷史（供客戶預扣與平板出貨站右側詳情顯示）
  useEffect(() => {
    const resId = selectedReservation?.id;
    if (!resId) {
      setReservationHistory([]);
      return;
    }
    let cancelled = false;
    fetch(`/api/transactions?refId=${encodeURIComponent(resId)}&limit=20`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { items?: TransactionItem[] }) => {
        if (!cancelled) setReservationHistory(j.items ?? []);
      })
      .catch(() => {
        if (!cancelled) setReservationHistory([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedReservation?.id, inventoryRefreshSignal, reservationRefreshSignal]);

  const startResizeRightPanel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = rightPanelWidthRef.current;
    setIsResizingRightPanel(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";

    const onPointerMove = (ev: PointerEvent) => {
      const maxW = Math.max(RIGHT_PANEL_MIN_WIDTH, Math.floor(window.innerWidth / 3));
      const nextW = Math.round(
        Math.max(RIGHT_PANEL_MIN_WIDTH, Math.min(maxW, startWidth + (startX - ev.clientX)))
      );
      setRightPanelWidth(nextW);
    };

    const onPointerUp = () => {
      setIsResizingRightPanel(false);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      try {
        window.localStorage.setItem(RIGHT_PANEL_WIDTH_KEY, String(rightPanelWidthRef.current));
      } catch {
        // ignore
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
  };

  const resetRightPanelWidth = () => {
    const maxW = Math.max(RIGHT_PANEL_MIN_WIDTH, Math.floor(window.innerWidth / 3));
    const nextW = Math.min(maxW, RIGHT_PANEL_DEFAULT_WIDTH);
    setRightPanelWidth(nextW);
    try {
      window.localStorage.setItem(RIGHT_PANEL_WIDTH_KEY, String(nextW));
    } catch {
      // ignore
    }
  };

  const handleToggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // ignore
    }
  };

  const toggleRightPanel = () => {
    setRightPanelOpen((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(RIGHT_PANEL_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const clearSelections = () => {
    setSelectedItem(null);
    setSelectedInvItem(null);
    setLinkedHighlightSkus([]);
    setSelectedReservation(null);
    setSelectedReservationGroup([]);
    setSelectedSchedule(null);
    setSelectedScheduleGroup([]);
    setSelectedPickup(null);
    setMobileSheetOpen(false);
  };

  const handleJumpToReservation = (resItem: ReservationItem, specSummary: string, unit: string) => {
    const hydrated: ReservationItem = {
      ...resItem,
      spec_summary: resItem.spec_summary || specSummary,
      unit: resItem.unit || unit,
    };
    setLinkedHighlightSkus([]);
    setSelectedReservation(hydrated);
    setSelectedReservationGroup([hydrated]);
    setActiveTab("reservations");
    setRightPanelOpen(true);
    setMobileSheetOpen(true);
  };

  const handleSelectCatalogItem = (item: CatalogItem) => {
    if (selectedItem?.id === item.id) {
      setSelectedItem(null);
      setMobileSheetOpen(false);
      return;
    }
    setSelectedItem(item);
    setSupplierSavedTip("");
    setMobileSheetOpen(true);
  };

  const handleSelectInventoryItem = (item: ActiveInventoryItem) => {
    setLinkedHighlightSkus([]);
    if (selectedInvItem?.sku === item.sku) {
      setSelectedInvItem(null);
      setMobileSheetOpen(false);
      return;
    }
    setSelectedInvItem(item);
    setMobileSheetOpen(true);
  };

  const handleFocusInventorySchedules = (item: ActiveInventoryItem) => {
    setLinkedHighlightSkus([]);
    setSelectedInvItem(item);
    setRightPanelOpen(true);
    setMobileSheetOpen(true);
    setSkuScheduleFocusTarget({ sku: item.sku, nonce: Date.now() });
    setSkuScheduleHighlight(true);
  };

  const handleFocusInventoryReservations = (item: ActiveInventoryItem) => {
    setLinkedHighlightSkus([]);
    setSelectedInvItem(item);
    setRightPanelOpen(true);
    setMobileSheetOpen(true);
    setSkuReservationFocusTarget({ sku: item.sku, nonce: Date.now() });
    setSkuReservationHighlight(true);
  };

  const skuCardOrderStorageKey = `js_erp_v2_sku_panel_order_${
    sessionUser?.id || currentUserName || "default"
  }`;

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(skuCardOrderStorageKey);
      if (raw) {
        setSkuCardOrder(normalizeSkuDetailOrder(JSON.parse(raw)));
        return;
      }
    } catch {
      // ignore
    }
    setSkuCardOrder([...DEFAULT_SKU_DETAIL_ORDER]);
  }, [skuCardOrderStorageKey]);

  const startSkuCardDrag = (
    cardId: SkuDetailCardId,
    e: React.PointerEvent<HTMLButtonElement>
  ) => {
    if (isPhoneDevice) return;
    e.preventDefault();
    e.stopPropagation();
    setDraggingSkuCardId(cardId);
    let dirty = false;

    const handleMove = (ev: PointerEvent) => {
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const targetCard = el?.closest("[data-sku-card-id]") as HTMLElement | null;
      const targetId = targetCard?.getAttribute("data-sku-card-id") as SkuDetailCardId | null;
      if (!targetId || targetId === cardId) return;

      setSkuCardOrder((prev) => {
        const fromIdx = prev.indexOf(cardId);
        const toIdx = prev.indexOf(targetId);
        if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return prev;
        const next = [...prev];
        const [moved] = next.splice(fromIdx, 1);
        next.splice(toIdx, 0, moved);
        dirty = true;
        return next;
      });
    };

    const handleUp = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
      setDraggingSkuCardId(null);
      if (!dirty) return;
      try {
        window.localStorage.setItem(
          skuCardOrderStorageKey,
          JSON.stringify(latestSkuCardOrderRef.current)
        );
      } catch {
        // ignore
      }
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
  };

  useEffect(() => {
    if (!skuScheduleFocusTarget) return;
    if (selectedInvItem?.sku !== skuScheduleFocusTarget.sku) return;
    const targetEl = skuSchedulesCardRef.current || skuSupplierPoCardRef.current;
    if (!targetEl) return;
    const scrollTimer = window.setTimeout(() => {
      targetEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 60);
    const clearTimer = window.setTimeout(() => {
      setSkuScheduleHighlight(false);
    }, 2200);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [skuScheduleFocusTarget, selectedInvItem?.sku, skuSchedules.length, liveStock?.pending_pos?.length]);

  useEffect(() => {
    if (!skuReservationFocusTarget) return;
    if (selectedInvItem?.sku !== skuReservationFocusTarget.sku) return;
    const targetEl = skuReservationsCardRef.current;
    if (!targetEl) return;
    const scrollTimer = window.setTimeout(() => {
      targetEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 60);
    const clearTimer = window.setTimeout(() => {
      setSkuReservationHighlight(false);
    }, 2200);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [skuReservationFocusTarget, selectedInvItem?.sku, liveStock?.reservations?.length]);

  const handleSelectReservation = (item: ReservationItem, groupItems?: ReservationItem[]) => {
    const nextGroup = groupItems && groupItems.length > 0 ? groupItems : [item];
    if (
      selectedReservation &&
      (selectedReservation.id === item.id ||
        selectedReservationGroup.some((x) => x.id === item.id))
    ) {
      setSelectedReservation(null);
      setSelectedReservationGroup([]);
      setMobileSheetOpen(false);
      return;
    }
    setSelectedReservation(item);
    setSelectedReservationGroup(nextGroup);
    setMobileSheetOpen(true);
  };

  const handleSelectSchedule = (
    item: ProductionScheduleItem,
    groupItems?: ProductionScheduleItem[]
  ) => {
    const nextGroup = groupItems && groupItems.length > 0 ? groupItems : [item];
    if (
      selectedSchedule &&
      (selectedSchedule.id === item.id ||
        selectedScheduleGroup.some((x) => x.id === item.id))
    ) {
      setSelectedSchedule(null);
      setSelectedScheduleGroup([]);
      setMobileSheetOpen(false);
      return;
    }
    setSelectedSchedule(item);
    setSelectedScheduleGroup(nextGroup);
    setMobileSheetOpen(true);
  };

  // 修改排程彈窗：產品編號防抖搜尋
  useEffect(() => {
    if (!editSchedOpen || editSchedSku || !editSchedSkuQuery.trim()) {
      setEditSchedSkuResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/catalog?q=${encodeURIComponent(editSchedSkuQuery.trim())}&pageSize=20&stockableOnly=true&smartPrefix=true`,
          { cache: "no-store" }
        );
        const json = (await res.json()) as { items?: CatalogItem[] };
        setEditSchedSkuResults(json.items ?? []);
      } catch {
        setEditSchedSkuResults([]);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [editSchedOpen, editSchedSku, editSchedSkuQuery]);

  const openEditScheduleModal = (s: ProductionScheduleItem) => {
    const parsed = parseScheduleSpecMeta(s.spec_note, s.spec_summary);
    const activeGroup =
      selectedScheduleGroup.length > 0 &&
      selectedScheduleGroup.some((x) => x.id === s.id)
        ? selectedScheduleGroup
        : [s];
    setEditSchedSelectedIds(
      Array.from(
        new Set([
          s.id,
          ...activeGroup.filter((x) => !x.is_voided).map((x) => x.id),
        ])
      )
    );
    setEditSchedCustomer(s.customer_name);
    setEditSchedProject(parsed.projectName);
    setEditSchedDate(s.ship_date);
    setEditSchedFactory(s.factory_code);
    setEditSchedDelivery(normalizeDeliveryMethod(s.delivery_method));
    setEditSchedMoSuffix((s.shanghua_mo_no || "").replace(/^OO/i, ""));
    setEditSchedSku(s.sku || "");
    setEditSchedSpec(s.spec_summary || parsed.cleanSpec || s.sku || "");
    setEditSchedNature(s.nature || "");
    setEditSchedAttr(s.attribute || "");
    setEditSchedUnit(s.unit || "支");
    setEditSchedQty(Math.max(1, s.main_qty + s.part_qty));
    setEditSchedSkuQuery("");
    setEditSchedSkuResults([]);
    setEditSchedNote(parsed.extraNote);
    setEditSchedError("");
    setEditSchedOpen(true);
  };

  const handleSaveEditSchedule = async () => {
    if (!selectedSchedule) return;
    const activeGroup =
      selectedScheduleGroup.length > 0 &&
      selectedScheduleGroup.some((x) => x.id === selectedSchedule.id)
        ? selectedScheduleGroup
        : [selectedSchedule];
    const selectedSet = new Set([selectedSchedule.id, ...editSchedSelectedIds]);
    const nextMo = editSchedMoSuffix.trim() ? `OO${editSchedMoSuffix.trim()}` : "";
    const projectToken = editSchedProject.trim() ? `工程:${editSchedProject.trim()}` : "";
    const composedPrimarySpecNote = [
      editSchedSpec.trim(),
      projectToken,
      editSchedNote.trim(),
    ]
      .filter(Boolean)
      .join("｜");
    setEditSchedError("");
    setEditSchedSaving(true);
    try {
      const updatedMap = new Map<string, ProductionScheduleItem>();
      for (const target of activeGroup) {
        if (!selectedSet.has(target.id) || (target.is_voided && target.id !== selectedSchedule.id)) {
          continue;
        }
        const isPrimary = target.id === selectedSchedule.id;
        const siblingMeta = parseScheduleSpecMeta(target.spec_note, target.spec_summary);
        const composedSiblingSpecNote = [
          (target.spec_summary || siblingMeta.cleanSpec).trim(),
          projectToken,
          siblingMeta.extraNote.trim(),
        ]
          .filter(Boolean)
          .join("｜");
        const payload = isPrimary
          ? {
              action: "update",
              customer_name: editSchedCustomer.trim(),
              ship_date: editSchedDate,
              factory_code: editSchedFactory,
              delivery_method: editSchedDelivery,
              shanghua_mo_no: nextMo,
              sku: editSchedSku,
              attribute: editSchedAttr,
              qty: editSchedQty,
              spec_note: composedPrimarySpecNote,
              expected_updated_at: target.updated_at,
            }
          : {
              action: "update",
              customer_name: editSchedCustomer.trim(),
              ship_date: editSchedDate,
              delivery_method: editSchedDelivery,
              shanghua_mo_no: nextMo,
              spec_note: composedSiblingSpecNote,
              expected_updated_at: target.updated_at,
            };
        const res = await fetch(`/api/schedules/${encodeURIComponent(target.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const json = (await res.json()) as {
          ok?: boolean;
          item?: ProductionScheduleItem;
          latestItem?: ProductionScheduleItem;
          error?: string;
        };
        if (!res.ok || !json.ok || !json.item) {
          if (res.status === 409) {
            if (json.latestItem) {
              const refreshed = { ...target, ...json.latestItem };
              if (isPrimary) setSelectedSchedule(refreshed);
              setSelectedScheduleGroup((prev) =>
                prev.map((x) => (x.id === refreshed.id ? refreshed : x))
              );
            }
            setScheduleRefreshSignal((n) => n + 1);
          }
          setEditSchedError(json.error || "修改失敗");
          return;
        }
        updatedMap.set(target.id, {
          ...target,
          ...json.item,
          delivery_method: editSchedDelivery,
          ...(isPrimary
            ? {
                sku: editSchedSku,
                spec_summary: editSchedSpec,
                unit: editSchedUnit,
              }
            : {}),
        });
      }
      const nextGroupItems = activeGroup.map((it) => updatedMap.get(it.id) ?? it);
      const nextPrimary =
        nextGroupItems.find((u) => u.id === selectedSchedule.id) ?? nextGroupItems[0];
      setSelectedSchedule(nextPrimary);
      setSelectedScheduleGroup(nextGroupItems);
      setEditSchedOpen(false);
      setScheduleRefreshSignal((n) => n + 1);
      setInventoryRefreshSignal((n) => n + 1);
    } catch {
      setEditSchedError("連線失敗");
    } finally {
      setEditSchedSaving(false);
    }
  };

  const handleQuickSchedulePatch = async (
    s: ProductionScheduleItem,
    patch: Record<string, unknown>,
    applyToGroupItems?: ProductionScheduleItem[]
  ) => {
    const targets = (
      applyToGroupItems && applyToGroupItems.length > 0 ? applyToGroupItems : [s]
    ).filter((t) => !t.is_voided);
    if (targets.length === 0) return;

    const prevPrimary = selectedSchedule;
    const prevGroup = selectedScheduleGroup;

    // 0ms 樂觀更新詳情介面，手指按下立即反映狀態
    const buildOptimistic = (target: ProductionScheduleItem): ProductionScheduleItem => {
      const next: ProductionScheduleItem = { ...target };
      if (patch.action === "confirm") {
        next.status = "已確認接單";
        next.confirmed_by = currentUserName || target.confirmed_by;
      } else if (patch.action === "report") {
        if (typeof patch.status === "string") {
          next.status = patch.status as ProductionScheduleItem["status"];
          if (patch.status === "待排") {
            next.confirmed_by = null;
          } else if (!next.confirmed_by) {
            next.confirmed_by = currentUserName;
          }
        }
        if (typeof patch.has_issue === "boolean") next.has_issue = patch.has_issue;
        if (typeof patch.issue_note === "string") next.issue_note = patch.issue_note;
      }
      if (patch.delivery_method) {
        next.delivery_method = patch.delivery_method as DeliveryMethod;
      }
      return next;
    };

    const optMap = new Map<string, ProductionScheduleItem>();
    for (const t of targets) optMap.set(t.id, buildOptimistic(t));
    setSelectedSchedule((prev) => (prev && optMap.has(prev.id) ? optMap.get(prev.id)! : prev));
    setSelectedScheduleGroup((prev) =>
      prev.map((it) => (optMap.has(it.id) ? optMap.get(it.id)! : it))
    );

    const results = await Promise.all(
      targets.map(async (target) => {
        try {
          const res = await fetch(`/api/schedules/${encodeURIComponent(target.id)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch),
          });
          const json = (await res.json()) as {
            ok?: boolean;
            item?: ProductionScheduleItem;
            error?: string;
          };
          return { target, ok: res.ok && Boolean(json.ok) && Boolean(json.item), item: json.item, error: json.error };
        } catch {
          return { target, ok: false, item: undefined, error: "連線失敗，請稍後重試" };
        }
      })
    );

    const firstFailed = results.find((r) => !r.ok);
    const updatedMap = new Map<string, ProductionScheduleItem>();
    for (const r of results) {
      if (r.ok && r.item) {
        updatedMap.set(r.target.id, {
          ...r.target,
          ...r.item,
          ...(patch.delivery_method
            ? { delivery_method: patch.delivery_method as DeliveryMethod }
            : {}),
        });
      }
    }

    if (firstFailed && updatedMap.size === 0) {
      setSelectedSchedule(prevPrimary);
      setSelectedScheduleGroup(prevGroup);
      setNoticeState({
        open: true,
        mode: "alert",
        message: firstFailed.error || "狀態更新失敗，已還原",
        confirmText: "知道了",
        onConfirm: closeNotice,
      });
      return;
    }

    if (updatedMap.size > 0) {
      setSelectedSchedule((prev) => (prev && updatedMap.has(prev.id) ? updatedMap.get(prev.id)! : prev));
      setSelectedScheduleGroup((prev) =>
        prev.map((it) => (updatedMap.has(it.id) ? updatedMap.get(it.id)! : it))
      );
      setScheduleRefreshSignal((n) => n + 1);
      if (
        patch.status === "已完成" ||
        targets.some((t) => t.status === "已完成")
      ) {
        setInventoryRefreshSignal((n) => n + 1);
      }
    }
  };

  const canOperateScheduleItem = (item: ProductionScheduleItem): boolean => {
    if (isAdminAccount || canSchedule) return true;
    if (!canConfirmMo) return false;
    const hay = `${item.nature || ""} ${item.spec_summary || ""} ${item.spec_note || ""}`;
    const lineType: DispatchLineType =
      item.attribute === "配件"
        ? "配件"
        : item.nature === "線架" || hay.includes("線架")
        ? "線架"
        : item.nature === "燈槽" || hay.includes("燈槽")
        ? "燈槽"
        : "線槽";
    const rule = dispatchAssignments.find(
      (d) => d.factory_code === item.factory_code && d.line_type === lineType
    );
    if (rule && rule.staff_names.length > 0) {
      return rule.staff_names.includes(currentUserName);
    }
    return true;
  };

  const handleReportScheduleIssue = (item: ProductionScheduleItem) => {
    if (isScheduleCompleted(item.status) || item.is_voided) return;
    setNoticeState({
      open: true,
      mode: "prompt",
      message: `回報「${item.customer_name} · ${item.shanghua_mo_no || "待補單號"}」生產異常：`,
      placeholder: "輸入異常原因（必填）",
      requiredInput: true,
      confirmText: "送出異常",
      cancelText: "取消",
      danger: true,
      onConfirm: async (reason) => {
        const trimmed = (reason || "").trim();
        if (!trimmed) return;
        closeNotice();
        await handleQuickSchedulePatch(item, {
          action: "report",
          has_issue: true,
          issue_note: trimmed,
        });
      },
    });
  };

  const handleVoidSchedule = (s: ProductionScheduleItem, groupItems?: ProductionScheduleItem[]) => {
    const targets = (groupItems && groupItems.length > 0 ? groupItems : [s]).filter((x) => !x.is_voided);
    setNoticeState({
      open: true,
      mode: "prompt",
      message: `作廢排程「${s.customer_name} · ${s.shanghua_mo_no || "待補單號"}」${
        targets.length > 1 ? `（共 ${targets.length} 項品項一併作廢）` : ""
      }｜操作人：${currentUserName}`,
      placeholder: "輸入作廢原因",
      requiredInput: false,
      confirmText: "確定作廢",
      cancelText: "取消",
      danger: true,
      onConfirm: async (reason) => {
        closeNotice();
        const trimmedVoidReason = (reason || "").trim() || "手動取消";
        const updatedMap = new Map<string, ProductionScheduleItem>();
        interface LinkedAccessoryReservation {
          id: string;
          sku: string;
          spec_summary: string;
          unit: string;
          customer_project: string;
          site_code: string;
          remaining_qty: number;
          original_qty: number;
          mo_no: string;
        }
        const linkedResvMap = new Map<string, LinkedAccessoryReservation>();

        for (const target of targets) {
          const res = await fetch(`/api/schedules/${encodeURIComponent(target.id)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "void",
              voided_by: currentUserName,
              void_reason: trimmedVoidReason,
            }),
          });
          const json = (await res.json()) as {
            ok?: boolean;
            item?: ProductionScheduleItem;
            linkedActiveReservations?: LinkedAccessoryReservation[];
          };
          if (res.ok && json.ok && json.item) {
            updatedMap.set(target.id, { ...target, ...json.item });
          }
          if (Array.isArray(json.linkedActiveReservations)) {
            for (const lr of json.linkedActiveReservations) {
              if (lr?.id) linkedResvMap.set(lr.id, lr);
            }
          }
        }
        if (updatedMap.size > 0) {
          setSelectedSchedule((prev) => (prev && updatedMap.has(prev.id) ? updatedMap.get(prev.id)! : prev));
          setSelectedScheduleGroup((prev) =>
            prev.map((it) => (updatedMap.has(it.id) ? updatedMap.get(it.id)! : it))
          );
          setScheduleRefreshSignal((n) => n + 1);
          setInventoryRefreshSignal((n) => n + 1);
        }

        if (linkedResvMap.size > 0) {
          const linkedList = Array.from(linkedResvMap.values());
          const moNoLabel = linkedList[0]?.mo_no || s.shanghua_mo_no || "";
          const previewLines = linkedList
            .slice(0, 5)
            .map(
              (r) =>
                `• ${r.spec_summary || r.sku}（剩餘 ${r.remaining_qty} ${r.unit || "只"} · ${r.site_code}）`
            )
            .join("\n");
          const moreLine =
            linkedList.length > 5 ? `\n…等共 ${linkedList.length} 筆配件預扣單` : "";

          setNoticeState({
            open: true,
            mode: "confirm",
            message: `偵測到同製單號「${moNoLabel}」已無有效主體排程，但尚有 ${linkedList.length} 筆未出貨配件預扣單鎖住庫存：\n${previewLines}${moreLine}\n\n是否一併作廢上述配件預扣單以釋放庫存？`,
            confirmText: "一併作廢釋放庫存",
            cancelText: "保留預扣單",
            danger: true,
            onConfirm: async () => {
              closeNotice();
              await Promise.allSettled(
                linkedList.map((r) =>
                  fetch(`/api/reservations/${encodeURIComponent(r.id)}`, {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      action: "void",
                      voided_by: currentUserName,
                      void_reason: `隨主體排程 ${moNoLabel} 作廢連動取消（${trimmedVoidReason}）`,
                    }),
                  })
                )
              );
              setReservationRefreshSignal((n) => n + 1);
              setInventoryRefreshSignal((n) => n + 1);
            },
          });
        }
      },
    });
  };

  const handleMainBlankClick = (e: React.MouseEvent<HTMLElement>) => {
    if (!selectedItem && !selectedInvItem && !selectedReservation && !selectedSchedule && !selectedPickup) return;
    const target = e.target as HTMLElement;
    if (
      target.closest("tr, button, input, select, textarea, a, label, [data-keep-selection]")
    ) {
      return;
    }
    clearSelections();
  };

  const openEditPoModal = (po: PurchaseOrderItem, groupItems: PurchaseOrderItem[]) => {
    const activeItems = (groupItems.length > 0 ? groupItems : [po]).filter((x) => !x.is_voided);
    const itemsToEdit = activeItems.length > 0 ? activeItems : [po];
    const primary = itemsToEdit.find((x) => x.id === po.id) ?? itemsToEdit[0];
    setEditPoTarget(primary);
    setEditPoGroupItems(itemsToEdit);
    setEditPoOrderDate(formatDateYmd(primary.order_date || primary.created_at));
    setEditPoDueDate(primary.due_date || "");
    setEditPoOrderType(
      itemsToEdit.some((x) => x.order_type === "急件下訂") ? "急件下訂" : "一般庫存下訂"
    );
    setEditPoSupplierNote(
      Array.from(new Set(itemsToEdit.map((x) => (x.supplier_note || "").trim()).filter(Boolean))).join(
        "／"
      )
    );
    setEditPoInternalNote(
      Array.from(new Set(itemsToEdit.map((x) => (x.internal_note || "").trim()).filter(Boolean))).join(
        "／"
      )
    );
    const qtyMap: Record<string, number> = {};
    for (const it of itemsToEdit) {
      qtyMap[it.id] = it.ordered_qty;
    }
    setEditPoItemQtys(qtyMap);
    setEditPoError("");
    setEditPoOpen(true);
  };

  const handleSaveEditPo = async () => {
    if (!editPoTarget) return;
    setEditPoError("");
    if (!editPoOrderDate) {
      setEditPoError("請選擇下單日期");
      return;
    }
    if (!editPoDueDate) {
      setEditPoError("請選擇預計交期");
      return;
    }
    const itemQuantities: Array<{ id: string; ordered_qty: number }> = [];
    for (const it of editPoGroupItems) {
      if (it.is_closed || it.is_voided) continue;
      const nextQty = Number(editPoItemQtys[it.id] ?? it.ordered_qty);
      if (!Number.isInteger(nextQty) || nextQty <= 0) {
        setEditPoError(`品項「${it.sku}」訂購數量須為正整數`);
        return;
      }
      if (nextQty < it.received_qty) {
        setEditPoError(`品項「${it.sku}」訂購數量不可小於已進貨數（${it.received_qty}）`);
        return;
      }
      itemQuantities.push({ id: it.id, ordered_qty: nextQty });
    }

    setEditPoSaving(true);
    try {
      const res = await fetch(`/api/purchase-orders/${editPoTarget.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "edit",
          batch_ids: editPoGroupItems.map((x) => x.id),
          order_date: editPoOrderDate,
          due_date: editPoDueDate,
          order_type: editPoOrderType,
          supplier_note: editPoSupplierNote.trim(),
          internal_note: editPoInternalNote.trim(),
          item_quantities: itemQuantities,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        item?: PurchaseOrderItem;
        items?: PurchaseOrderItem[];
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setEditPoError(json.error || "修改失敗");
        return;
      }

      const updatedById = new Map<string, PurchaseOrderItem>();
      for (const r of json.items ?? []) {
        updatedById.set(r.id, r);
      }
      if (json.item) {
        updatedById.set(json.item.id, json.item);
      }

      const mergePo = (orig: PurchaseOrderItem): PurchaseOrderItem => {
        const fresh = updatedById.get(orig.id);
        if (!fresh) return orig;
        return {
          ...orig,
          order_date: fresh.order_date,
          due_date: fresh.due_date,
          order_type: fresh.order_type,
          ordered_qty: fresh.ordered_qty,
          is_closed: fresh.is_closed,
          supplier_note: fresh.supplier_note,
          internal_note: fresh.internal_note,
          updated_at: fresh.updated_at,
        };
      };

      setSelectedPo((prev) => (prev ? mergePo(prev) : prev));
      setSelectedPoGroup((prev) => prev.map(mergePo));
      setEditPoOpen(false);
      setSupplierRefreshSignal((n) => n + 1);
      setInventoryRefreshSignal((n) => n + 1);
      setCalendarRefreshSignal((n) => n + 1);
    } catch {
      setEditPoError("連線失敗，請稍後重試");
    } finally {
      setEditPoSaving(false);
    }
  };

  const openStockActionModal = (
    sku = "",
    spec = "",
    action: "入庫" | "出貨" | "調撥" | "盤點" = "入庫",
    poId = "",
    initialQty = 1,
    sheetSize = ""
  ) => {
    setStockModalSku(sku);
    setStockModalSpec(spec);
    setStockModalAction(action);
    setStockModalPoId(poId);
    setStockModalQty(Math.max(1, initialQty));
    setStockModalSheetSize(sheetSize);
    setStockModalOpen(true);
  };

  const handleStockChanged = (sku?: string, pendingApproval?: boolean) => {
    setInventoryRefreshSignal((n) => n + 1);
    setReservationRefreshSignal((n) => n + 1);
    setSupplierRefreshSignal((n) => n + 1);
    setCalendarRefreshSignal((n) => n + 1);
    refreshSummaryCounts();
    if (pendingApproval) {
      setNoticeState({
        open: true,
        mode: "alert",
        message: "已送出盤點修正申請，待具盤點核准權限的主管於「廠房庫存 → 盤點審核」核准後即會更新帳面。",
        confirmText: "知道了",
        onConfirm: closeNotice,
      });
    }
    if (sku && sku === focusedSku) {
      void loadSkuLiveDetails(sku);
    }
    // 若正開啟協力廠訂單詳情，入庫後立即同步更新該筆與同批次所有品項狀態
    if (selectedPo) {
      const targetId = selectedPo.id;
      const groupIds = new Set(
        selectedPoGroup.length > 0 ? selectedPoGroup.map((x) => x.id) : [targetId]
      );
      fetch("/api/purchase-orders?pendingOnly=false&includeVoided=true", { cache: "no-store" })
        .then((r) => r.json())
        .then((j: { items?: PurchaseOrderItem[] }) => {
          const all = j.items ?? [];
          const fresh = all.find((x) => x.id === targetId);
          if (fresh) setSelectedPo(fresh);
          if (groupIds.size > 0) {
            const freshGroup = all.filter((x) => groupIds.has(x.id));
            if (freshGroup.length > 0) setSelectedPoGroup(freshGroup);
          }
        })
        .catch(() => {});
    }
  };

  const handleReverseTransaction = (tx: TransactionItem) => {
    setNoticeState({
      open: true,
      mode: "prompt",
      message: `沖銷紀錄（${tx.action} ${tx.delta_qty > 0 ? "+" : ""}${tx.delta_qty}）｜操作人：${currentUserName}`,
      placeholder: "輸入沖銷原因（必填）",
      requiredInput: true,
      confirmText: "確定沖銷",
      cancelText: "取消",
      danger: true,
      onConfirm: async (reason) => {
        const trimmedReason = (reason || "").trim();
        if (!trimmedReason) return;
        closeNotice();
        try {
          const res = await fetch("/api/transactions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              tx_id: tx.id,
              operator_name: currentUserName,
              reason: trimmedReason,
            }),
          });
          const json = (await res.json()) as { ok?: boolean; error?: string };
          if (!res.ok || !json.ok) {
            setNoticeState({
              open: true,
              mode: "alert",
              message: json.error || "沖銷失敗",
              confirmText: "知道了",
              onConfirm: closeNotice,
            });
            return;
          }
          handleStockChanged(tx.sku);
        } catch {
          setNoticeState({
            open: true,
            mode: "alert",
            message: "連線失敗，請稍後重試",
            confirmText: "知道了",
            onConfirm: closeNotice,
          });
        }
      },
    });
  };

  const handleSaveSafetyStock = async (sku: string) => {
    const val = Math.max(0, parseInt(safetyDraft || "0", 10) || 0);
    setSavingSafety(true);
    try {
      const siteForSafety: SiteCode = liveStock?.balances[0]?.site_code || "JS1";
      const res = await fetch("/api/inventory", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sku,
          site_code: siteForSafety,
          safety_stock: val,
        }),
      });
      if (res.ok) {
        handleStockChanged(sku);
      }
    } finally {
      setSavingSafety(false);
    }
  };

  const openEditReservationModal = (r: ReservationItem) => {
    setSelectedReservation(r);
    setEditResQty(r.original_qty);
    setEditResDueDate(r.due_date);
    setEditResSite(r.site_code);
    setEditResMoSuffix((r.mo_no || "").replace(/^OO/i, ""));
    setEditResSoSuffix((r.sales_order_no || "").replace(/^IS/i, ""));
    setEditResNote(r.note || "");
    setEditResError("");
    setEditResOpen(true);
  };

  const handleSaveEditReservation = async () => {
    if (!selectedReservation) return;
    setEditResError("");
    setEditResSaving(true);
    try {
      const res = await fetch(`/api/reservations/${encodeURIComponent(selectedReservation.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update",
          original_qty: editResQty,
          due_date: editResDueDate,
          site_code: editResSite,
          mo_no: editResMoSuffix.trim() ? `OO${editResMoSuffix.trim()}` : "",
          sales_order_no: editResSoSuffix.trim() ? `IS${editResSoSuffix.trim()}` : "",
          note: editResNote.trim(),
          edited_by: currentUserName,
          expected_updated_at: selectedReservation.updated_at,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        item?: ReservationItem;
        latestItem?: ReservationItem;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.item) {
        if (res.status === 409) {
          if (json.latestItem) {
            const refreshed = { ...selectedReservation, ...json.latestItem };
            setSelectedReservation(refreshed);
            setSelectedReservationGroup((prev) =>
              prev.map((x) => (x.id === refreshed.id ? refreshed : x))
            );
          }
          setReservationRefreshSignal((n) => n + 1);
        }
        setEditResError(json.error || "修改失敗");
        return;
      }
      const updated = {
        ...selectedReservation,
        ...json.item,
      };
      setSelectedReservation(updated);
      setSelectedReservationGroup((prev) =>
        prev.map((x) => (x.id === updated.id ? { ...x, ...updated } : x))
      );
      setEditResOpen(false);
      setReservationRefreshSignal((n) => n + 1);
      setInventoryRefreshSignal((n) => n + 1);

      // 若修改預扣數量／廠區後，該廠區可用淨量為負數 → 跳出「是否建立排程？」提醒
      try {
        const invCheck = await fetch(
          `/api/inventory?sku=${encodeURIComponent(updated.sku)}`,
          { cache: "no-store" }
        );
        if (invCheck.ok) {
          const invJson = (await invCheck.json()) as LiveSkuStock;
          const siteAvail =
            invJson.site_available_quantities?.[updated.site_code] ??
            invJson.available_qty ??
            0;
          if (siteAvail < 0) {
            setNegativeStockAlerts([
              {
                sku: updated.sku,
                spec_summary: updated.spec_summary || updated.sku,
                unit: updated.unit || "支",
                site_code: updated.site_code,
                current_qty: siteAvail,
                shortage_qty: Math.abs(siteAvail),
                customer_name: updated.customer_project,
                mo_no: updated.mo_no || "",
              },
            ]);
          }
        }
      } catch {
        // ignore
      }
    } catch {
      setEditResError("連線失敗，請稍後重試");
    } finally {
      setEditResSaving(false);
    }
  };

  const handleVoidReservation = (r: ReservationItem) => {
    const shippedQty = Math.max(0, (r.original_qty ?? 0) - (r.remaining_qty ?? 0));
    const voidMessage =
      shippedQty > 0
        ? `「${r.customer_project} · ${r.sku}」已出貨 ${shippedQty}，作廢將僅結清取消剩餘未出 ${r.remaining_qty}（已出貨帳務不受影響），確定作廢嗎？`
        : `確定要作廢「${r.customer_project} · ${r.sku}」預扣單嗎？紀錄將保留並加上刪除線。`;
    setNoticeState({
      open: true,
      mode: "prompt",
      message: voidMessage,
      placeholder: "輸入作廢原因",
      confirmText: "確定作廢",
      cancelText: "取消",
      danger: true,
      onConfirm: async (reason) => {
        closeNotice();
        try {
          const res = await fetch(`/api/reservations/${encodeURIComponent(r.id)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "void",
              voided_by: currentUserName,
              void_reason: (reason || "").trim() || "手動取消",
            }),
          });
          const json = (await res.json()) as { ok?: boolean; item?: ReservationItem; error?: string };
          if (!res.ok || !json.ok || !json.item) {
            setNoticeState({
              open: true,
              mode: "alert",
              message: json.error || "作廢失敗",
              confirmText: "知道了",
              onConfirm: closeNotice,
            });
            return;
          }
          const voidedItem = {
            ...r,
            ...json.item,
          };
          setSelectedReservation((prev) => (prev?.id === r.id ? voidedItem : prev));
          setSelectedReservationGroup((prev) =>
            prev.map((x) => (x.id === r.id ? voidedItem : x))
          );
          setReservationRefreshSignal((n) => n + 1);
          setInventoryRefreshSignal((n) => n + 1);
        } catch {
          setNoticeState({
            open: true,
            mode: "alert",
            message: "連線失敗，請稍後重試",
            confirmText: "知道了",
            onConfirm: closeNotice,
          });
        }
      },
    });
  };

  const openCommsModal = () => {
    setAssignedAtText(getNowTimeDisplay());
    setCommsDueDate("");
    setCommsDuePeriod("不限");
    setCommsDueTime("14:00");
    setCommsRecipients([]);
    setCommsIsBroadcast(false);
    setCommsRecipientQuery("");
    setCommsDraft("");
    setCommsModalOpen(true);
  };

  const handleSupplierChange = async (nextSupplier: string) => {
    if (!selectedItem || !canEditSupplier) return;
    setSavingSupplier(true);
    setSupplierSavedTip("");
    try {
      const res = await fetch(`/api/catalog/${encodeURIComponent(selectedItem.sku)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ default_supplier: nextSupplier || null }),
      });
      const json = (await res.json()) as { ok?: boolean; item?: CatalogItem; error?: string };
      if (!res.ok || !json.item) {
        setSupplierSavedTip(json.error || "更新失敗");
        return;
      }
      setSelectedItem(json.item);
      setCatalogRefreshSignal((n) => n + 1);
      setSupplierSavedTip("已更新");
      setTimeout(() => setSupplierSavedTip(""), 2000);
    } catch {
      setSupplierSavedTip("連線失敗");
    } finally {
      setSavingSupplier(false);
    }
  };

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

  const dynamicColleagues: ColleagueOption[] =
    liveStaff.length > 0
      ? liveStaff
          .filter((s) => s.display_name.trim() !== "靖聖金屬")
          .map((s) => ({
            id: s.id,
            name: s.display_name,
            department: s.department_name || "未分配",
            jobTitle: s.job_title || "",
          }))
      : [];

  const executeSubmitQuickComms = async (effectiveBroadcast: boolean, allowEmpty: boolean) => {
    setCommsSending(true);
    try {
      const refSku = selectedItem?.sku || selectedInvItem?.sku || null;
      const refLabel = selectedItem
        ? `${selectedItem.sku} · ${selectedItem.spec_summary}`
        : selectedInvItem
        ? `${selectedInvItem.sku} · ${selectedInvItem.spec_summary}`
        : null;
      const res = await fetch("/api/comms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "message",
          sender_name: currentUserName,
          is_broadcast: effectiveBroadcast,
          allow_empty_content: allowEmpty,
          recipient_names: effectiveBroadcast ? [] : commsRecipients,
          content: commsDraft.trim(),
          due_date: commsDueDate || null,
          due_period: commsDuePeriod,
          due_time: commsDuePeriod === "指定時間" ? commsDueTime : "",
          ref_type: refSku ? "SKU" : null,
          ref_id: refSku,
          ref_label: refLabel,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (res.ok && json.ok !== false) {
        setCommsModalOpen(false);
        setCommsDraft("");
        setCommsRecipients([]);
        setCommsIsBroadcast(false);
        setCommsRecipientQuery("");
        refreshSummaryCounts();
        setCommsRefreshSignal((n) => n + 1);
      } else {
        setNoticeState({
          open: true,
          mode: "alert",
          message: json.error || "發送通聯失敗，請稍後再試",
          confirmText: "我知道了",
          onConfirm: closeNotice,
        });
      }
    } catch {
      setNoticeState({
        open: true,
        mode: "alert",
        message: "連線失敗，請稍後再試",
        confirmText: "我知道了",
        onConfirm: closeNotice,
      });
    } finally {
      setCommsSending(false);
    }
  };

  const handleSubmitQuickComms = async () => {
    const effectiveBroadcast =
      canAnnounce &&
      (commsIsBroadcast || commsRecipientQuery.trim().toLowerCase() === "@all");
    if (!effectiveBroadcast && commsRecipients.length === 0) {
      setNoticeState({
        open: true,
        mode: "alert",
        message: "尚未選擇通聯人",
        confirmText: "我知道了",
        onConfirm: closeNotice,
      });
      return;
    }
    if (!canAnnounce && commsRecipients.length > 5) {
      setNoticeState({
        open: true,
        mode: "alert",
        message: "一般員工單次最多只能同時向 5 位同事發送通聯",
        confirmText: "我知道了",
        onConfirm: closeNotice,
      });
      return;
    }
    if (!commsDraft.trim()) {
      setNoticeState({
        open: true,
        mode: "confirm",
        message: "尚未輸入通聯內容，是否發送？",
        confirmText: "仍要發送",
        cancelText: "返回填寫",
        onConfirm: () => {
          closeNotice();
          void executeSubmitQuickComms(effectiveBroadcast, true);
        },
      });
      return;
    }
    await executeSubmitQuickComms(effectiveBroadcast, false);
  };

  const handlePoAction = async (
    po: PurchaseOrderItem,
    action: "confirm" | "close" | "void",
    reason?: string,
    batchItems?: PurchaseOrderItem[]
  ) => {
    try {
      const targets =
        batchItems && batchItems.length > 0
          ? batchItems.filter((x) => (action === "void" ? !x.is_voided : !x.is_voided && !x.is_closed))
          : [po];
      const targetIds = Array.from(new Set([po.id, ...targets.map((x) => x.id)]));
      const res = await fetch(`/api/purchase-orders/${encodeURIComponent(po.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          batch_ids: targetIds,
          voided_by: currentUserName,
          void_reason: reason,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        item?: PurchaseOrderItem;
        items?: PurchaseOrderItem[];
        error?: string;
      };
      if (!res.ok || !json.ok || !json.item) {
        setNoticeState({
          open: true,
          mode: "alert",
          message: json.error || "操作失敗",
          confirmText: "知道了",
          onConfirm: closeNotice,
        });
        return;
      }
      const updatedMap = new Map<string, PurchaseOrderItem>();
      for (const u of json.items ?? [json.item]) {
        updatedMap.set(u.id, u);
      }
      setSelectedPo((prev) =>
        prev && updatedMap.has(prev.id) ? { ...prev, ...updatedMap.get(prev.id)! } : { ...po, ...json.item! }
      );
      setSelectedPoGroup((prev) =>
        prev.map((x) => (updatedMap.has(x.id) ? { ...x, ...updatedMap.get(x.id)! } : x))
      );
      setSupplierRefreshSignal((n) => n + 1);
      setInventoryRefreshSignal((n) => n + 1);
      setCalendarRefreshSignal((n) => n + 1);
    } catch {
      setNoticeState({
        open: true,
        mode: "alert",
        message: "連線失敗，請稍後重試",
        confirmText: "知道了",
        onConfirm: closeNotice,
      });
    }
  };

  const handleVoidPo = (po: PurchaseOrderItem, batchItems?: PurchaseOrderItem[]) => {
    const activeBatch = (batchItems && batchItems.length > 0 ? batchItems : [po]).filter(
      (x) => !x.is_voided
    );
    const displayNo = extractBasePoNo(po.po_no);
    setNoticeState({
      open: true,
      mode: "prompt",
      message: `確定要作廢協力廠訂單「${displayNo} · ${po.supplier_name}」${
        activeBatch.length > 1 ? `（共 ${activeBatch.length} 項品項一併作廢）` : ""
      }嗎？紀錄將保留並加上刪除線。`,
      placeholder: "輸入作廢原因（必填）",
      confirmText: "確定作廢",
      cancelText: "取消",
      danger: true,
      requiredInput: true,
      onConfirm: async (reason) => {
        closeNotice();
        await handlePoAction(po, "void", (reason || "").trim(), activeBatch);
      },
    });
  };

  const isCommsDirty =
    commsDraft.trim().length > 0 || commsRecipients.length > 0 || commsDueDate !== "";

  const renderReservationInfoPanel = (r: ReservationItem, isKioskContext = false) => {
    const groupItems =
      selectedReservationGroup.length > 0 &&
      selectedReservationGroup.some((x) => x.id === r.id)
        ? selectedReservationGroup
        : [r];
    const isMulti = groupItems.length > 1;
    const shippedTotal = Math.max(0, r.original_qty - r.remaining_qty);
    const allVoided = groupItems.every((x) => x.is_voided);
    return (
    <div className="space-y-3.5 text-xs">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <p className={`text-sm font-bold text-[var(--foreground)] ${allVoided ? "doc-voided" : ""}`}>
                {r.customer_project}
              </p>
              {isMulti && (
                <span className="rounded border border-[var(--primary)]/30 bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-js1-text)]">
                  共 {groupItems.length} 項
                </span>
              )}
            </div>
            {!isMulti && (
              <>
                <p className={`mt-1 text-xs font-semibold text-[var(--foreground)] ${r.is_voided ? "doc-voided" : ""}`}>
                  {r.spec_summary || r.sku}
                </p>
                <p className={`mt-0.5 font-mono text-[11px] text-[var(--muted-foreground)] ${r.is_voided ? "doc-voided" : ""}`}>
                  {r.sku}
                </p>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setSelectedReservation(null);
              setSelectedReservationGroup([]);
              setMobileSheetOpen(false);
            }}
            aria-label="取消選取"
            className="rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <dl className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-[var(--border)] pt-2.5">
          <div>
            <dt className="text-[var(--muted-foreground)]">出貨廠區</dt>
            <dd className="font-semibold text-[var(--foreground)]">{SITE_LABELS[r.site_code] || r.site_code}</dd>
          </div>
          <div>
            <dt className="text-[var(--muted-foreground)]">預定出貨日</dt>
            <dd className="font-mono font-semibold text-[var(--foreground)]">{r.due_date}</dd>
          </div>
          {!isMulti && (
            <div>
              <dt className="text-[var(--muted-foreground)]">原訂 / 已出 / 剩餘</dt>
              <dd className="font-mono font-bold text-[var(--foreground)]">
                {r.original_qty} / {shippedTotal} / {r.remaining_qty}
              </dd>
            </div>
          )}
          <div>
            <dt className="text-[var(--muted-foreground)]">銷貨單號</dt>
            <dd className="font-mono font-medium text-[var(--foreground)]">
              {r.sales_order_no || "-"}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--muted-foreground)]">製造單號</dt>
            <dd className="font-mono font-medium text-[var(--foreground)]">
              {r.mo_no || "-"}
            </dd>
          </div>
          <div className="col-span-2">
            <dt className="text-[var(--muted-foreground)]">建單人 / 備註</dt>
            <dd className="text-[var(--foreground)]">
              {r.created_by}
              {r.note ? ` · ${r.note}` : ""}
            </dd>
          </div>
        </dl>
      </div>

      {/* 多品項同單明細（可點擊切換下方庫存與出貨歷史，並針對單項修改數量／出貨／作廢） */}
      {isMulti && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[var(--foreground)]">
              本單品項明細（點選可檢視庫存與異動）
            </span>
            <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
              共 {groupItems.length} 項
            </span>
          </div>
          <div className="space-y-1.5">
            {groupItems.map((it) => {
              const isFocused = it.id === r.id;
              return (
                <div
                  key={it.id}
                  onClick={() => setSelectedReservation(it)}
                  className={`cursor-pointer rounded-lg border p-2.5 space-y-1.5 transition-colors ${
                    isFocused
                      ? "border-[var(--primary)] bg-[var(--site-js1-bg)]/50"
                      : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]/50"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div
                        className={`text-xs font-semibold text-[var(--foreground)] leading-snug break-words ${
                          it.is_voided ? "doc-voided" : ""
                        }`}
                      >
                        {it.spec_summary || it.sku}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 font-mono text-[10px] text-[var(--muted-foreground)]">
                        <span>{it.sku}</span>
                        <span>· {SITE_LABELS[it.site_code] || it.site_code}</span>
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono">
                      <div
                        className={`text-xs font-bold ${
                          it.is_voided
                            ? "text-[var(--muted-foreground)] line-through"
                            : it.remaining_qty > 0
                            ? "text-[var(--error)]"
                            : "text-[var(--success)]"
                        }`}
                      >
                        剩 {it.remaining_qty} / 原 {it.original_qty}
                      </div>
                      <div className="text-[10px] text-[var(--muted-foreground)]">
                        {it.unit || "支"}
                      </div>
                    </div>
                  </div>

                  {it.is_voided ? (
                    <div className="text-[10px] font-semibold text-[var(--error)]">
                      已作廢（{it.voided_by || "-"} · {it.void_reason || "手動取消"}）
                    </div>
                  ) : !isKioskContext ? (
                    <div
                      className="flex flex-wrap items-center justify-end gap-1.5 pt-1 border-t border-[var(--border)]/60"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {canReserve && it.remaining_qty > 0 && (
                        <button
                          type="button"
                          onClick={() => openEditReservationModal(it)}
                          className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-2 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)]"
                        >
                          <Pencil className="h-3 w-3 text-[var(--primary)]" />
                          修改數量
                        </button>
                      )}
                      {canVoidDocs && it.remaining_qty > 0 && it.status !== "已出完" && (
                        <button
                          type="button"
                          onClick={() => handleVoidReservation(it)}
                          className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded border border-[var(--error)] bg-[var(--card)] px-2 text-[11px] font-semibold text-[var(--error)] hover:bg-red-50"
                        >
                          <Ban className="h-3 w-3" />
                          作廢
                        </button>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 出貨異動歷史（原訂量與歷次分批／追加紀錄） */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-[var(--foreground)] truncate">
            出貨異動歷史{isMulti ? `（${r.sku}）` : ""}
          </span>
          <span className="shrink-0 font-mono text-[11px] text-[var(--muted-foreground)]">
            {reservationHistory.length} 筆
          </span>
        </div>
        {reservationHistory.length === 0 ? (
          <div className="text-[11px] text-[var(--muted-foreground)]">尚無出貨異動紀錄</div>
        ) : (
          <div className="space-y-1.5">
            {reservationHistory.map((tx) => (
              <div
                key={tx.id}
                className="flex items-start justify-between gap-2 border-t border-[var(--border)] pt-1.5 first:border-0 first:pt-0 text-[11px]"
              >
                <div className={`min-w-0 ${tx.is_reversed ? "doc-voided" : ""}`}>
                  <div className="font-medium text-[var(--foreground)]">
                    {SITE_LABELS[tx.site_code]} · {tx.action}{" "}
                    <span
                      className={`font-mono font-bold ${
                        tx.delta_qty > 0 ? "text-[var(--success)]" : "text-[var(--error)]"
                      }`}
                    >
                      {tx.delta_qty > 0 ? `+${tx.delta_qty}` : tx.delta_qty}
                    </span>
                  </div>
                  <div className="text-[10px] text-[var(--muted-foreground)]">
                    {formatDateTimeShort(tx.created_at)} · {tx.operator_name}
                  </div>
                  {tx.note && (
                    <div className="text-[10px] text-[var(--secondary-foreground)] break-words">
                      {tx.note}
                    </div>
                  )}
                </div>
                {!tx.is_reversed && tx.action !== "沖銷" && (
                  <button
                    type="button"
                    onClick={() => handleReverseTransaction(tx)}
                    className="shrink-0 inline-flex items-center gap-0.5 rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)] hover:text-[var(--error)]"
                  >
                    <RotateCcw className="h-2.5 w-2.5" />
                    沖銷
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 單據操作異動歷史 */}
      <DocumentAuditHistoryCard
        refType="reservation"
        refIds={groupItems.map((x) => x.id)}
        refreshKey={reservationRefreshSignal}
      />

      {/* 當前庫存量與生管製作進度（不足時警告色提醒） */}
      {liveStock && !r.is_voided && (() => {
        const siteQty =
          r.site_code === "JS1"
            ? liveStock.js1_qty
            : r.site_code === "JSH"
            ? liveStock.jsh_qty
            : liveStock.w3_qty;
        const isShort = r.remaining_qty > siteQty;
        return (
          <div
            className={`rounded-xl border p-3.5 space-y-2 ${
              isShort
                ? "border-[var(--error)] bg-red-50/70"
                : "border-[var(--border)] bg-[var(--card)]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--foreground)] truncate">
                現有庫存{isMulti ? `（${r.sku}）` : ""}
              </span>
              {isShort ? (
                <span className="shrink-0 font-bold text-[var(--error)]">
                  {SITE_LABELS[r.site_code]} 庫存不足（缺 {r.remaining_qty - siteQty}）
                </span>
              ) : (
                <span className="shrink-0 font-semibold text-[var(--success)]">庫存充足</span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
              <div className="rounded border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] py-1">
                JS1{" "}
                <strong className={liveStock.js1_qty < 0 ? "text-[var(--error)]" : ""}>
                  {liveStock.js1_qty}
                </strong>
              </div>
              <div className="rounded border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] py-1">
                JSH{" "}
                <strong className={liveStock.jsh_qty < 0 ? "text-[var(--error)]" : ""}>
                  {liveStock.jsh_qty}
                </strong>
              </div>
              <div className="rounded border border-[var(--site-w3-border)] bg-[var(--site-w3-bg)] py-1">
                倉庫{" "}
                <strong className={liveStock.w3_qty < 0 ? "text-[var(--error)]" : ""}>
                  {liveStock.w3_qty}
                </strong>
              </div>
            </div>
            <div className="border-t border-[var(--border)] pt-2 space-y-1">
              <div className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                生管製作進度
              </div>
              {skuSchedules.length === 0 ? (
                <div className="text-[11px] text-[var(--muted-foreground)]">目前無進行中排程</div>
              ) : (
                skuSchedules.map((sc) => (
                  <div
                    key={sc.id}
                    className="flex items-center justify-between gap-2 text-[11px] text-[var(--foreground)]"
                  >
                    <span className="truncate">
                      {sc.factory_code} {sc.ship_date} · {getScheduleStatusLabel(sc.status, sc.confirmed_by)}
                    </span>
                    <span className="font-mono font-bold shrink-0">
                      {sc.main_qty + sc.part_qty}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        );
      })()}

      {/* 單品項作廢資訊或操作鈕（多品項時改於上方各品項獨立操作） */}
      {!isMulti && (
        r.is_voided ? (
          <div className="rounded-xl border border-[var(--error)] bg-red-50/70 p-3.5 space-y-1.5">
            <div className="flex items-center gap-1.5 font-bold text-[var(--error)]">
              <Ban className="h-3.5 w-3.5" />
              此單已作廢
            </div>
            <div className="text-[var(--foreground)]">作廢人：{r.voided_by || "-"}</div>
            <div className="font-mono text-[11px] text-[var(--muted-foreground)]">
              作廢時間：{formatDateTimeShort(r.voided_at)}
            </div>
            <div className="text-[var(--foreground)]">原因：{r.void_reason || "-"}</div>
          </div>
        ) : !isKioskContext ? (
          <div className="space-y-2">
            {canReserve && r.remaining_qty > 0 && (
              <button
                type="button"
                onClick={() => openEditReservationModal(r)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-2 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)] flex items-center justify-center gap-1.5"
              >
                <Pencil className="h-3.5 w-3.5 text-[var(--primary)]" />
                修改預扣單
              </button>
            )}
            {canVoidDocs && r.remaining_qty > 0 && r.status !== "已出完" && (
              <button
                type="button"
                onClick={() => handleVoidReservation(r)}
                className="w-full rounded-lg border border-[var(--error)] bg-[var(--card)] px-3.5 py-2 text-xs font-semibold text-[var(--error)] hover:bg-red-50 flex items-center justify-center gap-1.5"
              >
                <Ban className="h-3.5 w-3.5" />
                作廢此單
              </button>
            )}
          </div>
        ) : null
      )}
    </div>
    );
  };

  const renderSkuInfoPanel = (
    sku: string,
    specSummary: string,
    unit: string,
    catalogObj: CatalogItem | null,
    invObj: ActiveInventoryItem | null
  ) => {
    const supplierNames = Array.from(
      new Set([
        ...suppliers.map((s) => s.name),
        ...(catalogObj?.default_supplier ? [catalogObj.default_supplier] : []),
        ...(invObj?.default_supplier ? [invObj.default_supplier] : []),
      ])
    );
    const skuDefaultSupplier = catalogObj?.default_supplier ?? invObj?.default_supplier ?? null;
    const skuNature = catalogObj?.nature ?? invObj?.nature ?? "";
    const skuAttribute = catalogObj?.attribute ?? invObj?.attribute ?? "";
    const skuMaterial = catalogObj?.material ?? invObj?.material ?? "";
    const isAccessory = skuAttribute === "配件" || skuNature === "配件";
    const showSupplierReorder = canOrderSupplier && isAccessory;
    const showScheduleReorder = canSchedule && !isAccessory;
    const isLowStock = Boolean(
      liveStock && liveStock.safety_stock > 0 && liveStock.available_qty < liveStock.safety_stock
    );

    return (
      <div className="space-y-3.5 text-xs">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="font-mono text-base font-bold text-[var(--foreground)]">{sku}</p>
              <p className="mt-0.5 text-[var(--secondary-foreground)]">{specSummary}</p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="rounded border border-[var(--border)] bg-[var(--secondary)] px-2 py-0.5 text-[11px]">
                {unit}
              </span>
              <button
                type="button"
                onClick={clearSelections}
                aria-label="取消選取"
                className="rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {catalogObj && (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-[var(--border)] pt-2.5">
              <div>
                <dt className="text-[var(--muted-foreground)]">性質 / 屬性</dt>
                <dd className="font-medium text-[var(--foreground)]">
                  {catalogObj.nature} {catalogObj.attribute && `/ ${catalogObj.attribute}`}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">材質</dt>
                <dd className="font-medium text-[var(--foreground)]">
                  {catalogObj.material || "-"}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">主體型式</dt>
                <dd className="font-medium text-[var(--foreground)]">
                  {catalogObj.form_type || "-"}
                  {catalogObj.rung_spacing ? `（間距 ${catalogObj.rung_spacing}）` : ""}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">槽體／底板</dt>
                <dd className="font-medium text-[var(--foreground)]">
                  {catalogObj.body_structure || "-"}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">蓋板配置</dt>
                <dd className="font-medium text-[var(--foreground)]">
                  {catalogObj.cover_option || "-"}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">表面處理</dt>
                <dd className="font-medium text-[var(--foreground)]">
                  {catalogObj.surface_treatment && catalogObj.surface_treatment !== "-"
                    ? catalogObj.surface_treatment
                    : "無／本色"}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">寬度 / 高度</dt>
                <dd className="font-medium text-[var(--foreground)]">
                  {[catalogObj.w1_label, catalogObj.w2_label, catalogObj.w3_label]
                    .filter(Boolean)
                    .join("×") || "-"}{" "}
                  {catalogObj.h_label && `/ ${catalogObj.h_label}`}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">厚度</dt>
                <dd className="font-medium text-[var(--foreground)]">
                  {catalogObj.body_thickness || "-"}
                </dd>
              </div>

              <div className="col-span-2 pt-1">
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="supplier-select" className="text-[var(--muted-foreground)]">
                    協力廠
                  </label>
                  {supplierSavedTip && (
                    <span className="text-[11px] font-medium text-[var(--success)]">
                      {supplierSavedTip}
                    </span>
                  )}
                </div>
                {canEditSupplier ? (
                  <select
                    id="supplier-select"
                    disabled={savingSupplier}
                    value={catalogObj.default_supplier || ""}
                    onChange={(e) => void handleSupplierChange(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs font-medium text-[var(--foreground)] disabled:opacity-50"
                  >
                    <option value="">-</option>
                    {supplierNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="font-medium text-[var(--foreground)]">
                    {catalogObj.default_supplier || "-"}
                  </div>
                )}
              </div>
            </dl>
          )}
        </div>

        {/* 廠房庫存卡片（即時連動 Supabase；若為線槽組合套件 A/A-，顯示單體組成與可配成套數） */}
        {(() => {
          const effectiveOrder = isPhoneDevice ? DEFAULT_SKU_DETAIL_ORDER : skuCardOrder;
          const isCustomOrder =
            !isPhoneDevice &&
            effectiveOrder.some((id, idx) => id !== DEFAULT_SKU_DETAIL_ORDER[idx]);
          const makeDragHandle = (cardId: SkuDetailCardId) =>
            isPhoneDevice ? null : (
              <button
                type="button"
                onPointerDown={(e) => startSkuCardDrag(cardId, e)}
                title="按住上下拖拉調整區塊順序"
                aria-label="拖拉調整區塊順序"
                className="hidden md:inline-flex items-center justify-center touch-none select-none cursor-grab active:cursor-grabbing rounded p-0.5 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)] shrink-0"
              >
                <GripVertical className="h-3.5 w-3.5" />
              </button>
            );
          const wrapCard = (cardId: SkuDetailCardId, node: React.ReactNode) => {
            if (!node) return null;
            const isDragging = draggingSkuCardId === cardId;
            return (
              <div
                key={cardId}
                data-sku-card-id={cardId}
                className={`rounded-xl transition-shadow ${
                  isDragging
                    ? "ring-2 ring-[var(--primary)]/50 shadow-lg opacity-90"
                    : ""
                }`}
              >
                {node}
              </div>
            );
          };

          const totalSkuSchedQty = skuSchedules.reduce(
            (sum, sc) => sum + (sc.main_qty || 0) + (sc.part_qty || 0),
            0
          );
          const pendingPoList = liveStock?.pending_pos ?? [];
          const totalPendingPoQty = pendingPoList.reduce(
            (sum, po) => sum + Math.max(0, (po.ordered_qty || 0) - (po.received_qty || 0)),
            0
          );

          const renderCardById = (cardId: SkuDetailCardId): React.ReactNode => {
            if (cardId === "stock") {
              return (
                <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 font-semibold text-[var(--foreground)]">
                      {makeDragHandle("stock")}
                      <span>{liveStock?.is_bom_kit ? "組合套件可配成套數" : "廠房庫存"}</span>
                    </span>
                    {liveStock && (
                      <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                        預扣 {liveStock.reserved_qty} · 可用{" "}
                        <strong
                          className={
                            liveStock.available_qty < 0
                              ? "text-[var(--error)]"
                              : "text-[var(--foreground)]"
                          }
                        >
                          {liveStock.available_qty}
                        </strong>
                      </span>
                    )}
                  </div>

                  {liveStock?.is_bom_kit && (liveStock.bom_components?.length ?? 0) > 0 && (
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 space-y-1.5 text-[11px]">
                      <div className="font-semibold text-[var(--primary)]">
                        單體庫存拆解（入出庫自動落地至以下單體，不直接記於本料號）
                      </div>
                      {liveStock.bom_components!.map((c) => (
                        <div
                          key={c.child_sku}
                          className="flex items-center justify-between gap-2 border-t border-[var(--border)]/60 pt-1.5"
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-bold text-[var(--foreground)]">
                              {c.child_sku}
                            </span>
                            <span className="ml-1.5 text-[10px] text-[var(--muted-foreground)]">
                              {c.component_role === "cover" ? "蓋板" : "槽體"} ×{c.qty_per_unit}
                            </span>
                            <div className="truncate text-[10px] text-[var(--muted-foreground)]">
                              {c.spec_summary}
                            </div>
                          </div>
                          <div className="shrink-0 text-right font-mono">
                            <div className="text-[var(--muted-foreground)]">
                              在庫{" "}
                              <strong className={(c.total_on_hand ?? 0) < 0 ? "text-[var(--error)]" : ""}>
                                {c.total_on_hand ?? 0}
                              </strong>
                            </div>
                            <div
                              className={
                                (c.available_qty ?? 0) < 0
                                  ? "font-bold text-[var(--error)]"
                                  : "font-bold text-[var(--success)]"
                              }
                            >
                              可用 {c.available_qty ?? 0}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="grid grid-cols-3 gap-2 text-center">
                    {activeSites.map((site) => {
                      const val = liveStock
                        ? liveStock.site_available_quantities?.[site.code] ??
                          liveStock.site_quantities?.[site.code] ??
                          (site.code === "JS1"
                            ? liveStock.js1_qty
                            : site.code === "JSH"
                            ? liveStock.jsh_qty
                            : site.code === "W3"
                            ? liveStock.w3_qty
                            : 0)
                        : invObj
                        ? invObj.site_available_quantities?.[site.code] ??
                          invObj.site_quantities?.[site.code] ??
                          (site.code === "JS1"
                            ? invObj.js1_qty
                            : site.code === "JSH"
                            ? invObj.jsh_qty
                            : site.code === "W3"
                            ? invObj.w3_qty
                            : 0)
                        : null;
                      return (
                        <div
                          key={site.code}
                          className={`rounded-lg border p-2 ${getSiteBadgeClass(site.code, activeSites)}`}
                        >
                          <div className="text-[11px] font-medium truncate">{site.name}</div>
                          <div
                            className={`mt-0.5 font-mono text-base font-bold ${
                              val !== null && val < 0 ? "text-[var(--error)]" : "text-[var(--foreground)]"
                            }`}
                          >
                            {val !== null ? val : "—"}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* 儲位/板料尺寸明細（板料顯示整板／餘料標籤並過濾已歸零餘料，點擊可直接帶入該尺寸異動） */}
                  {liveStock && liveStock.balances.length > 0 && (
                    <div className="space-y-1 border-t border-[var(--border)] pt-2">
                      {[...liveStock.balances]
                        .filter((b) => !(b.on_hand_qty === 0 && parseSheetSize(b.color_code)))
                        .sort((a, b) => {
                          const dimCmp = compareSheetSizeLabel(a.color_code || "", b.color_code || "");
                          if (dimCmp !== 0) return dimCmp;
                          return a.site_code.localeCompare(b.site_code);
                        })
                        .map((b) => {
                        const sheetDim = parseSheetSize(b.color_code);
                        const isStd = sheetDim ? isStandardSheetSize(sheetDim.label) : false;
                        return (
                          <div
                            key={b.id}
                            onClick={
                              sheetDim && (canStockTx || canTransfer)
                                ? () =>
                                    openStockActionModal(
                                      sku,
                                      specSummary,
                                      canStockTx ? "入庫" : "調撥",
                                      "",
                                      1,
                                      sheetDim.label
                                    )
                                : undefined
                            }
                            className={`flex items-center justify-between gap-2 text-[11px] text-[var(--secondary-foreground)] ${
                              sheetDim && (canStockTx || canTransfer)
                                ? "cursor-pointer rounded px-1 py-0.5 hover:bg-[var(--secondary)]"
                                : ""
                            }`}
                          >
                            <span className="flex items-center gap-1.5 min-w-0 truncate">
                              <span>{getSiteLabel(b.site_code, activeSites)}</span>
                              {sheetDim ? (
                                <span
                                  className={`shrink-0 rounded border px-1.5 py-0 font-mono text-[10px] font-bold ${
                                    isStd
                                      ? "border-teal-300 bg-teal-50 text-teal-800"
                                      : "border-amber-300 bg-amber-50 text-amber-900"
                                  }`}
                                >
                                  {isStd ? "整板" : "餘料"} {sheetDim.label}
                                </span>
                              ) : (
                                <span>
                                  · {b.stock_condition}
                                  {b.color_code !== "無" ? ` · ${b.color_code}` : ""}
                                </span>
                              )}
                              {b.storage_location ? (
                                <span className="truncate text-[var(--muted-foreground)]">
                                  ({b.storage_location})
                                </span>
                              ) : null}
                            </span>
                            <span className="shrink-0 font-mono font-bold text-[var(--foreground)]">
                              {b.on_hand_qty}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* 同產編特殊規格備註品提醒（獨立存放，不計入標準庫存） */}
                  {liveStock?.custom_variants && liveStock.custom_variants.length > 0 && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50/75 p-2 space-y-1">
                      <div className="text-[11px] font-bold text-amber-950">
                        倉庫另有同編特殊規格品（不計入標準庫存）
                      </div>
                      {liveStock.custom_variants.map((cv) => {
                        const siteSummary = activeSites
                          .filter((s) => (cv.site_quantities?.[s.code] ?? 0) > 0)
                          .map((s) => `${s.name} ${cv.site_quantities[s.code]}`)
                          .join(" · ");
                        return (
                          <div
                            key={cv.id}
                            className="flex items-center justify-between gap-2 text-[11px] text-amber-900"
                          >
                            <span className="truncate font-semibold">
                              備註：{cv.remark_label || cv.spec_summary}
                            </span>
                            <span className="shrink-0 font-mono font-bold">
                              {siteSummary || cv.total_qty} {cv.unit}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* 安全庫存快速設定 */}
                  <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-2">
                    <span className="text-[11px] text-[var(--muted-foreground)]">安全庫存</span>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        inputMode="numeric"
                        value={safetyDraft}
                        onFocus={(e) => e.currentTarget.select()}
                        onClick={(e) => e.currentTarget.select()}
                        onChange={(e) => setSafetyDraft(e.target.value.replace(/[^0-9]/g, ""))}
                        className="w-16 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-right font-mono text-xs"
                      />
                      <button
                        type="button"
                        disabled={savingSafety || !canStockTx}
                        onClick={() => void handleSaveSafetyStock(sku)}
                        className="rounded border border-[var(--border)] bg-[var(--secondary)] px-2 py-0.5 text-[11px] font-medium hover:bg-[var(--sidebar)] disabled:opacity-40"
                      >
                        儲存
                      </button>
                    </div>
                  </div>

                  {(canStockTx || canTransfer) && (
                    <button
                      type="button"
                      onClick={() =>
                        openStockActionModal(
                          sku,
                          specSummary,
                          canStockTx ? "入庫" : "調撥",
                          "",
                          1,
                          selectedInvItem?.sku === sku ? selectedInvItem.sheet_size || "" : ""
                        )
                      }
                      className="w-full rounded-lg bg-[var(--primary)] px-3 py-2 text-xs font-semibold text-[var(--primary-foreground)] flex items-center justify-center gap-1.5"
                    >
                      <ArrowRightLeft className="h-3.5 w-3.5" />
                      {canStockTx
                        ? canTransfer
                          ? "入庫 / 出貨 / 調撥 / 盤點"
                          : "入庫 / 出貨 / 盤點"
                        : "廠間調撥"}
                    </button>
                  )}

                  {/* 低庫存提醒 + 依品項屬性一鍵補貨（配件 → 協力廠下訂；主體／彎頭 → 加入生產排程） */}
                  {(showSupplierReorder || showScheduleReorder) && (
                    <div
                      className={`border-t border-[var(--border)] pt-2.5 space-y-1.5 ${
                        isLowStock ? "rounded-lg border border-amber-400/70 bg-amber-50/70 p-2 mt-1" : ""
                      }`}
                    >
                      {isLowStock && liveStock && (
                        <div className="flex items-center justify-between text-[11px] font-bold text-amber-800">
                          <span className="inline-flex items-center gap-1">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                            低於安全庫存（差 {liveStock.safety_stock - liveStock.available_qty} {unit}）
                          </span>
                        </div>
                      )}
                      {showSupplierReorder && (
                        <button
                          type="button"
                          onClick={() => {
                            setPoPrefillItem({
                              sku,
                              spec_summary: specSummary,
                              unit: unit || "支",
                              default_supplier: skuDefaultSupplier,
                              nonce: Date.now(),
                            });
                            setMobileSheetOpen(false);
                            setActiveTab("suppliers");
                          }}
                          className="w-full whitespace-nowrap inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--site-js1-text)] hover:bg-[var(--primary)] hover:text-[var(--primary-foreground)] transition-colors"
                        >
                          <Truck className="h-3.5 w-3.5 shrink-0" />
                          一鍵下訂協力廠
                        </button>
                      )}
                      {showScheduleReorder && (
                        <button
                          type="button"
                          onClick={() => {
                            setSchedPrefillItem({
                              sku,
                              spec_summary: specSummary,
                              nature: skuNature,
                              attribute: skuAttribute,
                              material: skuMaterial,
                              unit: unit || "支",
                              nonce: Date.now(),
                            });
                            setMobileSheetOpen(false);
                            setActiveTab("schedules");
                          }}
                          className="w-full whitespace-nowrap inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--site-jsh-text)] hover:bg-[var(--primary)] hover:border-[var(--primary)] hover:text-[var(--primary-foreground)] transition-colors"
                        >
                          <Factory className="h-3.5 w-3.5 shrink-0" />
                          一鍵加入排程
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            }

            if (cardId === "schedules") {
              if (!canViewSchedules || skuSchedules.length === 0) return null;
              return (
                <div
                  ref={skuSchedulesCardRef}
                  className={`rounded-xl border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] p-3.5 space-y-1.5 transition-all ${
                    skuScheduleHighlight ? "ring-2 ring-[var(--primary)] shadow-md" : ""
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 font-semibold text-[var(--site-js1-text)]">
                      {makeDragHandle("schedules")}
                      <span>排程製作</span>
                    </span>
                    <span className="font-mono text-[11px] font-bold text-[var(--primary)]">
                      {skuSchedules.length} 單 · +{totalSkuSchedQty} {unit}
                    </span>
                  </div>
                  {skuSchedules.map((sc) => (
                    <button
                      key={sc.id}
                      type="button"
                      onClick={() => {
                        setPreviewSchedule(sc);
                        if (sc.bom_sibling_skus && sc.bom_sibling_skus.length > 0) {
                          setLinkedHighlightSkus(sc.bom_sibling_skus);
                        } else {
                          setLinkedHighlightSkus([sc.sku || sku]);
                        }
                      }}
                      className="w-full flex items-center justify-between gap-2 rounded-lg border border-transparent bg-[var(--card)]/75 px-2.5 py-1.5 text-left text-[11px] text-[var(--foreground)] hover:border-[var(--primary)] hover:bg-[var(--card)] transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="truncate font-semibold">
                            {sc.factory_code} {sc.ship_date} · {sc.customer_name}
                          </span>
                          {sc.bom_kit_sku && (
                            <span className="shrink-0 rounded border border-amber-400/80 bg-amber-50 px-1 py-0 font-mono text-[9.5px] font-bold text-amber-900">
                              套件 {sc.bom_kit_sku}
                            </span>
                          )}
                        </div>
                        <div className="truncate font-mono text-[10px] text-[var(--muted-foreground)]">
                          {sc.shanghua_mo_no || "待補單號"} · {getScheduleStatusLabel(sc.status, sc.confirmed_by)}
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-0.5 font-mono font-bold shrink-0">
                        {sc.main_qty + sc.part_qty}
                        <ChevronRight className="h-3 w-3 text-[var(--muted-foreground)]" />
                      </span>
                    </button>
                  ))}
                </div>
              );
            }

            if (cardId === "supplier_pos") {
              if (!canViewSuppliers || pendingPoList.length === 0) return null;
              return (
                <div
                  ref={skuSupplierPoCardRef}
                  className={`rounded-xl border border-[var(--site-w3-border)] bg-[var(--site-w3-bg)] p-3.5 space-y-1.5 transition-all ${
                    skuScheduleHighlight ? "ring-2 ring-[var(--primary)] shadow-md" : ""
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 font-semibold text-[var(--site-w3-text)]">
                      {makeDragHandle("supplier_pos")}
                      <span>協力廠排單</span>
                    </span>
                    <span className="font-mono text-[11px] font-bold text-[var(--site-w3-text)]">
                      {pendingPoList.length} 單 · +{totalPendingPoQty}
                    </span>
                  </div>
                  {pendingPoList.map((po) => (
                    <div
                      key={po.id}
                      className="flex items-center justify-between gap-2 text-[11px] text-[var(--foreground)]"
                    >
                      <span className="truncate">
                        {po.supplier_name} · {po.po_no}（{po.due_date}）
                      </span>
                      <span className="font-mono font-bold shrink-0">
                        +{Math.max(0, po.ordered_qty - po.received_qty)}
                      </span>
                    </div>
                  ))}
                </div>
              );
            }

            if (cardId === "reservations") {
              if (
                !(canViewReservations || canViewKiosk) ||
                !liveStock?.reservations ||
                liveStock.reservations.length === 0
              ) {
                return null;
              }
              return (
                <div
                  ref={skuReservationsCardRef}
                  className={`rounded-xl border bg-[var(--card)] p-3.5 space-y-2 transition-all ${
                    skuReservationHighlight
                      ? "border-amber-400 ring-2 ring-amber-500 shadow-md"
                      : "border-[var(--border)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 font-semibold text-[var(--foreground)]">
                      {makeDragHandle("reservations")}
                      <span>進行中預扣</span>
                    </span>
                    <span className="font-mono text-[11px] font-bold text-[var(--warning)]">
                      {liveStock.reservations.length} 單 · 共 {liveStock.reserved_qty} {unit}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {liveStock.reservations.map((resItem) => (
                      <button
                        key={resItem.id}
                        type="button"
                        onClick={() => {
                          setPreviewReservation({ item: resItem, specSummary, unit });
                          if (resItem.bom_sibling_skus && resItem.bom_sibling_skus.length > 0) {
                            setLinkedHighlightSkus(resItem.bom_sibling_skus);
                          } else {
                            setLinkedHighlightSkus([resItem.sku || sku]);
                          }
                        }}
                        className="w-full flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-left hover:border-amber-500 hover:bg-amber-50/40 transition-colors"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-semibold text-[var(--foreground)] truncate">
                              {resItem.customer_project}
                              {resItem.mo_no ? ` · ${resItem.mo_no}` : ""}
                            </span>
                            {resItem.bom_kit_sku && (
                              <span className="shrink-0 rounded border border-amber-400/80 bg-amber-50 px-1 py-0 font-mono text-[9.5px] font-bold text-amber-900">
                                套件 {resItem.bom_kit_sku}
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-[var(--muted-foreground)]">
                            出貨廠區：{SITE_LABELS[resItem.site_code] || getSiteLabel(resItem.site_code, activeSites)} · {resItem.due_date}
                          </div>
                        </div>
                        <div className="shrink-0 flex items-center gap-1 font-mono font-bold text-[var(--warning)]">
                          <span>剩 {resItem.remaining_qty}</span>
                          <ChevronRight className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              );
            }

            if (cardId === "plan") {
              return isAccessory ? (
                <SkuRecurringPoCard
                  sku={sku}
                  unit={unit || "支"}
                  defaultSupplier={skuDefaultSupplier}
                  supplierNames={supplierNames}
                  canOrderSupplier={canOrderSupplier}
                  dragHandle={makeDragHandle("plan")}
                />
              ) : (
                <SkuStockPlanCard
                  sku={sku}
                  unit={unit || "支"}
                  sites={activeSites}
                  canStockPlan={canStockPlan}
                  dragHandle={makeDragHandle("plan")}
                />
              );
            }

            if (cardId === "transactions") {
              if (skuTransactions.length === 0) return null;
              return (
                <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3.5 space-y-2">
                  <div className="inline-flex items-center gap-1 font-semibold text-[var(--foreground)]">
                    {makeDragHandle("transactions")}
                    <span>近期異動</span>
                  </div>
                  <div className="space-y-1.5">
                    {skuTransactions.map((tx) => (
                      <div
                        key={tx.id}
                        className="flex items-start justify-between gap-2 border-t border-[var(--border)] pt-1.5 first:border-0 first:pt-0 text-[11px]"
                      >
                        <div className={`min-w-0 ${tx.is_reversed ? "doc-voided" : ""}`}>
                          <div className="font-medium text-[var(--foreground)]">
                            {SITE_LABELS[tx.site_code]} · {tx.action}{" "}
                            <span
                              className={`font-mono font-bold ${
                                tx.delta_qty > 0 ? "text-[var(--success)]" : "text-[var(--error)]"
                              }`}
                            >
                              {tx.delta_qty > 0 ? `+${tx.delta_qty}` : tx.delta_qty}
                            </span>
                          </div>
                          <div className="truncate text-[10px] text-[var(--muted-foreground)]">
                            {formatDateTimeShort(tx.created_at)} · {tx.operator_name}
                            {tx.note ? ` · ${tx.note}` : ""}
                          </div>
                        </div>
                        {canReverseTx && !tx.is_reversed && tx.action !== "沖銷" && (
                          <button
                            type="button"
                            onClick={() => void handleReverseTransaction(tx)}
                            title="沖銷此筆異動"
                            className="shrink-0 inline-flex items-center gap-0.5 rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)] hover:text-[var(--error)]"
                          >
                            <RotateCcw className="h-2.5 w-2.5" />
                            沖銷
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            }

            return null;
          };

          return (
            <>
              {effectiveOrder.map((cardId) => wrapCard(cardId, renderCardById(cardId)))}
              {isCustomOrder && (
                <div className="hidden md:flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setSkuCardOrder([...DEFAULT_SKU_DETAIL_ORDER]);
                      try {
                        window.localStorage.removeItem(skuCardOrderStorageKey);
                      } catch {
                        // ignore
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)] transition-colors"
                  >
                    <RotateCcw className="h-3 w-3" />
                    恢復預設卡片順序
                  </button>
                </div>
              )}
            </>
          );
        })()}

        <button
          type="button"
          onClick={openCommsModal}
          className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-2.5 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)] transition-colors flex items-center justify-center gap-1.5"
        >
          <MessageSquare className="h-3.5 w-3.5 text-[var(--primary)]" />
          @同事通聯
        </button>
      </div>
    );
  };

  const renderScheduleInfoPanel = (
    s: ProductionScheduleItem,
    groupItems?: ProductionScheduleItem[]
  ) => {
    const items =
      groupItems && groupItems.length > 0 && groupItems.some((x) => x.id === s.id)
        ? groupItems
        : [s];
    const allVoided = items.every((x) => x.is_voided);
    const anyVoidedItem = items.find((x) => x.is_voided) ?? null;
    const anyShipped = items.some((x) => !x.is_voided && x.shipping_status === "shipped");
    const anyDispatched = items.some((x) => !x.is_voided && x.shipping_status === "dispatched");
    const isLockedByShipping = anyShipped || anyDispatched;
    const issueItems = items.filter((x) => x.has_issue && !x.is_voided);
    const factories = Array.from(new Set(items.map((x) => x.factory_code)));
    const projectName =
      items.map((x) => parseScheduleSpecMeta(x.spec_note, x.spec_summary).projectName).find(Boolean) ||
      "";
    const extraNotes = Array.from(
      new Set(
        items
          .map((x) => parseScheduleSpecMeta(x.spec_note, x.spec_summary).extraNote)
          .filter(Boolean)
      )
    );
    const straightItems = items.filter((x) => !isElbowScheduleItem(x));
    const elbowItems = items.filter((x) => isElbowScheduleItem(x));

    const summarizeConfirm = (list: ProductionScheduleItem[]) => {
      if (list.length === 0) return null;
      const confirmed = list.filter((x) => Boolean(x.confirmed_by));
      if (confirmed.length === 0) return { done: false, text: "待接單" };
      const latest = confirmed[confirmed.length - 1];
      return {
        done: confirmed.length === list.length,
        text: `${latest.confirmed_by}${latest.confirmed_at ? ` ${formatDateTimeShort(latest.confirmed_at)}` : ""}`,
      };
    };

    const straightConfirm = summarizeConfirm(straightItems);
    const elbowConfirm = summarizeConfirm(elbowItems);

    return (
      <div className="space-y-3 text-xs">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3.5 space-y-3">
          {/* 第一層：左（公司名/工程名稱、製造單號）｜ 右（下單日期、預交日期） */}
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className={`min-w-0 flex-1 space-y-0.5 ${allVoided ? "doc-voided" : ""}`}>
                <div className="flex items-baseline gap-1 min-w-0">
                  <span className="shrink-0 text-[11px] text-[var(--muted-foreground)]">公司名：</span>
                  <span className="text-sm font-bold text-[var(--foreground)] break-words">
                    {s.customer_name}
                  </span>
                </div>
                {projectName && (
                  <div className="flex items-baseline gap-1 min-w-0">
                    <span className="shrink-0 text-[11px] text-[var(--muted-foreground)]">工程名稱：</span>
                    <span className="text-xs font-medium text-[var(--foreground)] break-words">
                      {projectName}
                    </span>
                  </div>
                )}
              </div>
              <div className="shrink-0 flex items-start gap-1.5 text-right">
                <div>
                  <div className="text-[10px] text-[var(--muted-foreground)]">下單日期</div>
                  <div className="font-mono text-[11px] font-semibold text-[var(--foreground)] whitespace-nowrap">
                    {formatDateYmd(s.created_at)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedSchedule(null);
                    setSelectedScheduleGroup([]);
                    setMobileSheetOpen(false);
                  }}
                  aria-label="取消選取"
                  className="hidden md:inline-flex rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex items-start justify-between gap-2">
              <div className={`min-w-0 ${allVoided ? "doc-voided" : ""}`}>
                <div className="text-[10px] text-[var(--muted-foreground)]">製造單號</div>
                <div className="font-mono text-xs font-bold text-[var(--foreground)] break-all">
                  {s.shanghua_mo_no || "待補單號"}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-[10px] text-[var(--muted-foreground)]">預交日期</div>
                <div className="font-mono text-xs font-bold text-[var(--foreground)] whitespace-nowrap">
                  {s.ship_date}
                </div>
                {s.original_ship_date && (
                  <div className="font-mono text-[10px] text-[var(--error)] whitespace-nowrap">
                    原 {s.original_ship_date}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 第二層：生產廠區 ｜ 接單狀態（直式 / 彎頭） */}
          <div className="grid grid-cols-2 gap-2.5 border-t border-[var(--border)] pt-2.5">
            <div>
              <div className="text-[10px] text-[var(--muted-foreground)]">生產廠區</div>
              <div className="mt-0.5 font-mono text-xs font-bold text-[var(--foreground)]">
                {factories.join(" / ")}
              </div>
            </div>
            <div className="text-right">
              <div className="text-[10px] text-[var(--muted-foreground)]">接單狀態</div>
              <div className="mt-0.5 space-y-0.5 text-[11px]">
                {straightConfirm && (
                  <div className="truncate">
                    <span className="text-[var(--muted-foreground)]">直式：</span>
                    <span
                      className={
                        straightConfirm.done
                          ? "font-semibold text-[var(--success)]"
                          : "font-medium text-[var(--muted-foreground)]"
                      }
                    >
                      {straightConfirm.text}
                    </span>
                  </div>
                )}
                {elbowConfirm && (
                  <div className="truncate">
                    <span className="text-[var(--muted-foreground)]">彎頭：</span>
                    <span
                      className={
                        elbowConfirm.done
                          ? "font-semibold text-[var(--success)]"
                          : "font-medium text-[var(--muted-foreground)]"
                      }
                    >
                      {elbowConfirm.text}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 第三層：規格與進度（排版 A：上排完整規格不擠壓、下排左數量進度＋右操作按鈕，穩定兩排內顯示） */}
          <div className="border-t border-[var(--border)] pt-2.5 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--muted-foreground)]">
              <span>規格與進度</span>
              <span className="font-mono text-[10px]">共 {items.length} 項</span>
            </div>
            <div className="divide-y divide-[var(--border)]/60 rounded-lg border border-[var(--border)] bg-[var(--background)]">
              {items.map((it, idx) => {
                const { cleanSpec } = parseScheduleSpecMeta(it.spec_note, it.spec_summary);
                const itemShipped = it.shipping_status === "shipped";
                const itemDispatched = it.shipping_status === "dispatched";
                const itemLocked = itemShipped || itemDispatched;
                const canOperate = !it.is_voided && !itemLocked && canOperateScheduleItem(it);
                const nextStep = getNextScheduleStep(it.status, it.confirmed_by);
                const prevStep = getPrevScheduleStep(it.status, it.confirmed_by);
                const done = isScheduleCompleted(it.status);
                return (
                  <div
                    key={it.id}
                    className={`px-2.5 py-2 space-y-1.5 ${it.is_voided ? "doc-voided" : ""}`}
                  >
                    {/* 第 1 排：完整產品規格（吃滿全寬，輕鬆 1~2 行顯示） */}
                    <div className="leading-snug text-[11px] text-[var(--foreground)] break-words">
                      <span className="font-mono font-bold text-[var(--muted-foreground)] mr-1">
                        {idx + 1}.
                      </span>
                      {factories.length > 1 && (
                        <span className="mr-1 rounded border border-[var(--border)] bg-[var(--card)] px-1 py-0.5 font-mono text-[9px] font-bold">
                          {it.factory_code}
                        </span>
                      )}
                      <span className="font-semibold">{cleanSpec || "-"}</span>
                    </div>

                    {/* 第 2 排：左（數量 · 狀態）｜ 右（推進 / 退回 / 異常回報） */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 whitespace-nowrap">
                        <span className="font-mono tabular-nums text-xs font-bold text-[var(--foreground)]">
                          {it.main_qty + it.part_qty} {it.unit || "支"}
                        </span>
                        {(() => {
                          const st = getScheduleDisplayStatusBadge({
                            status: it.status,
                            confirmedBy: it.confirmed_by,
                            shippingStatus: it.shipping_status,
                            isVoided: it.is_voided,
                            shippedLabel: "已出貨結單",
                          });
                          return (
                            <span
                              className={`inline-flex items-center justify-center rounded-md border px-2 py-0.5 text-[10.5px] font-bold leading-tight whitespace-nowrap ${st.badgeClass}`}
                            >
                              {st.label}
                            </span>
                          );
                        })()}
                      </div>
                      {itemLocked && !it.is_voided ? (
                        <span className="shrink-0 whitespace-nowrap rounded border border-[var(--border)] bg-[var(--secondary)] px-2 py-0.5 text-[10px] font-semibold text-[var(--muted-foreground)]">
                          {itemShipped ? "已結單鎖定" : "已派單鎖定"}
                        </span>
                      ) : canOperate && (
                        <div className="flex flex-wrap items-center justify-end gap-1">
                          {nextStep && (
                            <button
                              type="button"
                              onClick={() => {
                                if (nextStep.action === "confirm") {
                                  void handleQuickSchedulePatch(it, {
                                    action: "confirm",
                                    operator_name: currentUserName,
                                  });
                                } else {
                                  void handleQuickSchedulePatch(it, {
                                    action: "report",
                                    status: nextStep.dbStatus,
                                    ...(nextStep.dbStatus === "已完成"
                                      ? { produced_main_qty: it.main_qty, produced_part_qty: it.part_qty }
                                      : {}),
                                  });
                                }
                              }}
                              className={`whitespace-nowrap rounded px-2 py-0.5 text-[10px] font-bold transition-colors ${nextStep.buttonClass}`}
                            >
                              {nextStep.label}
                            </button>
                          )}
                          {prevStep &&
                            it.shipping_status !== "shipped" &&
                            it.shipping_status !== "dispatched" && (
                            <button
                              type="button"
                              title={`退回上一步：${prevStep.label}`}
                              onClick={() =>
                                void handleQuickSchedulePatch(it, {
                                  action: "report",
                                  status: prevStep.dbStatus,
                                })
                              }
                              className="whitespace-nowrap inline-flex items-center gap-0.5 rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)]"
                            >
                              <RotateCcw className="h-2.5 w-2.5" />
                              退回
                            </button>
                          )}
                          {!done && (
                            <button
                              type="button"
                              onClick={() => handleReportScheduleIssue(it)}
                              className="whitespace-nowrap inline-flex items-center gap-0.5 rounded border border-[var(--error)]/70 bg-[var(--card)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--error)] hover:bg-red-50"
                            >
                              <AlertTriangle className="h-2.5 w-2.5" />
                              異常回報
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            {extraNotes.length > 0 && (
              <div className="rounded-lg bg-[var(--background)] px-2.5 py-1.5 text-[11px] text-[var(--secondary-foreground)]">
                備註：{extraNotes.join("｜")}
              </div>
            )}
          </div>

          {/* 補單自動入庫結單 / 原單 ↔ 借調補單雙向連動卡片 */}
          {items.some((x) => x.shipping_status === "closed_restock") && (
            <div className="rounded-lg border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--success)]">
              {items.some((x) => x.order_purpose === "repay_customer" || Boolean(x.borrowed_from_schedule_id))
                ? "已完工歸還原客戶訂單（自動結單並消除原單黃標）"
                : "已完工並自動入庫廠房庫存（結單）"}
            </div>
          )}

          {/* (A) 原被借調客戶單 → 顯示借調黃標 ＋ 所有關聯補單即時進度與一鍵跳轉 */}
          {(() => {
            const totalBorrowed = items.reduce((sum, x) => sum + Math.max(0, x.borrowed_qty ?? 0), 0);
            const repays = borrowLinks.repayItems;
            if (totalBorrowed <= 0 && repays.length === 0) return null;
            return (
              <div
                className={`rounded-xl border p-2.5 space-y-2 ${
                  totalBorrowed > 0
                    ? "border-amber-400 bg-amber-50/90"
                    : "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)]/60"
                }`}
              >
                <div
                  className={`flex items-center gap-1.5 text-[11px] font-bold ${
                    totalBorrowed > 0 ? "text-amber-900" : "text-[var(--success)]"
                  }`}
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {totalBorrowed > 0
                      ? `已被現場借調 ${totalBorrowed} 件（補單製作中，尚未歸還）`
                      : "借調品項已由補單完工歸還"}
                  </span>
                </div>

                {repays.length > 0 && (
                  <div className="space-y-1.5">
                    {repays.map((rp) => {
                      const rpDone = !rp.is_voided && isScheduleCompleted(rp.status);
                      const { cleanSpec: rpSpec } = parseScheduleSpecMeta(rp.spec_note, rp.spec_summary);
                      return (
                        <div
                          key={rp.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-amber-300/70 bg-[var(--card)] px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-semibold text-[var(--foreground)]">
                              補單：{rpSpec || rp.sku || "-"}
                            </div>
                            <div className="font-mono text-[10px] text-[var(--muted-foreground)]">
                              {rp.factory_code} · 預交 {rp.ship_date} ·{" "}
                              <strong className="text-[var(--foreground)]">
                                {rp.main_qty + rp.part_qty} {rp.unit || "支"}
                              </strong>{" "}
                              ·{" "}
                              <span
                                className={`font-sans font-bold ${
                                  rp.is_voided
                                    ? "text-[var(--muted-foreground)]"
                                    : rpDone
                                    ? "text-[var(--success)]"
                                    : getScheduleStatusTextClass(rp.status, rp.confirmed_by)
                                }`}
                              >
                                {rp.is_voided
                                  ? "已作廢"
                                  : rpDone
                                  ? "已完工歸還"
                                  : getScheduleStatusLabel(rp.status, rp.confirmed_by)}
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => jumpToLinkedSchedule(rp)}
                            className="shrink-0 whitespace-nowrap inline-flex items-center gap-0.5 rounded-md border border-[var(--primary)]/40 bg-[var(--site-js1-bg)] px-2 py-1 text-[10px] font-bold text-[var(--site-js1-text)] hover:opacity-90"
                          >
                            查看補單
                            <ExternalLink className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}

          {/* (B) 借調補還製單 → 顯示綁定的「原被借調客戶單」與一鍵跳回 */}
          {borrowLinks.sourceItems.length > 0 && (
            <div className="rounded-xl border border-amber-400/80 bg-amber-50/75 p-2.5 space-y-1.5">
              <div className="text-[11px] font-bold text-amber-900">
                借調補還對象（綁定原客戶訂單）
              </div>
              {borrowLinks.sourceItems.map((src) => {
                const srcShipLabel =
                  src.shipping_status === "shipped"
                    ? "已出貨結單"
                    : src.shipping_status === "dispatched"
                    ? `外務已派單(${src.assigned_driver || "外務"})`
                    : isScheduleCompleted(src.status)
                    ? `待出貨(${normalizeDeliveryMethod(src.delivery_method)})`
                    : getScheduleStatusLabel(src.status, src.confirmed_by);
                return (
                  <div
                    key={src.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-amber-300/70 bg-[var(--card)] px-2.5 py-1.5 text-[11px]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-bold text-[var(--foreground)]">
                        {src.customer_name}
                        {src.shanghua_mo_no ? ` · ${src.shanghua_mo_no}` : ""}
                      </div>
                      <div className="font-mono text-[10px] text-[var(--muted-foreground)]">
                        {src.factory_code} · 原交期 {src.ship_date} ·{" "}
                        <span className="font-sans font-semibold text-[var(--foreground)]">
                          {srcShipLabel}
                        </span>
                        {(src.borrowed_qty ?? 0) > 0 && (
                          <span className="ml-1 font-sans font-bold text-amber-800">
                            (尚欠 {src.borrowed_qty})
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => jumpToLinkedSchedule(src)}
                      className="shrink-0 whitespace-nowrap inline-flex items-center gap-0.5 rounded-md border border-[var(--primary)]/40 bg-[var(--site-js1-bg)] px-2 py-1 text-[10px] font-bold text-[var(--site-js1-text)] hover:opacity-90"
                    >
                      跳回原單
                      <ExternalLink className="h-2.5 w-2.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* 已出貨結單 / 外務已派單鎖定提示 */}
          {!allVoided && isLockedByShipping && (
            <div className="rounded-lg border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-2.5 py-2 text-[11px] font-semibold text-[var(--site-jsh-text)]">
              {anyShipped
                ? "🔒 此製單已完成出貨／取貨結單並鎖定，不可再修改、退回或作廢（如需更動請先至對應出貨頁面執行「撤銷出貨」）。"
                : "🔒 此製單已派單外務配送中，已鎖定不可修改、退回或作廢（如需更動請先於「外務配送」退回未派單）。"}
            </div>
          )}

          {/* 第四層：配送方式（組長看板或已出貨／已派單鎖定時唯讀；生管週排程可同步切換） */}
          {!allVoided && (() => {
            const canEditDelivery =
              !isLockedByShipping &&
              scheduleSubTab !== "leader" &&
              (isAdminAccount || canSchedule);
            const currentMethod = normalizeDeliveryMethod(s.delivery_method);
            return (
              <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                    配送 / 用途分流
                  </span>
                  {!canEditDelivery && (
                    <span className="rounded-md border border-[var(--border)] bg-[var(--secondary)] px-2 py-0.5 text-xs font-bold text-[var(--foreground)]">
                      {currentMethod}
                    </span>
                  )}
                </div>
                {canEditDelivery && (
                  <div className="grid grid-cols-2 gap-1.5">
                    {ACTIVE_DELIVERY_METHODS.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() =>
                          void handleQuickSchedulePatch(
                            s,
                            { action: "update", delivery_method: m },
                            items
                          )
                        }
                        className={`whitespace-nowrap rounded-lg border py-1.5 text-xs font-bold transition-colors ${
                          currentMethod === m
                            ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                            : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        {/* 異常紀錄卡片 */}
        {issueItems.length > 0 && (
          <div className="rounded-xl border border-[var(--error)] bg-red-50/80 p-3.5 space-y-2">
            <div className="font-bold text-[var(--error)]">現場異常回報</div>
            <div className="space-y-1">
              {issueItems.map((it) => (
                <div key={it.id} className="text-[var(--foreground)]">
                  {it.issue_note || "未填寫說明"}
                </div>
              ))}
            </div>
            {!isLockedByShipping && (isAdminAccount || canSchedule || canConfirmMo) && (
              <button
                type="button"
                onClick={() =>
                  void handleQuickSchedulePatch(
                    issueItems[0],
                    {
                      action: "report",
                      has_issue: false,
                      issue_note: "",
                    },
                    issueItems
                  )
                }
                className="rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-semibold"
              >
                解除異常標記
              </button>
            )}
          </div>
        )}

        {/* 操作異動歷史（PC/平板右側欄、手機浮窗統一呈現） */}
        <DocumentAuditHistoryCard
          refType="schedule"
          refIds={items.map((it) => it.id)}
          refreshKey={scheduleRefreshSignal}
        />

        {/* 作廢紀錄或底部操作鈕 */}
        {allVoided && anyVoidedItem ? (
          <div className="rounded-xl border border-[var(--error)] bg-red-50/70 p-3.5 space-y-1.5">
            <div className="flex items-center gap-1.5 font-bold text-[var(--error)]">
              <Ban className="h-3.5 w-3.5" />
              此單已作廢
            </div>
            <div className="text-[var(--foreground)]">作廢人：{anyVoidedItem.voided_by || "-"}</div>
            <div className="font-mono text-[11px] text-[var(--muted-foreground)]">
              作廢時間：{formatDateTimeShort(anyVoidedItem.voided_at)}
            </div>
            <div className="text-[var(--foreground)]">原因：{anyVoidedItem.void_reason || "-"}</div>
          </div>
        ) : isLockedByShipping ? null : (
          <div className="space-y-2">
            {canSchedule && (
              <button
                type="button"
                onClick={() => openEditScheduleModal(s)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-2 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)] flex items-center justify-center gap-1.5"
              >
                <Pencil className="h-3.5 w-3.5 text-[var(--primary)]" />
                修改 / 改期
              </button>
            )}
            {canVoidDocs && (
              <button
                type="button"
                onClick={() => handleVoidSchedule(s, items)}
                className="w-full rounded-lg border border-[var(--error)] bg-[var(--card)] px-3.5 py-2 text-xs font-semibold text-[var(--error)] hover:bg-red-50 flex items-center justify-center gap-1.5"
              >
                <Ban className="h-3.5 w-3.5" />
                作廢此單
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderPoInfoPanel = (po: PurchaseOrderItem) => {
    const groupItems =
      selectedPoGroup.length > 0 && selectedPoGroup.some((x) => x.id === po.id)
        ? selectedPoGroup
        : [po];
    const isMulti = groupItems.length > 1;
    const activeItems = groupItems.filter((x) => !x.is_voided);
    const allVoided = groupItems.every((x) => x.is_voided);
    const allClosed =
      activeItems.length > 0 &&
      activeItems.every((x) => x.is_closed || x.received_qty >= x.ordered_qty);
    const allConfirmed =
      activeItems.length > 0 && activeItems.every((x) => x.is_confirmed || x.is_closed);
    const anyVoidedItem = groupItems.find((x) => x.is_voided) ?? null;

    let latestDeliveredIso: string | null = null;
    for (const it of activeItems) {
      const recAt = it.last_received_info?.received_at || null;
      if (recAt && (!latestDeliveredIso || recAt > latestDeliveredIso)) {
        latestDeliveredIso = recAt;
      }
    }
    const deliveredDateText = allClosed
      ? formatDateYmd(latestDeliveredIso || po.due_date)
      : "-";
    const hasUrgent = activeItems.some((x) => x.order_type === "急件下訂");
    const orderTypeLabel = hasUrgent || po.order_type === "急件下訂" ? "急件下訂" : "一般庫存";
    const displayPoNo = extractBasePoNo(po.po_no);
    const canReceivePo = canStockTx || canOrderSupplier;

    return (
      <div className="space-y-3.5 text-xs">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className={`flex items-center gap-1.5 flex-wrap ${allVoided ? "doc-voided" : ""}`}>
                <span className="text-[11px] text-[var(--muted-foreground)]">訂單編號</span>
                <span className="font-mono text-sm font-bold text-[var(--foreground)]">
                  {displayPoNo}
                </span>
                {isMulti && (
                  <span className="rounded border border-[var(--primary)]/30 bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-js1-text)]">
                    共 {groupItems.length} 項
                  </span>
                )}
              </div>
              {!isMulti && (
                <>
                  <p className={`mt-1 text-xs font-semibold text-[var(--foreground)] break-words ${po.is_voided ? "doc-voided" : ""}`}>
                    {po.spec_summary || po.sku}
                  </p>
                  <p className={`mt-0.5 font-mono text-[11px] text-[var(--muted-foreground)] ${po.is_voided ? "doc-voided" : ""}`}>
                    {po.sku}
                  </p>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedPo(null);
                setSelectedPoGroup([]);
                setMobileSheetOpen(false);
              }}
              aria-label="取消選取"
              className="hidden md:inline-flex rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--muted-foreground)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* 三個完整日期：下單日期 / 預計交期 / 交貨完成日 */}
          <div className="grid grid-cols-3 gap-1.5 border-t border-[var(--border)] pt-2.5 text-center">
            <div className="rounded-lg bg-[var(--background)] px-1.5 py-1.5">
              <div className="text-[10px] text-[var(--muted-foreground)]">下單日期</div>
              <div className="mt-0.5 font-mono text-[11px] font-semibold text-[var(--foreground)]">
                {formatDateYmd(po.order_date || po.created_at)}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--background)] px-1.5 py-1.5">
              <div className="text-[10px] text-[var(--muted-foreground)]">預計交期</div>
              <div className="mt-0.5 font-mono text-[11px] font-semibold text-[var(--foreground)]">
                {po.due_date}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--background)] px-1.5 py-1.5">
              <div className="text-[10px] text-[var(--muted-foreground)]">交貨完成日</div>
              <div
                className={`mt-0.5 font-mono text-[11px] font-bold ${
                  allClosed ? "text-[var(--success)]" : "text-[var(--muted-foreground)]"
                }`}
              >
                {deliveredDateText}
              </div>
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-[var(--border)] pt-2.5">
            <div>
              <dt className="text-[var(--muted-foreground)]">協力廠</dt>
              <dd className="font-bold text-[var(--foreground)]">{po.supplier_name}</dd>
            </div>
            <div>
              <dt className="text-[var(--muted-foreground)]">狀態 / 類型</dt>
              <dd className="flex items-center gap-1.5">
                <span
                  className={`font-bold ${
                    orderTypeLabel === "急件下訂"
                      ? "text-[var(--error)]"
                      : "text-[var(--muted-foreground)]"
                  }`}
                >
                  {orderTypeLabel}
                </span>
                <span
                  className={`font-bold ${
                    allVoided
                      ? "text-[var(--muted-foreground)]"
                      : allClosed
                      ? "text-[var(--success)]"
                      : allConfirmed
                      ? "text-[var(--primary)]"
                      : "text-[var(--muted-foreground)]"
                  }`}
                >
                  {allVoided
                    ? "已作廢"
                    : allClosed
                    ? "交貨完成"
                    : allConfirmed
                    ? "已接單"
                    : "待確認"}
                </span>
              </dd>
            </div>
            {!isMulti && (
              <div className="col-span-2 flex items-center justify-between border-t border-[var(--border)]/60 pt-2">
                <dt className="text-[var(--muted-foreground)]">已交 / 總訂購</dt>
                <dd className="font-mono font-bold text-[var(--foreground)]">
                  <span className={po.received_qty >= po.ordered_qty ? "text-[var(--success)]" : ""}>
                    {po.received_qty}
                  </span>{" "}
                  / {po.ordered_qty} {po.unit || "支"}
                </dd>
              </div>
            )}
            <div className="col-span-2">
              <dt className="text-[var(--muted-foreground)]">建單人 / 給協力廠備註</dt>
              <dd className="text-[var(--foreground)] break-words">
                {po.created_by ? `${po.created_by} · ` : ""}
                {po.supplier_note || "-"}
              </dd>
            </div>
            <div className="col-span-2 flex items-end justify-between gap-2">
              <div className="min-w-0 flex-1">
                <dt className="text-[var(--muted-foreground)]">內部備註</dt>
                <dd className="text-[var(--foreground)] break-words">{po.internal_note || "-"}</dd>
              </div>
              {!allVoided && (isAdminAccount || canOrderSupplier) && (
                <button
                  type="button"
                  onClick={() => openEditPoModal(po, groupItems)}
                  className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-[11px] font-semibold text-[var(--foreground)] hover:border-[var(--primary)]/60 hover:bg-[var(--site-js1-bg)] hover:text-[var(--primary)] transition-colors"
                >
                  <Pencil className="h-3 w-3" />
                  修改
                </button>
              )}
            </div>
          </dl>
        </div>

        {/* 同單多品項分項點收明細 */}
        {isMulti && (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--foreground)]">
                本單品項明細（可分項進貨點收）
              </span>
              <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                共 {groupItems.length} 項
              </span>
            </div>
            <div className="space-y-1.5">
              {groupItems.map((it) => {
                const remain = Math.max(0, it.ordered_qty - it.received_qty);
                const itemDone = !it.is_voided && (it.is_closed || remain === 0);
                const isFocused = it.id === po.id;
                return (
                  <div
                    key={it.id}
                    onClick={() => setSelectedPo(it)}
                    className={`cursor-pointer rounded-lg border p-2.5 space-y-1.5 transition-colors ${
                      isFocused
                        ? "border-[var(--primary)] bg-[var(--site-js1-bg)]/45"
                        : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]/45"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div
                          className={`font-semibold text-[var(--foreground)] leading-snug break-words ${
                            it.is_voided ? "doc-voided" : ""
                          }`}
                        >
                          {it.spec_summary || it.sku}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-[var(--muted-foreground)]">
                          {it.sku}
                        </div>
                      </div>
                      <div className="shrink-0 font-mono text-right whitespace-nowrap">
                        <span className={itemDone ? "font-bold text-[var(--success)]" : "font-bold text-[var(--foreground)]"}>
                          交 {it.received_qty}
                        </span>
                        <span className="text-[var(--muted-foreground)]">
                          {" "}
                          / 總 {it.ordered_qty} {it.unit || "支"}
                        </span>
                      </div>
                    </div>

                    {!it.is_voided && (
                      <div
                        className="flex items-center justify-end gap-1.5 pt-0.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {itemDone ? (
                          <span className="text-[11px] font-bold text-[var(--success)]">
                            已交貨完成
                          </span>
                        ) : canReceivePo ? (
                          <button
                            type="button"
                            onClick={() => {
                              setMobileSheetOpen(false);
                              openStockActionModal(
                                it.sku,
                                it.spec_summary || it.sku,
                                "入庫",
                                it.id,
                                Math.max(1, remain)
                              );
                            }}
                            className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 py-1 text-[11px] font-bold text-[var(--primary-foreground)]"
                          >
                            <ArrowRightLeft className="h-3 w-3" />
                            進貨入庫（剩 {remain}）
                          </button>
                        ) : null}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 操作異動歷史 */}
        <DocumentAuditHistoryCard
          refType="po"
          refIds={groupItems.map((x) => x.id)}
          refreshKey={supplierRefreshSignal}
        />

        {allVoided && anyVoidedItem ? (
          <div className="rounded-xl border border-[var(--error)] bg-red-50/70 p-3.5 space-y-1.5">
            <div className="flex items-center gap-1.5 font-bold text-[var(--error)]">
              <Ban className="h-3.5 w-3.5" />
              此單已作廢
            </div>
            <div className="text-[var(--foreground)]">作廢人：{anyVoidedItem.voided_by || "-"}</div>
            <div className="font-mono text-[11px] text-[var(--muted-foreground)]">
              作廢時間：{formatDateTimeShort(anyVoidedItem.voided_at)}
            </div>
            <div className="text-[var(--foreground)]">原因：{anyVoidedItem.void_reason || "-"}</div>
          </div>
        ) : (
          <div className="space-y-2">
            {!isMulti && !po.is_closed && canReceivePo && (
              <button
                type="button"
                onClick={() => {
                  const remain = Math.max(1, po.ordered_qty - po.received_qty);
                  setMobileSheetOpen(false);
                  openStockActionModal(po.sku, po.spec_summary || po.sku, "入庫", po.id, remain);
                }}
                className="w-full rounded-lg bg-[var(--primary)] px-3.5 py-2 text-xs font-semibold text-[var(--primary-foreground)] flex items-center justify-center gap-1.5"
              >
                <ArrowRightLeft className="h-3.5 w-3.5" />
                進貨入庫（剩 {Math.max(0, po.ordered_qty - po.received_qty)}）
              </button>
            )}
            {!allConfirmed && !allClosed && canOrderSupplier && (
              <button
                type="button"
                onClick={() => void handlePoAction(po, "confirm", undefined, groupItems)}
                className="w-full rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-3.5 py-2 text-xs font-semibold text-[var(--site-js1-text)]"
              >
                {isMulti ? `標記協力廠整單已接單` : "標記協力廠已接單"}
              </button>
            )}
            {!allClosed && canOrderSupplier && (
              <button
                type="button"
                onClick={() => void handlePoAction(po, "close", undefined, groupItems)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-2 text-xs font-semibold hover:bg-[var(--secondary)]"
              >
                {isMulti ? "整單手動結案" : "手動結案"}
              </button>
            )}
            {canVoidDocs && (
              <button
                type="button"
                onClick={() => handleVoidPo(po, groupItems)}
                className="w-full rounded-lg border border-[var(--error)] bg-[var(--card)] px-3.5 py-2 text-xs font-semibold text-[var(--error)] hover:bg-red-50 flex items-center justify-center gap-1.5"
              >
                <Ban className="h-3.5 w-3.5" />
                {isMulti ? `作廢此單（共 ${activeItems.length} 項）` : "作廢此單"}
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderInfoPanelContent = () => {
    if (activeTab === "calendar") {
      if (calendarDetailKind === "schedule" && selectedSchedule) {
        return (
          <div className="space-y-2.5">
            {canViewSchedules && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--secondary)]/55 px-2.5 py-1.5 text-[11px]">
                <span className="font-semibold text-[var(--muted-foreground)]">月曆詳情預覽</span>
                <button
                  type="button"
                  onClick={() => {
                    setScheduleFocusDate(selectedSchedule.ship_date);
                    setActiveTab("schedules");
                  }}
                  className="inline-flex items-center gap-1 font-bold text-[var(--primary)] hover:underline"
                >
                  前往生產排程頁
                  <ExternalLink className="h-3 w-3" />
                </button>
              </div>
            )}
            {renderScheduleInfoPanel(selectedSchedule, selectedScheduleGroup)}
          </div>
        );
      }
      if (calendarDetailKind === "reservation" && selectedReservation) {
        return (
          <div className="space-y-2.5">
            {(canViewReservations || canViewKiosk) && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--secondary)]/55 px-2.5 py-1.5 text-[11px]">
                <span className="font-semibold text-[var(--muted-foreground)]">月曆詳情預覽</span>
                <button
                  type="button"
                  onClick={() =>
                    setActiveTab(canViewReservations ? "reservations" : "kiosk")
                  }
                  className="inline-flex items-center gap-1 font-bold text-[var(--primary)] hover:underline"
                >
                  前往{canViewReservations ? "客戶預扣頁" : "客戶取貨頁"}
                  <ExternalLink className="h-3 w-3" />
                </button>
              </div>
            )}
            {renderReservationInfoPanel(selectedReservation, !canViewReservations && canViewKiosk)}
          </div>
        );
      }
      if (calendarDetailKind === "po" && selectedPo) {
        return (
          <div className="space-y-2.5">
            {canViewSuppliers && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--secondary)]/55 px-2.5 py-1.5 text-[11px]">
                <span className="font-semibold text-[var(--muted-foreground)]">月曆詳情預覽</span>
                <button
                  type="button"
                  onClick={() => setActiveTab("suppliers")}
                  className="inline-flex items-center gap-1 font-bold text-[var(--primary)] hover:underline"
                >
                  前往協力廠下訂頁
                  <ExternalLink className="h-3 w-3" />
                </button>
              </div>
            )}
            {renderPoInfoPanel(selectedPo)}
          </div>
        );
      }
    }
    if (activeTab === "suppliers" && selectedPo) {
      return renderPoInfoPanel(selectedPo);
    }
    if (activeTab === "schedules" && selectedSchedule) {
      return renderScheduleInfoPanel(selectedSchedule, selectedScheduleGroup);
    }
    if (activeTab === "reservations" && selectedReservation) {
      return renderReservationInfoPanel(selectedReservation, false);
    }
    if (activeTab === "kiosk" && selectedReservation) {
      return renderReservationInfoPanel(selectedReservation, true);
    }
    if (activeTab === "kiosk" && selectedPickup) {
      return (
        <div className="space-y-3.5 text-xs">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-bold text-[var(--foreground)]">
                  {selectedPickup.customer_name}
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-[var(--muted-foreground)]">
                  {selectedPickup.shanghua_mo_no || "待補單號"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedPickup(null);
                  setMobileSheetOpen(false);
                }}
                aria-label="取消選取"
                className="rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--muted-foreground)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <dl className="grid grid-cols-2 gap-2 border-t border-[var(--border)] pt-2">
              <div>
                <dt className="text-[var(--muted-foreground)]">出貨廠區</dt>
                <dd className="font-semibold">{selectedPickup.factory_code}</dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">預排交期</dt>
                <dd className="font-mono font-semibold">{selectedPickup.ship_date}</dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">訂購數量</dt>
                <dd className="font-mono font-bold">
                  {selectedPickup.main_qty + selectedPickup.part_qty} {selectedPickup.unit || "支"}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">製造進度</dt>
                <dd className="font-semibold">{selectedPickup.status}</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-[var(--muted-foreground)]">完成時間</dt>
                <dd className="font-mono font-medium">
                  {selectedPickup.status === "已完成"
                    ? formatDateTimeShort(selectedPickup.updated_at || selectedPickup.created_at || null)
                    : "-"}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-[var(--muted-foreground)]">規格備註</dt>
                <dd>{selectedPickup.spec_note || "-"}</dd>
              </div>
            </dl>
          </div>
        </div>
      );
    }
    if (activeTab === "catalog" && selectedItem) {
      return renderSkuInfoPanel(
        selectedItem.sku,
        selectedItem.spec_summary,
        selectedItem.unit,
        selectedItem,
        null
      );
    }
    if (activeTab === "inventory" && selectedInvItem) {
      return renderSkuInfoPanel(
        selectedInvItem.sku,
        selectedInvItem.spec_summary,
        selectedInvItem.unit,
        null,
        selectedInvItem
      );
    }

    return (
      <div className="space-y-3 text-xs text-[var(--muted-foreground)]">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4">
          點選左側清單項目即可檢視詳情。
        </div>
      </div>
    );
  };

  const showRightPanel = rightPanelOpen;
  const hasMobileSelection = Boolean(
    (activeTab === "catalog" && selectedItem) ||
      (activeTab === "inventory" && selectedInvItem) ||
      (activeTab === "schedules" && selectedSchedule) ||
      (activeTab === "suppliers" && selectedPo) ||
      (activeTab === "calendar" &&
        ((calendarDetailKind === "schedule" && selectedSchedule) ||
          (calendarDetailKind === "reservation" && selectedReservation) ||
          (calendarDetailKind === "po" && selectedPo))) ||
      ((activeTab === "reservations" || activeTab === "kiosk") &&
        (selectedReservation || selectedPickup))
  );

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--background)] text-xs text-[var(--muted-foreground)]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        載入系統中...
      </div>
    );
  }

  if (!sessionUser) {
    return (
      <LoginScreen
        onLoggedIn={(user, hasPwd) => {
          promptedNoPwdUserRef.current = null;
          setSessionUser(user);
          if (typeof hasPwd === "boolean") {
            setCurrentAccountHasPassword(hasPwd);
            setPasswordStatusReady(true);
          }
          void refreshAuthSession();
        }}
      />
    );
  }

  // 協力廠真實登入 → 強制鎖定全頁隔離協力廠視角
  if (sessionUser.kind === "supplier") {
    return (
      <>
        <SupplierPortalShell
          supplierName={sessionUser.supplier_name || sessionUser.display_name}
          contactDisplayName={sessionUser.display_name}
          canConfirmMaterialPickup={sessionUser.can_confirm_material_pickup !== false}
          suppliers={[]}
          sites={activeSites}
          todayText={todayText}
          isOnline={isOnline}
          isAdminPreview={false}
          onChangeSupplier={() => {}}
          onExitPreview={() => {}}
          onOrderConfirmed={() => {}}
          onOpenPassword={() => setPasswordModalOpen(true)}
          onLogout={() => void handleLogout()}
        />
        <PasswordModal
          open={passwordModalOpen}
          displayName={sessionUser.display_name}
          hasPassword={currentAccountHasPassword}
          onClose={() => setPasswordModalOpen(false)}
          onPasswordUpdated={() => void refreshAuthSession()}
          onLogout={() => void handleLogout()}
        />
      </>
    );
  }

  if (isAdminAccount && supplierPortalName) {
    return (
      <SupplierPortalShell
        supplierName={supplierPortalName}
        suppliers={suppliers.map((s) => ({ ...s, is_active: true }))}
        sites={activeSites}
        todayText={todayText}
        isOnline={isOnline}
        isAdminPreview
        onChangeSupplier={(next) => setSupplierPortalName(next)}
        onExitPreview={() => setSupplierPortalName(null)}
        onOrderConfirmed={() => {
          setSupplierRefreshSignal((n) => n + 1);
          setCalendarRefreshSignal((n) => n + 1);
        }}
      />
    );
  }

  return (
    <div className="h-[100dvh] overflow-hidden md:h-auto md:min-h-screen md:overflow-visible flex flex-col md:flex-row bg-[var(--background)] text-[var(--foreground)]">
      {/* 電腦端左欄（固定高度 sticky，確保權限管理始終固定於左下角） */}
      <aside className="hidden md:flex md:sticky md:top-0 md:h-screen md:w-56 lg:w-60 shrink-0 flex-col border-r border-[var(--border)] bg-[var(--sidebar)]">
        <div className="border-b border-[var(--border)] px-3.5 py-3 space-y-2">
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={() => {
                  setPasswordModalTab("password");
                  setPasswordModalOpen(true);
                }}
                title={
                  isMasterAdminAccount
                    ? "個人密碼、2FA 與信任裝置安全設定"
                    : "修改個人密碼或登出"
                }
                className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--foreground)] hover:text-[var(--primary)] truncate"
              >
                <User className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
                <span className="truncate">{currentUserName}</span>
              </button>
              {isMasterAdminAccount && activeAdminLockCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setPasswordModalTab("security");
                    setPasswordModalOpen(true);
                  }}
                  title="有異常登入裝置鎖定中，點擊查看或解鎖"
                  className="shrink-0 inline-flex items-center gap-0.5 rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white hover:bg-red-700"
                >
                  <ShieldAlert className="h-2.5 w-2.5" />
                  {activeAdminLockCount}
                </button>
              )}
            </div>
            <span
              className={`shrink-0 inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                isOnline
                  ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--success)]"
                  : "border-[var(--error)] bg-red-50 text-[var(--error)]"
              }`}
            >
              {isOnline ? <Wifi className="h-2.5 w-2.5" /> : <WifiOff className="h-2.5 w-2.5" />}
              <span>{isOnline ? "已連線" : "離線"}</span>
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-mono text-[var(--muted-foreground)]">
              {todayText || "—"}
            </span>
            <button
              type="button"
              onClick={() => setEditingDesktopHome((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                editingDesktopHome
                  ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
              }`}
            >
              {editingDesktopHome ? (
                <>
                  <Check className="h-3 w-3" />
                  完成設定
                </>
              ) : (
                <>
                  <Home className="h-3 w-3" />
                  設定首頁
                </>
              )}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5 pt-0.5">
            <button
              type="button"
              onClick={() => {
                setCommsInitialTab("messages");
                setCommsInitialTabNonce((n) => n + 1);
                setActiveTab("comms");
              }}
              className="flex items-center justify-between rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px] hover:bg-[var(--secondary)]"
            >
              <span className="inline-flex items-center gap-1 text-[var(--muted-foreground)]">
                <MessageSquare className="h-3 w-3 text-[var(--primary)]" />
                通聯
              </span>
              <strong className="text-[var(--foreground)]">{pendingComms}</strong>
            </button>
            <button
              type="button"
              onClick={() => {
                setCommsInitialTab("memos");
                setCommsInitialTabNonce((n) => n + 1);
                setActiveTab("comms");
              }}
              className="flex items-center justify-between rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px] hover:bg-[var(--secondary)]"
            >
              <span className="inline-flex items-center gap-1 text-[var(--muted-foreground)]">
                <StickyNote className="h-3 w-3 text-[var(--warning)]" />
                備忘
              </span>
              <strong className="text-[var(--foreground)]">{pendingMemos}</strong>
            </button>
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto p-2.5 space-y-1 scrollbar-thin">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            const isHome = homeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (editingDesktopHome) {
                    saveHomeTab(item.id);
                    return;
                  }
                  setActiveTab(item.id);
                  setMobileSheetOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-medium transition-colors ${
                  !editingDesktopHome && isActive
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--foreground)] hover:bg-[var(--secondary)]"
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {editingDesktopHome ? (
                  isHome ? (
                    <span className="shrink-0 inline-flex items-center gap-0.5 rounded-md bg-[var(--primary)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--primary-foreground)]">
                      <Home className="h-2.5 w-2.5" />
                      首頁
                    </span>
                  ) : (
                    <span className="shrink-0 rounded-md border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)]">
                      設為首頁
                    </span>
                  )
                ) : item.stageTag ? (
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                      isActive
                        ? "bg-white/20 text-white"
                        : "border border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)]"
                    }`}
                  >
                    {item.stageTag}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        {/* 權限管理固定置於左側最下方（僅管理者可見，不可設為首頁） */}
        {isAdminAccount && (() => {
          const adminNav = NAV_ITEMS.find((i) => i.id === "admin");
          if (!adminNav) return null;
          const Icon = adminNav.icon;
          const isActive = activeTab === "admin";
          return (
            <div className="border-t border-[var(--border)] p-2.5">
              <button
                type="button"
                disabled={editingDesktopHome}
                onClick={() => {
                  if (editingDesktopHome) return;
                  setActiveTab("admin");
                  setMobileSheetOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-medium transition-colors ${
                  editingDesktopHome
                    ? "opacity-45 cursor-not-allowed text-[var(--muted-foreground)]"
                    : isActive
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--foreground)] hover:bg-[var(--secondary)]"
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{adminNav.label}</span>
                </span>
                {!editingDesktopHome && adminNav.stageTag ? (
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                      isActive
                        ? "bg-white/20 text-white"
                        : "border border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)]"
                    }`}
                  >
                    {adminNav.stageTag}
                  </span>
                ) : null}
              </button>
            </div>
          );
        })()}
      </aside>

      {/* 中間主區域 */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        <header className="shrink-0 sticky top-0 z-30 flex h-12 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--card)] px-3.5 md:px-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="開啟選單"
              className="md:hidden inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h1 className="truncate text-sm font-bold text-[var(--foreground)]">
              {activeNav.label}
            </h1>
            <div className="hidden sm:inline-flex items-center gap-1 text-[10px]">
              {activeSites.map((s) => (
                <span
                  key={s.code}
                  className={`rounded border px-1.5 py-0.5 font-semibold ${getSiteBadgeClass(
                    s.code,
                    activeSites
                  )}`}
                >
                  {s.name}
                </span>
              ))}
            </div>
            <span className="md:hidden text-[11px] font-mono text-[var(--muted-foreground)]">
              {todayText.slice(5)}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isMasterAdminAccount && activeAdminLockCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setPasswordModalTab("security");
                  setPasswordModalOpen(true);
                }}
                title="有電腦因登入最高管理者失敗被鎖定，點擊查看或解鎖"
                className="md:hidden inline-flex items-center gap-1 rounded-md bg-red-600 px-2 py-1 text-[11px] font-bold text-white shadow-sm"
              >
                <ShieldAlert className="h-3 w-3" />
                鎖定 {activeAdminLockCount}
              </button>
            )}

            {pendingComms + pendingMemos > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab("comms")}
                className="md:hidden inline-flex items-center gap-1 rounded-md border border-[var(--primary)]/40 bg-[var(--site-js1-bg)] px-2 py-1 text-[11px] font-semibold text-[var(--site-js1-text)]"
              >
                <MessageSquare className="h-3 w-3 text-[var(--primary)]" />
                {pendingComms + pendingMemos}
              </button>
            )}

            <span
              className={`md:hidden inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                isOnline
                  ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--success)]"
                  : "border-[var(--error)] bg-red-50 text-[var(--error)]"
              }`}
            >
              {isOnline ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
              <span className="hidden sm:inline">{isOnline ? "已連線" : "離線"}</span>
            </span>

            {/* 全站統一重整鈕（手機置於連線圖示右側；電腦置於主標題列右側） */}
            <button
              type="button"
              onClick={handleGlobalRefresh}
              aria-label="重新整理"
              title="重新整理"
              className="inline-flex h-7 w-7 md:h-8 md:w-8 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)] transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${globalRefreshing ? "animate-spin text-[var(--primary)]" : ""}`} />
            </button>

            <button
              type="button"
              onClick={toggleRightPanel}
              className="hidden md:inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--secondary)] px-2.5 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--sidebar)]"
            >
              {rightPanelOpen ? (
                <>
                  <PanelRightClose className="h-3.5 w-3.5" />
                  收合資訊欄
                </>
              ) : (
                <>
                  <PanelRightOpen className="h-3.5 w-3.5" />
                  展開資訊欄
                </>
              )}
            </button>
          </div>
        </header>

        <div className="flex-1 flex min-h-0">
          <main
            ref={mainScrollRef}
            onClick={handleMainBlankClick}
            onTouchStart={handleMainTouchStart}
            onTouchMove={handleMainTouchMove}
            onTouchEnd={handleMainTouchEnd}
            onTouchCancel={handleMainTouchEnd}
            className="flex-1 min-w-0 overflow-y-auto overscroll-y-contain px-3 pt-0 pb-[calc(7.5rem+env(safe-area-inset-bottom,0px))] md:overflow-visible md:p-4 md:pb-6 scrollbar-thin"
          >
            {(ptrDistance > 0 || ptrRefreshing) && (
              <div
                style={{ height: `${ptrRefreshing ? 40 : ptrDistance}px` }}
                className="flex items-center justify-center overflow-hidden transition-[height] duration-150 select-none"
              >
                <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--card)] px-3 py-1 text-[11px] font-semibold text-[var(--foreground)] shadow-sm">
                  <RefreshCw
                    className={`h-3.5 w-3.5 text-[var(--primary)] ${
                      ptrRefreshing ? "animate-spin" : ""
                    }`}
                    style={
                      ptrRefreshing
                        ? undefined
                        : { transform: `rotate(${Math.min(240, ptrDistance * 3.5)}deg)` }
                    }
                  />
                  <span>
                    {ptrRefreshing
                      ? "同步最新資料中..."
                      : ptrDistance >= PTR_THRESHOLD_PX
                      ? "放開立即更新"
                      : "下拉更新資料"}
                  </span>
                </div>
              </div>
            )}
            {!isAdminAccount && visibleNavItems.length === 0 ? (
              <div className="mt-6 rounded-xl border border-[var(--border)] bg-[var(--card)] py-16 px-4 text-center space-y-2 text-xs text-[var(--muted-foreground)]">
                <ShieldCheck className="mx-auto h-8 w-8 opacity-40" />
                <div className="font-bold text-sm text-[var(--foreground)]">
                  目前帳號尚未開放任何功能頁面
                </div>
                <div>請聯繫管理者於「權限管理」為您開通所需頁面。</div>
              </div>
            ) : activeTab === "catalog" ? (
              <CatalogLookupPanel
                selectedItem={selectedItem}
                onSelectItem={handleSelectCatalogItem}
                refreshSignal={catalogRefreshSignal}
              />
            ) : activeTab === "inventory" ? (
              <InventoryPanel
                selectedSku={selectedInvItem?.sku ?? null}
                selectedSheetSize={selectedInvItem?.sheet_size ?? null}
                linkedHighlightSkus={linkedHighlightSkus}
                canStockTx={canStockTx || canTransfer}
                canApproveAudit={canApproveAudit}
                userKey={sessionUser?.id || sessionUser?.display_name || "default"}
                sites={activeSites}
                onSelectInventoryItem={handleSelectInventoryItem}
                onFocusScheduleOrders={handleFocusInventorySchedules}
                onFocusReservations={handleFocusInventoryReservations}
                onOpenStockAction={(sku, spec, sheetSize) =>
                  openStockActionModal(
                    sku,
                    spec,
                    canStockTx ? "入庫" : "調撥",
                    "",
                    1,
                    sheetSize || ""
                  )
                }
                onAuditReviewed={() => {
                  refreshSummaryCounts();
                  if (focusedSku) void loadSkuLiveDetails(focusedSku);
                }}
                refreshSignal={inventoryRefreshSignal}
              />
            ) : activeTab === "stocktake" ? (
              <StocktakePanel
                sites={activeSites}
                staff={liveStaff}
                operatorName={currentUserName}
                isAdmin={isAdminAccount}
                canApproveAudit={canApproveAudit}
                canExportStocktake={canExportStocktake}
                isOnline={isOnline}
                refreshSignal={stocktakeRefreshSignal}
                onInventoryApplied={() => {
                  setInventoryRefreshSignal((n) => n + 1);
                  refreshSummaryCounts();
                }}
              />
            ) : activeTab === "schedules" ? (
              <SchedulesPanel
                selectedScheduleId={selectedSchedule?.id ?? null}
                focusDate={scheduleFocusDate}
                isAdmin={isAdminAccount}
                canSchedule={canSchedule}
                canConfirmMo={canConfirmMo}
                dispatchAssignments={dispatchAssignments}
                sites={activeSites}
                onSelectSchedule={handleSelectSchedule}
                isOnline={isOnline}
                operatorName={currentUserName}
                refreshSignal={scheduleRefreshSignal}
                onChanged={() => {
                  setInventoryRefreshSignal((n) => n + 1);
                }}
                prefillItem={schedPrefillItem}
                onConsumedPrefill={() => setSchedPrefillItem(null)}
                onSubTabChange={setScheduleSubTab}
              />
            ) : activeTab === "stock_plan" ? (
              <StockReplenishPanel
                sites={activeSites}
                canStockPlan={canStockPlan}
                isOnline={isOnline}
                refreshSignal={stockPlanRefreshSignal + inventoryRefreshSignal + scheduleRefreshSignal}
                onSubmitted={() => {
                  setScheduleRefreshSignal((n) => n + 1);
                  setCalendarRefreshSignal((n) => n + 1);
                  setInventoryRefreshSignal((n) => n + 1);
                }}
              />
            ) : activeTab === "reservations" ? (
              <ReservationsPanel
                selectedReservationId={selectedReservation?.id ?? null}
                onSelectReservation={handleSelectReservation}
                isOnline={isOnline}
                canReserve={canReserve}
                sites={activeSites}
                operatorName={currentUserName}
                refreshSignal={reservationRefreshSignal}
                onChanged={() => {
                  setInventoryRefreshSignal((n) => n + 1);
                }}
                onScheduleCreated={() => {
                  setScheduleRefreshSignal((n) => n + 1);
                  setCalendarRefreshSignal((n) => n + 1);
                }}
                onNegativeStockDetected={(alerts) => {
                  if (alerts.length > 0) setNegativeStockAlerts(alerts);
                }}
              />
            ) : activeTab === "kiosk" ? (
              <KioskShippingPanel
                isOnline={isOnline}
                canShipKiosk={canShipKiosk}
                canUnship={canUnship}
                sites={activeSites}
                operatorName={currentUserName}
                isPublicKiosk={currentUserName.trim() === "靖聖金屬"}
                kioskOperators={liveStaff
                  .filter(
                    (s) =>
                      s.is_active &&
                      s.display_name.trim() !== "靖聖金屬" &&
                      (Boolean(s.can_ship_kiosk) || s.display_name.trim() === "陳明義")
                  )
                  .map((s) => s.display_name)}
                refreshSignal={kioskRefreshSignal}
                selectedReservationId={selectedReservation?.id ?? null}
                selectedPickupId={selectedPickup?.id ?? null}
                onSelectReservation={(r, grp) => {
                  setSelectedReservation(r);
                  setSelectedReservationGroup(grp && grp.length > 0 ? grp : r ? [r] : []);
                  if (r) setMobileSheetOpen(false);
                }}
                onSelectPickup={(s) => {
                  setSelectedPickup(s);
                }}
                onShipped={(updatedRes) => {
                  if (updatedRes) {
                    setSelectedReservation(updatedRes);
                    setSelectedReservationGroup((prev) =>
                      prev.map((x) => (x.id === updatedRes.id ? { ...x, ...updatedRes } : x))
                    );
                  }
                  setInventoryRefreshSignal((n) => n + 1);
                  setReservationRefreshSignal((n) => n + 1);
                  setScheduleRefreshSignal((n) => n + 1);
                  setCalendarRefreshSignal((n) => n + 1);
                }}
                onNegativeStockDetected={(alerts) => {
                  if (alerts.length > 0) setNegativeStockAlerts(alerts);
                }}
                onJumpToBorrowedRepay={
                  canViewSchedules ? (ids) => void handleJumpToBorrowedRepay(ids) : undefined
                }
              />
            ) : activeTab === "driver_delivery" ? (
              <DriverDeliveryPanel
                sites={activeSites}
                canDispatch={canDispatch}
                canDriver={canDriver}
                canUnship={canUnship}
                operatorName={currentUserName}
                isOnline={isOnline}
                refreshSignal={driverRefreshSignal + scheduleRefreshSignal}
                onChanged={() => {
                  setScheduleRefreshSignal((n) => n + 1);
                  setInventoryRefreshSignal((n) => n + 1);
                  setCalendarRefreshSignal((n) => n + 1);
                }}
                onNegativeStockDetected={(alerts) => {
                  if (alerts.length > 0) setNegativeStockAlerts(alerts);
                }}
                onJumpToBorrowedRepay={
                  canViewSchedules ? (ids) => void handleJumpToBorrowedRepay(ids) : undefined
                }
              />
            ) : activeTab === "carrier_delivery" ? (
              <CarrierDeliveryPanel
                sites={activeSites}
                isAdmin={isAdminAccount}
                canOperateCarrier={canExternalCarrier}
                canViewCarriers={canViewCarriers}
                canManageCarriers={canManageCarriers}
                canExportPhotos={canExportCarrierPhotos}
                canSchedule={canSchedule}
                canUnship={canUnship}
                operatorName={currentUserName}
                isOnline={isOnline}
                refreshSignal={carrierRefreshSignal + scheduleRefreshSignal}
                onChanged={() => {
                  setScheduleRefreshSignal((n) => n + 1);
                  setInventoryRefreshSignal((n) => n + 1);
                  setCalendarRefreshSignal((n) => n + 1);
                  setCommsRefreshSignal((n) => n + 1);
                  refreshSummaryCounts();
                }}
                onJumpToBorrowedRepay={
                  canViewSchedules ? (ids) => void handleJumpToBorrowedRepay(ids) : undefined
                }
              />
            ) : activeTab === "calendar" ? (
              <>
                <CalendarPanel
                  refreshSignal={calendarRefreshSignal + scheduleRefreshSignal + reservationRefreshSignal + supplierRefreshSignal}
                  selectedEventKey={
                    calendarDetailKind === "schedule" && selectedSchedule
                      ? `s-${selectedSchedule.id}`
                      : calendarDetailKind === "reservation" && selectedReservation
                      ? `r-${selectedReservation.id}`
                      : calendarDetailKind === "po" && selectedPo
                      ? `po-${selectedPo.id}`
                      : null
                  }
                  canViewSchedules={canViewSchedules}
                  canViewReservations={canViewReservations || canViewKiosk}
                  canViewSuppliers={canViewSuppliers}
                  canCreateOrder={
                    isOnline &&
                    (canSchedule || canStockPlan || canReserve || canOrderSupplier)
                  }
                  onOpenQuickOrder={(dateIso) => {
                    setCalendarPickerDate(dateIso);
                  }}
                  onSelectSchedule={(s, group) => {
                    if (!canViewSchedules) return;
                    setSelectedSchedule(s);
                    setSelectedScheduleGroup(group && group.length > 0 ? group : [s]);
                    setCalendarDetailKind("schedule");
                    setRightPanelOpen(true);
                    setMobileSheetOpen(true);
                  }}
                  onSelectReservation={(r, group) => {
                    if (!canViewReservations && !canViewKiosk) return;
                    setSelectedReservation(r);
                    setSelectedReservationGroup(group && group.length > 0 ? group : [r]);
                    setCalendarDetailKind("reservation");
                    setRightPanelOpen(true);
                    setMobileSheetOpen(true);
                  }}
                  onSelectPo={(po, group) => {
                    if (!canViewSuppliers) return;
                    setSelectedPo(po);
                    setSelectedPoGroup(group && group.length > 0 ? group : [po]);
                    setCalendarDetailKind("po");
                    setRightPanelOpen(true);
                    setMobileSheetOpen(true);
                  }}
                />

                {/* 月曆內快速下單：四選一類型浮窗（依登入者實際權限動態顯示選項） */}
                <SafeFormModal
                  open={Boolean(calendarPickerDate)}
                  title="選擇要新增的排程／下單類型"
                  subtitle={calendarPickerDate ? `預帶日期：${calendarPickerDate}` : undefined}
                  maxWidthClass="max-w-md"
                  closeOnBackdropClick
                  onClose={() => setCalendarPickerDate(null)}
                  footer={
                    <button
                      type="button"
                      onClick={() => setCalendarPickerDate(null)}
                      className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-1.5 text-xs font-medium"
                    >
                      取消
                    </button>
                  }
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                    {canSchedule && (
                      <button
                        type="button"
                        onClick={() => {
                          const targetDate = calendarPickerDate || "";
                          setCalendarPickerDate(null);
                          setCalendarSchedReq({
                            shipDate: targetDate,
                            orderPurpose: "customer",
                            nonce: Date.now(),
                          });
                        }}
                        className="rounded-xl border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)]/55 p-3.5 text-left hover:bg-[var(--site-js1-bg)] transition-colors space-y-1"
                      >
                        <div className="flex items-center gap-2 font-bold text-sm text-[var(--site-js1-text)]">
                          <Factory className="h-4 w-4 shrink-0" />
                          生產排程
                        </div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          開立客戶製造單或指定交期排產
                        </div>
                      </button>
                    )}

                    {canStockPlan && (
                      <button
                        type="button"
                        onClick={() => {
                          const targetDate = calendarPickerDate || "";
                          setCalendarPickerDate(null);
                          setCalendarStockPlanDate(targetDate);
                        }}
                        className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3.5 text-left hover:bg-[var(--secondary)] transition-colors space-y-1"
                      >
                        <div className="flex items-center gap-2 font-bold text-sm text-[var(--foreground)]">
                          <Layers className="h-4 w-4 shrink-0 text-[var(--primary)]" />
                          備庫排程
                        </div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          勾選常備品快速補產，或臨時指定廠內備庫
                        </div>
                      </button>
                    )}

                    {canReserve && (
                      <button
                        type="button"
                        onClick={() => {
                          const targetDate = calendarPickerDate || "";
                          setCalendarPickerDate(null);
                          setCalendarResReq({
                            dueDate: targetDate,
                            nonce: Date.now(),
                          });
                        }}
                        className="rounded-xl border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)]/55 p-3.5 text-left hover:bg-[var(--site-jsh-bg)] transition-colors space-y-1"
                      >
                        <div className="flex items-center gap-2 font-bold text-sm text-[var(--site-jsh-text)]">
                          <ClipboardList className="h-4 w-4 shrink-0" />
                          客戶預扣
                        </div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          依現有庫存預扣出貨，欠料可同步轉排程
                        </div>
                      </button>
                    )}

                    {canOrderSupplier && (
                      <button
                        type="button"
                        onClick={() => {
                          const targetDate = calendarPickerDate || "";
                          setCalendarPickerDate(null);
                          setCalendarPoReq({
                            dueDate: targetDate,
                            nonce: Date.now(),
                          });
                        }}
                        className="rounded-xl border border-[var(--site-w3-border)] bg-[var(--site-w3-bg)]/60 p-3.5 text-left hover:bg-[var(--site-w3-bg)] transition-colors space-y-1"
                      >
                        <div className="flex items-center gap-2 font-bold text-sm text-[var(--site-w3-text)]">
                          <PackageCheck className="h-4 w-4 shrink-0" />
                          協力廠下訂
                        </div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          建立協力廠一般庫存或急件採購交期
                        </div>
                      </button>
                    )}
                  </div>
                </SafeFormModal>

                {/* 共用原模組下單彈窗（僅在實際觸發時掛載，零重複程式碼、送出後立即留頁刷新月曆） */}
                {calendarSchedReq && (
                  <SchedulesPanel
                    modalOnly
                    externalOpenRequest={calendarSchedReq}
                    onExternalModalClose={() => setCalendarSchedReq(null)}
                    selectedScheduleId={null}
                    isAdmin={isAdminAccount}
                    canSchedule={canSchedule || canStockPlan}
                    canConfirmMo={canConfirmMo}
                    dispatchAssignments={dispatchAssignments}
                    sites={activeSites}
                    onSelectSchedule={() => {}}
                    isOnline={isOnline}
                    operatorName={currentUserName}
                    refreshSignal={0}
                    onChanged={() => {
                      setCalendarRefreshSignal((n) => n + 1);
                      setScheduleRefreshSignal((n) => n + 1);
                      setInventoryRefreshSignal((n) => n + 1);
                      refreshSummaryCounts();
                    }}
                  />
                )}

                {calendarStockPlanDate && (
                  <StockReplenishPanel
                    modalOnly
                    externalOpen={Boolean(calendarStockPlanDate)}
                    initialShipDate={calendarStockPlanDate}
                    onExternalClose={() => setCalendarStockPlanDate(null)}
                    onSwitchToAdhocSchedule={(targetDate) => {
                      setCalendarStockPlanDate(null);
                      setCalendarSchedReq({
                        shipDate: targetDate,
                        orderPurpose: "restock",
                        nonce: Date.now(),
                      });
                    }}
                    sites={activeSites}
                    canStockPlan={canStockPlan}
                    isOnline={isOnline}
                    refreshSignal={stockPlanRefreshSignal + inventoryRefreshSignal}
                    onSubmitted={() => {
                      setCalendarRefreshSignal((n) => n + 1);
                      setScheduleRefreshSignal((n) => n + 1);
                      setInventoryRefreshSignal((n) => n + 1);
                      refreshSummaryCounts();
                    }}
                  />
                )}

                {calendarResReq && (
                  <ReservationsPanel
                    modalOnly
                    externalOpenRequest={calendarResReq}
                    onExternalModalClose={() => setCalendarResReq(null)}
                    selectedReservationId={null}
                    onSelectReservation={() => {}}
                    isOnline={isOnline}
                    canReserve={canReserve}
                    sites={activeSites}
                    operatorName={currentUserName}
                    refreshSignal={0}
                    onChanged={() => {
                      setCalendarRefreshSignal((n) => n + 1);
                      setReservationRefreshSignal((n) => n + 1);
                      setInventoryRefreshSignal((n) => n + 1);
                      refreshSummaryCounts();
                    }}
                    onScheduleCreated={() => {
                      setScheduleRefreshSignal((n) => n + 1);
                      setCalendarRefreshSignal((n) => n + 1);
                    }}
                    onNegativeStockDetected={(alerts) => {
                      if (alerts.length > 0) setNegativeStockAlerts(alerts);
                    }}
                  />
                )}

                {calendarPoReq && (
                  <SuppliersPanel
                    modalOnly
                    externalOpenRequest={calendarPoReq}
                    onExternalModalClose={() => setCalendarPoReq(null)}
                    selectedPoId={null}
                    onSelectPo={() => {}}
                    isOnline={isOnline}
                    canOrderSupplier={canOrderSupplier}
                    operatorName={currentUserName}
                    refreshSignal={0}
                    onChanged={() => {
                      setCalendarRefreshSignal((n) => n + 1);
                      setSupplierRefreshSignal((n) => n + 1);
                      setInventoryRefreshSignal((n) => n + 1);
                      refreshSummaryCounts();
                    }}
                  />
                )}
              </>
            ) : activeTab === "suppliers" ? (
              <SuppliersPanel
                selectedPoId={selectedPo?.id ?? null}
                onSelectPo={(po, groupItems) => {
                  setSelectedPo(po);
                  setSelectedPoGroup(groupItems && groupItems.length > 0 ? groupItems : po ? [po] : []);
                  if (po) setMobileSheetOpen(true);
                }}
                sites={activeSites}
                isOnline={isOnline}
                canOrderSupplier={canOrderSupplier}
                canPrepareMaterial={canPrepareMaterial}
                canVoidDocs={canVoidDocs}
                operatorName={currentUserName}
                refreshSignal={supplierRefreshSignal}
                onChanged={() => {
                  setInventoryRefreshSignal((n) => n + 1);
                  setCalendarRefreshSignal((n) => n + 1);
                  setSupplierRefreshSignal((n) => n + 1);
                }}
                prefillItem={poPrefillItem}
                onConsumedPrefill={() => setPoPrefillItem(null)}
              />
            ) : activeTab === "comms" ? (
              <CommsPanel
                operatorName={currentUserName}
                canAnnounce={canAnnounce}
                isAdmin={isAdminAccount}
                initialStaff={liveStaff}
                initialSubTab={commsInitialTab}
                initialSubTabSignal={commsInitialTabNonce}
                refreshSignal={commsRefreshSignal + orgRefreshSignal}
                onChanged={() => {
                  refreshSummaryCounts();
                }}
              />
            ) : activeTab === "audit_logs" ? (
              <AuditLogsPanel
                staff={liveStaff}
                refreshSignal={auditLogsRefreshSignal}
              />
            ) : (
              <AdminPanel
                refreshSignal={orgRefreshSignal + supplierRefreshSignal}
                isAdmin={isAdminAccount}
                onEnterSupplierPortal={
                  isAdminAccount
                    ? (name) => {
                        setSelectedPo(null);
                        setSupplierPortalName(name);
                      }
                    : undefined
                }
                onOrgChanged={() => {
                  setOrgRefreshSignal((n) => n + 1);
                  setCatalogRefreshSignal((n) => n + 1);
                  setSupplierRefreshSignal((n) => n + 1);
                }}
                onTestResetDone={() => {
                  clearSelections();
                  setInventoryRefreshSignal((n) => n + 1);
                  setScheduleRefreshSignal((n) => n + 1);
                  setStockPlanRefreshSignal((n) => n + 1);
                  setReservationRefreshSignal((n) => n + 1);
                  setKioskRefreshSignal((n) => n + 1);
                  setDriverRefreshSignal((n) => n + 1);
                  setCarrierRefreshSignal((n) => n + 1);
                  setSupplierRefreshSignal((n) => n + 1);
                  setCommsRefreshSignal((n) => n + 1);
                  setAuditLogsRefreshSignal((n) => n + 1);
                  setCalendarRefreshSignal((n) => n + 1);
                  refreshSummaryCounts();
                }}
              />
            )}
          </main>

          {showRightPanel && (
            <>
              {/* 電腦／平板端：中央可按壓拖拉縮放把手（最大不超過整螢幕 1/3、雙擊恢復預設寬度） */}
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="拖拉調整右側詳細資訊欄寬度（雙擊恢復預設）"
                title="左右拖拉調整寬度（最大整螢幕 1/3）｜雙擊恢復預設"
                onPointerDown={startResizeRightPanel}
                onDoubleClick={resetRightPanelWidth}
                className={`hidden md:flex md:sticky md:top-12 md:h-[calc(100vh-3rem)] w-2 -mx-1 z-20 shrink-0 cursor-col-resize select-none touch-none items-center justify-center group`}
              >
                <div
                  className={`h-full w-px transition-colors ${
                    isResizingRightPanel
                      ? "bg-[var(--primary)] w-[2px]"
                      : "bg-[var(--border)] group-hover:bg-[var(--primary)]/80"
                  }`}
                />
                <div
                  className={`pointer-events-none absolute top-1/2 -translate-y-1/2 flex flex-col items-center justify-center gap-0.5 rounded-full border px-0.5 py-2 shadow-sm transition-all ${
                    isResizingRightPanel
                      ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)] scale-110"
                      : "border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] group-hover:border-[var(--primary)] group-hover:text-[var(--primary)]"
                  }`}
                >
                  <span className="h-1 w-1 rounded-full bg-current" />
                  <span className="h-1 w-1 rounded-full bg-current" />
                  <span className="h-1 w-1 rounded-full bg-current" />
                </div>
              </div>

              <aside
                style={{ width: `${rightPanelWidth}px` }}
                className="hidden md:flex md:sticky md:top-12 md:h-[calc(100vh-3rem)] shrink-0 flex-col bg-[var(--sidebar)] p-3.5 overflow-y-auto scrollbar-thin"
              >
                {renderInfoPanelContent()}
              </aside>
            </>
          )}
        </div>
      </div>

      {/* 手機端底部固定導覽列（依員工自訂最多 5 組快捷＋適配全面屏底部安全區） */}
      <nav
        className="md:hidden fixed bottom-0 inset-x-0 z-40 grid border-t border-[var(--border)] bg-[var(--card)] pb-[env(safe-area-inset-bottom)]"
        style={{
          gridTemplateColumns: `repeat(${Math.max(1, mobileBarItems.length)}, minmax(0, 1fr))`,
        }}
      >
        {mobileBarItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setActiveTab(item.id);
                setMobileSheetOpen(false);
              }}
              className={`flex flex-col items-center justify-center gap-0.5 py-2 text-[11px] font-medium ${
                isActive ? "text-[var(--primary)] font-bold" : "text-[var(--muted-foreground)]"
              }`}
            >
              <Icon className="h-4 w-4" />
              <span className="truncate max-w-full px-0.5">{item.mobileLabel || item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* 手機直向完整左側選單抽屜（永遠維持系統排序，支援點擊「排列快捷列」自訂底部 5 格） */}
      {mobileNavOpen && (
        <div
          className="md:hidden fixed inset-0 z-50 flex bg-black/35"
          onClick={() => {
            setMobileNavOpen(false);
            setEditingQuickBar(false);
            setQuickBarTip("");
          }}
        >
          <div
            className="flex h-full w-64 max-w-[82vw] flex-col border-r border-[var(--border)] bg-[var(--sidebar)] shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="border-b border-[var(--border)] px-3.5 py-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileNavOpen(false);
                      setEditingQuickBar(false);
                      setPasswordModalTab("password");
                      setPasswordModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--foreground)] hover:text-[var(--primary)] truncate"
                  >
                    <User className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
                    <span className="truncate">{currentUserName}</span>
                  </button>
                  {isMasterAdminAccount && activeAdminLockCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileNavOpen(false);
                        setEditingQuickBar(false);
                        setPasswordModalTab("security");
                        setPasswordModalOpen(true);
                      }}
                      className="shrink-0 inline-flex items-center gap-0.5 rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white"
                    >
                      <ShieldAlert className="h-2.5 w-2.5" />
                      {activeAdminLockCount}
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false);
                    setEditingQuickBar(false);
                    setQuickBarTip("");
                  }}
                  aria-label="關閉選單"
                  className="rounded-md border border-[var(--border)] bg-[var(--card)] p-1 text-[var(--muted-foreground)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono text-[var(--muted-foreground)]">
                  {todayText || "—"}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setEditingQuickBar((v) => !v);
                    setQuickBarTip("");
                  }}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                    editingQuickBar
                      ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "border-[var(--border)] bg-[var(--card)] text-[var(--foreground)]"
                  }`}
                >
                  {editingQuickBar ? (
                    <>
                      <Check className="h-3 w-3" />
                      完成排列
                    </>
                  ) : (
                    <>
                      <Pin className="h-3 w-3" />
                      排列快捷列
                    </>
                  )}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setCommsInitialTab("messages");
                    setCommsInitialTabNonce((n) => n + 1);
                    setActiveTab("comms");
                    setMobileNavOpen(false);
                    setEditingQuickBar(false);
                  }}
                  className="flex items-center justify-between rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px]"
                >
                  <span className="inline-flex items-center gap-1 text-[var(--muted-foreground)]">
                    <MessageSquare className="h-3 w-3 text-[var(--primary)]" />
                    通聯
                  </span>
                  <strong>{pendingComms}</strong>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCommsInitialTab("memos");
                    setCommsInitialTabNonce((n) => n + 1);
                    setActiveTab("comms");
                    setMobileNavOpen(false);
                    setEditingQuickBar(false);
                  }}
                  className="flex items-center justify-between rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px]"
                >
                  <span className="inline-flex items-center gap-1 text-[var(--muted-foreground)]">
                    <StickyNote className="h-3 w-3 text-[var(--warning)]" />
                    備忘
                  </span>
                  <strong>{pendingMemos}</strong>
                </button>
              </div>
            </div>

            {/* 編輯模式：顯示目前底部快捷列順序（僅調底部列，不改動下方系統選單順序） */}
            {editingQuickBar && (
              <div className="border-b border-[var(--border)] bg-[var(--card)] px-3 py-2 space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-bold text-[var(--foreground)]">
                    底部快捷列 ({mobileBarItems.length}/{maxMobileBarSlots})
                  </span>
                  <span className="text-[10px] text-[var(--muted-foreground)]">點擊下方項目增減</span>
                </div>
                {quickBarTip && (
                  <div className="text-[10px] font-medium text-[var(--error)]">{quickBarTip}</div>
                )}
                <div className="space-y-1">
                  {mobileBarItems.map((item, idx) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-1 rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px]"
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0">
                        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--primary)] text-[10px] font-bold text-[var(--primary-foreground)]">
                          {idx + 1}
                        </span>
                        <span className="truncate font-medium text-[var(--foreground)]">
                          {item.label}
                        </span>
                      </span>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveQuickBarItem(item.id, -1)}
                          aria-label="往左移"
                          className="rounded p-0.5 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] disabled:opacity-30"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === mobileBarItems.length - 1}
                          onClick={() => moveQuickBarItem(item.id, 1)}
                          aria-label="往右移"
                          className="rounded p-0.5 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] disabled:opacity-30"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => togglePinQuickBarItem(item.id)}
                          aria-label="移出快捷列"
                          className="rounded p-0.5 text-[var(--muted-foreground)] hover:text-[var(--error)]"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 主選單永遠維持系統固定順序 */}
            <nav className="flex-1 overflow-y-auto p-2.5 space-y-1 scrollbar-thin">
              {visibleNavItems.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                const isHome = homeTab === item.id;
                const pinIndex = mobileBarItems.findIndex((b) => b.id === item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (editingQuickBar) {
                        togglePinQuickBarItem(item.id);
                        return;
                      }
                      setActiveTab(item.id);
                      setMobileNavOpen(false);
                      setMobileSheetOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-medium transition-colors ${
                      !editingQuickBar && isActive
                        ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "text-[var(--foreground)] hover:bg-[var(--secondary)]"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0 flex-1">
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {editingQuickBar && (
                      <div className="shrink-0 flex items-center gap-2">
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            saveHomeTab(item.id);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              e.stopPropagation();
                              saveHomeTab(item.id);
                            }
                          }}
                          className={`w-[66px] whitespace-nowrap inline-flex items-center justify-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold transition-colors ${
                            isHome
                              ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                              : "border border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                          }`}
                        >
                          <Home className="h-2.5 w-2.5 shrink-0" />
                          {isHome ? "首頁" : "設為首頁"}
                        </span>
                        <span className="h-4 w-px bg-[var(--border)] shrink-0" aria-hidden="true" />
                        <div className="w-[38px] flex items-center justify-center">
                          {pinIndex >= 0 ? (
                            <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[var(--primary)] px-1.5 text-[10px] font-bold text-[var(--primary-foreground)]">
                              {pinIndex + 1}
                            </span>
                          ) : (
                            <span className="w-full text-center rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)]">
                              加入
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </button>
                );
              })}
            </nav>

            {!isStandalonePwa && (
              <div className="border-t border-[var(--border)] px-2.5 py-2 bg-[var(--background)]/60">
                <button
                  type="button"
                  onClick={() => void handleToggleFullscreen()}
                  title="切換全螢幕顯示"
                  className="w-full whitespace-nowrap inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--foreground)] hover:bg-[var(--secondary)]"
                >
                  {isFullscreen ? (
                    <>
                      <Minimize2 className="h-3.5 w-3.5" />
                      退出全螢幕
                    </>
                  ) : (
                    <>
                      <Maximize2 className="h-3.5 w-3.5" />
                      切換全螢幕
                    </>
                  )}
                </button>
              </div>
            )}

            {isAdminAccount && (() => {
              const adminNav = NAV_ITEMS.find((i) => i.id === "admin");
              if (!adminNav) return null;
              const Icon = adminNav.icon;
              const isActive = activeTab === "admin";
              return (
                <div className="border-t border-[var(--border)] p-2.5">
                  <button
                    type="button"
                    disabled={editingQuickBar}
                    onClick={() => {
                      if (editingQuickBar) return;
                      setActiveTab("admin");
                      setMobileNavOpen(false);
                      setMobileSheetOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-medium transition-colors disabled:opacity-55 ${
                      !editingQuickBar && isActive
                        ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "text-[var(--foreground)] hover:bg-[var(--secondary)]"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="truncate">{adminNav.label}</span>
                    </span>
                  </button>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* 手機端置中浮出詳情視窗（點空白處或左/右滑動即可關閉） */}
      {mobileSheetOpen && hasMobileSelection && (
        <div
          className="md:hidden fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3.5"
          onClick={() => {
            setDetailSwipeX(0);
            setMobileSheetOpen(false);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            onTouchStart={(e) => {
              const t = e.touches[0];
              if (!t) return;
              detailTouchRef.current = { x: t.clientX, y: t.clientY, active: false };
            }}
            onTouchMove={(e) => {
              const st = detailTouchRef.current;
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
              setDetailSwipeX(dx);
            }}
            onTouchEnd={() => {
              const st = detailTouchRef.current;
              detailTouchRef.current = null;
              if (st?.active && Math.abs(detailSwipeX) > 72) {
                setDetailSwipeX(0);
                setMobileSheetOpen(false);
                return;
              }
              setDetailSwipeX(0);
            }}
            style={{
              transform: detailSwipeX ? `translateX(${detailSwipeX}px)` : undefined,
              opacity: detailSwipeX ? Math.max(0.35, 1 - Math.abs(detailSwipeX) / 260) : 1,
              transition: detailSwipeX ? "none" : "transform 160ms ease, opacity 160ms ease",
            }}
            className="flex w-full max-w-[370px] max-h-[78vh] flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--sidebar)] shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--card)] px-3.5 py-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-xs font-bold text-[var(--foreground)]">詳情</span>
                <span className="text-[10px] text-[var(--muted-foreground)] truncate">左右滑或點空白關閉</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {activeTab === "suppliers" &&
                  selectedPo &&
                  !selectedPo.is_voided &&
                  !selectedPo.is_closed &&
                  canStockTx && (
                    <button
                      type="button"
                      onClick={() => {
                        const remain = Math.max(1, selectedPo.ordered_qty - selectedPo.received_qty);
                        setDetailSwipeX(0);
                        setMobileSheetOpen(false);
                        openStockActionModal(
                          selectedPo.sku,
                          selectedPo.spec_summary || selectedPo.sku,
                          "入庫",
                          selectedPo.id,
                          remain
                        );
                      }}
                      className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary-foreground)]"
                    >
                      <ArrowRightLeft className="h-3 w-3" />
                      進貨入庫
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => {
                    setDetailSwipeX(0);
                    setMobileSheetOpen(false);
                  }}
                  aria-label="關閉詳情"
                  className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--foreground)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="mobile-detail-body flex-1 overflow-y-auto p-3 scrollbar-thin">
              {renderInfoPanelContent()}
            </div>
          </div>
        </div>
      )}

      {/* 防誤滑退出提示 */}
      {exitToastVisible && (
        <div className="fixed bottom-16 left-1/2 z-[60] -translate-x-1/2 rounded-full bg-[var(--foreground)]/90 px-4 py-1.5 text-xs font-medium text-[var(--card)] shadow-lg pointer-events-none whitespace-nowrap">
          再次滑動退出
        </div>
      )}

      {/* 手機橫放強制直向提醒（僅針對手機小高度橫放；平板與電腦高度足夠不受影響） */}
      <div className="hidden [@media(orientation:landscape)_and_(max-height:500px)]:fixed [@media(orientation:landscape)_and_(max-height:500px)]:inset-0 [@media(orientation:landscape)_and_(max-height:500px)]:z-[90] [@media(orientation:landscape)_and_(max-height:500px)]:flex flex-col items-center justify-center gap-3 bg-[var(--background)]/98 p-6 text-center">
        <Smartphone className="h-10 w-10 text-[var(--primary)]" />
        <div className="text-sm font-bold text-[var(--foreground)]">請將手機轉為直向使用</div>
        <div className="text-xs text-[var(--muted-foreground)]">
          手機版採直向專用排版，旋轉為直向後即可繼續操作
        </div>
      </div>

      {/* 庫存異動彈窗 */}
      <StockActionModal
        open={stockModalOpen}
        initialSku={stockModalSku}
        initialSpec={stockModalSpec}
        initialNature={
          selectedItem?.sku === stockModalSku
            ? selectedItem.nature
            : selectedInvItem?.sku === stockModalSku
            ? selectedInvItem.nature
            : ""
        }
        initialAttribute={
          selectedItem?.sku === stockModalSku
            ? selectedItem.attribute
            : selectedInvItem?.sku === stockModalSku
            ? selectedInvItem.attribute
            : ""
        }
        initialMaterial={
          selectedItem?.sku === stockModalSku
            ? selectedItem.material
            : selectedInvItem?.sku === stockModalSku
            ? selectedInvItem.material
            : ""
        }
        initialAction={stockModalAction}
        initialPurchaseOrderId={stockModalPoId}
        initialQty={stockModalQty}
        initialSheetSize={stockModalSheetSize}
        isOnline={isOnline}
        canApproveAudit={canApproveAudit}
        canStockTx={canStockTx}
        canTransfer={canTransfer}
        canViewSuppliers={canViewSuppliers || canOrderSupplier}
        sites={activeSites}
        operatorName={currentUserName}
        onClose={() => setStockModalOpen(false)}
        onSuccess={(sku, pendingApproval) => handleStockChanged(sku, pendingApproval)}
        onNegativeStockDetected={(alerts) => {
          if (alerts.length > 0) setNegativeStockAlerts(alerts);
        }}
      />

      {/* 同事通聯表單彈窗 */}
      <SafeFormModal
        open={commsModalOpen}
        title="發送同事通聯"
        subtitle={
          selectedItem
            ? `${selectedItem.sku} · ${selectedItem.spec_summary}`
            : selectedInvItem
            ? `${selectedInvItem.sku} · ${selectedInvItem.spec_summary}`
            : undefined
        }
        isDirty={isCommsDirty}
        onClose={() => setCommsModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                if (isCommsDirty) {
                  setNoticeState({
                    open: true,
                    mode: "confirm",
                    message: "尚有未儲存的內容，確定要離開嗎？",
                    confirmText: "確定離開",
                    cancelText: "繼續編輯",
                    onConfirm: () => {
                      closeNotice();
                      setCommsModalOpen(false);
                    },
                  });
                  return;
                }
                setCommsModalOpen(false);
              }}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-2 text-xs font-medium text-[var(--foreground)]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={commsSending}
              onClick={() => void handleSubmitQuickComms()}
              className="rounded-lg bg-[var(--primary)] px-4 py-2 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {commsSending
                ? "送出中..."
                : canAnnounce &&
                  (commsIsBroadcast || commsRecipientQuery.trim().toLowerCase() === "@all")
                ? "送出 (全體公告)"
                : commsRecipients.length > 0
                ? `送出 (${commsRecipients.length} 人)`
                : "送出"}
            </button>
          </>
        }
      >
        <div className="space-y-4 text-xs">
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[var(--muted-foreground)]">
              <span className="inline-flex items-center gap-1 font-semibold text-[var(--foreground)]">
                <Clock className="h-3.5 w-3.5 text-[var(--primary)]" />
                指派時間
              </span>
              <span className="font-mono">{assignedAtText}</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">
                  希望完成 / 到達日期（選填）
                </label>
                <DatePickerInput
                  value={commsDueDate}
                  onChange={setCommsDueDate}
                  className="py-1.5"
                />
              </div>

              <div>
                <label className="block mb-1 text-[var(--muted-foreground)]">
                  時段 / 指定時間
                </label>
                <div className="flex items-center gap-1.5">
                  <select
                    value={commsDuePeriod}
                    onChange={(e) =>
                      setCommsDuePeriod(
                        e.target.value as "不限" | "上午" | "下午" | "指定時間"
                      )
                    }
                    className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-xs text-[var(--foreground)]"
                  >
                    <option value="不限">不限</option>
                    <option value="上午">上午</option>
                    <option value="下午">下午</option>
                    <option value="指定時間">指定時間</option>
                  </select>
                  {commsDuePeriod === "指定時間" && (
                    <input
                      type="time"
                      value={commsDueTime}
                      onChange={(e) => setCommsDueTime(e.target.value)}
                      className="w-24 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-xs font-mono text-[var(--foreground)]"
                    />
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="border-t border-[var(--border)] pt-3">
            <CommsRecipientInput
              staff={dynamicColleagues}
              recipients={commsRecipients}
              isBroadcast={commsIsBroadcast}
              query={commsRecipientQuery}
              canAnnounce={canAnnounce}
              maxRecipients={canAnnounce ? undefined : 5}
              onChangeRecipients={setCommsRecipients}
              onChangeBroadcast={setCommsIsBroadcast}
              onChangeQuery={setCommsRecipientQuery}
            />
          </div>

          <div className="space-y-1.5 border-t border-[var(--border)] pt-3">
            <label className="block font-semibold text-[var(--foreground)]">事件內容</label>
            <textarea
              rows={3}
              value={commsDraft}
              onChange={(e) => setCommsDraft(e.target.value)}
              placeholder="輸入交辦事件"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 text-sm text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
            />
          </div>
        </div>
      </SafeFormModal>

      {/* 修改協力廠訂單彈窗 */}
      <SafeFormModal
        open={editPoOpen}
        title="修改協力廠訂單"
        subtitle={
          editPoTarget
            ? `${extractBasePoNo(editPoTarget.po_no)} · ${editPoTarget.supplier_name}${
                editPoGroupItems.length > 1 ? `（共 ${editPoGroupItems.length} 項）` : ""
              }`
            : undefined
        }
        isDirty={Boolean(
          editPoTarget &&
            (editPoOrderDate !== formatDateYmd(editPoTarget.order_date || editPoTarget.created_at) ||
              editPoDueDate !== (editPoTarget.due_date || "") ||
              editPoOrderType !==
                (editPoGroupItems.some((x) => x.order_type === "急件下訂")
                  ? "急件下訂"
                  : "一般庫存下訂") ||
              editPoSupplierNote.trim() !==
                Array.from(
                  new Set(editPoGroupItems.map((x) => (x.supplier_note || "").trim()).filter(Boolean))
                ).join("／") ||
              editPoInternalNote.trim() !==
                Array.from(
                  new Set(editPoGroupItems.map((x) => (x.internal_note || "").trim()).filter(Boolean))
                ).join("／") ||
              editPoGroupItems.some(
                (it) => !it.is_closed && (editPoItemQtys[it.id] ?? it.ordered_qty) !== it.ordered_qty
              ))
        )}
        onClose={() => setEditPoOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setEditPoOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-2 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={editPoSaving || !isOnline}
              onClick={() => void handleSaveEditPo()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-4 py-2 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {editPoSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              儲存修改
            </button>
          </>
        }
      >
        {editPoTarget && (
          <div className="space-y-3.5 text-xs">
            {/* 下單日期 ＋ 預計交期 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-semibold text-[var(--foreground)]">下單日期</label>
                <DatePickerInput value={editPoOrderDate} onChange={setEditPoOrderDate} />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--foreground)]">預計交期</label>
                <DatePickerInput value={editPoDueDate} onChange={setEditPoDueDate} />
              </div>
            </div>

            {/* 訂單類型 */}
            <div>
              <label className="mb-1 block font-semibold text-[var(--foreground)]">訂單類型</label>
              <div className="grid grid-cols-2 gap-2">
                {(["一般庫存下訂", "急件下訂"] as const).map((tp) => {
                  const active = editPoOrderType === tp;
                  return (
                    <button
                      key={tp}
                      type="button"
                      onClick={() => setEditPoOrderType(tp)}
                      className={`rounded-lg border py-2 text-xs font-bold transition-colors ${
                        active
                          ? tp === "急件下訂"
                            ? "border-[var(--error)] bg-[var(--error)] text-white"
                            : "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                      }`}
                    >
                      {tp === "急件下訂" ? "急件下訂" : "一般庫存下訂"}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 訂購數量（已交貨結案鎖定不可修改，進行中可調且不可小於已交數） */}
            <div className="space-y-2 border-t border-[var(--border)] pt-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--foreground)]">
                  訂購數量{editPoGroupItems.length > 1 ? `（共 ${editPoGroupItems.length} 項）` : ""}
                </span>
                {editPoGroupItems.every((it) => it.is_closed) && (
                  <span className="text-[10.5px] font-semibold text-[var(--muted-foreground)]">
                    已交貨結案，鎖定數量不可修改
                  </span>
                )}
              </div>
              <div className="space-y-2">
                {editPoGroupItems.map((it) => {
                  const minAllowed = Math.max(1, it.received_qty || 0);
                  const curVal = editPoItemQtys[it.id] ?? it.ordered_qty;
                  return (
                    <div
                      key={it.id}
                      className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--foreground)] truncate">
                            {it.spec_summary || it.sku}
                          </div>
                          <div className="font-mono text-[10.5px] text-[var(--muted-foreground)]">
                            {it.sku} · 已交 {it.received_qty} {it.unit || "支"}
                          </div>
                        </div>
                        {it.is_closed && (
                          <span className="shrink-0 rounded border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-jsh-text)]">
                            已結案鎖定
                          </span>
                        )}
                      </div>
                      {it.is_closed ? (
                        <div className="font-mono text-xs font-bold text-[var(--muted-foreground)]">
                          訂購量：{it.ordered_qty} {it.unit || "支"}
                        </div>
                      ) : (
                        <QuantityInput
                          size="sm"
                          min={minAllowed}
                          value={curVal}
                          rightLabel={it.unit || "支"}
                          onChange={(val) =>
                            setEditPoItemQtys((prev) => ({
                              ...prev,
                              [it.id]: val,
                            }))
                          }
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 給協力廠備註 & 內部備註 */}
            <div className="space-y-2.5 border-t border-[var(--border)] pt-3">
              <div>
                <label className="mb-1 block font-semibold text-[var(--foreground)]">
                  給協力廠備註（協力廠登入端可見）
                </label>
                <input
                  type="text"
                  value={editPoSupplierNote}
                  onChange={(e) => setEditPoSupplierNote(e.target.value)}
                  placeholder="例：12月庫、請附材質證明"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--foreground)]">
                  內部備註（僅廠內可見，協力廠不可見）
                </label>
                <input
                  type="text"
                  value={editPoInternalNote}
                  onChange={(e) => setEditPoInternalNote(e.target.value)}
                  placeholder="例：1231帶回107條、副理客訂"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
                />
              </div>
            </div>

            {editPoError && (
              <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs font-medium text-[var(--error)]">
                {editPoError}
              </div>
            )}
          </div>
        )}
      </SafeFormModal>

      {/* 修改預扣單彈窗 */}
      <SafeFormModal
        open={editResOpen}
        title="修改客戶預扣單"
        subtitle={
          selectedReservation
            ? `${selectedReservation.customer_project} · ${selectedReservation.spec_summary || selectedReservation.sku}`
            : undefined
        }
        isDirty={Boolean(
          selectedReservation &&
            (editResQty !== selectedReservation.original_qty ||
              editResDueDate !== selectedReservation.due_date ||
              editResSite !== selectedReservation.site_code ||
              (editResMoSuffix.trim() ? `OO${editResMoSuffix.trim()}` : "") !==
                (selectedReservation.mo_no || "") ||
              (editResSoSuffix.trim() ? `IS${editResSoSuffix.trim()}` : "") !==
                (selectedReservation.sales_order_no || "") ||
              editResNote !== (selectedReservation.note || ""))
        )}
        onClose={() => setEditResOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setEditResOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-2 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={editResSaving || !isOnline}
              onClick={() => void handleSaveEditReservation()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-4 py-2 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {editResSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              儲存修改
            </button>
          </>
        }
      >
        {selectedReservation && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-semibold text-[var(--foreground)]">
                  製造單號（選填）
                </label>
                <div className="flex items-center overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--background)] focus-within:border-[var(--primary)]">
                  <span className="border-r border-[var(--border)] bg-[var(--secondary)] px-2.5 py-2 font-mono text-xs font-bold">
                    OO
                  </span>
                  <input
                    type="text"
                    value={editResMoSuffix}
                    onChange={(e) =>
                      setEditResMoSuffix(e.target.value.replace(/^OO/i, "").replace(/\s+/g, ""))
                    }
                    placeholder="1151213001"
                    className="w-full bg-transparent px-2.5 py-2 font-mono text-xs focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--foreground)]">
                  銷貨單號（選填）
                </label>
                <div className="flex items-center overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--background)] focus-within:border-[var(--primary)]">
                  <span className="border-r border-[var(--border)] bg-[var(--secondary)] px-2.5 py-2 font-mono text-xs font-bold">
                    IS
                  </span>
                  <input
                    type="text"
                    value={editResSoSuffix}
                    onChange={(e) =>
                      setEditResSoSuffix(e.target.value.replace(/^IS/i, "").replace(/\s+/g, ""))
                    }
                    placeholder="1151213001"
                    className="w-full bg-transparent px-2.5 py-2 font-mono text-xs focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-[var(--foreground)]">
                預定出貨日
              </label>
              <DatePickerInput value={editResDueDate} onChange={setEditResDueDate} />
            </div>

            <div className="space-y-1.5">
              <span className="block font-semibold text-[var(--foreground)]">出貨廠區</span>
              <div className="grid grid-cols-3 gap-2">
                {activeSites.map((s) => (
                  <button
                    key={s.code}
                    type="button"
                    onClick={() => setEditResSite(s.code)}
                    className={`rounded-lg border-2 py-2 text-xs font-bold transition-all ${
                      editResSite === s.code
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
                    }`}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="font-semibold text-[var(--foreground)]">訂單量</label>
                <span className="text-[11px] text-[var(--muted-foreground)]">
                  已出 {Math.max(0, selectedReservation.original_qty - selectedReservation.remaining_qty)}
                </span>
              </div>
              <QuantityInput
                size="md"
                min={Math.max(1, selectedReservation.original_qty - selectedReservation.remaining_qty)}
                value={editResQty}
                rightLabel={`數量(${selectedReservation.unit || "支"})`}
                onChange={setEditResQty}
              />
            </div>

            <div>
              <label className="mb-1 block text-[var(--muted-foreground)]">備註（選填）</label>
              <input
                type="text"
                value={editResNote}
                onChange={(e) => setEditResNote(e.target.value)}
                placeholder="輸入備註"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
            </div>

            {editResError && (
              <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
                {editResError}
              </div>
            )}
          </div>
        )}
      </SafeFormModal>

      {/* 修改排程彈窗 */}
      <SafeFormModal
        open={editSchedOpen}
        title="修改排程"
        headerExtra={
          <div className="inline-flex flex-wrap rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
            {ACTIVE_DELIVERY_METHODS.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setEditSchedDelivery(m)}
                className={`whitespace-nowrap rounded-md px-2 py-1 text-[10.5px] font-bold transition-colors ${
                  normalizeDeliveryMethod(editSchedDelivery) === m
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        }
        isDirty={Boolean(
          selectedSchedule &&
            (() => {
              const initMeta = parseScheduleSpecMeta(
                selectedSchedule.spec_note,
                selectedSchedule.spec_summary
              );
              return (
                editSchedCustomer !== selectedSchedule.customer_name ||
                editSchedProject !== initMeta.projectName ||
                editSchedDate !== selectedSchedule.ship_date ||
                editSchedFactory !== selectedSchedule.factory_code ||
                editSchedDelivery !== selectedSchedule.delivery_method ||
                editSchedSku !== (selectedSchedule.sku || "") ||
                editSchedQty !== selectedSchedule.main_qty + selectedSchedule.part_qty ||
                editSchedNote !== initMeta.extraNote
              );
            })()
        )}
        onClose={() => setEditSchedOpen(false)}
        footer={
          <div className="flex w-full items-center justify-between gap-3">
            <div className="flex-1 text-center">
              {(() => {
                const rest = getRestDayInfo(editSchedDate);
                return rest.isRestDay ? (
                  <span className="whitespace-nowrap text-[11px] font-bold text-[var(--error)]">
                    預定出貨為休息日（{rest.label}）
                  </span>
                ) : null;
              })()}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setEditSchedOpen(false)}
                className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-[11px] font-medium"
              >
                取消
              </button>
              <button
                type="button"
                disabled={editSchedSaving || !isOnline || !editSchedCustomer.trim()}
                onClick={() => void handleSaveEditSchedule()}
                className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
              >
                {editSchedSaving && <Loader2 className="h-3 w-3 animate-spin" />}
                儲存修改
              </button>
            </div>
          </div>
        }
      >
        <div className="min-h-[420px] space-y-4 text-xs pb-12">
          {selectedSchedule && (() => {
            const activeGroup =
              selectedScheduleGroup.length > 0 &&
              selectedScheduleGroup.some((x) => x.id === selectedSchedule.id)
                ? selectedScheduleGroup.filter((x) => !x.is_voided || x.id === selectedSchedule.id)
                : [];
            if (activeGroup.length <= 1) return null;
            const allIds = activeGroup.map((x) => x.id);
            const allChecked = allIds.every(
              (id) => id === selectedSchedule.id || editSchedSelectedIds.includes(id)
            );
            return (
              <div className="rounded-xl border border-[var(--primary)]/35 bg-[var(--site-js1-bg)]/35 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[var(--foreground)]">
                    同單批次套用（共 {activeGroup.length} 項｜勾選要同步客戶、交期、單號與配送分流之品項）
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setEditSchedSelectedIds(allChecked ? [selectedSchedule.id] : allIds)
                    }
                    className="shrink-0 whitespace-nowrap rounded-md border border-[var(--primary)]/40 bg-[var(--card)] px-2 py-0.5 text-[11px] font-bold text-[var(--primary)] hover:bg-[var(--secondary)]"
                  >
                    {allChecked ? "僅改本項" : "全選同單"}
                  </button>
                </div>
                <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--card)]">
                  {activeGroup.map((it) => {
                    const isPrimary = it.id === selectedSchedule.id;
                    const checked = isPrimary || editSchedSelectedIds.includes(it.id);
                    const { cleanSpec } = parseScheduleSpecMeta(it.spec_note, it.spec_summary);
                    return (
                      <label
                        key={it.id}
                        className={`flex items-center justify-between gap-2 px-2.5 py-2 ${
                          isPrimary ? "bg-[var(--secondary)]/45 cursor-default" : "cursor-pointer hover:bg-[var(--secondary)]/25"
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={isPrimary}
                            onChange={() => {
                              if (isPrimary) return;
                              setEditSchedSelectedIds((prev) =>
                                prev.includes(it.id)
                                  ? prev.filter((x) => x !== it.id)
                                  : [...prev, it.id]
                              );
                            }}
                            className="h-4 w-4 shrink-0 accent-[var(--primary)]"
                          />
                          <span className="truncate font-semibold text-[var(--foreground)]">
                            {cleanSpec || it.sku || "-"}
                          </span>
                        </div>
                        <div className="shrink-0 flex items-center gap-1.5 whitespace-nowrap">
                          <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                            {it.factory_code} · {it.main_qty + it.part_qty} {it.unit || "支"}
                          </span>
                          {isPrimary && (
                            <span className="rounded bg-[var(--primary)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--primary-foreground)]">
                              主編輯項
                            </span>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">客戶名稱</label>
              <input
                type="text"
                value={editSchedCustomer}
                onChange={(e) => setEditSchedCustomer(e.target.value)}
                placeholder="輸入客戶名稱"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">工程名稱（選填）</label>
              <input
                type="text"
                value={editSchedProject}
                onChange={(e) => setEditSchedProject(e.target.value)}
                placeholder="輸入工程名稱"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">預定出貨日</label>
              <DatePickerInput value={editSchedDate} onChange={setEditSchedDate} />
            </div>
            <div>
              <span className="mb-1 block font-semibold">生產廠區</span>
              {(() => {
                const editFactories = activeSites.filter((st) => st.site_type === "factory");
                const list =
                  editFactories.length > 0
                    ? editFactories
                    : DEFAULT_SITES.filter((st) => st.site_type === "factory");
                const curLineType: ProductionLineType | null =
                  editSchedSku || editSchedSpec
                    ? editSchedAttr === "配件"
                      ? "配件"
                      : editSchedNature === "線架" || editSchedSpec.includes("線架")
                      ? "線架"
                      : editSchedNature === "燈槽" || editSchedSpec.includes("燈槽")
                      ? "燈槽"
                      : "線槽"
                    : null;
                const chosenSite = list.find((st) => st.code === editSchedFactory);
                const crossSupportWarn = Boolean(
                  curLineType && chosenSite && !siteSupportsLine(chosenSite, curLineType)
                );
                return (
                  <div className="space-y-1">
                    <div
                      className={`grid gap-1.5 ${
                        list.length >= 3 ? "grid-cols-3" : "grid-cols-2"
                      }`}
                    >
                      {list.map((f) => (
                        <button
                          key={f.code}
                          type="button"
                          onClick={() => setEditSchedFactory(f.code)}
                          className={`rounded-lg border-2 py-2 text-xs font-bold ${
                            editSchedFactory === f.code
                              ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                              : "border-[var(--border)] bg-[var(--background)]"
                          }`}
                        >
                          {f.name}
                        </button>
                      ))}
                    </div>
                    {crossSupportWarn && curLineType && (
                      <div className="text-[10.5px] font-medium text-[var(--warning)]">
                        ※ {getSiteLabel(editSchedFactory, activeSites)} 目前未勾選「{curLineType}」產線（跨廠支援仍可儲存）
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          </div>

          <div>
            <label className="mb-1 block font-semibold">製造單號（選填）</label>
            <div className="flex items-center overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--background)]">
              <span className="border-r border-[var(--border)] bg-[var(--secondary)] px-2.5 py-2 font-mono text-xs font-bold">
                OO
              </span>
              <input
                type="text"
                value={editSchedMoSuffix}
                onChange={(e) =>
                  setEditSchedMoSuffix(e.target.value.replace(/^OO/i, "").replace(/\s+/g, ""))
                }
                placeholder="1151213001"
                className="w-full bg-transparent px-2.5 py-2 font-mono text-xs focus:outline-none"
              />
            </div>
          </div>

          {/* 產品編號 + 單一數量欄（單位顯示於右側） */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-2.5">
            <label className="block font-semibold">產品編號</label>
            {editSchedSku ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--primary)] bg-[var(--card)] px-2.5 py-1.5">
                <div className="min-w-0">
                  <div className="font-mono font-bold">{editSchedSku}</div>
                  <div className="truncate text-[11px] text-[var(--secondary-foreground)]">
                    {editSchedSpec}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEditSchedSku("");
                    setEditSchedSpec("");
                    setEditSchedAttr("");
                    setEditSchedUnit("");
                    setEditSchedSkuQuery("");
                  }}
                  className="shrink-0 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px]"
                >
                  重選
                </button>
              </div>
            ) : (
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
                <input
                  type="text"
                  value={editSchedSkuQuery}
                  onChange={(e) => setEditSchedSkuQuery(e.target.value)}
                  placeholder="搜尋編號或規格"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] py-1.5 pl-8 pr-3 text-xs focus:border-[var(--primary)] focus:outline-none"
                />
                {editSchedSkuResults.length > 0 && (
                  <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-44 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)] shadow-xl scrollbar-thin">
                    {editSchedSkuResults.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setEditSchedSku(c.sku);
                          setEditSchedSpec(c.spec_summary);
                          setEditSchedNature(c.nature || "");
                          setEditSchedAttr(c.attribute);
                          setEditSchedUnit(c.unit || "支");
                          setEditSchedSkuResults([]);
                          const editFactories = activeSites.filter((st) => st.site_type === "factory");
                          const js1Code = resolveJs1SiteCode(editFactories);
                          if (isDefaultJs1Product(c) && js1Code) {
                            setEditSchedFactory(js1Code);
                          } else {
                            const prodLine: ProductionLineType =
                              c.attribute === "配件"
                                ? "配件"
                                : c.nature === "線架" || (c.spec_summary || "").includes("線架")
                                ? "線架"
                                : c.nature === "燈槽" || (c.spec_summary || "").includes("燈槽")
                                ? "燈槽"
                                : "線槽";
                            const curObj = editFactories.find((st) => st.code === editSchedFactory);
                            if (!curObj || !siteSupportsLine(curObj, prodLine)) {
                              const matched = editFactories.find((st) => siteSupportsLine(st, prodLine));
                              if (matched) setEditSchedFactory(matched.code);
                            }
                          }
                        }}
                        className="w-full px-2.5 py-1.5 text-left hover:bg-[var(--secondary)]"
                      >
                        <div className="font-mono font-bold">{c.sku}</div>
                        <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                          {c.spec_summary}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <QuantityInput
              size="sm"
              min={1}
              value={editSchedQty}
              rightLabel={editSchedUnit ? `數量(${editSchedUnit})` : "數量(支/只/片)"}
              onChange={setEditSchedQty}
            />
          </div>

          <div>
            <label className="mb-1 block text-[var(--muted-foreground)]">備註（選填）</label>
            <input
              type="text"
              value={editSchedNote}
              onChange={(e) => setEditSchedNote(e.target.value)}
              placeholder="輸入備註"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>

          {editSchedError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {editSchedError}
            </div>
          )}
        </div>
      </SafeFormModal>

      {/* 排程製作唯讀預覽浮動視窗（自廠房庫存點入，若為線槽套件 A 則顯示原始套件規格並同框亮色槽體＋蓋板） */}
      <SafeFormModal
        open={Boolean(previewSchedule)}
        title="生產排程預覽（唯讀）"
        subtitle={
          previewSchedule
            ? `${previewSchedule.customer_name} · ${previewSchedule.shanghua_mo_no || "待補單號"}`
            : undefined
        }
        closeOnBackdropClick={true}
        onClose={() => {
          setPreviewSchedule(null);
          setLinkedHighlightSkus([]);
        }}
        maxWidthClass="max-w-md"
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setPreviewSchedule(null);
                setLinkedHighlightSkus([]);
              }}
              className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-[11px] font-medium"
            >
              關閉
            </button>
            <button
              type="button"
              onClick={() => {
                if (!previewSchedule) return;
                const target = previewSchedule;
                setPreviewSchedule(null);
                setLinkedHighlightSkus([]);
                setSelectedSchedule(target);
                setScheduleFocusDate(target.ship_date);
                setActiveTab("schedules");
                setRightPanelOpen(true);
              }}
              className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--primary-foreground)]"
            >
              <Pencil className="h-3 w-3" />
              前往生產排程修改
            </button>
          </div>
        }
      >
        {previewSchedule && (
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 text-xs">
            <div>
              <dt className="text-[var(--muted-foreground)]">生產廠區</dt>
              <dd className="font-bold">{previewSchedule.factory_code}</dd>
            </div>
            <div>
              <dt className="text-[var(--muted-foreground)]">預排交期</dt>
              <dd className="font-mono font-semibold">{previewSchedule.ship_date}</dd>
            </div>
            <div>
              <dt className="text-[var(--muted-foreground)]">製造進度</dt>
              <dd className="font-semibold">
                {getScheduleStatusLabel(previewSchedule.status, previewSchedule.confirmed_by)}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--muted-foreground)]">配送方式</dt>
              <dd className="font-semibold">
                {normalizeDeliveryMethod(previewSchedule.delivery_method)}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--muted-foreground)]">訂購數量</dt>
              <dd className="font-mono font-bold">
                {previewSchedule.main_qty + previewSchedule.part_qty}{" "}
                {previewSchedule.unit || "支"}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--muted-foreground)]">完成時間</dt>
              <dd className="font-mono">
                {previewSchedule.status === "已完成"
                  ? formatDateTimeShort(previewSchedule.updated_at || previewSchedule.created_at)
                  : "-"}
              </dd>
            </div>
            <div className="col-span-2 border-t border-[var(--border)] pt-2">
              {previewSchedule.bom_kit_sku ? (
                <div className="rounded-lg border border-amber-300 bg-amber-50/75 p-2.5 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      下單套件 A
                    </span>
                    <span className="font-mono text-xs font-bold text-amber-950">
                      {previewSchedule.bom_kit_sku}
                    </span>
                  </div>
                  <div className="font-semibold text-[var(--foreground)]">
                    {previewSchedule.bom_kit_spec ||
                      previewSchedule.spec_summary ||
                      previewSchedule.spec_note ||
                      "-"}
                  </div>
                  {previewSchedule.bom_sibling_skus && previewSchedule.bom_sibling_skus.length > 0 && (
                    <div className="font-mono text-[10.5px] text-amber-900">
                      庫存對應單體（已同框亮色）：{previewSchedule.bom_sibling_skus.join(" ＋ ")}
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <dt className="text-[var(--muted-foreground)]">產品編號 / 規格備註</dt>
                  <dd className="mt-0.5 font-mono text-[11px] font-semibold">
                    {previewSchedule.sku || "-"}
                  </dd>
                  <dd className="mt-0.5 text-[var(--foreground)]">
                    {previewSchedule.spec_summary || previewSchedule.spec_note || "-"}
                  </dd>
                </>
              )}
            </div>
          </dl>
        )}
      </SafeFormModal>

      {/* 客戶預扣單唯讀預覽浮動視窗（自廠房庫存點入，若為線槽套件 A 則顯示原始套件規格並同框亮色槽體＋蓋板） */}
      <SafeFormModal
        open={Boolean(previewReservation)}
        title="客戶預扣單預覽（唯讀）"
        subtitle={
          previewReservation
            ? `${previewReservation.item.customer_project} · ${
                previewReservation.item.mo_no || previewReservation.item.sales_order_no || "未填單號"
              }`
            : undefined
        }
        closeOnBackdropClick={true}
        onClose={() => {
          setPreviewReservation(null);
          setLinkedHighlightSkus([]);
        }}
        maxWidthClass="max-w-md"
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setPreviewReservation(null);
                setLinkedHighlightSkus([]);
              }}
              className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-[11px] font-medium"
            >
              關閉
            </button>
            <button
              type="button"
              onClick={() => {
                if (!previewReservation) return;
                const target = previewReservation;
                setPreviewReservation(null);
                setLinkedHighlightSkus([]);
                handleJumpToReservation(target.item, target.specSummary, target.unit);
              }}
              className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--primary-foreground)]"
            >
              <ExternalLink className="h-3 w-3" />
              前往客戶預扣檢視
            </button>
          </div>
        }
      >
        {previewReservation && (
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 text-xs">
            <div>
              <dt className="text-[var(--muted-foreground)]">出貨廠區</dt>
              <dd className="font-bold">
                {getSiteLabel(previewReservation.item.site_code, activeSites)}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--muted-foreground)]">預計取貨日</dt>
              <dd className="font-mono font-semibold">
                {previewReservation.item.due_date || "-"}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--muted-foreground)]">預扣狀態</dt>
              <dd className="font-semibold">{previewReservation.item.status}</dd>
            </div>
            <div>
              <dt className="text-[var(--muted-foreground)]">剩餘 / 原預扣</dt>
              <dd className="font-mono font-bold text-[var(--warning)]">
                {previewReservation.item.remaining_qty} / {previewReservation.item.original_qty}{" "}
                {previewReservation.unit || "支"}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--muted-foreground)]">製造單號</dt>
              <dd className="font-mono">{previewReservation.item.mo_no || "-"}</dd>
            </div>
            <div>
              <dt className="text-[var(--muted-foreground)]">銷貨單號</dt>
              <dd className="font-mono">{previewReservation.item.sales_order_no || "-"}</dd>
            </div>
            <div>
              <dt className="text-[var(--muted-foreground)]">建單人員</dt>
              <dd>{previewReservation.item.created_by || "-"}</dd>
            </div>
            <div>
              <dt className="text-[var(--muted-foreground)]">建立時間</dt>
              <dd className="font-mono">
                {formatDateTimeShort(previewReservation.item.created_at)}
              </dd>
            </div>
            <div className="col-span-2 border-t border-[var(--border)] pt-2">
              {previewReservation.item.bom_kit_sku ? (
                <div className="rounded-lg border border-amber-300 bg-amber-50/75 p-2.5 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      下單套件 A
                    </span>
                    <span className="font-mono text-xs font-bold text-amber-950">
                      {previewReservation.item.bom_kit_sku}
                    </span>
                  </div>
                  <div className="font-semibold text-[var(--foreground)]">
                    {previewReservation.item.bom_kit_spec ||
                      previewReservation.specSummary ||
                      "-"}
                  </div>
                  {previewReservation.item.bom_sibling_skus &&
                    previewReservation.item.bom_sibling_skus.length > 0 && (
                      <div className="font-mono text-[10.5px] text-amber-900">
                        庫存對應單體（已同框亮色）：
                        {previewReservation.item.bom_sibling_skus.join(" ＋ ")}
                      </div>
                    )}
                </div>
              ) : (
                <>
                  <dt className="text-[var(--muted-foreground)]">產品編號 / 規格</dt>
                  <dd className="mt-0.5 font-mono text-[11px] font-semibold">
                    {previewReservation.item.sku || "-"}
                  </dd>
                  <dd className="mt-0.5 text-[var(--foreground)]">
                    {previewReservation.item.spec_summary || previewReservation.specSummary || "-"}
                  </dd>
                </>
              )}
            </div>
            {previewReservation.item.note && (
              <div className="col-span-2 border-t border-[var(--border)] pt-2">
                <dt className="text-[var(--muted-foreground)]">備註</dt>
                <dd className="mt-0.5 text-[var(--foreground)]">
                  {previewReservation.item.note}
                </dd>
              </div>
            )}
          </dl>
        )}
      </SafeFormModal>

      <PasswordModal
        open={passwordModalOpen}
        displayName={currentUserName}
        hasPassword={currentAccountHasPassword}
        isMasterAdmin={isMasterAdminAccount}
        activeAdminLockCount={activeAdminLockCount}
        initialTab={passwordModalTab}
        onClose={() => setPasswordModalOpen(false)}
        onPasswordUpdated={() => void refreshAuthSession()}
        onSecurityChanged={() => void refreshAuthSession()}
        onLogout={() => void handleLogout()}
      />

      {/* 負數庫存提醒 → 一鍵前往「新增排程」（可選製造單或庫存單） */}
      <SafeFormModal
        open={negativeStockAlerts.length > 0}
        title="貼心提醒"
        maxWidthClass="max-w-md"
        closeOnBackdropClick
        onClose={() => setNegativeStockAlerts([])}
        footer={
          <>
            <button
              type="button"
              onClick={() => setNegativeStockAlerts([])}
              className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-1.5 text-xs font-medium text-[var(--foreground)]"
            >
              稍後再說
            </button>
            {canSchedule && (
              <button
                type="button"
                onClick={() => {
                  const list = negativeStockAlerts;
                  setNegativeStockAlerts([]);
                  if (list.length === 0) return;
                  const first = list[0];
                  setSchedPrefillItem({
                    sku: first.sku,
                    spec_summary: first.spec_summary,
                    nature: first.nature,
                    attribute: first.attribute,
                    material: first.material,
                    unit: first.unit,
                    qty: first.shortage_qty,
                    site_code: first.site_code,
                    customer_name: first.customer_name,
                    mo_no: first.mo_no,
                    items: list.map((it) => ({
                      sku: it.sku,
                      spec_summary: it.spec_summary,
                      nature: it.nature,
                      attribute: it.attribute,
                      material: it.material,
                      unit: it.unit,
                      qty: it.shortage_qty,
                      site_code: it.site_code,
                    })),
                    nonce: Date.now(),
                  });
                  setActiveTab("schedules");
                }}
                className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
              >
                <Factory className="h-3.5 w-3.5" />
                建立排程
              </button>
            )}
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="rounded-lg border border-[var(--error)]/40 bg-red-50/70 p-3 space-y-1.5">
            <div className="font-bold text-[var(--error)]">
              {negativeStockAlerts.length === 1
                ? `當前「${negativeStockAlerts[0].spec_summary || negativeStockAlerts[0].sku}」為負數（${negativeStockAlerts[0].current_qty}），是否建立排程？`
                : `當前有 ${negativeStockAlerts.length} 項品項庫存為負數，是否建立排程？`}
            </div>
            <div className="space-y-1 pt-1">
              {negativeStockAlerts.map((it) => (
                <div
                  key={`${it.sku}-${it.site_code || ""}`}
                  className="flex items-center justify-between gap-2 rounded bg-[var(--card)] px-2.5 py-1.5 text-[11px]"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-[var(--foreground)] truncate">
                      {it.spec_summary || it.sku}
                    </div>
                    <div className="font-mono text-[10px] text-[var(--muted-foreground)]">
                      {it.sku}
                      {it.site_code ? ` · ${SITE_LABELS[it.site_code] || it.site_code}` : ""}
                    </div>
                  </div>
                  <span className="shrink-0 font-mono font-bold text-[var(--error)]">
                    {it.current_qty} {it.unit || "支"}
                  </span>
                </div>
              ))}
            </div>
          </div>
          <div className="text-[11px] text-[var(--muted-foreground)]">
            {canSchedule
              ? "點擊下方「建立排程」將帶入缺口品項，可自由選擇建立「製造單」或「庫存單」。"
              : "您的帳號未開放建立排程權限，請通知生管協助安排。"}
          </div>
        </div>
      </SafeFormModal>

      {/* 全站統一「貼心提醒」對話框 */}
      <NoticeDialog
        open={noticeState.open}
        mode={noticeState.mode}
        title="貼心提醒"
        message={noticeState.message}
        confirmText={noticeState.confirmText}
        cancelText={noticeState.cancelText}
        placeholder={noticeState.placeholder}
        requiredInput={noticeState.requiredInput}
        danger={noticeState.danger}
        onConfirm={noticeState.onConfirm}
        onCancel={closeNotice}
      />
    </div>
  );
}
