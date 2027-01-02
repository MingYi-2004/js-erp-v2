"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Plus,
  LayoutList,
  Grid3X3,
  ClipboardCheck,
  Check,
  X,
  AlertTriangle,
  Loader2,
  Package,
  ChevronDown,
  ChevronRight,
  ArrowUp,
  ArrowDown,
  RotateCcw,
  Trash2,
  Sparkles,
  Pencil,
  ArrowRightLeft,
  CheckCircle2,
} from "lucide-react";
import { FolderTabsBar, type FolderTabItem } from "@/components/FolderTabsBar";
import { NoticeDialog } from "@/components/NoticeDialog";
import { SafeFormModal } from "@/components/SafeFormModal";
import { QuantityInput } from "@/components/QuantityInput";
import {
  compareSheetSizeLabel,
  isStandardSheetSize,
  parseSheetSize,
} from "@/lib/sheetSize";
import {
  DEFAULT_SITES,
  getSiteBadgeClass,
  getSiteLabel,
  type ActiveInventoryItem,
  type CatalogItem,
  type CustomInventoryItem,
  type PendingAuditItem,
  type SiteCode,
  type SiteItem,
} from "@/types/erp";

const MATRIX_FORMS = ["直式", "L", "T", "U", "D", "X", "45L", "45U", "45D"] as const;
const BASE_WIDTHS = ["50W", "100W", "150W", "200W", "300W", "400W"];
const MATERIAL_OPTIONS = ["鋁製", "黑鐵製", "鍍鋅製", "不鏽鋼製"] as const;
const SURFACE_OPTIONS = ["", "陽極處理", "粉體烤漆"] as const;
const MAIN_NATURES = ["線架", "線槽", "燈槽"] as const;
type MainNature = (typeof MAIN_NATURES)[number];

type CustomInvTabId =
  | "線架"
  | "線槽"
  | "燈槽"
  | "配件"
  | "custom"
  | "原料"
  | "low"
  | "地板插座"
  | "其他";
type ListCatTabId = "all" | CustomInvTabId;

const DEFAULT_CUSTOM_INV_TABS: CustomInvTabId[] = [
  "線架",
  "線槽",
  "燈槽",
  "配件",
  "custom",
];
const LOCKED_INV_TAB_IDS: ListCatTabId[] = ["all"];

const ALL_CUSTOM_INV_TAB_DEFS: Array<{
  id: CustomInvTabId;
  label: string;
  mobileLabel?: string;
  description: string;
  dotClass: string;
}> = [
  {
    id: "線架",
    label: "線架",
    description: "線架直式主體、彎頭、底板與蓋板",
    dotClass: "bg-[#3B82F6]",
  },
  {
    id: "線槽",
    label: "線槽",
    description: "線槽直式主體、彎頭、槽體與蓋板",
    dotClass: "bg-[#10B981]",
  },
  {
    id: "燈槽",
    label: "燈槽",
    description: "燈槽（擠型線槽）直式主體、彎頭與蓋板",
    dotClass: "bg-[#F59E0B]",
  },
  {
    id: "配件",
    label: "配件",
    description: "線架／線槽／燈槽／通用配件",
    dotClass: "bg-[#6366F1]",
  },
  {
    id: "custom",
    label: "客製(特殊品)",
    mobileLabel: "客製品",
    description: "特殊規格備註與未建檔客製品",
    dotClass: "bg-[#D97706]",
  },
  {
    id: "原料",
    label: "原料",
    description: "邊片、鋁擠料、板料、半成品等獨立原料",
    dotClass: "bg-[#14B8A6]",
  },
  {
    id: "low",
    label: "低庫存",
    description: "低於安全庫存或可用數不足的警戒品項",
    dotClass: "bg-[var(--error)]",
  },
  {
    id: "地板插座",
    label: "地板插座",
    description: "地板插座本體與相關另件",
    dotClass: "bg-[#8B5CF6]",
  },
  {
    id: "其他",
    label: "其他／加工",
    mobileLabel: "其他",
    description: "未歸屬上述類別之其他或加工品項",
    dotClass: "bg-[#64748B]",
  },
];

const VALID_CUSTOM_INV_TAB_SET = new Set<string>(ALL_CUSTOM_INV_TAB_DEFS.map((d) => d.id));
const RAW_MATERIAL_ATTRIBUTES = new Set(["原料", "鋁擠料", "鋁擠原料", "板料", "邊片"]);

interface MatrixSubOption {
  id: string;
  shortLabel: string;
  titleLabel: string;
}

const MATRIX_SUB_OPTIONS: Record<MainNature, MatrixSubOption[]> = {
  線架: [
    { id: "300", shortLabel: "300", titleLabel: "線架 (300)" },
    { id: "250", shortLabel: "250", titleLabel: "線架 (250)" },
    { id: "200", shortLabel: "200", titleLabel: "線架 (200)" },
    { id: "蓋板", shortLabel: "蓋板", titleLabel: "線架 · 蓋板" },
    { id: "密閉底板", shortLabel: "底板", titleLabel: "線架 · 密閉底板" },
    { id: "沖孔底板", shortLabel: "沖底", titleLabel: "線架 · 沖孔底板" },
  ],
  線槽: [
    { id: "槽體", shortLabel: "槽體", titleLabel: "線槽 · 槽體" },
    { id: "沖孔槽體", shortLabel: "沖孔槽體", titleLabel: "線槽 · 沖孔槽體" },
    { id: "蓋板", shortLabel: "蓋板", titleLabel: "線槽 · 蓋板" },
  ],
  燈槽: [
    { id: "槽體", shortLabel: "槽體", titleLabel: "燈槽 · 槽體" },
    { id: "蓋板", shortLabel: "蓋板", titleLabel: "燈槽 · 蓋板" },
  ],
};

interface MatrixWindowConfig {
  id: string;
  nature: MainNature;
  sub: string;
}

const DEFAULT_MATRIX_WINDOWS: MatrixWindowConfig[] = [
  { id: "def-tray", nature: "線架", sub: "300" },
  { id: "def-duct", nature: "線槽", sub: "槽體" },
  { id: "def-light", nature: "燈槽", sub: "槽體" },
];

function matchMatrixSub(item: ActiveInventoryItem, nature: MainNature, sub: string): boolean {
  if (item.nature !== nature) return false;
  const coverOpt = item.cover_option || "";
  const bodyStruct = item.body_structure || "";
  const form = classifyForm(item.form_type, item.spec_summary);
  const isCover = coverOpt === "單出蓋板" || item.form_type.includes("蓋板");
  const isStandalonePunchedBottom =
    bodyStruct === "單出沖孔底板" || item.form_type.includes("沖孔底板");
  const isStandaloneSolidBottom =
    bodyStruct === "單出密閉底板" ||
    (!isStandalonePunchedBottom &&
      (item.form_type.includes("密閉底板") || item.form_type.includes("/ 底板")));

  if (nature === "線架") {
    if (sub === "蓋板") return isCover;
    if (sub === "密閉底板") return isStandaloneSolidBottom;
    if (sub === "沖孔底板") return isStandalonePunchedBottom;
    if (isCover || isStandaloneSolidBottom || isStandalonePunchedBottom) return false;
    if (form === "直式") {
      const targetSpacing = `${sub}mm`;
      if (item.rung_spacing) return item.rung_spacing === targetSpacing;
      if (sub === "200") return /^2A[12]S\d/.test(item.sku);
      if (sub === "250") return /^(?:AA[12]|BB2|CC[123]|DD[12])S\d/.test(item.sku);
      return true;
    }
    return true;
  }

  if (nature === "線槽") {
    if (sub === "蓋板") return isCover;
    if (isCover) return false;
    const isPunched = bodyStruct === "沖孔槽體" || item.spec_summary.includes("沖孔槽體");
    if (sub === "沖孔槽體") return isPunched;
    return !isPunched;
  }

  if (sub === "蓋板") return isCover;
  return !isCover;
}

interface InventoryPanelProps {
  selectedSku: string | null;
  selectedSheetSize?: string | null;
  linkedHighlightSkus?: string[];
  canStockTx?: boolean;
  canApproveAudit?: boolean;
  userKey?: string;
  sites?: SiteItem[];
  onSelectInventoryItem: (item: ActiveInventoryItem) => void;
  onFocusScheduleOrders?: (item: ActiveInventoryItem) => void;
  onFocusReservations?: (item: ActiveInventoryItem) => void;
  onOpenStockAction: (sku?: string, spec?: string, sheetSize?: string) => void;
  onAuditReviewed?: () => void;
  refreshSignal: number;
}

/** 嚴格 0→9 再 A→Z 排列（同板料產編依整板→餘料排序） */
function compareSkuAsc(a: string, b: string): number {
  const ua = (a || "").toUpperCase();
  const ub = (b || "").toUpperCase();
  if (ua < ub) return -1;
  if (ua > ub) return 1;
  return 0;
}

function compareInventoryRow(a: ActiveInventoryItem, b: ActiveInventoryItem): number {
  const skuCmp = compareSkuAsc(a.sku, b.sku);
  if (skuCmp !== 0) return skuCmp;
  return compareSheetSizeLabel(a.sheet_size || "", b.sheet_size || "");
}

function parseNumericPrefix(label: string): number {
  const m = /\d+/.exec(label || "");
  return m ? Number.parseInt(m[0], 10) : Number.MAX_SAFE_INTEGER;
}

function classifyForm(formType: string, specSummary: string): string {
  const src = `${formType} ${specSummary}`.toUpperCase();
  if (src.includes("45L") || src.includes("45°L")) return "45L";
  if (src.includes("45U") || src.includes("45°U")) return "45U";
  if (src.includes("45D") || src.includes("45°D")) return "45D";
  if (/\bL\b|水平90°L|90°L|水平L/.test(src)) return "L";
  if (/\bT\b|水平T/.test(src)) return "T";
  if (/\bU\b|垂直90°U|90°U|垂直上/.test(src)) return "U";
  if (/\bD\b|垂直90°D|90°D|垂直下/.test(src)) return "D";
  if (/\bX\b|十字|水平X/.test(src)) return "X";
  return "直式";
}

function matchMaterialGroup(itemMaterial: string, filterMaterial: string): boolean {
  if (!filterMaterial) return true;
  if (filterMaterial === "黑鐵製" || filterMaterial === "鐵製") {
    return itemMaterial === "鐵製" || itemMaterial === "黑鐵製";
  }
  return itemMaterial === filterMaterial;
}

function isRawMaterialItem(item: ActiveInventoryItem): boolean {
  const nat = (item.nature || "").trim();
  const attr = (item.attribute || "").trim();
  if (nat === "原料") return true;
  if (RAW_MATERIAL_ATTRIBUTES.has(attr)) return true;
  return false;
}

function isAccessoryItem(item: ActiveInventoryItem): boolean {
  if (isRawMaterialItem(item)) return false;
  const nat = (item.nature || "").trim();
  const attr = (item.attribute || "").trim();
  return attr === "配件" || nat === "配件";
}

function classifyRawMaterialBucket(
  item: ActiveInventoryItem
): "線架" | "線槽" | "燈槽" | "板料" | "鋁擠料" | "通用／其他" {
  const nat = (item.nature || "").trim();
  const attr = (item.attribute || "").trim();
  if (attr === "板料") return "板料";
  if (attr === "鋁擠料" || attr === "鋁擠原料") return "鋁擠料";
  if (nat === "線架") return "線架";
  if (nat === "線槽") return "線槽";
  if (nat === "燈槽") return "燈槽";
  return "通用／其他";
}

function classifyAccessoryBucket(item: ActiveInventoryItem): "線架" | "線槽" | "燈槽" | "其他" {
  const nat = (item.nature || "").trim();
  const spec = (item.spec_summary || "").trim();
  // 「擠型線槽用」等同燈槽／燈槽用，因字面含「線槽」必須優先判斷歸屬燈槽
  if (nat === "燈槽" || spec.includes("燈槽") || spec.includes("擠型線槽")) return "燈槽";
  if (nat === "線架" || spec.includes("線架")) return "線架";
  if (nat === "線槽" || spec.includes("線槽")) return "線槽";
  return "其他";
}

export function InventoryPanel({
  selectedSku,
  selectedSheetSize = null,
  linkedHighlightSkus = [],
  canStockTx = true,
  canApproveAudit = false,
  userKey = "default",
  sites,
  onSelectInventoryItem,
  onFocusScheduleOrders,
  onFocusReservations,
  onOpenStockAction,
  onAuditReviewed,
  refreshSignal,
}: InventoryPanelProps) {
  const activeSites = useMemo(
    () => (sites && sites.length > 0 ? sites.filter((s) => s.is_active) : DEFAULT_SITES),
    [sites]
  );
  const [viewMode, setViewMode] = useState<"list" | "matrix" | "audits">("list");
  const [listCatTab, setListCatTab] = useState<ListCatTabId>("all");
  const [q, setQ] = useState("");

  // 個人自訂清單頁籤（依登入員工獨立記憶於本機瀏覽器；預設保留 線架/線槽/燈槽/配件/客製）
  const listTabStorageKey = `js_erp_v2_inv_list_tabs_${userKey}`;
  const [customInvTabs, setCustomInvTabs] = useState<CustomInvTabId[]>(DEFAULT_CUSTOM_INV_TABS);
  const [customizeTabsOpen, setCustomizeTabsOpen] = useState(false);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(listTabStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          const valid = Array.from(
            new Set(
              parsed.filter(
                (id): id is CustomInvTabId =>
                  typeof id === "string" && VALID_CUSTOM_INV_TAB_SET.has(id)
              )
            )
          );
          setCustomInvTabs(valid);
          return;
        }
      }
    } catch {
      // ignore
    }
    setCustomInvTabs(DEFAULT_CUSTOM_INV_TABS);
  }, [listTabStorageKey]);

  const saveCustomInvTabs = useCallback(
    (next: CustomInvTabId[]) => {
      const deduped = Array.from(new Set(next));
      setCustomInvTabs(deduped);
      setListCatTab((prev) => (prev === "all" || deduped.includes(prev) ? prev : "all"));
      try {
        window.localStorage.setItem(listTabStorageKey, JSON.stringify(deduped));
      } catch {
        // ignore
      }
    },
    [listTabStorageKey]
  );

  const isCustomInvTabsModified = useMemo(() => {
    if (customInvTabs.length !== DEFAULT_CUSTOM_INV_TABS.length) return true;
    return customInvTabs.some((id, idx) => id !== DEFAULT_CUSTOM_INV_TABS[idx]);
  }, [customInvTabs]);

  const handleToggleCustomInvTab = (id: CustomInvTabId) => {
    if (customInvTabs.includes(id)) {
      saveCustomInvTabs(customInvTabs.filter((t) => t !== id));
    } else {
      saveCustomInvTabs([...customInvTabs, id]);
    }
  };

  const handleMoveCustomInvTab = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= customInvTabs.length) return;
    const next = [...customInvTabs];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    saveCustomInvTabs(next);
  };

  const handleReorderFolderTabs = useCallback(
    (nextFullOrder: ListCatTabId[]) => {
      const nextCustom = nextFullOrder.filter(
        (id): id is CustomInvTabId => id !== "all" && VALID_CUSTOM_INV_TAB_SET.has(id)
      );
      saveCustomInvTabs(nextCustom);
    },
    [saveCustomInvTabs]
  );

  // 客製／特殊備註庫存（非標準品）
  const [customItems, setCustomItems] = useState<CustomInventoryItem[]>([]);
  const [editingCustomItem, setEditingCustomItem] = useState<CustomInventoryItem | null>(null);
  const [customActionMode, setCustomActionMode] = useState<"out" | "in" | "edit">("out");
  const [customActionSite, setCustomActionSite] = useState<SiteCode>("JS1");
  const [customActionQty, setCustomActionQty] = useState(1);
  const [customActionReason, setCustomActionReason] = useState("");
  const [customEditSpec, setCustomEditSpec] = useState("");
  const [customEditRemark, setCustomEditRemark] = useState("");
  const [customEditUnit, setCustomEditUnit] = useState("只");
  const [customEditNote, setCustomEditNote] = useState("");
  const [customEditSiteQtys, setCustomEditSiteQtys] = useState<Record<string, string>>({});
  const [customSaving, setCustomSaving] = useState(false);
  const [customError, setCustomError] = useState("");
  const [customBanner, setCustomBanner] = useState("");
  const [deleteCustomConfirm, setDeleteCustomConfirm] = useState<CustomInventoryItem | null>(null);

  // 客製／特殊品：右下角「修正品項／產編」內嵌面板狀態（支援更名、換關聯產編、臨時新品轉正併入正式庫存）
  const [customIdentityOpen, setCustomIdentityOpen] = useState(false);
  const [customIdentityMode, setCustomIdentityMode] = useState<
    "remark_variant" | "unlisted" | "promote_standard"
  >("remark_variant");
  const [customIdSku, setCustomIdSku] = useState("");
  const [customIdSpec, setCustomIdSpec] = useState("");
  const [customIdRemark, setCustomIdRemark] = useState("");
  const [customIdNature, setCustomIdNature] = useState("");
  const [customIdAttr, setCustomIdAttr] = useState("");
  const [customIdUnit, setCustomIdUnit] = useState("只");
  const [customIdNote, setCustomIdNote] = useState("");
  const [customIdReason, setCustomIdReason] = useState("");
  const [customIdCatFilter, setCustomIdCatFilter] = useState<
    "全部" | "配件" | "燈槽" | "線架" | "線槽"
  >("全部");
  const [customIdSkuQuery, setCustomIdSkuQuery] = useState("");
  const [customIdSkuResults, setCustomIdSkuResults] = useState<CatalogItem[]>([]);
  const [customIdSkuSearching, setCustomIdSkuSearching] = useState(false);
  const [customIdDuplicateConflict, setCustomIdDuplicateConflict] = useState<{
    id: string;
    base_sku: string;
    spec_summary: string;
    remark_label: string;
    total_qty: number;
    unit: string;
  } | null>(null);
  const customSkuTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 手動新增客製／特殊品彈窗
  const [addCustomOpen, setAddCustomOpen] = useState(false);
  const [addCustomKind, setAddCustomKind] = useState<"unlisted" | "remark_variant">("unlisted");
  const [addCustomBaseSku, setAddCustomBaseSku] = useState("");
  const [addCustomSpec, setAddCustomSpec] = useState("");
  const [addCustomRemark, setAddCustomRemark] = useState("");
  const [addCustomUnit, setAddCustomUnit] = useState("只");
  const [addCustomSite, setAddCustomSite] = useState<SiteCode>("JS1");
  const [addCustomQty, setAddCustomQty] = useState(1);
  const [addCustomNote, setAddCustomNote] = useState("");
  const [addCustomSaving, setAddCustomSaving] = useState(false);
  const [addCustomError, setAddCustomError] = useState("");

  // 盤點待審核清單狀態
  const [auditFilter, setAuditFilter] = useState<"待審核" | "ALL">("待審核");
  const [audits, setAudits] = useState<PendingAuditItem[]>([]);
  const [pendingAuditCount, setPendingAuditCount] = useState(0);
  const [auditsLoading, setAuditsLoading] = useState(false);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<PendingAuditItem | null>(null);
  const [auditAlertMsg, setAuditAlertMsg] = useState("");

  // 矩陣篩選條件（材質＋表面處理＋高度＋廠區）
  const [matrixMaterial, setMatrixMaterial] = useState<string>("鋁製");
  const [matrixSurface, setMatrixSurface] = useState<string>("");
  const [matrixHeight, setMatrixHeight] = useState<string>("");
  const [matrixSite, setMatrixSite] = useState<SiteCode | "">("");

  // 個人自訂矩陣視窗（依登入員工獨立記憶，預設線架/線槽/燈槽 3 張）
  const matrixWindowStorageKey = `js_erp_v2_matrix_windows_${userKey}`;
  const [matrixWindows, setMatrixWindows] = useState<MatrixWindowConfig[]>(DEFAULT_MATRIX_WINDOWS);
  const [addWindowOpen, setAddWindowOpen] = useState(false);
  const [newWinNature, setNewWinNature] = useState<MainNature>("線架");
  const [newWinSub, setNewWinSub] = useState<string>("250");

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(matrixWindowStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed) && parsed.length > 0) {
          const valid = parsed.filter(
            (w): w is MatrixWindowConfig =>
              Boolean(w && typeof w === "object") &&
              MAIN_NATURES.includes((w as MatrixWindowConfig).nature) &&
              typeof (w as MatrixWindowConfig).sub === "string" &&
              typeof (w as MatrixWindowConfig).id === "string"
          );
          if (valid.length > 0) {
            setMatrixWindows(valid);
            return;
          }
        }
      }
    } catch {
      // ignore
    }
    setMatrixWindows(DEFAULT_MATRIX_WINDOWS);
  }, [matrixWindowStorageKey]);

  const saveMatrixWindows = (next: MatrixWindowConfig[]) => {
    setMatrixWindows(next);
    try {
      window.localStorage.setItem(matrixWindowStorageKey, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleUpdateWindowSub = (winId: string, nextSub: string) => {
    saveMatrixWindows(
      matrixWindows.map((w) => (w.id === winId ? { ...w, sub: nextSub } : w))
    );
  };

  const handleMoveWindow = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= matrixWindows.length) return;
    const next = [...matrixWindows];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    saveMatrixWindows(next);
  };

  const handleRemoveWindow = (winId: string) => {
    if (matrixWindows.length <= 1) return;
    saveMatrixWindows(matrixWindows.filter((w) => w.id !== winId));
  };

  const handleAddWindow = () => {
    const nextWin: MatrixWindowConfig = {
      id: `win_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      nature: newWinNature,
      sub: newWinSub,
    };
    saveMatrixWindows([...matrixWindows, nextWin]);
    setAddWindowOpen(false);
  };

  const isCustomWindows = useMemo(() => {
    if (matrixWindows.length !== DEFAULT_MATRIX_WINDOWS.length) return true;
    return matrixWindows.some(
      (w, i) =>
        w.nature !== DEFAULT_MATRIX_WINDOWS[i].nature ||
        w.sub !== DEFAULT_MATRIX_WINDOWS[i].sub
    );
  }, [matrixWindows]);

  // 各分區縮放狀態（清單、矩陣、配件皆支援點擊標頭縮放）
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const toggleSection = (key: string) => {
    setCollapsedSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const [items, setItems] = useState<ActiveInventoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const hasLoadedInvRef = useRef(false);

  // 單向連動：點選槽體列時，同步以淡藍色標示對應共用蓋板（點選蓋板本身不反向連動槽體）
  const pairedCoverSkuSet = useMemo(() => {
    if (!selectedSku) return new Set<string>();
    const current = items.find((it) => it.sku === selectedSku);
    return new Set(current?.paired_cover_skus ?? []);
  }, [items, selectedSku]);

  const fetchInventory = useCallback(async () => {
    const isInitial = !hasLoadedInvRef.current;
    if (isInitial) setLoading(true);
    setErrorMsg("");
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set("q", q.trim());

      const customParams = new URLSearchParams();
      if (q.trim()) customParams.set("q", q.trim());

      const [res, customRes] = await Promise.all([
        fetch(`/api/inventory?${params.toString()}`, { cache: "no-store" }),
        fetch(`/api/custom-inventory?${customParams.toString()}`, { cache: "no-store" }).catch(
          () => null
        ),
      ]);
      const json = (await res.json()) as { items?: ActiveInventoryItem[]; error?: string };
      if (!res.ok) {
        setErrorMsg(json.error || "讀取庫存失敗");
        if (isInitial) setItems([]);
        return;
      }
      setItems(json.items ?? []);
      if (customRes && customRes.ok) {
        const customJson = (await customRes.json()) as { items?: CustomInventoryItem[] };
        setCustomItems(customJson.items ?? []);
      }
      hasLoadedInvRef.current = true;
    } catch {
      setErrorMsg("連線失敗");
      if (isInitial) setItems([]);
    } finally {
      if (isInitial) setLoading(false);
    }
  }, [q]);

  const openCustomItemModal = (it: CustomInventoryItem) => {
    const firstNonZeroSite =
      activeSites.find((s) => (it.site_quantities?.[s.code] ?? 0) > 0)?.code ||
      activeSites[0]?.code ||
      "JS1";
    setEditingCustomItem(it);
    setCustomActionMode("out");
    setCustomActionSite(firstNonZeroSite);
    setCustomActionQty(1);
    setCustomActionReason("");
    setCustomEditSpec(it.spec_summary);
    setCustomEditRemark(it.remark_label || "");
    setCustomEditUnit(it.unit || "只");
    setCustomEditNote(it.note || "");
    const siteMap: Record<string, string> = {};
    for (const s of activeSites) {
      siteMap[s.code] = String(it.site_quantities?.[s.code] ?? 0);
    }
    setCustomEditSiteQtys(siteMap);
    setCustomError("");
    // 重置品項／產編修正面板
    setCustomIdentityOpen(false);
    setCustomIdentityMode(it.item_kind === "remark_variant" ? "remark_variant" : "unlisted");
    setCustomIdSku(it.base_sku || "");
    setCustomIdSpec(it.spec_summary || "");
    setCustomIdRemark(it.remark_label || "");
    setCustomIdNature(it.nature || "");
    setCustomIdAttr(it.attribute || "");
    setCustomIdUnit(it.unit || "只");
    setCustomIdNote(it.note || "");
    setCustomIdReason("");
    setCustomIdCatFilter("全部");
    setCustomIdSkuQuery("");
    setCustomIdSkuResults([]);
    setCustomIdSkuSearching(false);
    setCustomIdDuplicateConflict(null);
  };

  const searchCustomCatalog = (
    text: string,
    overrideCat?: "全部" | "配件" | "燈槽" | "線架" | "線槽"
  ) => {
    const cat = overrideCat ?? customIdCatFilter;
    setCustomIdSkuQuery(text);
    if (overrideCat) setCustomIdCatFilter(overrideCat);
    if (customSkuTimerRef.current) clearTimeout(customSkuTimerRef.current);
    const trimmed = text.trim();
    if (!trimmed) {
      setCustomIdSkuResults([]);
      setCustomIdSkuSearching(false);
      return;
    }
    customSkuTimerRef.current = setTimeout(async () => {
      setCustomIdSkuSearching(true);
      try {
        const params = new URLSearchParams({
          q: trimmed,
          pageSize: "25",
          stockableOnly: "true",
          smartPrefix: "true",
          excludeBomKits: "true",
        });
        if (cat === "配件") params.set("attribute", "配件");
        else if (cat === "燈槽" || cat === "線架" || cat === "線槽") {
          params.set("nature", cat);
        }
        const res = await fetch(`/api/catalog?${params.toString()}`, { cache: "no-store" });
        if (res.ok) {
          const json = (await res.json()) as { items?: CatalogItem[] };
          setCustomIdSkuResults(json.items ?? []);
        }
      } finally {
        setCustomIdSkuSearching(false);
      }
    }, 110);
  };

  const toggleCustomIdentityEditor = () => {
    if (!editingCustomItem) return;
    if (!customIdentityOpen) {
      setCustomIdentityMode(
        editingCustomItem.item_kind === "remark_variant" ? "remark_variant" : "unlisted"
      );
      setCustomIdSku(editingCustomItem.base_sku || "");
      setCustomIdSpec(editingCustomItem.spec_summary || "");
      setCustomIdRemark(editingCustomItem.remark_label || "");
      setCustomIdNature(editingCustomItem.nature || "");
      setCustomIdAttr(editingCustomItem.attribute || "");
      setCustomIdUnit(editingCustomItem.unit || "只");
      setCustomIdNote(editingCustomItem.note || "");
      setCustomIdReason("");
      setCustomIdSkuQuery("");
      setCustomIdSkuResults([]);
      setCustomIdDuplicateConflict(null);
      setCustomError("");
      setCustomIdentityOpen(true);
    } else {
      setCustomIdentityOpen(false);
      setCustomIdDuplicateConflict(null);
      setCustomError("");
    }
  };

  const handleSaveCustomIdentity = async (mergeIfDuplicate = false) => {
    if (!editingCustomItem) return;
    setCustomError("");
    setCustomIdDuplicateConflict(null);

    if (customIdentityMode === "promote_standard") {
      if (!customIdSku.trim()) {
        setCustomError("請先搜尋並點選要轉正併入的 ERP 正式產品編號");
        return;
      }
    } else if (customIdentityMode === "remark_variant") {
      if (!customIdSku.trim()) {
        setCustomError("請先搜尋並點選要關聯的 ERP 正式產品編號");
        return;
      }
      if (!customIdRemark.trim()) {
        setCustomError(
          "同編特殊規格品必須填寫特殊備註（如 3.0t、14勾、毛料）；若要直接併入標準庫存，請切換「轉正併入正式庫存」"
        );
        return;
      }
    } else {
      if (!customIdSpec.trim()) {
        setCustomError("請填寫客製／臨時新品品名規格");
        return;
      }
    }

    setCustomSaving(true);
    try {
      const payload =
        customIdentityMode === "promote_standard"
          ? {
              id: editingCustomItem.id,
              mode: "promote_standard",
              target_sku: customIdSku.trim(),
              reason: customIdReason.trim(),
            }
          : {
              id: editingCustomItem.id,
              mode: "reclassify",
              item_kind: customIdentityMode,
              base_sku: customIdentityMode === "remark_variant" ? customIdSku.trim() : "",
              spec_summary: customIdSpec.trim(),
              remark_label: customIdRemark.trim(),
              nature: customIdNature.trim(),
              attribute: customIdAttr.trim(),
              unit: customIdUnit.trim() || "只",
              note: customIdNote.trim(),
              merge_if_duplicate: mergeIfDuplicate,
            };

      const res = await fetch("/api/custom-inventory", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        promoted?: boolean;
        merged?: boolean;
        target_sku?: string;
        target_spec?: string;
        duplicate_conflict?: boolean;
        duplicate_item?: {
          id: string;
          base_sku: string;
          spec_summary: string;
          remark_label: string;
          total_qty: number;
          unit: string;
        };
      };

      if (!res.ok || !json.ok) {
        if (res.status === 409 && json.duplicate_conflict && json.duplicate_item) {
          setCustomIdDuplicateConflict(json.duplicate_item);
          setCustomError(json.error || "已有相同品項，可確認合併數量");
          return;
        }
        setCustomError(json.error || "修正失敗");
        return;
      }

      const successText = json.promoted
        ? `已轉正併入正式產編 ${json.target_sku}（${json.target_spec || ""}），原客製／臨時新品列已移除`
        : json.merged
        ? `已修正品項並自動合併數量至「${customIdSku ? `${customIdSku} ` : ""}${customIdSpec || customIdSku}」`
        : `已修正品項／產編：${customIdSku ? `${customIdSku} ` : ""}${customIdSpec || customIdSku}${
            customIdRemark.trim() ? `（備註：${customIdRemark.trim()}）` : ""
          }`;

      setEditingCustomItem(null);
      setCustomIdentityOpen(false);
      setCustomBanner(successText);
      await fetchInventory();
      onAuditReviewed?.();
    } catch {
      setCustomError("連線失敗");
    } finally {
      setCustomSaving(false);
    }
  };

  const handleSaveCustomAction = async () => {
    if (!editingCustomItem) return;
    setCustomError("");
    setCustomSaving(true);
    try {
      const payload =
        customActionMode === "edit"
          ? {
              id: editingCustomItem.id,
              mode: "set",
              spec_summary: customEditSpec.trim(),
              remark_label: customEditRemark.trim(),
              unit: customEditUnit.trim() || "只",
              note: customEditNote.trim(),
              site_quantities: Object.fromEntries(
                activeSites.map((s) => [
                  s.code,
                  Math.max(0, parseInt(customEditSiteQtys[s.code] || "0", 10) || 0),
                ])
              ),
              reason: customActionReason.trim(),
            }
          : {
              id: editingCustomItem.id,
              mode: "delta",
              site_code: customActionSite,
              delta_qty: customActionMode === "out" ? -Math.abs(customActionQty) : Math.abs(customActionQty),
              reason: customActionReason.trim(),
            };

      const res = await fetch("/api/custom-inventory", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setCustomError(json.error || "更新失敗");
        return;
      }
      setEditingCustomItem(null);
      await fetchInventory();
      onAuditReviewed?.();
    } catch {
      setCustomError("連線失敗");
    } finally {
      setCustomSaving(false);
    }
  };

  const handleDeleteCustomItem = async () => {
    if (!deleteCustomConfirm) return;
    const target = deleteCustomConfirm;
    setDeleteCustomConfirm(null);
    try {
      const res = await fetch(`/api/custom-inventory?id=${encodeURIComponent(target.id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setEditingCustomItem(null);
        await fetchInventory();
        onAuditReviewed?.();
      }
    } catch {
      // ignore
    }
  };

  const handleCreateCustomItem = async () => {
    setAddCustomError("");
    if (addCustomKind === "remark_variant" && !addCustomBaseSku.trim()) {
      setAddCustomError("請填寫關聯的標準產品編號（如 AA101010）");
      return;
    }
    if (addCustomKind === "remark_variant" && !addCustomRemark.trim()) {
      setAddCustomError("請填寫特殊規格備註（如 3.0t、3孔）");
      return;
    }
    if (addCustomKind === "unlisted" && !addCustomSpec.trim()) {
      setAddCustomError("請填寫客製／臨時新品品名規格");
      return;
    }
    setAddCustomSaving(true);
    try {
      const res = await fetch("/api/custom-inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          item_kind: addCustomKind,
          base_sku: addCustomKind === "remark_variant" ? addCustomBaseSku.trim() : "",
          spec_summary: addCustomSpec.trim(),
          remark_label: addCustomRemark.trim(),
          unit: addCustomUnit.trim() || "只",
          site_quantities: { [addCustomSite]: Math.max(0, addCustomQty) },
          note: addCustomNote.trim(),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setAddCustomError(json.error || "新增失敗");
        return;
      }
      setAddCustomOpen(false);
      await fetchInventory();
      onAuditReviewed?.();
    } catch {
      setAddCustomError("連線失敗");
    } finally {
      setAddCustomSaving(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchInventory();
    }, 150);
    return () => clearTimeout(timer);
  }, [fetchInventory, refreshSignal]);

  const fetchAudits = useCallback(async () => {
    setAuditsLoading(true);
    try {
      const res = await fetch(`/api/stock/audits?status=${encodeURIComponent(auditFilter)}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json()) as {
        items?: PendingAuditItem[];
        pendingCount?: number;
      };
      setAudits(json.items ?? []);
      setPendingAuditCount(json.pendingCount ?? 0);
    } catch {
      // ignore
    } finally {
      setAuditsLoading(false);
    }
  }, [auditFilter]);

  useEffect(() => {
    void fetchAudits();
  }, [fetchAudits, refreshSignal]);

  const handleReviewAudit = async (
    audit: PendingAuditItem,
    decision: "approve" | "reject",
    reviewNote = ""
  ) => {
    setReviewingId(audit.id);
    try {
      const res = await fetch("/api/stock/audits", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: audit.id,
          decision,
          review_note: reviewNote,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setAuditAlertMsg(json.error || "審核失敗");
        return;
      }
      await Promise.all([fetchAudits(), fetchInventory()]);
      onAuditReviewed?.();
    } catch {
      setAuditAlertMsg("連線失敗，請稍後重試");
    } finally {
      setReviewingId(null);
    }
  };

  const alertCount = useMemo(
    () => items.filter((i) => i.alert_level !== "ok").length,
    [items]
  );

  // 獨立分離：主體／彎頭（線架 / 線槽 / 燈槽）、配件、獨立原料、地板插座、其他／加工
  const mainSections = useMemo(() => {
    const mainOnly = items.filter((i) => !isRawMaterialItem(i) && !isAccessoryItem(i));
    return MAIN_NATURES.map((nature) => ({
      title: nature,
      rows: mainOnly
        .filter((i) => i.nature === nature)
        .sort((a, b) => compareSkuAsc(a.sku, b.sku)),
    }));
  }, [items]);

  const accessoryItems = useMemo(
    () =>
      items
        .filter((i) => isAccessoryItem(i))
        .sort((a, b) => compareSkuAsc(a.sku, b.sku)),
    [items]
  );

  const rawMaterialItems = useMemo(
    () =>
      items
        .filter((i) => isRawMaterialItem(i))
        .sort(compareInventoryRow),
    [items]
  );

  const rawMaterialSections = useMemo(() => {
    const buckets: Array<{
      key: "線架" | "線槽" | "燈槽" | "板料" | "鋁擠料" | "通用／其他";
      title: string;
    }> = [
      { key: "線架", title: "線架用原料（邊片／用料）" },
      { key: "線槽", title: "線槽用原料" },
      { key: "燈槽", title: "燈槽用原料" },
      { key: "鋁擠料", title: "鋁擠料" },
      { key: "板料", title: "板料" },
      { key: "通用／其他", title: "通用／加工原料" },
    ];
    return buckets
      .map((b) => ({
        key: `raw_${b.key}`,
        title: b.title,
        rows: rawMaterialItems
          .filter((i) => classifyRawMaterialBucket(i) === b.key)
          .sort(compareInventoryRow),
      }))
      .filter((s) => s.rows.length > 0);
  }, [rawMaterialItems]);

  const floorBoxItems = useMemo(
    () =>
      items
        .filter(
          (i) => !isRawMaterialItem(i) && !isAccessoryItem(i) && (i.nature || "").trim() === "地板插座"
        )
        .sort((a, b) => compareSkuAsc(a.sku, b.sku)),
    [items]
  );

  const otherItems = useMemo(
    () =>
      items
        .filter(
          (i) =>
            !isRawMaterialItem(i) &&
            !isAccessoryItem(i) &&
            !MAIN_NATURES.includes(i.nature as MainNature) &&
            (i.nature || "").trim() !== "地板插座"
        )
        .sort((a, b) => compareSkuAsc(a.sku, b.sku)),
    [items]
  );

  const lowStockItems = useMemo(
    () =>
      items
        .filter((i) => i.alert_level !== "ok")
        .sort((a, b) => compareSkuAsc(a.sku, b.sku)),
    [items]
  );

  const lowStockSections = useMemo(() => {
    const sections: Array<{ key: string; title: string; rows: ActiveInventoryItem[] }> = [];
    for (const nature of MAIN_NATURES) {
      const rows = lowStockItems.filter(
        (i) => !isRawMaterialItem(i) && !isAccessoryItem(i) && i.nature === nature
      );
      if (rows.length > 0) {
        sections.push({ key: `low_${nature}`, title: nature, rows });
      }
    }
    const lowAcc = lowStockItems.filter((i) => isAccessoryItem(i));
    if (lowAcc.length > 0) {
      sections.push({ key: "low_配件", title: "配件", rows: lowAcc });
    }
    const lowRaw = lowStockItems.filter((i) => isRawMaterialItem(i));
    if (lowRaw.length > 0) {
      sections.push({ key: "low_原料", title: "原料", rows: lowRaw });
    }
    const lowFloor = lowStockItems.filter(
      (i) => !isRawMaterialItem(i) && !isAccessoryItem(i) && (i.nature || "").trim() === "地板插座"
    );
    if (lowFloor.length > 0) {
      sections.push({ key: "low_地板插座", title: "地板插座", rows: lowFloor });
    }
    const lowOther = lowStockItems.filter(
      (i) =>
        !isRawMaterialItem(i) &&
        !isAccessoryItem(i) &&
        !MAIN_NATURES.includes(i.nature as MainNature) &&
        (i.nature || "").trim() !== "地板插座"
    );
    if (lowOther.length > 0) {
      sections.push({ key: "low_其他", title: "其他／加工", rows: lowOther });
    }
    return sections;
  }, [lowStockItems]);

  const tabCountById = useMemo<Record<CustomInvTabId, number>>(() => {
    const rackCount = mainSections.find((s) => s.title === "線架")?.rows.length ?? 0;
    const trayCount = mainSections.find((s) => s.title === "線槽")?.rows.length ?? 0;
    const lightCount = mainSections.find((s) => s.title === "燈槽")?.rows.length ?? 0;
    return {
      線架: rackCount,
      線槽: trayCount,
      燈槽: lightCount,
      配件: accessoryItems.length,
      custom: customItems.length,
      原料: rawMaterialItems.length,
      low: alertCount,
      地板插座: floorBoxItems.length,
      其他: otherItems.length,
    };
  }, [
    mainSections,
    accessoryItems.length,
    customItems.length,
    rawMaterialItems.length,
    alertCount,
    floorBoxItems.length,
    otherItems.length,
  ]);

  const inventoryFolderTabs = useMemo<FolderTabItem<ListCatTabId>[]>(() => {
    const defMap = new Map(ALL_CUSTOM_INV_TAB_DEFS.map((d) => [d.id, d]));
    const customList: FolderTabItem<ListCatTabId>[] = customInvTabs
      .map((id) => {
        const def = defMap.get(id);
        if (!def) return null;
        return {
          id: def.id,
          label: def.label,
          mobileLabel: def.mobileLabel,
          count: tabCountById[def.id],
          dotClass: def.dotClass,
        };
      })
      .filter(Boolean) as FolderTabItem<ListCatTabId>[];
    return [{ id: "all", label: "全部" }, ...customList];
  }, [customInvTabs, tabCountById]);

  const accessorySections = useMemo(() => {
    const buckets: Array<{ key: "線架" | "線槽" | "燈槽" | "其他"; title: string }> = [
      { key: "線架", title: "搭配線架" },
      { key: "線槽", title: "搭配線槽" },
      { key: "燈槽", title: "搭配燈槽" },
      { key: "其他", title: "其他 / 通用配件" },
    ];
    return buckets.map((b) => ({
      title: b.title,
      rows: accessoryItems
        .filter((i) => classifyAccessoryBucket(i) === b.key)
        .sort((a, bItem) => compareSkuAsc(a.sku, bItem.sku)),
    }));
  }, [accessoryItems]);

  // 矩陣可用高度快篩選項（依目前材質與表面處理下三大主體實際存在的高度，排除配件與原料）
  const matrixMaterialItems = useMemo(
    () =>
      items.filter((item) => {
        if (isRawMaterialItem(item) || isAccessoryItem(item)) return false;
        if (!MAIN_NATURES.includes(item.nature as (typeof MAIN_NATURES)[number])) return false;
        if (!matchMaterialGroup(item.material, matrixMaterial)) return false;
        if (matrixSurface && (item.surface_treatment || "-") !== matrixSurface) return false;
        return true;
      }),
    [items, matrixMaterial, matrixSurface]
  );

  const availableHeights = useMemo(() => {
    const set = new Set<string>();
    for (const it of matrixMaterialItems) {
      if (it.h_label) set.add(it.h_label);
    }
    return Array.from(set).sort((a, b) => parseNumericPrefix(a) - parseNumericPrefix(b));
  }, [matrixMaterialItems]);

  useEffect(() => {
    if (matrixHeight && !availableHeights.includes(matrixHeight)) {
      setMatrixHeight("");
    }
  }, [availableHeights, matrixHeight]);

  // 計算每個 (主體 × 子分類) 是否有在庫品項，供膠囊顯示綠點提示
  const subHasItemsMap = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const nat of MAIN_NATURES) {
      for (const opt of MATRIX_SUB_OPTIONS[nat]) {
        const hit = matrixMaterialItems.some((it) => matchMatrixSub(it, nat, opt.id));
        map.set(`${nat}__${opt.id}`, hit);
      }
    }
    return map;
  }, [matrixMaterialItems]);

  // 依個人自訂視窗清單動態建構每一張矩陣卡
  const matrixWindowViews = useMemo(() => {
    return matrixWindows.map((win) => {
      const subMeta =
        MATRIX_SUB_OPTIONS[win.nature].find((o) => o.id === win.sub) ||
        MATRIX_SUB_OPTIONS[win.nature][0];
      const filtered = matrixMaterialItems.filter((it) => {
        if (!matchMatrixSub(it, win.nature, subMeta.id)) return false;
        if (matrixHeight && it.h_label && it.h_label !== matrixHeight) return false;
        return true;
      });

      const widthToHeights = new Map<string, Set<string>>();
      const cellMap = new Map<string, ActiveInventoryItem[]>();

      for (const item of filtered) {
        const w = item.w1_label || "其他";
        const h = item.h_label || "";
        if (!widthToHeights.has(w)) widthToHeights.set(w, new Set());
        widthToHeights.get(w)!.add(h);

        const form = classifyForm(item.form_type, item.spec_summary);
        const rowKey = `${w}__${h}`;
        const cellKey = `${rowKey}__${form}`;
        const list = cellMap.get(cellKey) ?? [];
        list.push(item);
        cellMap.set(cellKey, list);
      }

      const allWidths = new Set<string>(BASE_WIDTHS);
      for (const w of widthToHeights.keys()) {
        allWidths.add(w);
      }

      const sortedWidths = Array.from(allWidths).sort((a, b) => {
        const na = parseNumericPrefix(a);
        const nb = parseNumericPrefix(b);
        if (na !== nb) return na - nb;
        return a.localeCompare(b, "en");
      });

      const rows: Array<{ key: string; label: string; width: string; height: string }> = [];
      for (const w of sortedWidths) {
        const hSet = widthToHeights.get(w);
        if (!hSet || hSet.size === 0) {
          if (BASE_WIDTHS.includes(w)) {
            rows.push({
              key: `${w}__`,
              label: matrixHeight && subMeta.id !== "蓋板" ? `${w}×${matrixHeight}` : w,
              width: w,
              height: "",
            });
          }
        } else {
          const sortedH = Array.from(hSet).sort(
            (a, b) => parseNumericPrefix(a) - parseNumericPrefix(b)
          );
          for (const h of sortedH) {
            rows.push({
              key: `${w}__${h}`,
              label: h ? `${w}×${h}` : w,
              width: w,
              height: h,
            });
          }
        }
      }

      return {
        win,
        subMeta,
        hasItems: filtered.length > 0,
        rows,
        cellMap,
      };
    });
  }, [matrixWindows, matrixMaterialItems, matrixHeight]);

  const getSiteQty = (item: ActiveInventoryItem, site: SiteCode | "") => {
    if (!site) return item.available_qty;
    if (item.site_quantities && site in item.site_quantities) {
      return item.site_quantities[site] ?? 0;
    }
    if (site === "JS1") return item.js1_qty;
    if (site === "JSH") return item.jsh_qty;
    if (site === "W3") return item.w3_qty;
    return 0;
  };

  const getSiteSchedQty = (item: ActiveInventoryItem, site: SiteCode) => {
    if (item.site_sched_quantities && site in item.site_sched_quantities) {
      return item.site_sched_quantities[site] ?? 0;
    }
    if (site === "JS1") return item.js1_sched_qty ?? 0;
    if (site === "JSH") return item.jsh_sched_qty ?? 0;
    return 0;
  };

  const getTotalScheduleSummary = (item: ActiveInventoryItem) => {
    const siteEntries =
      item.site_sched_quantities && Object.keys(item.site_sched_quantities).length > 0
        ? Object.entries(item.site_sched_quantities).filter(([, qty]) => (Number(qty) || 0) > 0)
        : [
            ...(item.js1_sched_qty ? ([["JS1", item.js1_sched_qty]] as [string, number][]) : []),
            ...(item.jsh_sched_qty ? ([["JSH", item.jsh_sched_qty]] as [string, number][]) : []),
          ];
    const factorySchedTotal = siteEntries.reduce((sum, [, qty]) => sum + (Number(qty) || 0), 0);
    const poInTransit = item.in_transit_qty ?? 0;
    const total = factorySchedTotal + poInTransit;
    const rawCount = (item.sched_order_count ?? 0) + (item.po_order_count ?? 0);
    const count = total > 0 ? Math.max(1, rawCount) : 0;
    const tooltipParts: string[] = [];
    if (siteEntries.length > 0) {
      tooltipParts.push(
        `廠內排程 ${siteEntries.map(([fc, qty]) => `${getSiteLabel(fc, activeSites)}:${qty}`).join("、")}`
      );
    }
    if (poInTransit > 0) {
      tooltipParts.push(`協力廠排單 +${poInTransit}`);
    }
    return {
      factorySchedTotal,
      poInTransit,
      total,
      count,
      tooltip:
        tooltipParts.length > 0
          ? `共 ${count} 筆 · ${tooltipParts.join(" ｜ ")}（點擊檢視右側排單明細）`
          : "",
    };
  };

  // 方案 A：矩陣與單廠淨量顯示「該廠實物在庫 − 該廠預扣」，負數直接顯示紅字
  const getMatrixSiteQty = (item: ActiveInventoryItem, site: SiteCode | "") => {
    if (!site) return item.available_qty;
    if (item.site_available_quantities && site in item.site_available_quantities) {
      return item.site_available_quantities[site] ?? 0;
    }
    return getSiteQty(item, site);
  };

  const renderSectionCard = (sectionKey: string, title: string, rows: ActiveInventoryItem[]) => {
    const isCollapsed = Boolean(collapsedSections[sectionKey]);
    return (
      <div
        key={sectionKey}
        className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden"
      >
        <button
          type="button"
          onClick={() => toggleSection(sectionKey)}
          className="w-full flex items-center justify-between border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-left text-xs hover:bg-[var(--sidebar)] transition-colors"
        >
          <span className="font-bold text-[var(--foreground)]">{title}</span>
          {isCollapsed ? (
            <ChevronRight className="h-4 w-4 text-[var(--muted-foreground)]" />
          ) : (
            <ChevronDown className="h-4 w-4 text-[var(--muted-foreground)]" />
          )}
        </button>

        {!isCollapsed &&
          (rows.length === 0 ? (
            <div className="py-4 text-center text-xs text-[var(--muted-foreground)]">
              尚無在庫品項
            </div>
          ) : (
            <>
          {/* 電腦端固定欄寬表格（收緊廠房數量與操作欄距，優先把最大寬度留給規格組合） */}
          <div className={`hidden md:block ${activeSites.length > 5 ? "overflow-x-auto" : "overflow-hidden"}`}>
            <table className="w-full table-fixed text-left text-xs">
              <colgroup>
                <col className="w-[120px]" />
                <col />
                {activeSites.map((s) => (
                  <col key={s.code} className="w-[44px]" />
                ))}
                <col className="w-[54px]" />
                <col className="w-[60px]" />
                <col className="w-[44px]" />
                <col className="w-[34px]" />
                <col className="w-[48px]" />
              </colgroup>
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]">
                  <th className="pl-2.5 pr-1 py-2 font-semibold">產品編號</th>
                  <th className="px-2 py-2 font-semibold">規格組合</th>
                  {activeSites.map((s) => (
                    <th key={s.code} className="px-1 py-2 text-right font-semibold truncate">
                      {s.name}
                    </th>
                  ))}
                  <th className="px-1 py-2 text-right font-semibold">預扣</th>
                  <th className="px-1 py-2 text-right font-semibold">排單</th>
                  <th className="px-1 py-2 text-right font-semibold">可用</th>
                  <th className="px-0.5 py-2 text-center font-semibold">燈號</th>
                  <th className="px-1 py-2 text-center font-semibold">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {rows.map((item) => {
                  const rowKey = item.sheet_size ? `${item.sku}__${item.sheet_size}` : item.sku;
                  const selected =
                    selectedSku === item.sku &&
                    (!selectedSheetSize || !item.sheet_size || selectedSheetSize === item.sheet_size);
                  const isLinkedHighlight = linkedHighlightSkus.includes(item.sku);
                  const isPairedHighlight = isLinkedHighlight && linkedHighlightSkus.length > 1;
                  const isPairedCoverHighlight = !selected && pairedCoverSkuSet.has(item.sku);
                  const sheetDim = item.sheet_size ? parseSheetSize(item.sheet_size) : null;
                  const sheetIsStd = sheetDim ? isStandardSheetSize(sheetDim.label) : false;
                  return (
                    <tr
                      key={rowKey}
                      onClick={() => onSelectInventoryItem(item)}
                      className={`cursor-pointer transition-colors ${
                        isLinkedHighlight
                          ? "bg-amber-100/85 ring-2 ring-inset ring-amber-500"
                          : selected
                          ? "bg-[var(--site-js1-bg)]"
                          : isPairedCoverHighlight
                          ? "bg-[var(--site-js1-bg)]/80"
                          : "hover:bg-[var(--secondary)]/60"
                      }`}
                    >
                      <td className="pl-2.5 pr-1 py-2.5 font-mono font-bold text-[var(--foreground)] truncate" title={item.sku}>
                        {item.sku}
                      </td>
                      <td className="px-2 py-2.5 text-[var(--foreground)]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="truncate" title={item.spec_summary}>
                            {item.spec_summary}
                          </span>
                          {sheetDim && (
                            <span
                              className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none ${
                                sheetIsStd
                                  ? "border-teal-300 bg-teal-50 text-teal-800"
                                  : "border-amber-300 bg-amber-50 text-amber-900"
                              }`}
                            >
                              {sheetIsStd ? "整板" : "餘料"} {sheetDim.label}
                            </span>
                          )}
                          {isPairedHighlight ? (
                            <span className="shrink-0 rounded bg-amber-500 px-1.5 py-0.5 text-[9.5px] font-bold text-white leading-none">
                              同單配套
                            </span>
                          ) : isPairedCoverHighlight ? (
                            <span className="shrink-0 rounded border border-[var(--site-js1-border)] bg-[var(--card)]/90 px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--site-js1-text)] leading-none">
                              對應蓋板
                            </span>
                          ) : null}
                        </div>
                      </td>
                      {activeSites.map((s) => {
                        const qtyHere = getSiteQty(item, s.code);
                        const schedQty = getSiteSchedQty(item, s.code);
                        return (
                          <td key={s.code} className="px-1 py-2.5 text-right font-mono font-semibold">
                            <div className={qtyHere < 0 ? "font-bold text-[var(--error)]" : ""}>
                              {qtyHere}
                            </div>
                            {schedQty > 0 && (
                              <div className="text-[10px] font-normal text-[var(--primary)] whitespace-nowrap">
                                排+{schedQty}
                              </div>
                            )}
                          </td>
                        );
                      })}
                      <td className="px-0.5 py-2.5 text-right font-mono text-[var(--warning)]">
                        {(() => {
                          if (item.reserved_qty <= 0) return <span className="pr-0.5">-</span>;
                          const resCount = Math.max(1, item.reserved_order_count ?? 0);
                          return (
                            <button
                              type="button"
                              data-keep-selection="true"
                              title={`預扣 ${item.reserved_qty} ${item.unit || "支"} · 共 ${resCount} 筆預扣單（點擊檢視右側預扣明細）`}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (onFocusReservations) {
                                  onFocusReservations(item);
                                } else {
                                  onSelectInventoryItem(item);
                                }
                              }}
                              className="inline-flex items-center justify-center rounded-md border border-amber-400/80 bg-amber-50 px-1 py-0.5 font-mono text-[10.5px] font-bold text-amber-800 hover:bg-amber-500 hover:text-white transition-colors whitespace-nowrap"
                            >
                              {item.reserved_qty}/{resCount}
                            </button>
                          );
                        })()}
                      </td>
                      <td className="px-0.5 py-2.5 text-right font-mono text-[var(--primary)]">
                        {(() => {
                          const schedSum = getTotalScheduleSummary(item);
                          if (schedSum.total <= 0) return <span className="pr-0.5">-</span>;
                          return (
                            <button
                              type="button"
                              data-keep-selection="true"
                              title={schedSum.tooltip}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (onFocusScheduleOrders) {
                                  onFocusScheduleOrders(item);
                                } else {
                                  onSelectInventoryItem(item);
                                }
                              }}
                              className="inline-flex items-center justify-center rounded-md border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-1 py-0.5 font-mono text-[10.5px] font-bold text-[var(--primary)] hover:bg-[var(--primary)] hover:text-[var(--primary-foreground)] transition-colors whitespace-nowrap"
                            >
                              +{schedSum.total}/{schedSum.count}
                            </button>
                          );
                        })()}
                      </td>
                      <td
                        className={`px-1 py-2.5 text-right font-mono font-bold ${
                          item.available_qty < 0
                            ? "text-[var(--error)]"
                            : "text-[var(--foreground)]"
                        }`}
                      >
                        {item.available_qty}
                      </td>
                      <td className="px-0.5 py-2.5 text-center">
                        <span
                          className={`inline-block h-2.5 w-2.5 rounded-full ${
                            item.alert_level === "red"
                              ? "bg-[var(--error)]"
                              : item.alert_level === "yellow"
                              ? "bg-[var(--warning)]"
                              : "bg-[var(--success)]"
                          }`}
                          title={
                            item.alert_level === "red"
                              ? "低於安全庫存"
                              : item.alert_level === "yellow"
                              ? "扣除預扣後低於安全庫存"
                              : "正常"
                          }
                        />
                      </td>
                      <td className="px-1 py-2.5 text-center">
                        {canStockTx ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenStockAction(item.sku, item.spec_summary, item.sheet_size);
                            }}
                            className="whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[11px] font-medium hover:bg-[var(--secondary)]"
                          >
                            異動
                          </button>
                        ) : (
                          <span className="text-[10px] text-[var(--muted-foreground)]">-</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* 手機端簡潔卡片 */}
          <div className="md:hidden p-2.5 space-y-2">
            {rows.map((item) => {
              const rowKey = item.sheet_size ? `${item.sku}__${item.sheet_size}` : item.sku;
              const selected =
                selectedSku === item.sku &&
                (!selectedSheetSize || !item.sheet_size || selectedSheetSize === item.sheet_size);
              const isLinkedHighlight = linkedHighlightSkus.includes(item.sku);
              const isPairedHighlight = isLinkedHighlight && linkedHighlightSkus.length > 1;
              const isPairedCoverHighlight = !selected && pairedCoverSkuSet.has(item.sku);
              const sheetDim = item.sheet_size ? parseSheetSize(item.sheet_size) : null;
              const sheetIsStd = sheetDim ? isStandardSheetSize(sheetDim.label) : false;
              return (
                <div
                  key={rowKey}
                  data-keep-selection="true"
                  onClick={() => onSelectInventoryItem(item)}
                  className={`rounded-xl border p-2.5 space-y-2 transition-colors ${
                    isLinkedHighlight
                      ? "border-amber-500 bg-amber-50/90 ring-2 ring-amber-400/70"
                      : selected
                      ? "border-[var(--primary)] bg-[var(--site-js1-bg)]"
                      : isPairedCoverHighlight
                      ? "border-[var(--site-js1-border)] bg-[var(--site-js1-bg)]/75"
                      : "border-[var(--border)] bg-[var(--background)]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-block h-2 w-2 rounded-full ${
                            item.alert_level === "red"
                              ? "bg-[var(--error)]"
                              : item.alert_level === "yellow"
                              ? "bg-[var(--warning)]"
                              : "bg-[var(--success)]"
                          }`}
                        />
                        <span className="font-mono text-xs font-bold text-[var(--foreground)]">
                          {item.sku}
                        </span>
                        {sheetDim && (
                          <span
                            className={`inline-flex items-center rounded border px-1.5 py-0 font-mono text-[10px] font-bold whitespace-nowrap ${
                              sheetIsStd
                                ? "border-teal-300 bg-teal-50 text-teal-800"
                                : "border-amber-300 bg-amber-50 text-amber-900"
                            }`}
                          >
                            {sheetIsStd ? "整板" : "餘料"} {sheetDim.label}
                          </span>
                        )}
                        {item.reserved_qty > 0 && (
                          <button
                            type="button"
                            data-keep-selection="true"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (onFocusReservations) {
                                onFocusReservations(item);
                              } else {
                                onSelectInventoryItem(item);
                              }
                            }}
                            className="inline-flex items-center rounded border border-amber-400/80 bg-amber-50 px-1.5 py-0 font-mono text-[10px] font-bold text-amber-800 whitespace-nowrap"
                          >
                            預扣 {item.reserved_qty}/{Math.max(1, item.reserved_order_count ?? 0)}
                          </button>
                        )}
                        {(() => {
                          const schedSum = getTotalScheduleSummary(item);
                          if (schedSum.total <= 0) return null;
                          return (
                            <button
                              type="button"
                              data-keep-selection="true"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (onFocusScheduleOrders) {
                                  onFocusScheduleOrders(item);
                                } else {
                                  onSelectInventoryItem(item);
                                }
                              }}
                              className="inline-flex items-center rounded border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-1.5 py-0 font-mono text-[10px] font-bold text-[var(--primary)] whitespace-nowrap"
                            >
                              排單 +{schedSum.total}/{schedSum.count}
                            </button>
                          );
                        })()}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 min-w-0">
                        <p className="text-[11px] text-[var(--secondary-foreground)] truncate">
                          {item.spec_summary}
                        </p>
                        {isPairedHighlight ? (
                          <span className="shrink-0 rounded bg-amber-500 px-1.5 py-0.5 text-[9.5px] font-bold text-white leading-none">
                            同單配套
                          </span>
                        ) : isPairedCoverHighlight ? (
                          <span className="shrink-0 rounded border border-[var(--site-js1-border)] bg-[var(--card)]/90 px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--site-js1-text)] leading-none">
                            對應蓋板
                          </span>
                        ) : null}
                      </div>
                    </div>
                    {canStockTx && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenStockAction(item.sku, item.spec_summary, item.sheet_size);
                        }}
                        className="shrink-0 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-semibold"
                      >
                        異動
                      </button>
                    )}
                  </div>
                  <div
                    className={`grid gap-1.5 text-center text-[11px] ${
                      activeSites.length <= 3 ? "grid-cols-4" : "grid-cols-3"
                    }`}
                  >
                    {activeSites.map((s) => {
                      const qtyHere = getSiteQty(item, s.code);
                      const schedQty = getSiteSchedQty(item, s.code);
                      return (
                        <div
                          key={s.code}
                          className={`rounded border py-1 ${getSiteBadgeClass(s.code, activeSites)}`}
                        >
                          <div className="text-[10px] truncate px-1">{s.name}</div>
                          <div className={`font-mono font-bold ${qtyHere < 0 ? "text-[var(--error)]" : ""}`}>
                            {qtyHere}
                          </div>
                          {schedQty > 0 && (
                            <div className="font-mono text-[9.5px] font-semibold text-[var(--primary)] leading-tight">
                              排 +{schedQty}
                            </div>
                          )}
                        </div>
                      );
                    })}
                    <div className="rounded border border-[var(--border)] bg-[var(--secondary)] py-1">
                      <div className="text-[10px] text-[var(--muted-foreground)]">可用</div>
                      <div className={`font-mono font-bold ${item.available_qty < 0 ? "text-[var(--error)]" : ""}`}>
                        {item.available_qty}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
          ))}
      </div>
    );
  };

  const renderCustomSectionCard = (sectionKey: string) => {
    const isCollapsed = Boolean(collapsedSections[sectionKey]);
    return (
      <div
        key={sectionKey}
        className="rounded-xl border border-amber-300/90 bg-[var(--card)] overflow-hidden"
      >
        <div className="flex items-center justify-between gap-2 border-b border-amber-200 bg-amber-50/75 px-3.5 py-2 text-xs">
          <button
            type="button"
            onClick={() => toggleSection(sectionKey)}
            className="flex items-center gap-1.5 text-left font-bold text-amber-950 min-w-0 flex-1"
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-700" />
            <span className="truncate">
              客製／特殊備註庫存（非標準品 · {customItems.length} 項）
            </span>
          </button>
          <div className="flex items-center gap-1.5 shrink-0">
            {canStockTx && (
              <button
                type="button"
                onClick={() => {
                  setAddCustomKind("unlisted");
                  setAddCustomBaseSku("");
                  setAddCustomSpec("");
                  setAddCustomRemark("");
                  setAddCustomUnit("只");
                  setAddCustomSite(activeSites[0]?.code || "JS1");
                  setAddCustomQty(1);
                  setAddCustomNote("");
                  setAddCustomError("");
                  setAddCustomOpen(true);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-amber-400 bg-white px-2 py-0.5 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
              >
                <Plus className="h-3 w-3" />
                新增
              </button>
            )}
            <button
              type="button"
              onClick={() => toggleSection(sectionKey)}
              className="p-0.5 text-amber-800"
              aria-label="展開或收合客製與特殊品庫存"
            >
              {isCollapsed ? (
                <ChevronRight className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>

        {!isCollapsed &&
          (customItems.length === 0 ? (
            <div className="py-5 text-center text-xs text-[var(--muted-foreground)]">
              尚無客製或特殊規格備註庫存（可由半年度盤點匯入，或點右上「+ 新增」建檔）
            </div>
          ) : (
            <>
              {/* 電腦版表格（收緊各廠房數量欄距並容納「領用／改」按鈕，不出現橫向捲軸） */}
              <div className={`hidden md:block ${activeSites.length > 5 ? "overflow-x-auto" : "overflow-hidden"}`}>
                <table className="w-full table-fixed text-left text-xs">
                  <colgroup>
                    <col className="w-[142px]" />
                    <col />
                    {activeSites.map((s) => (
                      <col key={s.code} className="w-[44px]" />
                    ))}
                    <col className="w-[64px]" />
                    <col className="w-[74px]" />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]">
                      <th className="pl-2.5 pr-1 py-2 font-semibold">類別／關聯產編</th>
                      <th className="px-2 py-2 font-semibold">品名規格與特殊備註</th>
                      {activeSites.map((s) => (
                        <th key={s.code} className="px-1 py-2 text-right font-semibold truncate">
                          {s.name}
                        </th>
                      ))}
                      <th className="px-1 py-2 text-right font-semibold">合計</th>
                      <th className="px-1 py-2 text-center font-semibold">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {customItems.map((it) => (
                      <tr
                        key={it.id}
                        onClick={() => {
                          if (canStockTx) openCustomItemModal(it);
                        }}
                        className={
                          canStockTx
                            ? "cursor-pointer hover:bg-amber-50/45 transition-colors"
                            : ""
                        }
                      >
                        <td className="pl-2.5 pr-1 py-2.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                it.item_kind === "remark_variant"
                                  ? "bg-amber-100 text-amber-900"
                                  : "bg-indigo-100 text-indigo-900"
                              }`}
                            >
                              {it.item_kind === "remark_variant" ? "特殊規格" : "客製未建檔"}
                            </span>
                            <span className="font-mono font-bold text-[var(--foreground)] truncate">
                              {it.base_sku || "-"}
                            </span>
                          </div>
                        </td>
                        <td className="px-2 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-[var(--foreground)]">
                              {it.spec_summary}
                            </span>
                            {it.remark_label && (
                              <span className="rounded bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-js1-text)]">
                                備註：{it.remark_label}
                              </span>
                            )}
                          </div>
                          {it.note && it.note !== it.remark_label && (
                            <div className="mt-0.5 text-[10px] text-[var(--muted-foreground)] truncate">
                              {it.note}
                            </div>
                          )}
                        </td>
                        {activeSites.map((s) => (
                          <td
                            key={s.code}
                            className="px-1 py-2.5 text-right font-mono font-semibold text-[var(--foreground)]"
                          >
                            {it.site_quantities?.[s.code] ?? 0}
                          </td>
                        ))}
                        <td className="px-1 py-2.5 text-right font-mono font-bold text-amber-900 whitespace-nowrap">
                          {it.total_qty} {it.unit}
                        </td>
                        <td className="px-1 py-2.5 text-center">
                          {canStockTx ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openCustomItemModal(it);
                              }}
                              className="whitespace-nowrap rounded-md border border-amber-300 bg-white px-1.5 py-0.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-50"
                            >
                              領用／改
                            </button>
                          ) : (
                            <span className="text-[10px] text-[var(--muted-foreground)]">-</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* 手機版簡潔卡片 */}
              <div className="md:hidden p-2.5 space-y-2">
                {customItems.map((it) => (
                  <div
                    key={it.id}
                    onClick={() => {
                      if (canStockTx) openCustomItemModal(it);
                    }}
                    className="rounded-xl border border-amber-200 bg-[var(--background)] p-2.5 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              it.item_kind === "remark_variant"
                                ? "bg-amber-100 text-amber-900"
                                : "bg-indigo-100 text-indigo-900"
                            }`}
                          >
                            {it.item_kind === "remark_variant" ? "特殊規格" : "客製未建檔"}
                          </span>
                          {it.base_sku && (
                            <span className="font-mono text-xs font-bold text-[var(--foreground)]">
                              {it.base_sku}
                            </span>
                          )}
                          {it.remark_label && (
                            <span className="rounded bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-js1-text)]">
                              備註：{it.remark_label}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] font-semibold text-[var(--foreground)]">
                          {it.spec_summary}
                        </p>
                      </div>
                      {canStockTx && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openCustomItemModal(it);
                          }}
                          className="shrink-0 whitespace-nowrap rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900"
                        >
                          異動
                        </button>
                      )}
                    </div>
                    <div
                      className={`grid gap-1.5 text-center text-[11px] ${
                        activeSites.length <= 3 ? "grid-cols-4" : "grid-cols-3"
                      }`}
                    >
                      {activeSites.map((s) => (
                        <div
                          key={s.code}
                          className={`rounded border py-1 ${getSiteBadgeClass(s.code, activeSites)}`}
                        >
                          <div className="text-[10px] truncate px-1">{s.name}</div>
                          <div className="font-mono font-bold">
                            {it.site_quantities?.[s.code] ?? 0}
                          </div>
                        </div>
                      ))}
                      <div className="rounded border border-amber-300 bg-amber-50 py-1">
                        <div className="text-[10px] text-amber-800">合計</div>
                        <div className="font-mono font-bold text-amber-950">
                          {it.total_qty}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ))}
      </div>
    );
  };

  return (
    <div className="space-y-2.5 md:space-y-3">
      {/* 頂部工具列（手機緊貼頂部固定＋背景遮罩不透字） */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 space-y-2 shadow-sm md:shadow-none">
        <div className="flex flex-col md:flex-row md:flex-wrap md:items-center gap-2">
          {/* 手機第 1 排：搜尋欄 + 入出庫；電腦維持單排原順序（重整鈕統一於頁首連線旁） */}
          <div className="flex items-center gap-1.5 md:contents">
            <div className="relative flex-1 min-w-0 md:min-w-[180px] md:order-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜尋編號或規格"
                className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
              />
            </div>

            {canStockTx && (
              <button
                type="button"
                onClick={() => onOpenStockAction()}
                className="hidden md:inline-flex shrink-0 h-8 whitespace-nowrap items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-foreground)] md:order-3"
              >
                <Plus className="h-3.5 w-3.5" />
                入出庫
              </button>
            )}
          </div>

          {/* 手機第 2 排：清單/矩陣/審核 + 右側廠房與材質下拉；電腦維持原順序 */}
          <div className="flex items-center justify-between gap-1.5 md:contents">
            <div className="inline-flex h-8 items-stretch shrink-0 rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 md:order-2">
              <button
                type="button"
                onClick={() => setViewMode("list")}
                className={`whitespace-nowrap inline-flex items-center gap-1 rounded-md px-2 md:px-2.5 text-[11px] md:text-xs font-medium ${
                  viewMode === "list"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                <LayoutList className="h-3 w-3 md:h-3.5 md:w-3.5" />
                清單
              </button>
              <button
                type="button"
                onClick={() => setViewMode("matrix")}
                className={`whitespace-nowrap inline-flex items-center gap-1 rounded-md px-2 md:px-2.5 text-[11px] md:text-xs font-medium ${
                  viewMode === "matrix"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                <Grid3X3 className="h-3 w-3 md:h-3.5 md:w-3.5" />
                矩陣
              </button>
              {(canApproveAudit || pendingAuditCount > 0 || audits.length > 0) && (
                <button
                  type="button"
                  onClick={() => setViewMode("audits")}
                  className={`whitespace-nowrap inline-flex items-center gap-1 rounded-md px-2 md:px-2.5 text-[11px] md:text-xs font-medium ${
                    viewMode === "audits"
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  }`}
                >
                  <ClipboardCheck className="h-3 w-3 md:h-3.5 md:w-3.5" />
                  <span className="md:hidden">審核</span>
                  <span className="hidden md:inline">盤點審核</span>
                  {pendingAuditCount > 0 && (
                    <span
                      className={`rounded-full px-1 py-0.2 font-mono text-[10px] font-bold leading-tight ${
                        viewMode === "audits"
                          ? "bg-white/25 text-white"
                          : "bg-[var(--error)] text-white"
                      }`}
                    >
                      {pendingAuditCount}
                    </span>
                  )}
                </button>
              )}
            </div>

            {viewMode === "audits" ? (
              <select
                value={auditFilter}
                onChange={(e) => setAuditFilter(e.target.value as "待審核" | "ALL")}
                aria-label="盤點審核狀態篩選"
                className="md:hidden h-8 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-[11px] font-medium text-[var(--foreground)]"
              >
                <option value="待審核">待審核</option>
                <option value="ALL">全部紀錄</option>
              </select>
            ) : viewMode === "matrix" ? (
              <div className="md:hidden flex items-center gap-1 min-w-0 flex-1 justify-end">
                <select
                  value={matrixSite}
                  onChange={(e) => setMatrixSite(e.target.value as SiteCode | "")}
                  aria-label="矩陣廠區切換"
                  className="h-8 min-w-0 max-w-[92px] truncate rounded-lg border border-[var(--border)] bg-[var(--background)] px-1.5 text-[11px] font-medium text-[var(--foreground)]"
                >
                  <option value="">全廠可用</option>
                  {activeSites.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <select
                  value={matrixMaterial}
                  onChange={(e) => setMatrixMaterial(e.target.value)}
                  aria-label="矩陣材質切換"
                  className="h-8 min-w-0 max-w-[78px] truncate rounded-lg border border-[var(--border)] bg-[var(--background)] px-1.5 text-[11px] font-medium text-[var(--foreground)]"
                >
                  {MATERIAL_OPTIONS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>
        </div>

        {/* 電腦版次級篩選列：清單視角已改由下方資料夾頁籤切換，不再重複顯示廠房按鈕列 */}
        {viewMode === "audits" ? (
          <div className="hidden md:flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setAuditFilter("待審核")}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  auditFilter === "待審核"
                    ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                }`}
              >
                待審核
              </button>
              <button
                type="button"
                onClick={() => setAuditFilter("ALL")}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  auditFilter === "ALL"
                    ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                }`}
              >
                全部審核紀錄
              </button>
            </div>
            <span className="text-[11px] text-[var(--muted-foreground)]">
              {canApproveAudit
                ? "核准後將以當下即時帳面自動計算差額並寫入流水帳"
                : "僅顯示您提交的盤點申請審核進度"}
            </span>
          </div>
        ) : viewMode === "matrix" ? (
          <div className="hidden md:block text-xs">
            <div className="flex flex-wrap items-center gap-2">
              {/* 材質切換 */}
              <select
                value={matrixMaterial}
                onChange={(e) => setMatrixMaterial(e.target.value)}
                className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-xs font-medium"
              >
                {MATERIAL_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>

              {/* 表面處理切換 */}
              <select
                value={matrixSurface}
                onChange={(e) => setMatrixSurface(e.target.value)}
                className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-xs font-medium"
              >
                <option value="">全部表面</option>
                {SURFACE_OPTIONS.filter(Boolean).map((sf) => (
                  <option key={sf} value={sf}>
                    {sf}
                  </option>
                ))}
              </select>

              {/* 廠區切換 */}
              <select
                value={matrixSite}
                onChange={(e) => setMatrixSite(e.target.value as SiteCode | "")}
                className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-xs font-medium"
              >
                <option value="">全廠可用</option>
                {activeSites.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.name}
                  </option>
                ))}
              </select>

              {/* 動態高度快篩 */}
              {availableHeights.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 md:ml-auto">
                  <button
                    type="button"
                    onClick={() => setMatrixHeight("")}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      matrixHeight === ""
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]"
                    }`}
                  >
                    全部高度
                  </button>
                  {availableHeights.map((h) => (
                    <button
                      key={h}
                      type="button"
                      onClick={() => setMatrixHeight(h)}
                      className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium ${
                        matrixHeight === h
                          ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]"
                      }`}
                    >
                      {h}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>
      </div>

      {customBanner && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-3.5 py-2 text-xs font-semibold text-[var(--site-jsh-text)]">
          <div className="flex items-center gap-1.5 min-w-0">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--success)]" />
            <span className="truncate">{customBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setCustomBanner("")}
            aria-label="關閉提示"
            className="shrink-0 rounded p-0.5 hover:bg-black/5"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-[var(--error)] bg-red-50 px-4 py-2.5 text-xs text-[var(--error)]">
          {errorMsg}
        </div>
      )}

      {/* 內容區 */}
      {viewMode === "audits" ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
          {auditsLoading ? (
            <div className="flex items-center justify-center py-14 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              載入盤點申請中...
            </div>
          ) : audits.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
              <ClipboardCheck className="h-7 w-7 opacity-40" />
              <span>{auditFilter === "待審核" ? "目前無待審核的盤點修正申請" : "尚無盤點審核紀錄"}</span>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {audits.map((a) => {
                const liveQty = a.current_on_hand_qty ?? a.original_qty;
                const diff = a.requested_qty - (a.status === "待審核" ? liveQty : a.original_qty);
                const busy = reviewingId === a.id;
                const createdLabel = (() => {
                  const d = new Date(a.created_at);
                  if (Number.isNaN(d.getTime())) return a.created_at;
                  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
                })();
                return (
                  <div
                    key={a.id}
                    className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${getSiteBadgeClass(
                            a.site_code,
                            activeSites
                          )}`}
                        >
                          {getSiteLabel(a.site_code, activeSites)}
                        </span>
                        <span className="font-mono font-bold text-[var(--foreground)]">{a.sku}</span>
                        {a.color_code && a.color_code !== "無" && (() => {
                          const pDim = parseSheetSize(a.color_code);
                          const isStd = pDim ? isStandardSheetSize(pDim.label) : false;
                          return (
                            <span
                              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                                pDim
                                  ? isStd
                                    ? "border-teal-300 bg-teal-50 text-teal-800"
                                    : "border-amber-300 bg-amber-50 text-amber-900"
                                  : "border-[var(--border)] bg-[var(--secondary)] text-[var(--foreground)]"
                              }`}
                            >
                              {pDim ? `${isStd ? "整板" : "餘料"} ${pDim.label}` : a.color_code}
                            </span>
                          );
                        })()}
                        <span
                          className={`text-[11px] font-bold ${
                            a.status === "待審核"
                              ? "text-[var(--warning)]"
                              : a.status === "已核准"
                              ? "text-[var(--success)]"
                              : "text-[var(--error)]"
                          }`}
                        >
                          {a.status}
                        </span>
                      </div>
                      {a.spec_summary && (
                        <div className="text-[11px] text-[var(--foreground)] truncate">
                          {a.spec_summary}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-[var(--muted-foreground)]">
                        <span>
                          申請時帳面 <strong>{a.original_qty}</strong>
                        </span>
                        {a.status === "待審核" && liveQty !== a.original_qty && (
                          <span className="text-[var(--warning)] font-semibold">
                            目前即時 <strong>{liveQty}</strong>
                          </span>
                        )}
                        <span className="text-[var(--foreground)]">
                          實盤申請 <strong>{a.requested_qty}</strong> {a.unit || "支"}（
                          <strong
                            className={
                              diff > 0
                                ? "text-[var(--success)]"
                                : diff < 0
                                ? "text-[var(--error)]"
                                : ""
                            }
                          >
                            {diff >= 0 ? `+${diff}` : diff}
                          </strong>
                          ）
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[var(--muted-foreground)]">
                        <span>提交人：{a.submitted_by}（{createdLabel}）</span>
                        {a.reviewed_by && <span>審核人：{a.reviewed_by}</span>}
                        {a.note && <span className="text-[var(--secondary-foreground)]">備註：{a.note}</span>}
                      </div>
                    </div>

                    {a.status === "待審核" && canApproveAudit && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleReviewAudit(a, "approve")}
                          className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--success)] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
                        >
                          {busy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Check className="h-3.5 w-3.5" />
                          )}
                          核准生效
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setRejectTarget(a)}
                          className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--error)]/60 bg-[var(--card)] px-2.5 py-1.5 text-xs font-semibold text-[var(--error)] hover:bg-red-50 disabled:opacity-40"
                        >
                          <X className="h-3.5 w-3.5" />
                          退回
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : viewMode === "list" ? (
        <FolderTabsBar
          tabs={inventoryFolderTabs}
          activeTab={listCatTab}
          onSelect={setListCatTab}
          reorderable
          lockedTabIds={LOCKED_INV_TAB_IDS}
          onReorder={handleReorderFolderTabs}
          touchLongPressMs={2000}
          trailingAction={
            <button
              type="button"
              onClick={() => setCustomizeTabsOpen(true)}
              title="自訂顯示頁籤與順序"
              aria-label="自訂顯示頁籤與順序"
              className="inline-flex h-7 sm:h-[32px] w-7 sm:w-8 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--card)] text-[var(--primary)] shadow-sm hover:border-[var(--primary)]/60 hover:bg-[var(--site-js1-bg)] transition-colors"
            >
              <Plus className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </button>
          }
        >
          {loading ? (
            <div className="flex items-center justify-center py-14 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              載入中...
            </div>
          ) : listCatTab === "custom" ? (
            renderCustomSectionCard("list_custom")
          ) : listCatTab === "low" ? (
            lowStockSections.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
                <AlertTriangle className="h-7 w-7 opacity-40" />
                <span>目前無低庫存異常品項</span>
              </div>
            ) : (
              <div className="space-y-3">
                {lowStockSections.map((sec) => renderSectionCard(sec.key, sec.title, sec.rows))}
              </div>
            )
          ) : items.length === 0 && customItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
              <Package className="h-7 w-7 opacity-40" />
              <span>尚無在庫品項</span>
              {canStockTx && (
                <button
                  type="button"
                  onClick={() => onOpenStockAction()}
                  className="mt-1 inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  首次入庫
                </button>
              )}
            </div>
          ) : listCatTab === "all" ? (
            <div className="space-y-3">
              {customItems.length > 0 &&
                mainSections.every((s) => s.rows.length === 0) &&
                accessoryItems.length === 0 &&
                rawMaterialItems.length === 0 &&
                floorBoxItems.length === 0 &&
                otherItems.length === 0 &&
                renderCustomSectionCard("list_custom_top")}
              {mainSections.map((sec) =>
                renderSectionCard(`list_${sec.title}`, sec.title, sec.rows)
              )}
              {renderSectionCard("list_配件", "配件", accessoryItems)}
              {rawMaterialItems.length > 0 &&
                renderSectionCard("list_原料", "原料", rawMaterialItems)}
              {floorBoxItems.length > 0 &&
                renderSectionCard("list_地板插座", "地板插座", floorBoxItems)}
              {otherItems.length > 0 &&
                renderSectionCard("list_其他", "其他／加工", otherItems)}
              {customItems.length > 0 &&
                (mainSections.some((s) => s.rows.length > 0) ||
                  accessoryItems.length > 0 ||
                  rawMaterialItems.length > 0 ||
                  floorBoxItems.length > 0 ||
                  otherItems.length > 0) &&
                renderCustomSectionCard("list_custom")}
            </div>
          ) : listCatTab === "配件" ? (
            <div className="space-y-3">
              {accessorySections.map((sec) =>
                renderSectionCard(`acc_${sec.title}`, sec.title, sec.rows)
              )}
            </div>
          ) : listCatTab === "原料" ? (
            rawMaterialSections.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
                <Package className="h-7 w-7 opacity-40" />
                <span>尚無在庫原料品項</span>
              </div>
            ) : (
              <div className="space-y-3">
                {rawMaterialSections.map((sec) => renderSectionCard(sec.key, sec.title, sec.rows))}
              </div>
            )
          ) : listCatTab === "地板插座" ? (
            <div className="space-y-3">
              {renderSectionCard("list_地板插座", "地板插座", floorBoxItems)}
            </div>
          ) : listCatTab === "其他" ? (
            <div className="space-y-3">
              {renderSectionCard("list_其他", "其他／加工", otherItems)}
            </div>
          ) : (
            <div className="space-y-3">
              {mainSections
                .filter((sec) => sec.title === listCatTab)
                .map((sec) => renderSectionCard(`list_${sec.title}`, sec.title, sec.rows))}
            </div>
          )}
        </FolderTabsBar>
      ) : loading ? (
        <div className="flex items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--card)] py-14 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          載入中...
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--card)] py-14 text-xs text-[var(--muted-foreground)]">
          <Package className="h-7 w-7 opacity-40" />
          <span>尚無在庫品項</span>
          {canStockTx && (
            <button
              type="button"
              onClick={() => onOpenStockAction()}
              className="mt-1 inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
            >
              <Plus className="h-3.5 w-3.5" />
              首次入庫
            </button>
          )}
        </div>
      ) : (
        /* 方案 A 矩陣視角：預設線架/線槽/燈槽 3 張，每張內建子分類切換膠囊，且支援個人自訂「+ 新增視窗」 */
        <div className="space-y-3">
          {/* 手機端表面處理快篩 ＋ 個人新增視窗操作列 */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-xs">
            <div className="flex items-center gap-1 md:hidden">
              {SURFACE_OPTIONS.map((sf) => {
                const active = matrixSurface === sf;
                return (
                  <button
                    key={sf || "all"}
                    type="button"
                    onClick={() => setMatrixSurface(sf)}
                    className={`whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      active
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)]"
                    }`}
                  >
                    {sf === "" ? "全部表面" : sf === "陽極處理" ? "陽極" : "粉體"}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5 ml-auto">
              {isCustomWindows && (
                <button
                  type="button"
                  onClick={() => saveMatrixWindows(DEFAULT_MATRIX_WINDOWS)}
                  className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                >
                  <RotateCcw className="h-3 w-3" />
                  恢復預設
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setNewWinNature("線架");
                  setNewWinSub("250");
                  setAddWindowOpen(true);
                }}
                className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--primary)]/50 bg-[var(--card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary)] hover:bg-[var(--site-js1-bg)]"
              >
                <Plus className="h-3.5 w-3.5" />
                新增視窗
              </button>
            </div>
          </div>

          {matrixWindowViews.map((sec, idx) => {
            const mKey = `matrix_${sec.win.id}`;
            const isCollapsed = Boolean(collapsedSections[mKey]);
            const subOpts = MATRIX_SUB_OPTIONS[sec.win.nature];
            return (
              <div
                key={sec.win.id}
                className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden"
              >
                {/* 卡片標題列：左為標題（例：線架 (300)），右為排序／折疊／移除 */}
                <div className="border-b border-[var(--border)] bg-[var(--secondary)] px-3 py-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => toggleSection(mKey)}
                      className="flex items-center gap-1.5 text-left text-xs font-bold text-[var(--foreground)] min-w-0"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                      )}
                      <span className="truncate">{sec.subMeta.titleLabel}</span>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      {matrixWindowViews.length > 1 && (
                        <>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveWindow(idx, -1)}
                            aria-label="上移視窗"
                            className="rounded border border-[var(--border)] bg-[var(--card)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)] disabled:opacity-30"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === matrixWindowViews.length - 1}
                            onClick={() => handleMoveWindow(idx, 1)}
                            aria-label="下移視窗"
                            className="rounded border border-[var(--border)] bg-[var(--card)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)] disabled:opacity-30"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveWindow(sec.win.id)}
                            aria-label="移除視窗"
                            title="移除此視窗"
                            className="rounded border border-[var(--border)] bg-[var(--card)] p-1 text-[var(--muted-foreground)] hover:text-[var(--error)]"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* 子分類切換膠囊（帶在庫綠點提示） */}
                  {!isCollapsed && (
                    <div className="flex flex-wrap items-center gap-1">
                      {subOpts.map((opt) => {
                        const active = sec.subMeta.id === opt.id;
                        const hasStock = Boolean(subHasItemsMap.get(`${sec.win.nature}__${opt.id}`));
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => handleUpdateWindowSub(sec.win.id, opt.id)}
                            className={`whitespace-nowrap inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                              active
                                ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                                : "border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                            }`}
                          >
                            <span>{opt.shortLabel}</span>
                            {hasStock && (
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  active ? "bg-white" : "bg-[var(--success)]"
                                }`}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {!isCollapsed &&
                  (!sec.hasItems ? (
                    <div className="py-4 text-center text-xs text-[var(--muted-foreground)]">
                      尚無在庫品項
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-center text-xs">
                        <thead>
                          <tr className="border-b border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]">
                            <th className="sticky left-0 z-10 min-w-[88px] md:min-w-[104px] bg-[var(--background)] px-2.5 md:px-3 py-2 text-left font-semibold border-r border-[var(--border)]">
                              寬×高 \ 型式
                            </th>
                            {MATRIX_FORMS.map((f) => (
                              <th
                                key={f}
                                className="min-w-[66px] md:min-w-[78px] px-1.5 md:px-2 py-2 font-semibold border-r border-[var(--border)]/65 last:border-r-0"
                              >
                                {f}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]">
                          {sec.rows.map((row) => (
                            <tr key={row.key} className="hover:bg-[var(--secondary)]/35">
                              <td className="sticky left-0 z-10 bg-[var(--card)] px-2.5 md:px-3 py-1.5 md:py-2 text-left font-mono font-bold text-[var(--foreground)] border-r border-[var(--border)] whitespace-nowrap">
                                {row.label}
                              </td>
                              {MATRIX_FORMS.map((f) => {
                                const list = sec.cellMap.get(`${row.key}__${f}`) ?? [];
                                if (list.length === 0) {
                                  return (
                                    <td
                                      key={f}
                                      className="px-1.5 py-1.5 text-[var(--muted-foreground)]/35 border-r border-[var(--border)]/65 last:border-r-0"
                                    >
                                      -
                                    </td>
                                  );
                                }
                                const sortedByThick = [...list].sort(
                                  (a, b) =>
                                    parseFloat(a.body_thickness || "99") -
                                    parseFloat(b.body_thickness || "99")
                                );
                                return (
                                  <td
                                    key={f}
                                    className="p-1 align-top border-r border-[var(--border)]/65 last:border-r-0"
                                  >
                                    <div className="space-y-1">
                                      {sortedByThick.map((it) => {
                                        const qtyVal = getMatrixSiteQty(it, matrixSite);
                                        const isSelected = selectedSku === it.sku;
                                        const isNeg = qtyVal < 0;
                                        const thickLabel = it.body_thickness || "-";
                                        return (
                                          <button
                                            key={it.sku}
                                            type="button"
                                            onClick={() => onSelectInventoryItem(it)}
                                            title={`${it.sku} · ${it.spec_summary}`}
                                            className={`w-full flex items-center justify-between gap-1 rounded border px-1.5 py-0.5 md:py-1 font-mono text-[11px] transition-colors ${
                                              isSelected
                                                ? "border-[var(--primary)] bg-[var(--site-js1-bg)]"
                                                : "border-[var(--border)] bg-[var(--background)] hover:border-[var(--primary)]"
                                            }`}
                                          >
                                            <span className="text-[10px] text-[var(--muted-foreground)]">
                                              {thickLabel}
                                            </span>
                                            <strong
                                              className={
                                                isNeg
                                                  ? "text-[var(--error)]"
                                                  : qtyVal > 0
                                                  ? "text-[var(--success)]"
                                                  : "text-[var(--foreground)]"
                                              }
                                            >
                                              {qtyVal}
                                            </strong>
                                          </button>
                                        );
                                      })}
                                    </div>
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
              </div>
            );
          })}
        </div>
      )}

      {/* 個人自訂：新增矩陣小視窗彈窗 */}
      <SafeFormModal
        open={addWindowOpen}
        title="新增庫存矩陣視窗"
        subtitle="僅影響您個人帳號的顯示配置，不會更動他人畫面"
        closeOnBackdropClick
        onClose={() => setAddWindowOpen(false)}
        maxWidthClass="max-w-sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setAddWindowOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-1.5 text-xs font-medium text-[var(--foreground)]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleAddWindow}
              className="rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
            >
              加入視窗
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div>
            <span className="mb-1.5 block font-semibold text-[var(--foreground)]">產品性質</span>
            <div className="grid grid-cols-3 gap-2">
              {MAIN_NATURES.map((nat) => (
                <button
                  key={nat}
                  type="button"
                  onClick={() => {
                    setNewWinNature(nat);
                    setNewWinSub(MATRIX_SUB_OPTIONS[nat][0].id);
                  }}
                  className={`rounded-lg border py-2 text-xs font-bold transition-colors ${
                    newWinNature === nat
                      ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)]"
                  }`}
                >
                  {nat}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="mb-1.5 block font-semibold text-[var(--foreground)]">預設顯示子分類</span>
            <div className="flex flex-wrap gap-1.5">
              {MATRIX_SUB_OPTIONS[newWinNature].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setNewWinSub(opt.id)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    newWinSub === opt.id
                      ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)]"
                  }`}
                >
                  {opt.titleLabel}
                </button>
              ))}
            </div>
          </div>
        </div>
      </SafeFormModal>

      {/* 客製／特殊備註庫存：領出／補入／編輯彈窗 */}
      <SafeFormModal
        open={Boolean(editingCustomItem)}
        title="客製／特殊品庫存管理"
        subtitle={
          editingCustomItem
            ? editingCustomItem.item_kind === "remark_variant"
              ? `同編特殊規格 · 關聯產編 ${editingCustomItem.base_sku}`
              : "現場客製未建檔品項"
            : undefined
        }
        closeOnBackdropClick
        isDirty={customIdentityOpen}
        onClose={() => {
          setEditingCustomItem(null);
          setCustomIdentityOpen(false);
        }}
        maxWidthClass="max-w-md"
        footer={
          editingCustomItem && (
            <div className="flex w-full items-center justify-between gap-2">
              {customIdentityOpen ? (
                <button
                  type="button"
                  onClick={toggleCustomIdentityEditor}
                  className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-xs font-semibold text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                >
                  返回領用／調整
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setDeleteCustomConfirm(editingCustomItem)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--error)] bg-[var(--card)] px-2.5 py-1.5 text-xs font-semibold text-[var(--error)] hover:bg-red-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  歸零移除
                </button>
              )}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setEditingCustomItem(null);
                    setCustomIdentityOpen(false);
                  }}
                  className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
                >
                  取消
                </button>
                {customIdentityOpen ? (
                  <button
                    type="button"
                    disabled={customSaving}
                    onClick={() => void handleSaveCustomIdentity(false)}
                    className={`inline-flex items-center gap-1 rounded-lg px-4 py-1.5 text-xs font-bold text-white disabled:opacity-40 ${
                      customIdentityMode === "promote_standard"
                        ? "bg-[var(--success)]"
                        : "bg-[var(--primary)]"
                    }`}
                  >
                    {customSaving && <Loader2 className="h-3 w-3 animate-spin" />}
                    {customIdentityMode === "promote_standard"
                      ? "確認轉正併入正式庫存"
                      : "儲存品項／產編修正"}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={customSaving}
                    onClick={() => void handleSaveCustomAction()}
                    className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
                  >
                    {customSaving && <Loader2 className="h-3 w-3 animate-spin" />}
                    {customActionMode === "out"
                      ? "確認領出"
                      : customActionMode === "in"
                      ? "確認補入"
                      : "儲存修改"}
                  </button>
                )}
              </div>
            </div>
          )
        }
      >
        {editingCustomItem && (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3 space-y-1.5">
              <div className="font-bold text-sm text-[var(--foreground)] break-words">
                {editingCustomItem.spec_summary}
              </div>
              <div className="flex items-end justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] min-w-0">
                  {editingCustomItem.base_sku ? (
                    <span className="font-mono font-bold text-[var(--muted-foreground)]">
                      {editingCustomItem.base_sku}
                    </span>
                  ) : (
                    <span className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                      客製未建檔
                    </span>
                  )}
                  {editingCustomItem.remark_label && (
                    <span className="rounded bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-js1-text)]">
                      備註：{editingCustomItem.remark_label}
                    </span>
                  )}
                  <span className="font-mono font-bold text-amber-900">
                    現有總數：{editingCustomItem.total_qty} {editingCustomItem.unit}
                  </span>
                </div>
                {canStockTx && (
                  <button
                    type="button"
                    onClick={toggleCustomIdentityEditor}
                    className={`shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-colors ${
                      customIdentityOpen
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-amber-300 bg-[var(--card)] text-[var(--foreground)] hover:border-[var(--primary)] hover:text-[var(--primary)]"
                    }`}
                  >
                    <Pencil className="h-3 w-3" />
                    {customIdentityOpen ? "收合修正" : "修正品項／產編"}
                  </button>
                )}
              </div>
            </div>

            {customIdentityOpen ? (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--background)]/60 p-3 space-y-3">
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: "remark_variant", label: "同編特殊規格" },
                      { id: "unlisted", label: "客製未建檔" },
                      { id: "promote_standard", label: "轉正併入庫存" },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setCustomIdentityMode(m.id);
                        setCustomIdDuplicateConflict(null);
                        setCustomError("");
                        if (m.id === "unlisted") {
                          setCustomIdSkuResults([]);
                        }
                      }}
                      className={`rounded-lg border px-1.5 py-1.5 text-[11px] font-bold transition-colors ${
                        customIdentityMode === m.id
                          ? m.id === "promote_standard"
                            ? "border-[var(--success)] bg-[var(--success)] text-white"
                            : "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {customIdentityMode === "unlisted" ? (
                  <div className="space-y-2.5">
                    <div className="text-[11px] text-[var(--muted-foreground)]">
                      以「客製未建檔」方式管理（不綁定正式產編），可修正品名錯字、備註與單位。
                    </div>
                    <div>
                      <label className="mb-1 block font-semibold">品名規格（必填）</label>
                      <input
                        type="text"
                        value={customIdSpec}
                        onChange={(e) => setCustomIdSpec(e.target.value)}
                        placeholder="輸入完整品名與規格"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-[1fr_84px] gap-2">
                      <div>
                        <label className="mb-1 block font-semibold">備註標籤（選填）</label>
                        <input
                          type="text"
                          value={customIdRemark}
                          onChange={(e) => setCustomIdRemark(e.target.value)}
                          placeholder="如 3.0t、100*60"
                          className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-semibold">單位</label>
                        <select
                          value={customIdUnit}
                          onChange={(e) => setCustomIdUnit(e.target.value)}
                          className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2 text-xs font-semibold"
                        >
                          {Array.from(
                            new Set([customIdUnit || "只", "只", "支", "片", "組", "個", "包", "盒", "米"])
                          ).map((u) => (
                            <option key={u} value={u}>
                              {u}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="text-[11px] text-[var(--muted-foreground)]">
                      {customIdentityMode === "promote_standard"
                        ? "選擇 ERP 正式產編後，將直接把各廠區現有數量併入該正式產編庫存，並移除此筆臨時／客製列。"
                        : "搜尋並指定／更換關聯的 ERP 正式產編，並加上特殊規格備註（留於客製頁籤，搜尋產編時一併顯示）。"}
                    </div>

                    {/* 已選擇之正式產編卡片 */}
                    {customIdSku ? (
                      <div className="flex items-start justify-between gap-2 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)]/55 p-2.5">
                        <div className="min-w-0">
                          <div className="font-mono text-xs font-bold text-[var(--primary)]">
                            {customIdSku}
                          </div>
                          <div className="mt-0.5 text-[11px] font-semibold text-[var(--foreground)] break-words">
                            {customIdSpec || customIdSku}
                          </div>
                          {(customIdNature || customIdAttr) && (
                            <div className="mt-0.5 text-[10px] text-[var(--muted-foreground)]">
                              {[customIdNature, customIdAttr, `單位：${customIdUnit}`]
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setCustomIdSku("");
                            setCustomIdSkuQuery("");
                            setCustomIdSkuResults([]);
                            setCustomIdDuplicateConflict(null);
                          }}
                          className="shrink-0 rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[11px] font-semibold hover:bg-[var(--secondary)]"
                        >
                          更換產編
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap gap-1">
                          {(["全部", "配件", "燈槽", "線架", "線槽"] as const).map((cat) => (
                            <button
                              key={cat}
                              type="button"
                              onClick={() => searchCustomCatalog(customIdSkuQuery, cat)}
                              className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                                customIdCatFilter === cat
                                  ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                                  : "border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)]"
                              }`}
                            >
                              {cat}
                            </button>
                          ))}
                        </div>
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                          <input
                            type="text"
                            value={customIdSkuQuery}
                            onChange={(e) => searchCustomCatalog(e.target.value)}
                            placeholder="輸入 ERP 產編或關鍵字（如 DDZ1516、AX1010、吊束）"
                            className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] py-2 pl-8 pr-8 text-xs focus:border-[var(--primary)] focus:outline-none"
                          />
                          {customIdSkuSearching && (
                            <Loader2 className="absolute right-2.5 top-2.5 h-3.5 w-3.5 animate-spin text-[var(--muted-foreground)]" />
                          )}
                          {customIdSkuResults.length > 0 && (
                            <div className="mt-1 max-h-44 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)] shadow-lg scrollbar-thin">
                              {customIdSkuResults.map((c) => (
                                <button
                                  key={c.id}
                                  type="button"
                                  onClick={() => {
                                    setCustomIdSku(c.sku);
                                    setCustomIdSpec(c.spec_summary || c.sku);
                                    setCustomIdNature(c.nature || "");
                                    setCustomIdAttr(c.attribute || "");
                                    setCustomIdUnit(c.unit || "只");
                                    setCustomIdSkuResults([]);
                                    setCustomIdSkuQuery("");
                                    setCustomIdDuplicateConflict(null);
                                    setCustomError("");
                                  }}
                                  className="w-full px-3 py-2 text-left hover:bg-[var(--secondary)]"
                                >
                                  <div className="font-mono text-[11px] font-bold text-[var(--primary)]">
                                    {c.sku}
                                  </div>
                                  <div className="text-xs font-semibold text-[var(--foreground)]">
                                    {c.spec_summary}
                                  </div>
                                  <div className="text-[10px] text-[var(--muted-foreground)]">
                                    {c.nature} · {c.attribute} · {c.unit}
                                  </div>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {customIdentityMode === "remark_variant" ? (
                      <>
                        <div className="grid grid-cols-[1fr_84px] gap-2">
                          <div>
                            <label className="mb-1 block font-semibold">
                              特殊規格備註（必填）
                            </label>
                            <input
                              type="text"
                              value={customIdRemark}
                              onChange={(e) => setCustomIdRemark(e.target.value)}
                              placeholder="如 3.0t、14勾、毛料、鍍鋅製"
                              className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block font-semibold">單位</label>
                            <select
                              value={customIdUnit}
                              onChange={(e) => setCustomIdUnit(e.target.value)}
                              className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2 text-xs font-semibold"
                            >
                              {Array.from(
                                new Set([
                                  customIdUnit || "只",
                                  "只",
                                  "支",
                                  "片",
                                  "組",
                                  "個",
                                  "包",
                                  "盒",
                                  "米",
                                ])
                              ).map((u) => (
                                <option key={u} value={u}>
                                  {u}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                        <div>
                          <label className="mb-1 block font-semibold">品名顯示（可微調）</label>
                          <input
                            type="text"
                            value={customIdSpec}
                            onChange={(e) => setCustomIdSpec(e.target.value)}
                            placeholder="選取產編後會自動帶入正式品名"
                            className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
                          />
                        </div>
                      </>
                    ) : (
                      <div className="space-y-2">
                        <div className="rounded-lg border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)]/70 p-2.5 space-y-1.5 text-[11px]">
                          <div className="flex items-center gap-1.5 font-bold text-[var(--site-jsh-text)]">
                            <ArrowRightLeft className="h-3.5 w-3.5 shrink-0" />
                            <span>即將轉正併入正式庫存的廠區數量：</span>
                          </div>
                          <div className="flex flex-wrap gap-1.5 font-mono">
                            {activeSites
                              .filter((s) => (editingCustomItem.site_quantities?.[s.code] ?? 0) > 0)
                              .map((s) => (
                                <span
                                  key={s.code}
                                  className="rounded border border-[var(--site-jsh-border)] bg-[var(--card)] px-2 py-0.5 font-bold text-[var(--foreground)]"
                                >
                                  {s.name} +{editingCustomItem.site_quantities?.[s.code] ?? 0}{" "}
                                  {customIdUnit || editingCustomItem.unit}
                                </span>
                              ))}
                            {editingCustomItem.total_qty <= 0 && (
                              <span className="text-[var(--error)] font-sans">
                                目前無大於 0 的庫存數量
                              </span>
                            )}
                          </div>
                        </div>
                        <div>
                          <label className="mb-1 block font-semibold">轉正事由／備註（選填）</label>
                          <input
                            type="text"
                            value={customIdReason}
                            onChange={(e) => setCustomIdReason(e.target.value)}
                            placeholder="例如：補建產編完成、盤點臨時新品歸正"
                            className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {customIdDuplicateConflict && (
                  <div className="rounded-lg border border-amber-400 bg-amber-50 p-2.5 space-y-2 text-[11px] text-amber-900">
                    <div className="font-bold">
                      偵測到客製清單已有相同品項（現有 {customIdDuplicateConflict.total_qty}{" "}
                      {customIdDuplicateConflict.unit}）
                    </div>
                    <button
                      type="button"
                      disabled={customSaving}
                      onClick={() => void handleSaveCustomIdentity(true)}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-40"
                    >
                      {customSaving && <Loader2 className="h-3 w-3 animate-spin" />}
                      確認合併數量至現有品項（合併後{" "}
                      {customIdDuplicateConflict.total_qty + editingCustomItem.total_qty}{" "}
                      {customIdUnit || customIdDuplicateConflict.unit}）
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: "out", label: "領出扣除" },
                  { id: "in", label: "補入增加" },
                  { id: "edit", label: "修正數量／備註" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setCustomActionMode(tab.id);
                    setCustomError("");
                  }}
                  className={`rounded-lg border py-1.5 text-xs font-bold transition-colors ${
                    customActionMode === tab.id
                      ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {customActionMode !== "edit" ? (
              <div className="space-y-2.5">
                <div>
                  <label className="mb-1 block font-semibold">操作廠區</label>
                  <select
                    value={customActionSite}
                    onChange={(e) => setCustomActionSite(e.target.value)}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-bold"
                  >
                    {activeSites.map((s) => (
                      <option key={s.code} value={s.code}>
                        {s.name}（目前 {editingCustomItem.site_quantities?.[s.code] ?? 0}{" "}
                        {editingCustomItem.unit}）
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-semibold">
                    {customActionMode === "out" ? "領出數量" : "補入數量"}
                  </label>
                  <QuantityInput
                    size="md"
                    min={1}
                    value={customActionQty}
                    rightLabel={editingCustomItem.unit}
                    onChange={setCustomActionQty}
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold">事由／客戶備註（選填）</label>
                  <input
                    type="text"
                    value={customActionReason}
                    onChange={(e) => setCustomActionReason(e.target.value)}
                    placeholder="例如：客戶現場領用、補切餘料"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div>
                  <label className="mb-1 block font-semibold">品名規格</label>
                  <input
                    type="text"
                    value={customEditSpec}
                    onChange={(e) => setCustomEditSpec(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
                  />
                </div>
                <div className="grid grid-cols-[1fr_84px] gap-2">
                  <div>
                    <label className="mb-1 block font-semibold">特殊規格備註</label>
                    <input
                      type="text"
                      value={customEditRemark}
                      onChange={(e) => setCustomEditRemark(e.target.value)}
                      placeholder="如 3.0、3孔"
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold">單位</label>
                    <input
                      type="text"
                      value={customEditUnit}
                      onChange={(e) => setCustomEditUnit(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {activeSites.map((s) => (
                    <div key={s.code}>
                      <label className="mb-1 block text-[11px] font-semibold truncate">
                        {s.name}
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={customEditSiteQtys[s.code] ?? "0"}
                        onChange={(e) =>
                          setCustomEditSiteQtys((prev) => ({
                            ...prev,
                            [s.code]: e.target.value.replace(/[^0-9]/g, ""),
                          }))
                        }
                        className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-right font-mono text-xs font-bold"
                      />
                    </div>
                  ))}
                </div>
                <div>
                  <label className="mb-1 block font-semibold">補充說明／儲位</label>
                  <input
                    type="text"
                    value={customEditNote}
                    onChange={(e) => setCustomEditNote(e.target.value)}
                    placeholder="選填"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
                  />
                </div>
              </div>
            )}
              </>
            )}

            {customError && (
              <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-[11px] font-semibold text-[var(--error)]">
                {customError}
              </div>
            )}
          </div>
        )}
      </SafeFormModal>

      {/* 手動新增客製／特殊品彈窗 */}
      <SafeFormModal
        open={addCustomOpen}
        title="新增客製／特殊備註庫存"
        subtitle="不影響正式產編與標準品數量，倉管搜尋時一併顯示"
        closeOnBackdropClick
        onClose={() => setAddCustomOpen(false)}
        maxWidthClass="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setAddCustomOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={addCustomSaving}
              onClick={() => void handleCreateCustomItem()}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {addCustomSaving && <Loader2 className="h-3 w-3 animate-spin" />}
              建立庫存
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setAddCustomKind("unlisted")}
              className={`rounded-lg border py-2 font-bold ${
                addCustomKind === "unlisted"
                  ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "border-[var(--border)] bg-[var(--background)]"
              }`}
            >
              客製未建檔新品
            </button>
            <button
              type="button"
              onClick={() => setAddCustomKind("remark_variant")}
              className={`rounded-lg border py-2 font-bold ${
                addCustomKind === "remark_variant"
                  ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "border-[var(--border)] bg-[var(--background)]"
              }`}
            >
              同產編特殊規格品
            </button>
          </div>

          {addCustomKind === "remark_variant" && (
            <div>
              <label className="mb-1 block font-semibold">關聯標準產編（必填）</label>
              <input
                type="text"
                value={addCustomBaseSku}
                onChange={(e) => setAddCustomBaseSku(e.target.value)}
                placeholder="例如：AA101010"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 font-mono text-xs"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block font-semibold">
              {addCustomKind === "remark_variant"
                ? "品名規格（留空自動帶入標準產編品名）"
                : "品名規格（必填）"}
            </label>
            <input
              type="text"
              value={addCustomSpec}
              onChange={(e) => setAddCustomSpec(e.target.value)}
              placeholder="例如：紅銅 接地銅片"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
            />
          </div>

          <div className="grid grid-cols-[1fr_84px] gap-2">
            <div>
              <label className="mb-1 block font-semibold">
                特殊規格備註{addCustomKind === "remark_variant" ? "（必填）" : "（選填）"}
              </label>
              <input
                type="text"
                value={addCustomRemark}
                onChange={(e) => setAddCustomRemark(e.target.value)}
                placeholder="例如：3.0t、3孔、14勾"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">單位</label>
              <select
                value={addCustomUnit}
                onChange={(e) => setAddCustomUnit(e.target.value)}
                className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs font-semibold"
              >
                {["只", "支", "片", "組", "個", "包", "盒", "米"].map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block font-semibold">所在廠區</label>
              <select
                value={addCustomSite}
                onChange={(e) => setAddCustomSite(e.target.value)}
                className="h-10 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-bold"
              >
                {activeSites.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold">數量</label>
              <QuantityInput
                size="md"
                min={0}
                value={addCustomQty}
                rightLabel={addCustomUnit}
                onChange={setAddCustomQty}
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block font-semibold">儲位／補充說明（選填）</label>
            <input
              type="text"
              value={addCustomNote}
              onChange={(e) => setAddCustomNote(e.target.value)}
              placeholder="例如：A區第2層、客製餘料"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
            />
          </div>

          {addCustomError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-[11px] font-semibold text-[var(--error)]">
              {addCustomError}
            </div>
          )}
        </div>
      </SafeFormModal>

      {/* 自訂廠房庫存顯示頁籤與順序彈窗 */}
      <SafeFormModal
        open={customizeTabsOpen}
        title="自訂廠房庫存頁籤"
        isDirty={false}
        onClose={() => setCustomizeTabsOpen(false)}
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <div>
              {isCustomInvTabsModified && (
                <button
                  type="button"
                  onClick={() => saveCustomInvTabs(DEFAULT_CUSTOM_INV_TABS)}
                  className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-xs font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  恢復預設
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setCustomizeTabsOpen(false)}
              className="whitespace-nowrap rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
            >
              完成
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="rounded-lg border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)]/70 px-3 py-2 text-[11px] leading-relaxed text-[var(--site-js1-text)]">
            可依個人工作需求自由增減顯示的頁籤（依個人帳號存在本機）。在頁籤列上亦可直接調整順序：
            <strong>電腦滑鼠按住拖曳</strong>，<strong>平板／手機手指長按 2 秒後拖曳</strong>。
          </div>

          {/* 目前顯示中的頁籤 */}
          <div className="space-y-1.5">
            <div className="font-bold text-[var(--foreground)]">
              目前顯示的頁籤（共 {customInvTabs.length + 1} 個）
            </div>
            <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--background)] overflow-hidden">
              <div className="flex items-center justify-between gap-2 px-3 py-2 bg-[var(--secondary)]/60">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="h-2 w-2 rounded-full bg-[var(--primary)] shrink-0" />
                  <span className="font-bold text-[var(--foreground)]">全部</span>
                  <span className="text-[10.5px] text-[var(--muted-foreground)] truncate">
                    顯示全廠所有在庫分類
                  </span>
                </div>
                <span className="shrink-0 rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[10px] font-semibold text-[var(--muted-foreground)]">
                  固定最左側
                </span>
              </div>

              {customInvTabs.map((id, idx) => {
                const def = ALL_CUSTOM_INV_TAB_DEFS.find((d) => d.id === id);
                if (!def) return null;
                return (
                  <div
                    key={id}
                    className="flex items-center justify-between gap-2 px-3 py-2 bg-[var(--card)]"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`h-2 w-2 rounded-full shrink-0 ${def.dotClass}`} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-[var(--foreground)]">{def.label}</span>
                          <span className="rounded-full bg-[var(--secondary)] px-1.5 py-0 font-mono text-[10px] text-[var(--muted-foreground)]">
                            {tabCountById[id]}
                          </span>
                        </div>
                        <div className="text-[10.5px] text-[var(--muted-foreground)] truncate">
                          {def.description}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveCustomInvTab(idx, -1)}
                        aria-label={`將 ${def.label} 往前移`}
                        title="往前移"
                        className="rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)] disabled:opacity-30"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === customInvTabs.length - 1}
                        onClick={() => handleMoveCustomInvTab(idx, 1)}
                        aria-label={`將 ${def.label} 往後移`}
                        title="往後移"
                        className="rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)] disabled:opacity-30"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleCustomInvTab(id)}
                        aria-label={`隱藏 ${def.label}`}
                        title="隱藏此頁籤"
                        className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[10.5px] font-semibold text-[var(--muted-foreground)] hover:border-[var(--error)]/60 hover:text-[var(--error)]"
                      >
                        隱藏
                      </button>
                    </div>
                  </div>
                );
              })}

              {customInvTabs.length === 0 && (
                <div className="px-3 py-3 text-center text-[11px] text-[var(--muted-foreground)]">
                  目前僅顯示「全部」，可由下方加入常用分類頁籤
                </div>
              )}
            </div>
          </div>

          {/* 尚未顯示的可新增頁籤 */}
          <div className="space-y-1.5">
            <div className="font-bold text-[var(--foreground)]">可新增的分類頁籤</div>
            {(() => {
              const hiddenDefs = ALL_CUSTOM_INV_TAB_DEFS.filter(
                (d) => !customInvTabs.includes(d.id)
              );
              if (hiddenDefs.length === 0) {
                return (
                  <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--background)] px-3 py-3 text-center text-[11px] text-[var(--muted-foreground)]">
                    所有分類頁籤皆已加入顯示
                  </div>
                );
              }
              return (
                <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--background)] overflow-hidden">
                  {hiddenDefs.map((def) => (
                    <div
                      key={def.id}
                      className="flex items-center justify-between gap-2 px-3 py-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`h-2 w-2 rounded-full shrink-0 ${def.dotClass}`} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-[var(--foreground)]">{def.label}</span>
                            <span className="rounded-full bg-[var(--card)] border border-[var(--border)] px-1.5 py-0 font-mono text-[10px] text-[var(--muted-foreground)]">
                              {tabCountById[def.id]}
                            </span>
                          </div>
                          <div className="text-[10.5px] text-[var(--muted-foreground)] truncate">
                            {def.description}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleToggleCustomInvTab(def.id)}
                        className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--primary)]/50 bg-[var(--card)] px-2.5 py-1 text-[11px] font-bold text-[var(--primary)] hover:bg-[var(--site-js1-bg)]"
                      >
                        <Plus className="h-3 w-3" />
                        加入
                      </button>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        </div>
      </SafeFormModal>

      <NoticeDialog
        open={Boolean(deleteCustomConfirm)}
        mode="confirm"
        title="貼心提醒"
        message={`確定要歸零並移除客製／特殊品「${deleteCustomConfirm?.spec_summary}${
          deleteCustomConfirm?.remark_label ? `（${deleteCustomConfirm.remark_label}）` : ""
        }」嗎？（會留存於稽核紀錄）`}
        confirmText="確認移除"
        cancelText="取消"
        danger
        onConfirm={() => void handleDeleteCustomItem()}
        onCancel={() => setDeleteCustomConfirm(null)}
      />

      <NoticeDialog
        open={Boolean(rejectTarget)}
        mode="prompt"
        title="貼心提醒"
        message={
          rejectTarget
            ? `確定退回 ${rejectTarget.submitted_by} 提交的「${rejectTarget.sku}」盤點申請（實盤 ${rejectTarget.requested_qty}）？`
            : ""
        }
        placeholder="請輸入退回原因（選填）"
        confirmText="確認退回"
        danger
        onConfirm={(val) => {
          const target = rejectTarget;
          setRejectTarget(null);
          if (target) void handleReviewAudit(target, "reject", val || "");
        }}
        onCancel={() => setRejectTarget(null)}
      />

      <NoticeDialog
        open={Boolean(auditAlertMsg)}
        mode="alert"
        title="貼心提醒"
        message={auditAlertMsg}
        onConfirm={() => setAuditAlertMsg("")}
        onCancel={() => setAuditAlertMsg("")}
      />
      {/* 手機端左下角懸浮「入出庫」按鈕 */}
      {canStockTx && (
        <button
          type="button"
          onClick={() => onOpenStockAction()}
          className="md:hidden fixed left-3 bottom-16 z-30 inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 py-3 text-xs font-bold text-[var(--primary-foreground)] shadow-lg active:scale-95 transition-transform"
        >
          <Plus className="h-4 w-4" />
          入出庫
        </button>
      )}
    </div>
  );
}
