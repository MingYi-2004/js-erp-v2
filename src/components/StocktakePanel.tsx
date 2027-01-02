"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";
import { useIsPcDevice } from "@/lib/deviceCheck";
import { formatShortTime } from "@/lib/taiwanTime";
import {
  buildStocktakeSummaryKey,
  normalizeAreaTab,
  parseStocktakeNote,
} from "@/lib/stocktakeNote";
import {
  formatSheetSize,
  isSheetCatalogItem,
  isStandardSheetSize,
  parseSheetSize,
  STANDARD_SHEET_PRESETS,
} from "@/lib/sheetSize";
import {
  Plus,
  Search,
  Loader2,
  Users,
  CheckCircle2,
  Lock,
  Unlock,
  Download,
  Upload,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  Trash2,
  History,
  ShieldCheck,
  AlertCircle,
  ClipboardCheck,
  Package,
  Pencil,
  GripVertical,
  X,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { NoticeDialog } from "@/components/NoticeDialog";
import { QuantityInput } from "@/components/QuantityInput";
import {
  DEFAULT_SITES,
  getSiteBadgeClass,
  getSiteLabel,
  type CatalogItem,
  type SiteCode,
  type SiteItem,
  type StaffMemberItem,
  type StocktakeEntryItem,
  type StocktakeEntryLogItem,
  type StocktakeGroupItem,
  type StocktakeSessionItem,
} from "@/types/erp";

interface StocktakePanelProps {
  sites: SiteItem[];
  staff: StaffMemberItem[];
  operatorName: string;
  isAdmin: boolean;
  canApproveAudit: boolean;
  canExportStocktake?: boolean;
  isOnline: boolean;
  refreshSignal: number;
  onInventoryApplied: () => void;
}

type SpecialImportDecision = "custom" | "merge_standard" | "skip";

interface SpecialImportCandidate {
  id: string;
  item_kind: "remark_variant" | "unlisted";
  base_sku: string;
  spec_summary: string;
  remark_label: string;
  nature: string;
  attribute: string;
  unit: string;
  site_quantities: Record<string, number | null>;
  total_qty: number;
  note: string;
  decision: SpecialImportDecision;
}

function getDefaultSessionTitle(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  return `${y}-${m} 半年度盤點`;
}

const AREA_TAB_PRESETS = ["配件", "線槽", "線架", "燈槽", "和睦廠", "本廠", "新廠"] as const;

function formatDefaultGroupName(existingCount: number): string {
  const cn = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
  return `第${cn[existingCount] || existingCount + 1}組`;
}

function canStaffDoStocktake(s: StaffMemberItem): boolean {
  if (!s.is_active) return false;
  if (s.is_admin || (s.display_name || "").trim() === "陳明義") return true;
  return Array.isArray(s.visible_tabs) && s.visible_tabs.includes("stocktake");
}

function canStaffApproveStocktake(s: StaffMemberItem): boolean {
  if (!s.is_active) return false;
  if (s.is_admin || (s.display_name || "").trim() === "陳明義") return true;
  return Boolean(s.can_approve_audit);
}

function inferCatFilterFromAreaTab(
  areaTab: string | undefined,
  scopeMode?: "accessories_light" | "all"
): "配件" | "燈槽" | "線架" | "線槽" | "原料" | "全部" {
  const t = (areaTab || "").trim();
  if (t.includes("原料") || t.includes("板料")) return "原料";
  if (t.includes("線槽")) return "線槽";
  if (t.includes("線架")) return "線架";
  if (t.includes("燈槽")) return "燈槽";
  if (t.includes("配件")) return "配件";
  return scopeMode === "all" ? "全部" : "配件";
}

function extractSheetDimFromNote(rawNote: string | null | undefined): {
  w: string;
  l: string;
  restNote: string;
} {
  const segs = (rawNote || "")
    .split(/[｜|]/)
    .map((s) => s.trim())
    .filter(Boolean);
  let w = "";
  let l = "";
  const rest: string[] = [];
  for (const seg of segs) {
    if (!w) {
      const parsed = parseSheetSize(seg);
      if (parsed) {
        w = String(parsed.w);
        l = String(parsed.l);
        continue;
      }
    }
    rest.push(seg);
  }
  return { w, l, restNote: rest.join("｜") };
}

export function StocktakePanel({
  sites,
  staff,
  operatorName,
  isAdmin,
  canApproveAudit,
  canExportStocktake = false,
  isOnline,
  refreshSignal,
  onInventoryApplied,
}: StocktakePanelProps) {
  const activeSites = useMemo(
    () => (sites.length > 0 ? sites : DEFAULT_SITES),
    [sites]
  );
  const isPcDevice = useIsPcDevice();

  const [sessions, setSessions] = useState<StocktakeSessionItem[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string>("");
  const [groups, setGroups] = useState<StocktakeGroupItem[]>([]);
  const [entries, setEntries] = useState<StocktakeEntryItem[]>([]);
  const [myGroupIds, setMyGroupIds] = useState<string[]>([]);
  const [myLeaderGroupIds, setMyLeaderGroupIds] = useState<string[]>([]);
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [loading, setLoading] = useState(true);
  const hasLoadedRef = useRef(false);

  const [activeAreaTab, setActiveAreaTab] = useState<string>("");
  const [q, setQ] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [draggingGroupId, setDraggingGroupId] = useState<string | null>(null);
  const groupOrderDirtyRef = useRef(false);
  const latestGroupsRef = useRef<StocktakeGroupItem[]>([]);
  latestGroupsRef.current = groups;

  // 匯出 Excel 頁籤選擇浮窗（單選／複選／全選）
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportSelectedTabs, setExportSelectedTabs] = useState<string[]>([]);

  // 建立新盤點批次彈窗
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [newSessionTitle, setNewSessionTitle] = useState(getDefaultSessionTitle);
  const [newSessionScope, setNewSessionScope] = useState<"accessories_light" | "all">(
    "accessories_light"
  );
  const [creatingSession, setCreatingSession] = useState(false);

  // 分組設定彈窗（管理者）
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [grpName, setGrpName] = useState("");
  const [grpAreaTab, setGrpAreaTab] = useState("配件");
  const [grpSite, setGrpSite] = useState<SiteCode>("JS1");
  const [grpMembers, setGrpMembers] = useState<string[]>([]);
  const [grpLeaders, setGrpLeaders] = useState<string[]>([]);
  const [savingGroup, setSavingGroup] = useState(false);
  const [deleteGroupTarget, setDeleteGroupTarget] = useState<StocktakeGroupItem | null>(null);

  // 新增盤點紀錄彈窗（手機／電腦共用）
  const [addOpen, setAddOpen] = useState(false);
  const [addSite, setAddSite] = useState<SiteCode>("JS1");
  const [addGroupId, setAddGroupId] = useState<string>("");
  const [addUnlisted, setAddUnlisted] = useState(false);
  const [addCatFilter, setAddCatFilter] = useState<
    "配件" | "燈槽" | "線架" | "線槽" | "原料" | "全部"
  >("配件");
  const [addSkuQuery, setAddSkuQuery] = useState("");
  const [addSkuResults, setAddSkuResults] = useState<CatalogItem[]>([]);
  const [addSkuSearching, setAddSkuSearching] = useState(false);
  const [addSku, setAddSku] = useState("");
  const [addSpec, setAddSpec] = useState("");
  const [addNature, setAddNature] = useState("");
  const [addAttr, setAddAttr] = useState("");
  const [addUnit, setAddUnit] = useState("只");
  const [addSheetW, setAddSheetW] = useState("");
  const [addSheetL, setAddSheetL] = useState("");
  const [addQty, setAddQty] = useState(1);
  const [boxPerUnit, setBoxPerUnit] = useState("");
  const [boxCount, setBoxCount] = useState("");
  const [boxLoose, setBoxLoose] = useState("");
  const [addNote, setAddNote] = useState("");
  const [addSaving, setAddSaving] = useState(false);
  const [addError, setAddError] = useState("");
  const skuTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 單筆盤點詳情＆修正浮窗（附完整歷史紀錄與更換品項）
  const [detailEntry, setDetailEntry] = useState<StocktakeEntryItem | null>(null);
  const [detailQty, setDetailQty] = useState(0);
  const [detailSite, setDetailSite] = useState<SiteCode>("JS1");
  const [detailNote, setDetailNote] = useState("");
  const [detailSheetW, setDetailSheetW] = useState("");
  const [detailSheetL, setDetailSheetL] = useState("");
  const [detailEditingItem, setDetailEditingItem] = useState(false);
  const [detailIsUnlisted, setDetailIsUnlisted] = useState(false);
  const [detailSku, setDetailSku] = useState("");
  const [detailSpec, setDetailSpec] = useState("");
  const [detailNature, setDetailNature] = useState("");
  const [detailAttr, setDetailAttr] = useState("");
  const [detailUnit, setDetailUnit] = useState("只");
  const [detailCatFilter, setDetailCatFilter] = useState<
    "配件" | "燈槽" | "線架" | "線槽" | "原料" | "全部"
  >("配件");
  const [detailSkuQuery, setDetailSkuQuery] = useState("");
  const [detailSkuResults, setDetailSkuResults] = useState<CatalogItem[]>([]);
  const [detailSkuSearching, setDetailSkuSearching] = useState(false);
  const [detailError, setDetailError] = useState("");
  const detailSkuTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [detailSaving, setDetailSaving] = useState(false);
  const [detailLogs, setDetailLogs] = useState<StocktakeEntryLogItem[]>([]);
  const [detailLogsLoading, setDetailLogsLoading] = useState(false);
  const [deleteEntryConfirm, setDeleteEntryConfirm] = useState<StocktakeEntryItem | null>(null);

  // 匯入 Excel 併入庫存彈窗
  const [importOpen, setImportOpen] = useState(false);
  const [importBlankPolicy, setImportBlankPolicy] = useState<"skip" | "zero">("skip");
  const [importRows, setImportRows] = useState<
    Array<{ sku: string; site_quantities: Record<string, number | null> }>
  >([]);
  const [specialCandidates, setSpecialCandidates] = useState<SpecialImportCandidate[]>([]);
  const [importSourceName, setImportSourceName] = useState("");
  const [importPreviewLoading, setImportPreviewLoading] = useState(false);
  const [importApplying, setImportApplying] = useState(false);
  const [importPreview, setImportPreview] = useState<{
    matchedSkuCount: number;
    unknownSkus: string[];
    unknownSkuCount: number;
    changeCount: number;
    unchangedCellCount: number;
    skippedBlankCount: number;
    customTotalCount: number;
    customNewCount: number;
    customUpdateCount: number;
    customTableReady: boolean;
    unconfirmedGroups: string[];
    sampleChanges: Array<{
      sku: string;
      spec_summary: string;
      site_code: string;
      current_qty: number;
      target_qty: number;
      delta_qty: number;
    }>;
  } | null>(null);
  const [importError, setImportError] = useState("");
  const [importToken, setImportToken] = useState("");
  const [forceOverrideUnconfirmed, setForceOverrideUnconfirmed] = useState(false);

  const selectedSessionIdRef = useRef(selectedSessionId);
  selectedSessionIdRef.current = selectedSessionId;

  const loadData = useCallback(async (overrideSessionId?: string) => {
    const isInitial = !hasLoadedRef.current;
    if (isInitial) setLoading(true);
    try {
      const targetSid = overrideSessionId ?? selectedSessionIdRef.current;
      const url = targetSid
        ? `/api/stocktake?sessionId=${encodeURIComponent(targetSid)}`
        : "/api/stocktake";
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        sessions?: StocktakeSessionItem[];
        activeSessionId?: string | null;
        groups?: StocktakeGroupItem[];
        entries?: StocktakeEntryItem[];
        myGroupIds?: string[];
        myLeaderGroupIds?: string[];
        canSeeAll?: boolean;
        migrationRequired?: boolean;
      };
      setMigrationRequired(Boolean(json.migrationRequired));
      setSessions(json.sessions ?? []);
      if (json.activeSessionId && json.activeSessionId !== selectedSessionIdRef.current) {
        setSelectedSessionId(json.activeSessionId);
      }
      setGroups(json.groups ?? []);
      setEntries(json.entries ?? []);
      setMyGroupIds(json.myGroupIds ?? []);
      setMyLeaderGroupIds(json.myLeaderGroupIds ?? []);
      hasLoadedRef.current = true;
    } finally {
      if (isInitial) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshSignal]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId) ?? sessions[0] ?? null,
    [sessions, selectedSessionId]
  );
  const isSessionApplied = activeSession?.status === "applied";

  const myPrimaryGroup = useMemo(() => {
    return (
      groups.find((g) => myGroupIds.includes(g.id)) ??
      groups.find((g) => myLeaderGroupIds.includes(g.id)) ??
      null
    );
  }, [groups, myGroupIds, myLeaderGroupIds]);

  const canExportExcel = isAdmin || Boolean(canExportStocktake);
  const canImportInventory = isAdmin || canApproveAudit;

  // 依該批次實際分組動態產生頁籤清單（不設總頁籤；有建幾個分區就顯示幾個頁籤）
  const areaTabs = useMemo(() => {
    const ordered: string[] = [];
    const sessionOrder = Array.isArray(activeSession?.area_tabs)
      ? activeSession.area_tabs.map((t) => t.trim()).filter(Boolean)
      : [];
    const presentTabs = new Set(groups.map((g) => normalizeAreaTab(g.area_tab)));
    for (const t of sessionOrder) {
      if (presentTabs.has(t) && !ordered.includes(t)) ordered.push(t);
    }
    for (const g of groups) {
      const t = normalizeAreaTab(g.area_tab);
      if (!ordered.includes(t)) ordered.push(t);
    }
    return ordered;
  }, [activeSession, groups]);

  useEffect(() => {
    if (areaTabs.length === 0) {
      if (activeAreaTab !== "") setActiveAreaTab("");
      return;
    }
    if (!activeAreaTab || !areaTabs.includes(activeAreaTab)) {
      setActiveAreaTab(areaTabs[0]);
    }
  }, [areaTabs, activeAreaTab]);

  const tabGroups = useMemo(() => {
    if (!activeAreaTab) return groups;
    return groups.filter((g) => normalizeAreaTab(g.area_tab) === activeAreaTab);
  }, [groups, activeAreaTab]);

  const tabGroupIdSet = useMemo(() => new Set(tabGroups.map((g) => g.id)), [tabGroups]);

  const myAssignedGroups = useMemo(
    () =>
      groups.filter(
        (g) => myGroupIds.includes(g.id) || myLeaderGroupIds.includes(g.id)
      ),
    [groups, myGroupIds, myLeaderGroupIds]
  );
  const isUnassignedMember = Boolean(
    !isSessionApplied && !isAdmin && myAssignedGroups.length === 0
  );
  const isMemberFullyLocked = Boolean(
    isSessionApplied ||
      isUnassignedMember ||
      (!isAdmin &&
        myAssignedGroups.length > 0 &&
        myAssignedGroups.every((g) => g.is_confirmed))
  );
  const isGroupConfirmedLocked = Boolean(
    !isSessionApplied &&
      !isAdmin &&
      myAssignedGroups.length > 0 &&
      myAssignedGroups.every((g) => g.is_confirmed)
  );

  const openEntryDetail = async (entry: StocktakeEntryItem) => {
    setDetailEntry(entry);
    setDetailQty(entry.qty);
    setDetailSite(entry.site_code);
    const entryIsSheet =
      !entry.is_unlisted &&
      Boolean(entry.sku) &&
      isSheetCatalogItem({
        attribute: entry.attribute,
        nature: entry.nature,
        spec_summary: entry.spec_summary,
      });
    if (entryIsSheet) {
      const extracted = extractSheetDimFromNote(entry.note);
      setDetailSheetW(extracted.w);
      setDetailSheetL(extracted.l);
      setDetailNote(extracted.restNote);
    } else {
      setDetailSheetW("");
      setDetailSheetL("");
      setDetailNote(entry.note || "");
    }
    setDetailEditingItem(false);
    setDetailIsUnlisted(Boolean(entry.is_unlisted || !entry.sku));
    setDetailSku(entry.sku || "");
    setDetailSpec(entry.spec_summary || "");
    setDetailNature(entry.nature || "");
    setDetailAttr(entry.attribute || "");
    setDetailUnit(entry.unit || "只");
    setDetailCatFilter(activeSession?.scope_mode === "all" ? "全部" : "配件");
    setDetailSkuQuery("");
    setDetailSkuResults([]);
    setDetailSkuSearching(false);
    setDetailError("");
    setDetailLogs([]);
    setDetailLogsLoading(true);
    try {
      const res = await fetch(`/api/stocktake?entryId=${encodeURIComponent(entry.id)}`, {
        cache: "no-store",
      });
      if (res.ok) {
        const json = (await res.json()) as { logs?: StocktakeEntryLogItem[] };
        setDetailLogs(json.logs ?? []);
      }
    } finally {
      setDetailLogsLoading(false);
    }
  };

  const searchDetailCatalog = (
    text: string,
    overrideCat?: "配件" | "燈槽" | "線架" | "線槽" | "原料" | "全部"
  ) => {
    const cat = overrideCat ?? detailCatFilter;
    setDetailSkuQuery(text);
    if (overrideCat) setDetailCatFilter(overrideCat);
    if (detailSkuTimerRef.current) clearTimeout(detailSkuTimerRef.current);
    const trimmed = text.trim();
    if (!trimmed) {
      setDetailSkuResults([]);
      setDetailSkuSearching(false);
      return;
    }
    detailSkuTimerRef.current = setTimeout(async () => {
      setDetailSkuSearching(true);
      try {
        const params = new URLSearchParams({
          q: trimmed,
          pageSize: "25",
          stockableOnly: "true",
          smartPrefix: "true",
          excludeBomKits: "true",
        });
        if (cat === "配件") params.set("attribute", "配件");
        else if (cat === "燈槽" || cat === "線架" || cat === "線槽" || cat === "原料") {
          params.set("nature", cat);
        }
        const res = await fetch(`/api/catalog?${params.toString()}`, { cache: "no-store" });
        if (res.ok) {
          const json = (await res.json()) as { items?: CatalogItem[] };
          setDetailSkuResults(json.items ?? []);
        }
      } finally {
        setDetailSkuSearching(false);
      }
    }, 110);
  };

  const openAddModal = () => {
    if (!activeSession) {
      setBanner({ kind: "err", text: "請先建立盤點批次" });
      return;
    }
    if (isSessionApplied) {
      setBanner({
        kind: "err",
        text: "此盤點批次已正式併入庫存結案，底稿已唯讀鎖定（如需新盤點請點上方「+ 新批次」）",
      });
      return;
    }
    if (isUnassignedMember) {
      setBanner({
        kind: "err",
        text: "您尚未被分配到盤點小組，請聯繫盤點組長／管理者完成分組後再開始盤點",
      });
      return;
    }
    if (isMemberFullyLocked) {
      setBanner({
        kind: "err",
        text: "您所屬的盤點小組已由組長確認無誤並鎖定，組員不可再新增盤點內容（如需調整請聯繫組長解鎖）",
      });
      return;
    }
    const activeTabPrimaryGroup =
      tabGroups.find((g) => myGroupIds.includes(g.id)) ??
      tabGroups.find((g) => myLeaderGroupIds.includes(g.id)) ??
      tabGroups[0] ??
      null;
    const defGroup = isAdmin
      ? activeTabPrimaryGroup ?? myPrimaryGroup ?? groups[0] ?? null
      : myAssignedGroups.find(
          (g) => !g.is_confirmed && (!activeAreaTab || normalizeAreaTab(g.area_tab) === activeAreaTab)
        ) ??
        myAssignedGroups.find((g) => !g.is_confirmed) ??
        null;
    setAddGroupId(defGroup?.id ?? "");
    setAddSite(defGroup?.default_site_code || activeSites[0]?.code || "JS1");
    setAddUnlisted(false);
    setAddCatFilter(inferCatFilterFromAreaTab(defGroup?.area_tab, activeSession.scope_mode));
    setAddSkuQuery("");
    setAddSkuResults([]);
    setAddSku("");
    setAddSpec("");
    setAddNature("");
    setAddAttr("");
    setAddUnit("只");
    setAddSheetW("");
    setAddSheetL("");
    setAddQty(1);
    setBoxPerUnit("");
    setBoxCount("");
    setBoxLoose("");
    setAddNote("");
    setAddError("");
    setAddOpen(true);
  };

  const searchCatalog = (
    text: string,
    overrideCat?: "配件" | "燈槽" | "線架" | "線槽" | "原料" | "全部"
  ) => {
    const cat = overrideCat ?? addCatFilter;
    setAddSkuQuery(text);
    if (overrideCat) setAddCatFilter(overrideCat);
    if (skuTimerRef.current) clearTimeout(skuTimerRef.current);
    const trimmed = text.trim();
    if (!trimmed) {
      setAddSkuResults([]);
      setAddSkuSearching(false);
      return;
    }
    skuTimerRef.current = setTimeout(async () => {
      setAddSkuSearching(true);
      try {
        const params = new URLSearchParams({
          q: trimmed,
          pageSize: "25",
          stockableOnly: "true",
          smartPrefix: "true",
          excludeBomKits: "true",
        });
        if (cat === "配件") params.set("attribute", "配件");
        else if (cat === "燈槽" || cat === "線架" || cat === "線槽" || cat === "原料") {
          params.set("nature", cat);
        }
        const res = await fetch(`/api/catalog?${params.toString()}`, { cache: "no-store" });
        if (res.ok) {
          const json = (await res.json()) as { items?: CatalogItem[] };
          setAddSkuResults(json.items ?? []);
        }
      } finally {
        setAddSkuSearching(false);
      }
    }, 110);
  };

  const handleSaveEntry = async (continueNext: boolean) => {
    if (!activeSession) return;
    setAddError("");
    const pickedGrp = groups.find((g) => g.id === addGroupId);
    if (!isAdmin && pickedGrp?.is_confirmed) {
      setAddError(`「${pickedGrp.group_name}」已由組長確認鎖定，組員不可再新增盤點紀錄`);
      return;
    }
    if (!addUnlisted && !addSku) {
      setAddError("請先搜尋並點選產品編號");
      return;
    }
    if (addUnlisted && !addSpec.trim()) {
      setAddError("請輸入臨時新品品名／規格");
      return;
    }
    const addIsSheet =
      !addUnlisted &&
      Boolean(addSku) &&
      isSheetCatalogItem({
        attribute: addAttr,
        nature: addNature,
        spec_summary: addSpec,
      });
    const addSheetDim = addIsSheet ? formatSheetSize(addSheetW, addSheetL) : "";
    if (addIsSheet && !addSheetDim) {
      setAddError("板料盤點請填寫寬度 W 與長度 L（mm），或點選上方標準整板尺寸");
      return;
    }
    setAddSaving(true);
    try {
      const perNum = parseInt(boxPerUnit || "0", 10) || 0;
      const cntNum = parseInt(boxCount || "0", 10) || 0;
      const looseNum = parseInt(boxLoose || "0", 10) || 0;
      const formulaText =
        perNum > 0 && cntNum > 0
          ? `${perNum}×${cntNum}${looseNum > 0 ? `+${looseNum}` : ""}=${addQty}`
          : "";
      const finalNote = [formulaText, addSheetDim, addNote.trim()].filter(Boolean).join("｜");

      const res = await fetch("/api/stocktake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add_entry",
          session_id: activeSession.id,
          group_id: addGroupId || undefined,
          site_code: addSite,
          is_unlisted: addUnlisted,
          sku: addUnlisted ? "" : addSku,
          spec_summary: addSpec.trim(),
          nature: addNature,
          attribute: addAttr,
          unit: addUnit || "只",
          qty: addQty,
          note: finalNote,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        entry?: StocktakeEntryItem;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setAddError(json.error || "新增盤點紀錄失敗");
        return;
      }
      if (json.entry) {
        setEntries((prev) => [json.entry!, ...prev]);
      } else {
        void loadData();
      }
      setBanner({
        kind: "ok",
        text: `已新增盤點：${addSpec.trim() || addSku} × ${addQty} ${addUnit}`,
      });
      if (continueNext) {
        setAddSku("");
        setAddSpec("");
        setAddNature("");
        setAddAttr("");
        setAddSheetW("");
        setAddSheetL("");
        setAddSkuQuery("");
        setAddSkuResults([]);
        setAddQty(1);
        setBoxPerUnit("");
        setBoxCount("");
        setBoxLoose("");
        setAddNote("");
      } else {
        setAddOpen(false);
      }
    } catch {
      setAddError("連線失敗");
    } finally {
      setAddSaving(false);
    }
  };

  const handleUpdateDetailEntry = async () => {
    if (!detailEntry) return;
    setDetailError("");
    if (!detailIsUnlisted && !detailSku.trim()) {
      setDetailError("請先搜尋並點選要更換的正式產品編號，或勾選「現場未建檔臨時新品」");
      return;
    }
    if (detailIsUnlisted && !detailSpec.trim()) {
      setDetailError("請輸入臨時新品品名／規格");
      return;
    }
    const detailIsSheet =
      !detailIsUnlisted &&
      Boolean(detailSku.trim()) &&
      isSheetCatalogItem({
        attribute: detailAttr,
        nature: detailNature,
        spec_summary: detailSpec,
      });
    const detailSheetDim = detailIsSheet ? formatSheetSize(detailSheetW, detailSheetL) : "";
    if (detailIsSheet && !detailSheetDim) {
      setDetailError("板料盤點請填寫寬度 W 與長度 L（mm），或點選標準整板尺寸");
      return;
    }
    const composedDetailNote = detailIsSheet
      ? [detailSheetDim, detailNote.trim()].filter(Boolean).join("｜")
      : detailNote.trim();
    const prevQty = detailEntry.qty;
    setDetailSaving(true);
    try {
      const res = await fetch("/api/stocktake", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_entry",
          entry_id: detailEntry.id,
          qty: detailQty,
          site_code: detailSite,
          note: composedDetailNote,
          is_unlisted: detailIsUnlisted,
          sku: detailIsUnlisted ? "" : detailSku.trim(),
          spec_summary: detailSpec.trim(),
          nature: detailNature,
          attribute: detailAttr,
          unit: detailUnit.trim() || "只",
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        entry?: StocktakeEntryItem;
        log_action?: StocktakeEntryLogItem["action"];
        log_note?: string;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.entry) {
        setDetailError(json.error || "修正失敗");
        setBanner({ kind: "err", text: json.error || "修正失敗" });
        return;
      }
      const freshEntry = json.entry;
      setEntries((prev) => prev.map((e) => (e.id === freshEntry.id ? freshEntry : e)));
      setDetailEntry(freshEntry);
      setDetailQty(freshEntry.qty);
      setDetailSite(freshEntry.site_code);
      const freshIsSheet =
        !freshEntry.is_unlisted &&
        Boolean(freshEntry.sku) &&
        isSheetCatalogItem({
          attribute: freshEntry.attribute,
          nature: freshEntry.nature,
          spec_summary: freshEntry.spec_summary,
        });
      if (freshIsSheet) {
        const extracted = extractSheetDimFromNote(freshEntry.note);
        setDetailSheetW(extracted.w);
        setDetailSheetL(extracted.l);
        setDetailNote(extracted.restNote);
      } else {
        setDetailSheetW("");
        setDetailSheetL("");
        setDetailNote(freshEntry.note || "");
      }
      setDetailIsUnlisted(Boolean(freshEntry.is_unlisted || !freshEntry.sku));
      setDetailSku(freshEntry.sku || "");
      setDetailSpec(freshEntry.spec_summary || "");
      setDetailNature(freshEntry.nature || "");
      setDetailAttr(freshEntry.attribute || "");
      setDetailUnit(freshEntry.unit || "只");
      setDetailEditingItem(false);
      setDetailSkuQuery("");
      setDetailSkuResults([]);
      setDetailLogs((prev) => [
        {
          id: `local_${Date.now()}`,
          session_id: freshEntry.session_id,
          entry_id: freshEntry.id,
          action: json.log_action || "修正數量",
          actor_name: operatorName,
          prev_qty: prevQty,
          next_qty: freshEntry.qty,
          note: json.log_note ?? detailNote.trim(),
          created_at: new Date().toISOString(),
        },
        ...prev,
      ]);
      setBanner({
        kind: "ok",
        text: `已更新「${freshEntry.spec_summary}」為 ${freshEntry.qty} ${freshEntry.unit}`,
      });
    } finally {
      setDetailSaving(false);
    }
  };

  const handleToggleCheck = async (entry: StocktakeEntryItem) => {
    const nextChecked = !entry.is_checked;
    const optimisticEntry: StocktakeEntryItem = {
      ...entry,
      is_checked: nextChecked,
      checked_by: nextChecked ? operatorName : "",
      checked_at: nextChecked ? new Date().toISOString() : null,
    };
    setEntries((prev) => prev.map((e) => (e.id === entry.id ? optimisticEntry : e)));
    if (detailEntry?.id === entry.id) {
      setDetailEntry(optimisticEntry);
    }

    try {
      const res = await fetch("/api/stocktake", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "toggle_check", entry_id: entry.id }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        entry?: StocktakeEntryItem;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.entry) {
        setEntries((prev) => prev.map((e) => (e.id === entry.id ? entry : e)));
        if (detailEntry?.id === entry.id) setDetailEntry(entry);
        setBanner({ kind: "err", text: json.error || "更新抽查狀態失敗" });
        return;
      }
      const fresh = json.entry;
      setEntries((prev) => prev.map((e) => (e.id === fresh.id ? fresh : e)));
      if (detailEntry?.id === fresh.id) {
        setDetailEntry(fresh);
        setDetailLogs((prev) => [
          {
            id: `local_chk_${Date.now()}`,
            session_id: fresh.session_id,
            entry_id: fresh.id,
            action: fresh.is_checked ? "抽查確認" : "取消抽查",
            actor_name: operatorName,
            prev_qty: fresh.qty,
            next_qty: fresh.qty,
            note: "",
            created_at: new Date().toISOString(),
          },
          ...prev,
        ]);
      }
    } catch {
      setEntries((prev) => prev.map((e) => (e.id === entry.id ? entry : e)));
      if (detailEntry?.id === entry.id) setDetailEntry(entry);
      setBanner({ kind: "err", text: "連線失敗，抽查狀態已還原" });
    }
  };

  const handleDeleteEntry = async () => {
    if (!deleteEntryConfirm) return;
    const target = deleteEntryConfirm;
    setDeleteEntryConfirm(null);
    setDetailEntry(null);
    const prevEntries = entries;
    setEntries((prev) => prev.filter((e) => e.id !== target.id));

    try {
      const res = await fetch("/api/stocktake", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_entry", entry_id: target.id }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setEntries(prevEntries);
        setBanner({ kind: "err", text: json.error || "刪除失敗" });
        return;
      }
      setBanner({ kind: "ok", text: `已移除「${target.spec_summary}」盤點紀錄` });
    } catch {
      setEntries(prevEntries);
      setBanner({ kind: "err", text: "連線失敗，已還原該筆盤點紀錄" });
    }
  };

  const handleConfirmGroup = async (group: StocktakeGroupItem, confirm: boolean) => {
    const prevGroups = groups;
    setGroups((prev) =>
      prev.map((g) =>
        g.id === group.id
          ? {
              ...g,
              is_confirmed: confirm,
              confirmed_by: confirm ? operatorName : "",
              confirmed_at: confirm ? new Date().toISOString() : null,
            }
          : g
      )
    );

    try {
      const res = await fetch("/api/stocktake", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: confirm ? "confirm_group" : "unconfirm_group",
          group_id: group.id,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setGroups(prevGroups);
        setBanner({ kind: "err", text: json.error || "操作失敗" });
        return;
      }
      setBanner({
        kind: "ok",
        text: confirm
          ? `「${group.group_name}」已由組長確認無誤並鎖定`
          : `「${group.group_name}」已解鎖，可重新修正`,
      });
    } catch {
      setGroups(prevGroups);
      setBanner({ kind: "err", text: "連線失敗，已還原鎖定狀態" });
    }
  };

  const handleCreateSession = async () => {
    if (!newSessionTitle.trim()) return;
    setCreatingSession(true);
    try {
      const res = await fetch("/api/stocktake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_session",
          title: newSessionTitle.trim(),
          scope_mode: newSessionScope,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        session?: StocktakeSessionItem;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.session) {
        setBanner({ kind: "err", text: json.error || "建立失敗" });
        return;
      }
      setNewSessionOpen(false);
      setSelectedSessionId(json.session.id);
      setBanner({ kind: "ok", text: `已建立盤點批次「${json.session.title}」` });
      void loadData(json.session.id);
    } finally {
      setCreatingSession(false);
    }
  };

  const openGroupEditor = (g?: StocktakeGroupItem) => {
    if (g) {
      setEditingGroupId(g.id);
      setGrpName(g.group_name);
      setGrpAreaTab(normalizeAreaTab(g.area_tab));
      setGrpSite(g.default_site_code || "JS1");
      setGrpMembers(g.member_names ?? []);
      setGrpLeaders(g.leader_names ?? []);
    } else {
      const targetTab = activeAreaTab || "配件";
      const sameTabCount = groups.filter((x) => normalizeAreaTab(x.area_tab) === targetTab).length;
      setEditingGroupId(null);
      setGrpAreaTab(targetTab);
      setGrpName(formatDefaultGroupName(sameTabCount));
      setGrpSite(activeSites[0]?.code || "JS1");
      setGrpMembers([]);
      setGrpLeaders([operatorName]);
    }
    setGroupModalOpen(true);
  };

  const handleMoveAreaTab = async (tabName: string, dir: -1 | 1) => {
    if (!isAdmin || !activeSession) return;
    const idx = areaTabs.indexOf(tabName);
    const targetIdx = idx + dir;
    if (idx < 0 || targetIdx < 0 || targetIdx >= areaTabs.length) return;
    const nextOrder = [...areaTabs];
    const [moved] = nextOrder.splice(idx, 1);
    nextOrder.splice(targetIdx, 0, moved);
    setSessions((prev) =>
      prev.map((s) => (s.id === activeSession.id ? { ...s, area_tabs: nextOrder } : s))
    );
    await fetch("/api/stocktake", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "reorder_tabs",
        session_id: activeSession.id,
        area_tabs: nextOrder,
      }),
    });
  };

  const startGroupPointerDrag = (groupId: string, e: React.PointerEvent<HTMLButtonElement>) => {
    if (!isAdmin || !isOnline) return;
    e.preventDefault();
    e.stopPropagation();
    setDraggingGroupId(groupId);
    groupOrderDirtyRef.current = false;

    const handleMove = (ev: PointerEvent) => {
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const targetCard = el?.closest("[data-stocktake-group-id]") as HTMLElement | null;
      const targetId = targetCard?.getAttribute("data-stocktake-group-id");
      if (!targetId || targetId === groupId) return;

      setGroups((prev) => {
        const fromIdx = prev.findIndex((g) => g.id === groupId);
        const toIdx = prev.findIndex((g) => g.id === targetId);
        if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return prev;
        const next = [...prev];
        const [moved] = next.splice(fromIdx, 1);
        next.splice(toIdx, 0, moved);
        groupOrderDirtyRef.current = true;
        return next;
      });
    };

    const handleUp = async () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
      setDraggingGroupId(null);

      if (!groupOrderDirtyRef.current) return;
      groupOrderDirtyRef.current = false;
      const orderedIds = latestGroupsRef.current.map((g) => g.id);
      const res = await fetch("/api/stocktake", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reorder_groups", ordered_ids: orderedIds }),
      });
      if (!res.ok) {
        setBanner({ kind: "err", text: "小組排序儲存失敗，已重新同步" });
        void loadData(activeSession?.id);
      }
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
  };

  const handleSaveGroup = async () => {
    if (!activeSession || !grpName.trim()) return;
    const isEditing = Boolean(editingGroupId);
    const trimmedName = grpName.trim();
    const cleanTab = normalizeAreaTab(grpAreaTab);
    setSavingGroup(true);
    try {
      const maxSort = groups.reduce((mx, g) => Math.max(mx, g.sort_order ?? 0), 0);
      const res = await fetch("/api/stocktake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_group",
          session_id: activeSession.id,
          group_id: editingGroupId || undefined,
          group_name: trimmedName,
          area_tab: cleanTab,
          default_site_code: grpSite,
          member_names: grpMembers,
          leader_names: grpLeaders,
          ...(isEditing ? {} : { sort_order: maxSort + 10 }),
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        group?: StocktakeGroupItem;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.group) {
        setBanner({ kind: "err", text: json.error || "儲存小組失敗" });
        return;
      }

      const savedGroup: StocktakeGroupItem = {
        ...json.group,
        area_tab: normalizeAreaTab(json.group.area_tab ?? cleanTab),
      };
      const nextGroups = isEditing
        ? groups.map((g) => (g.id === savedGroup.id ? savedGroup : g))
        : [...groups, savedGroup];
      setGroups(nextGroups);
      setActiveAreaTab(savedGroup.area_tab || cleanTab);

      // 立即同步登入者自身所屬組員／組長權限狀態與盤點紀錄組名，不需等重整
      setMyGroupIds(
        nextGroups
          .filter((g) => Array.isArray(g.member_names) && g.member_names.includes(operatorName))
          .map((g) => g.id)
      );
      setMyLeaderGroupIds(
        nextGroups
          .filter((g) => Array.isArray(g.leader_names) && g.leader_names.includes(operatorName))
          .map((g) => g.id)
      );
      if (isEditing) {
        setEntries((prev) =>
          prev.map((e) =>
            e.group_id === savedGroup.id ? { ...e, group_name: savedGroup.group_name } : e
          )
        );
      }

      setEditingGroupId(null);
      setGroupModalOpen(false);
      setBanner({
        kind: "ok",
        text: isEditing
          ? `已更新小組「${savedGroup.group_name}」`
          : `已新增小組「${savedGroup.group_name}」`,
      });
    } finally {
      setSavingGroup(false);
    }
  };

  const handleDeleteGroup = async () => {
    if (!deleteGroupTarget) return;
    const target = deleteGroupTarget;
    setDeleteGroupTarget(null);
    const res = await fetch("/api/stocktake", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete_group", group_id: target.id }),
    });
    if (res.ok) {
      setBanner({ kind: "ok", text: `已刪除小組「${target.group_name}」` });
      void loadData();
    }
  };

  const filteredEntries = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const isFirstTab = !activeAreaTab || activeAreaTab === areaTabs[0];
    return entries.filter((e) => {
      if (activeAreaTab) {
        const hasValidGroup = Boolean(e.group_id && groups.some((g) => g.id === e.group_id));
        if (hasValidGroup) {
          if (!tabGroupIdSet.has(e.group_id!)) return false;
        } else if (!isFirstTab) {
          return false;
        }
      }
      if (!kw) return true;
      const hay = `${e.sku} ${e.spec_summary} ${e.group_name} ${e.counted_by} ${e.site_code} ${e.note}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [entries, q, activeAreaTab, areaTabs, groups, tabGroupIdSet]);

  const buildEffectiveImportPayload = (
    baseRows: Array<{ sku: string; site_quantities: Record<string, number | null> }>,
    candidates: SpecialImportCandidate[]
  ) => {
    const mergedStandardRows = [...baseRows];
    const customItems: Array<{
      item_kind: "remark_variant" | "unlisted";
      base_sku: string;
      spec_summary: string;
      remark_label: string;
      nature: string;
      attribute: string;
      unit: string;
      site_quantities: Record<string, number | null>;
      note: string;
    }> = [];
    for (const c of candidates) {
      if (c.decision === "skip") continue;
      if (c.decision === "merge_standard" && c.item_kind === "remark_variant" && c.base_sku) {
        mergedStandardRows.push({
          sku: c.base_sku,
          site_quantities: c.site_quantities,
        });
      } else {
        customItems.push({
          item_kind: c.item_kind,
          base_sku: c.base_sku,
          spec_summary: c.spec_summary,
          remark_label: c.remark_label,
          nature: c.nature,
          attribute: c.attribute,
          unit: c.unit,
          site_quantities: c.site_quantities,
          note: c.note,
        });
      }
    }
    return { mergedStandardRows, customItems };
  };

  const runImportPreview = async (
    baseRows: Array<{ sku: string; site_quantities: Record<string, number | null> }>,
    candidates: SpecialImportCandidate[],
    blankPolicy: "skip" | "zero"
  ) => {
    const { mergedStandardRows, customItems } = buildEffectiveImportPayload(baseRows, candidates);
    if (mergedStandardRows.length === 0 && customItems.length === 0) {
      setImportPreview({
        matchedSkuCount: 0,
        unknownSkus: [],
        unknownSkuCount: 0,
        changeCount: 0,
        unchangedCellCount: 0,
        skippedBlankCount: 0,
        customTotalCount: 0,
        customNewCount: 0,
        customUpdateCount: 0,
        customTableReady: true,
        unconfirmedGroups: [],
        sampleChanges: [],
      });
      return;
    }
    setImportPreviewLoading(true);
    setImportError("");
    try {
      const res = await fetch("/api/stocktake/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "preview",
          session_id: activeSession?.id || null,
          blank_policy: blankPolicy,
          rows: mergedStandardRows,
          custom_items: customItems,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        matchedSkuCount?: number;
        unknownSkus?: string[];
        unknownSkuCount?: number;
        changeCount?: number;
        unchangedCellCount?: number;
        skippedBlankCount?: number;
        customTotalCount?: number;
        customNewCount?: number;
        customUpdateCount?: number;
        customTableReady?: boolean;
        unconfirmedGroups?: string[];
        sampleChanges?: Array<{
          sku: string;
          spec_summary: string;
          site_code: string;
          current_qty: number;
          target_qty: number;
          delta_qty: number;
        }>;
      };
      if (!res.ok || !json.ok) {
        setImportError(json.error || "預覽解析失敗");
        return;
      }
      setImportPreview({
        matchedSkuCount: json.matchedSkuCount ?? 0,
        unknownSkus: json.unknownSkus ?? [],
        unknownSkuCount: json.unknownSkuCount ?? 0,
        changeCount: json.changeCount ?? 0,
        unchangedCellCount: json.unchangedCellCount ?? 0,
        skippedBlankCount: json.skippedBlankCount ?? 0,
        customTotalCount: json.customTotalCount ?? 0,
        customNewCount: json.customNewCount ?? 0,
        customUpdateCount: json.customUpdateCount ?? 0,
        customTableReady: json.customTableReady ?? true,
        unconfirmedGroups: json.unconfirmedGroups ?? [],
        sampleChanges: json.sampleChanges ?? [],
      });
    } catch {
      setImportError("連線失敗");
    } finally {
      setImportPreviewLoading(false);
    }
  };

  const handleUploadExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImportError("");
    setImportSourceName(file.name);
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: "array" });
      const sheetName =
        wb.SheetNames.find((n) => n.includes("數量統整")) ??
        wb.SheetNames.find((n) => n === "全部總彙總") ??
        wb.SheetNames.find((n) => n.includes("已盤點數量彙總")) ??
        wb.SheetNames.find((n) => n.endsWith("_彙總")) ??
        wb.SheetNames[0];
      const ws = wb.Sheets[sheetName];
      const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: "" });
      if (rawRows.length === 0) {
        setImportError("Excel 檔案內無資料列");
        return;
      }

      // 辨識各廠區欄位（支援 JS1(JS1)、JS1、倉庫(W3)、倉庫、W3）
      const headerKeys = Object.keys(rawRows[0] ?? {});
      const siteColPairs: Array<{ col: string; siteCode: string }> = [];
      for (const col of headerKeys) {
        const parenMatch = /\(([A-Za-z0-9_]+)\)$/.exec(col.trim());
        if (parenMatch) {
          const code = parenMatch[1].toUpperCase();
          if (activeSites.some((s) => s.code.toUpperCase() === code)) {
            siteColPairs.push({ col, siteCode: code });
            continue;
          }
        }
        const matchedSite = activeSites.find(
          (s) =>
            s.code.toUpperCase() === col.trim().toUpperCase() ||
            s.name === col.trim()
        );
        if (matchedSite) {
          siteColPairs.push({ col, siteCode: matchedSite.code });
        }
      }

      if (siteColPairs.length === 0) {
        setImportError(
          `找不到廠區數量欄（請確認表頭含 ${activeSites.map((s) => `${s.name}(${s.code})`).join(" / ")}）`
        );
        return;
      }

      const parsedStandard: Array<{ sku: string; site_quantities: Record<string, number | null> }> =
        [];
      const parsedSpecial: SpecialImportCandidate[] = [];

      for (let idx = 0; idx < rawRows.length; idx++) {
        const r = rawRows[idx];
        const sku = String(r["產品編號"] ?? r["SKU"] ?? r["sku"] ?? "").trim();
        const specText = String(r["產品規格"] ?? r["臨時新品品名規格"] ?? "").trim();
        const unitText = String(r["單位"] ?? "只").trim() || "只";
        const natureText = String(r["類別"] ?? "").trim();
        const attrText = String(r["屬性"] ?? "").trim();
        const rawRemarkCol = String(r["品項備註"] ?? "").trim();
        const rawNoteDetail = String(r["算式與備註明細"] ?? r["備註彙整"] ?? r["盤點備註"] ?? "").trim();
        const { manualNote } = parseStocktakeNote(rawRemarkCol);

        const sq: Record<string, number | null> = {};
        let rowTotal = 0;
        let hasAnyQty = false;
        for (const { col, siteCode } of siteColPairs) {
          const rawVal = r[col];
          if (rawVal === "" || rawVal === null || rawVal === undefined) {
            sq[siteCode] = null;
          } else {
            const num = Number(String(rawVal).replace(/,/g, "").trim());
            if (Number.isFinite(num)) {
              const clamped = Math.max(0, Math.round(num));
              sq[siteCode] = clamped;
              rowTotal += clamped;
              hasAnyQty = true;
            } else {
              sq[siteCode] = null;
            }
          }
        }

        const isUnlistedRow = sku === "(臨時新品)" || (!sku && Boolean(specText));
        if (isUnlistedRow) {
          if (!specText || !hasAnyQty) continue;
          parsedSpecial.push({
            id: `xls_unl_${idx}_${specText}`,
            item_kind: "unlisted",
            base_sku: "",
            spec_summary: specText,
            remark_label: manualNote,
            nature: natureText,
            attribute: attrText,
            unit: unitText,
            site_quantities: sq,
            total_qty: rowTotal,
            note: rawNoteDetail,
            decision: "custom",
          });
          continue;
        }
        if (!sku) continue;

        if (manualNote && hasAnyQty) {
          // 有填寫「品項備註」的正式產編列：自動歸為特殊備註品候選，供預覽選擇分流（預設併入客製／特殊庫存）
          parsedSpecial.push({
            id: `xls_var_${idx}_${sku}_${manualNote}`,
            item_kind: "remark_variant",
            base_sku: sku,
            spec_summary: specText || sku,
            remark_label: manualNote,
            nature: natureText,
            attribute: attrText,
            unit: unitText,
            site_quantities: sq,
            total_qty: rowTotal,
            note: rawNoteDetail,
            decision: "custom",
          });
          continue;
        }

        parsedStandard.push({ sku, site_quantities: sq });
      }

      setImportRows(parsedStandard);
      setSpecialCandidates(parsedSpecial);
      setImportToken(`xls_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      await runImportPreview(parsedStandard, parsedSpecial, importBlankPolicy);
    } catch {
      setImportError("讀取 Excel 失敗，請確認檔案為 .xlsx 格式");
    }
  };

  const handleUseCurrentSessionForImport = async () => {
    // 使用本批次完整盤點紀錄（不受搜尋欄過濾影響），自動分流：標準正式品項 vs 特殊備註品／臨時新品
    const standardSkuSiteMap = new Map<string, Record<string, number>>();
    const specialAggMap = new Map<
      string,
      {
        item_kind: "remark_variant" | "unlisted";
        base_sku: string;
        spec_summary: string;
        remark_label: string;
        nature: string;
        attribute: string;
        unit: string;
        siteQtys: Record<string, number>;
        totalQty: number;
        rawNotes: string[];
      }
    >();

    for (const e of entries) {
      const isUnlisted = Boolean(e.is_unlisted || !e.sku);
      const { key, manualNote, manualNoteKey } = buildStocktakeSummaryKey({
        isUnlisted,
        sku: e.sku || "",
        specSummary: e.spec_summary || "",
        rawNote: e.note,
      });

      if (!isUnlisted && !manualNoteKey) {
        const cur = standardSkuSiteMap.get(e.sku) ?? {};
        cur[e.site_code] = (cur[e.site_code] ?? 0) + (e.qty ?? 0);
        standardSkuSiteMap.set(e.sku, cur);
        continue;
      }

      let sp = specialAggMap.get(key);
      if (!sp) {
        sp = {
          item_kind: isUnlisted ? "unlisted" : "remark_variant",
          base_sku: isUnlisted ? "" : e.sku,
          spec_summary: e.spec_summary || e.sku,
          remark_label: manualNote,
          nature: e.nature || "",
          attribute: e.attribute || "",
          unit: e.unit || "只",
          siteQtys: {},
          totalQty: 0,
          rawNotes: [],
        };
        specialAggMap.set(key, sp);
      }
      const qVal = Number(e.qty ?? 0);
      sp.siteQtys[e.site_code] = (sp.siteQtys[e.site_code] ?? 0) + qVal;
      sp.totalQty += qVal;
      const rn = (e.note || "").trim();
      if (rn && !sp.rawNotes.includes(rn)) sp.rawNotes.push(rn);
    }

    const rows = Array.from(standardSkuSiteMap.entries()).map(([sku, siteQtys]) => {
      const sq: Record<string, number | null> = {};
      for (const s of activeSites) {
        sq[s.code] = s.code in siteQtys ? siteQtys[s.code] : null;
      }
      return { sku, site_quantities: sq };
    });

    const candidates: SpecialImportCandidate[] = Array.from(specialAggMap.entries())
      .sort(([, a], [, b]) => {
        if (a.item_kind !== b.item_kind) return a.item_kind === "remark_variant" ? -1 : 1;
        return (a.base_sku || a.spec_summary).localeCompare(b.base_sku || b.spec_summary, "zh-Hant");
      })
      .map(([k, sp]) => {
        const sq: Record<string, number | null> = {};
        for (const s of activeSites) {
          sq[s.code] = s.code in sp.siteQtys ? sp.siteQtys[s.code] : null;
        }
        return {
          id: `sess_${k}`,
          item_kind: sp.item_kind,
          base_sku: sp.base_sku,
          spec_summary: sp.spec_summary,
          remark_label: sp.remark_label,
          nature: sp.nature,
          attribute: sp.attribute,
          unit: sp.unit,
          site_quantities: sq,
          total_qty: sp.totalQty,
          note: sp.rawNotes.join("；"),
          decision: "custom",
        };
      });

    if (rows.length === 0 && candidates.length === 0) {
      setImportError("目前盤點批次尚無任何盤點紀錄");
      return;
    }
    setImportSourceName(
      `本批次盤點統整（標準 ${rows.length} 品項${
        candidates.length > 0 ? ` ＋ 特殊／臨時 ${candidates.length} 項` : ""
      }）`
    );
    setImportRows(rows);
    setSpecialCandidates(candidates);
    setImportToken(`sess_${activeSession?.id || "cur"}_${Date.now()}`);
    await runImportPreview(rows, candidates, importBlankPolicy);
  };

  const handleChangeSpecialDecision = (candidateId: string, nextDecision: SpecialImportDecision) => {
    const nextCandidates = specialCandidates.map((c) =>
      c.id === candidateId ? { ...c, decision: nextDecision } : c
    );
    setSpecialCandidates(nextCandidates);
    void runImportPreview(importRows, nextCandidates, importBlankPolicy);
  };

  const handleBulkSpecialDecision = (nextDecision: "custom" | "skip") => {
    const nextCandidates = specialCandidates.map((c) => ({ ...c, decision: nextDecision }));
    setSpecialCandidates(nextCandidates);
    void runImportPreview(importRows, nextCandidates, importBlankPolicy);
  };

  const handleApplyImport = async () => {
    const { mergedStandardRows, customItems } = buildEffectiveImportPayload(
      importRows,
      specialCandidates
    );
    if (mergedStandardRows.length === 0 && customItems.length === 0) return;
    setImportApplying(true);
    setImportError("");
    try {
      const res = await fetch("/api/stocktake/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "apply",
          session_id: activeSession?.id || null,
          import_token: importToken || undefined,
          blank_policy: importBlankPolicy,
          force_override_unconfirmed: forceOverrideUnconfirmed,
          rows: mergedStandardRows,
          custom_items: customItems,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        appliedCount?: number;
        customAppliedCount?: number;
        skippedBlankCount?: number;
        errorCount?: number;
        errors?: string[];
      };
      if (!res.ok || !json.ok) {
        setImportError(json.error || "併入庫存失敗");
        return;
      }
      if ((json.errorCount ?? 0) > 0) {
        setImportError(
          `已寫入正式 ${json.appliedCount ?? 0} 筆、客製／特殊 ${json.customAppliedCount ?? 0} 項，另有 ${
            json.errorCount
          } 筆失敗（例：${json.errors?.[0] || "寫入錯誤"}）。本批次尚未鎖定，可直接再次點擊確認併入重試失敗項目。`
        );
        onInventoryApplied();
        return;
      }
      setImportOpen(false);
      setBanner({
        kind: "ok",
        text: `已成功併入庫存（正式 ${json.appliedCount ?? 0} 筆廠區異動${
          (json.customAppliedCount ?? 0) > 0
            ? `、客製／特殊品 ${json.customAppliedCount} 項`
            : ""
        }）`,
      });
      onInventoryApplied();
      void loadData();
    } catch {
      setImportError("連線失敗");
    } finally {
      setImportApplying(false);
    }
  };

  const detailGroup = useMemo(
    () => (detailEntry?.group_id ? groups.find((g) => g.id === detailEntry.group_id) ?? null : null),
    [detailEntry, groups]
  );
  const canEditDetail = Boolean(
    !isSessionApplied &&
      detailEntry &&
      (isAdmin ||
        (!detailGroup?.is_confirmed &&
          (myLeaderGroupIds.includes(detailEntry.group_id || "") ||
            myGroupIds.includes(detailEntry.group_id || "") ||
            detailEntry.counted_by === operatorName)))
  );
  const canEditDetailSite = Boolean(
    canEditDetail && (isAdmin || myLeaderGroupIds.includes(detailEntry?.group_id || ""))
  );
  const canCheckDetail = Boolean(
    !isSessionApplied &&
      detailEntry &&
      (isAdmin ||
        (!detailGroup?.is_confirmed && myLeaderGroupIds.includes(detailEntry.group_id || "")))
  );

  const addIsSheetItem =
    !addUnlisted &&
    Boolean(addSku) &&
    isSheetCatalogItem({
      attribute: addAttr,
      nature: addNature,
      spec_summary: addSpec,
    });
  const addSheetSizeLabel = addIsSheetItem ? formatSheetSize(addSheetW, addSheetL) : "";

  const detailIsSheetItem =
    !detailIsUnlisted &&
    Boolean(detailSku.trim()) &&
    isSheetCatalogItem({
      attribute: detailAttr,
      nature: detailNature,
      spec_summary: detailSpec,
    });
  const detailSheetSizeLabel = detailIsSheetItem
    ? formatSheetSize(detailSheetW, detailSheetL)
    : "";

  const detailItemChanged = Boolean(
    detailEntry &&
      (detailIsUnlisted !== Boolean(detailEntry.is_unlisted || !detailEntry.sku) ||
        (detailIsUnlisted ? "" : detailSku.trim()) !== (detailEntry.sku || "").trim() ||
        detailSpec.trim() !== (detailEntry.spec_summary || "").trim() ||
        (detailUnit.trim() || "只") !== ((detailEntry.unit || "只").trim() || "只"))
  );
  const detailOrigNoteExtracted = useMemo(() => {
    if (!detailEntry) return { w: "", l: "", restNote: "" };
    const origIsSheet =
      !detailEntry.is_unlisted &&
      Boolean(detailEntry.sku) &&
      isSheetCatalogItem({
        attribute: detailEntry.attribute,
        nature: detailEntry.nature,
        spec_summary: detailEntry.spec_summary,
      });
    return origIsSheet
      ? extractSheetDimFromNote(detailEntry.note)
      : { w: "", l: "", restNote: (detailEntry.note || "").trim() };
  }, [detailEntry]);
  const detailDirty = Boolean(
    detailEntry &&
      (detailQty !== detailEntry.qty ||
        detailSite !== detailEntry.site_code ||
        detailNote.trim() !== detailOrigNoteExtracted.restNote ||
        detailSheetW.trim() !== detailOrigNoteExtracted.w ||
        detailSheetL.trim() !== detailOrigNoteExtracted.l ||
        detailItemChanged)
  );

  // 未分組紀錄（供小組概況最下方顯示）
  const ungroupedEntries = useMemo(
    () => filteredEntries.filter((e) => !e.group_id || !groups.some((g) => g.id === e.group_id)),
    [filteredEntries, groups]
  );

  return (
    <div className="space-y-2.5 md:space-y-3">
      {/* 頂部工具列：手機兩排置頂、電腦單排對齊 */}
      <div className="sticky top-0 z-20 -mx-3 md:mx-0 bg-[var(--background)]/95 backdrop-blur px-3 pt-2.5 pb-1 md:p-0 md:static md:bg-transparent">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 space-y-2">
          {/* 第 1 排：批次選擇 + 分組設定 + 新增盤點 */}
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <select
                value={selectedSessionId}
                onChange={(e) => {
                  setSelectedSessionId(e.target.value);
                  void loadData(e.target.value);
                }}
                className="h-8 min-w-0 max-w-[200px] sm:max-w-[260px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs font-bold text-[var(--foreground)]"
              >
                {sessions.length === 0 ? (
                  <option value="">尚無盤點批次</option>
                ) : (
                  sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                      {s.status === "applied" ? "（已併入）" : ""}
                    </option>
                  ))
                )}
              </select>
              {isAdmin && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setNewSessionTitle(getDefaultSessionTitle());
                      setNewSessionScope("accessories_light");
                      setNewSessionOpen(true);
                    }}
                    className="h-8 whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs font-semibold hover:bg-[var(--secondary)]"
                  >
                    + 新批次
                  </button>
                  {activeSession && !isSessionApplied && (
                    <button
                      type="button"
                      onClick={() => openGroupEditor()}
                      className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs font-semibold hover:bg-[var(--secondary)]"
                    >
                      <Users className="h-3.5 w-3.5 text-[var(--primary)]" />
                      <span className="hidden sm:inline">分組設定</span>
                      <span className="sm:hidden">分組</span>
                    </button>
                  )}
                </>
              )}
            </div>

            <button
              type="button"
              disabled={!isOnline || !activeSession || isMemberFullyLocked}
              onClick={openAddModal}
              className="hidden md:inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {isUnassignedMember ? (
                <>
                  <Lock className="h-3.5 w-3.5" />
                  尚未分組
                </>
              ) : isMemberFullyLocked ? (
                <>
                  <Lock className="h-3.5 w-3.5" />
                  已確認鎖定
                </>
              ) : (
                <>
                  <Plus className="h-3.5 w-3.5" />
                  新增盤點
                </>
              )}
            </button>
          </div>

          {/* 第 2 排：搜尋欄 + 匯出／匯入 */}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="relative flex-1 min-w-[140px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜尋產編、品名、盤點人或備註"
                className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-3 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>

            {isPcDevice && (canExportExcel || canImportInventory) && activeSession && (
              <div className="hidden lg:flex items-center gap-1.5">
                {canExportExcel && (
                  <button
                    type="button"
                    onClick={() => {
                      const initTabs = areaTabs.length > 0 ? [...areaTabs] : ["配件"];
                      setExportSelectedTabs(initTabs);
                      setExportModalOpen(true);
                    }}
                    className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-semibold hover:bg-[var(--secondary)]"
                  >
                    <Download className="h-3.5 w-3.5 text-[var(--primary)]" />
                    匯出 Excel
                  </button>
                )}
                {canImportInventory && !isSessionApplied && (
                  <button
                    type="button"
                    onClick={() => {
                      setImportRows([]);
                      setSpecialCandidates([]);
                      setImportSourceName("");
                      setImportPreview(null);
                      setImportError("");
                      setImportToken(`imp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
                      setImportBlankPolicy("skip");
                      setForceOverrideUnconfirmed(false);
                      setImportOpen(true);
                    }}
                    className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-2.5 text-xs font-bold text-[var(--site-js1-text)] hover:opacity-90"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    匯入併入庫存
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 尚未執行 014 SQL 提示 */}
      {migrationRequired && (
        <div className="rounded-xl border border-amber-400 bg-amber-50 p-4 text-xs text-amber-900 space-y-1">
          <div className="font-bold flex items-center gap-1.5">
            <AlertCircle className="h-4 w-4" />
            尚未建立盤點資料表
          </div>
          <div>
            請至 Supabase SQL Editor 執行 <code>supabase/migrations/014_stocktake_sessions.sql</code> 後重新整理。
          </div>
        </div>
      )}

      {/* 批次已併入庫存結案唯讀提示條 */}
      {isSessionApplied && (
        <div className="flex items-center gap-2 rounded-xl border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-3.5 py-2 text-xs font-bold text-[var(--site-jsh-text)]">
          <Lock className="h-4 w-4 shrink-0 text-[var(--success)]" />
          <span>
            此盤點批次已正式併入庫存結案（底稿已唯讀鎖定，仍可查閱明細與匯出 Excel 備查；如需新盤點請點上方「+ 新批次」）。
          </span>
        </div>
      )}

      {/* 未分組人員防呆提示條 */}
      {isUnassignedMember && activeSession && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-400 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-900">
          <Lock className="h-4 w-4 shrink-0 text-amber-700" />
          <span>
            您尚未被分配到盤點小組，暫無法新增盤點紀錄（請聯繫盤點組長／管理者完成分組設定）。
          </span>
        </div>
      )}

      {/* 組長確認鎖定提示條（鎖定後組員不可新增、修改或刪除） */}
      {isGroupConfirmedLocked && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-400 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-900">
          <Lock className="h-4 w-4 shrink-0 text-amber-700" />
          <span>
            您所屬的盤點小組已由組長確認無誤並鎖定，組員不可再新增、修改或刪除盤點內容（如需調整請聯繫組長解鎖）。
          </span>
        </div>
      )}

      {/* 操作回饋條 */}
      {banner && (
        <div
          className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold ${
            banner.kind === "ok"
              ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--site-jsh-text)]"
              : "border-[var(--error)] bg-red-50 text-[var(--error)]"
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} aria-label="關閉">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 主內容區 */}
      {loading ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] py-14 flex items-center justify-center text-xs text-[var(--muted-foreground)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          載入盤點資料中...
        </div>
      ) : !activeSession ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] py-14 text-center space-y-2 text-xs text-[var(--muted-foreground)]">
          <ClipboardCheck className="mx-auto h-8 w-8 opacity-40" />
          <div>目前尚未建立半年度盤點批次</div>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setNewSessionOpen(true)}
              className="mt-1 inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-4 py-2 text-xs font-bold text-[var(--primary-foreground)]"
            >
              <Plus className="h-3.5 w-3.5" />
              立即建立盤點批次
            </button>
          )}
        </div>
      ) : (
        /* 頁籤欄 ＋ 整合下移之主內容外框（依當半年度實際設定之分區動態增減頁籤，無總頁籤） */
        <div className="pt-1.5">
          {areaTabs.length > 0 && (
            <div className="flex items-end justify-between gap-2 px-0 sm:px-0.5 -mb-px relative z-10">
              <div className="flex w-full sm:w-auto items-stretch sm:items-end gap-0.5 sm:gap-1 overflow-x-auto scrollbar-none">
                {areaTabs.map((tabName) => {
                  const active = tabName === activeAreaTab;
                  const tabGrpCount = groups.filter(
                    (g) => normalizeAreaTab(g.area_tab) === tabName
                  ).length;
                  return (
                    <button
                      key={tabName}
                      type="button"
                      onClick={() => setActiveAreaTab(tabName)}
                      className={`${
                        areaTabs.length >= 4 ? "flex-auto sm:flex-none" : "min-w-[54px] sm:min-w-0"
                      } whitespace-nowrap flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 rounded-t-lg sm:rounded-t-xl border px-2 sm:px-3.5 py-1 sm:py-2 text-[11px] sm:text-xs leading-tight transition-colors ${
                        active
                          ? "border-[var(--border)] border-b-[var(--card)] bg-[var(--card)] font-bold text-[var(--primary)] shadow-sm"
                          : "border-transparent bg-[var(--secondary)]/85 font-semibold text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)]"
                      }`}
                    >
                      <span>{tabName}</span>
                      <span
                        className={`rounded-full px-1.5 py-0 font-mono text-[9.5px] sm:text-[10px] leading-[14px] sm:leading-4 ${
                          active
                            ? "bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                            : "bg-[var(--background)] text-[var(--muted-foreground)]"
                        }`}
                      >
                        {tabGrpCount}
                      </span>
                    </button>
                  );
                })}
              </div>

              {isAdmin && areaTabs.length > 1 && activeAreaTab && (
                <div className="hidden sm:flex items-center gap-0.5 pb-1 shrink-0">
                  <button
                    type="button"
                    disabled={areaTabs.indexOf(activeAreaTab) <= 0}
                    onClick={() => void handleMoveAreaTab(activeAreaTab, -1)}
                    title="將目前頁籤往左移"
                    aria-label="頁籤左移"
                    className="rounded border border-[var(--border)] bg-[var(--card)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)] disabled:opacity-30"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={areaTabs.indexOf(activeAreaTab) >= areaTabs.length - 1}
                    onClick={() => void handleMoveAreaTab(activeAreaTab, 1)}
                    title="將目前頁籤往右移"
                    aria-label="頁籤右移"
                    className="rounded border border-[var(--border)] bg-[var(--card)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)] disabled:opacity-30"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}

          <div
            className={`rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 sm:p-3 space-y-2.5 ${
              areaTabs.length > 0 ? "rounded-tl-none" : ""
            } ${
              areaTabs.length >= 4 && activeAreaTab === areaTabs[areaTabs.length - 1]
                ? "rounded-tr-none sm:rounded-tr-xl"
                : ""
            }`}
          >
              {tabGroups.length === 0 && ungroupedEntries.length === 0 ? (
                <div className="py-12 text-center text-xs text-[var(--muted-foreground)] space-y-2">
                  <div>
                    {activeAreaTab
                      ? `「${activeAreaTab}」尚未設定盤點小組或尚無盤點紀錄`
                      : "尚未設定盤點小組或尚無盤點紀錄"}
                  </div>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => openGroupEditor()}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)]"
                    >
                      <Users className="h-3.5 w-3.5 text-[var(--primary)]" />
                      新增第一個盤點小組
                    </button>
                  )}
                </div>
              ) : (
                <>
                  {tabGroups.map((grp) => {
                const grpEntries = filteredEntries.filter((e) => e.group_id === grp.id);
                const checkedCount = grpEntries.filter((e) => e.is_checked).length;
                const autoExpandForSearch = q.trim().length > 0 && grpEntries.length > 0;
                const collapsed = autoExpandForSearch ? false : Boolean(collapsedGroups[grp.id]);
                const canConfirmThisGroup =
                  !isSessionApplied && (isAdmin || myLeaderGroupIds.includes(grp.id));
                const showRightActions = !isSessionApplied && (canConfirmThisGroup || isAdmin);
                const isDragging = draggingGroupId === grp.id;
                return (
                  <div
                    key={grp.id}
                    data-stocktake-group-id={grp.id}
                    className={`rounded-xl border bg-[var(--card)] overflow-hidden transition-shadow ${
                      isDragging
                        ? "border-[var(--primary)] shadow-lg ring-2 ring-[var(--primary)]/30 opacity-90"
                        : "border-[var(--border)]"
                    }`}
                  >
                    {/* 小組標頭：左（拖拉把手＋三排小組資訊）｜細線｜右（確認無誤／編輯分組上下兩顆） */}
                    <div
                      className={`flex items-stretch justify-between gap-2 bg-[var(--secondary)]/65 px-2.5 sm:px-3.5 py-2.5 ${
                        !collapsed ? "border-b border-[var(--border)]" : ""
                      }`}
                    >
                      <div className="flex items-start gap-1.5 sm:gap-2 min-w-0 flex-1">
                        {/* 左上角拖拉排序把手 ＋ 展開收合箭頭 */}
                        <div className="flex flex-col items-center gap-1 pt-0.5 shrink-0">
                          {isAdmin && (
                            <button
                              type="button"
                              onPointerDown={(e) => startGroupPointerDrag(grp.id, e)}
                              title="按住上下拖拉調整小組順序"
                              aria-label="拖拉調整小組順序"
                              className="touch-none select-none cursor-grab active:cursor-grabbing rounded p-0.5 text-[var(--muted-foreground)] hover:bg-[var(--card)] hover:text-[var(--foreground)]"
                            >
                              <GripVertical className="h-4 w-4" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedGroups((prev) => ({ ...prev, [grp.id]: !prev[grp.id] }))
                            }
                            aria-label={collapsed ? "展開明細" : "收合明細"}
                            className="rounded p-0.5 text-[var(--muted-foreground)] hover:bg-[var(--card)] hover:text-[var(--foreground)]"
                          >
                            {collapsed ? (
                              <ChevronRight className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>

                        {/* 左側固定三排資訊（點擊整塊亦可展開／收合） */}
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedGroups((prev) => ({ ...prev, [grp.id]: !prev[grp.id] }))
                          }
                          className="min-w-0 flex-1 text-left space-y-1"
                        >
                          {/* 第 1 排：組別 (組員 & 組員) [廠區] */}
                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-bold text-[var(--foreground)] leading-snug">
                            <span>{grp.group_name}</span>
                            {grp.member_names.length > 0 && (
                              <span className="font-semibold text-[var(--primary)]">
                                ({grp.member_names.join(" & ")})
                              </span>
                            )}
                            <span
                              className={`rounded border px-1.5 py-0 text-[10px] font-bold leading-4 ${getSiteBadgeClass(
                                grp.default_site_code,
                                activeSites
                              )}`}
                            >
                              {getSiteLabel(grp.default_site_code, activeSites)}
                            </span>
                            {grp.is_confirmed && (
                              <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--site-jsh-bg)] border border-[var(--site-jsh-border)] px-1.5 py-0 text-[10px] font-bold text-[var(--site-jsh-text)]">
                                <Lock className="h-2.5 w-2.5" />
                                已確認
                              </span>
                            )}
                          </div>

                          {/* 第 2 排：已盤 X 筆，已抽查 Y 筆 */}
                          <div className="text-[11px] text-[var(--muted-foreground)] leading-snug">
                            已盤 {grpEntries.length} 筆，已抽查 {checkedCount} 筆
                          </div>

                          {/* 第 3 排：確認組長 */}
                          <div className="text-[11px] text-[var(--muted-foreground)] leading-snug truncate">
                            確認組長：{grp.leader_names.length > 0 ? grp.leader_names.join("、") : "未指派"}
                          </div>
                        </button>
                      </div>

                      {/* 中間細分隔線 ＋ 右側垂直兩顆等寬按鈕（組長確認無誤 / 編輯分組） */}
                      {showRightActions && (
                        <div className="shrink-0 w-[104px] sm:w-[116px] border-l border-[var(--border)] pl-2.5 flex flex-col justify-center gap-1.5">
                          {canConfirmThisGroup && (
                            <button
                              type="button"
                              onClick={() => void handleConfirmGroup(grp, !grp.is_confirmed)}
                              className={`h-7 w-full whitespace-nowrap inline-flex items-center justify-center gap-1 rounded-md px-2 text-[11px] font-bold ${
                                grp.is_confirmed
                                  ? "border border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                                  : "bg-[var(--primary)] text-[var(--primary-foreground)]"
                              }`}
                            >
                              {grp.is_confirmed ? (
                                <>
                                  <Unlock className="h-3 w-3 shrink-0" />
                                  解鎖
                                </>
                              ) : (
                                <>
                                  <ShieldCheck className="h-3 w-3 shrink-0" />
                                  組長確認無誤
                                </>
                              )}
                            </button>
                          )}
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => openGroupEditor(grp)}
                              className="h-7 w-full whitespace-nowrap inline-flex items-center justify-center rounded-md border border-[var(--border)] bg-[var(--card)] px-2 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)]"
                            >
                              編輯分組
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* 該組盤點明細 */}
                    {!collapsed && (
                      <div className="divide-y divide-[var(--border)]">
                        {grpEntries.length === 0 ? (
                          <div className="py-6 text-center text-xs text-[var(--muted-foreground)]">
                            此小組尚無盤點紀錄
                          </div>
                        ) : (
                          grpEntries.map((e) => (
                            <button
                              key={e.id}
                              type="button"
                              onClick={() => void openEntryDetail(e)}
                              className="w-full px-3.5 py-2.5 text-left hover:bg-[var(--secondary)]/50 transition-colors flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                  <span
                                    className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${getSiteBadgeClass(
                                      e.site_code,
                                      activeSites
                                    )}`}
                                  >
                                    {getSiteLabel(e.site_code, activeSites)}
                                  </span>
                                  <span className="font-bold text-[var(--foreground)] break-words">
                                    {e.spec_summary}
                                  </span>
                                  {e.is_unlisted && (
                                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                                      臨時新品
                                    </span>
                                  )}
                                  {e.is_checked && (
                                    <span className="inline-flex items-center gap-0.5 rounded bg-[var(--site-jsh-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-jsh-text)]">
                                      <CheckCircle2 className="h-2.5 w-2.5" />
                                      已抽查
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted-foreground)]">
                                  {e.sku && <span className="font-mono text-[10px]">{e.sku}</span>}
                                  <span>{e.counted_by}</span>
                                  <span className="font-mono text-[10px]">
                                    {formatShortTime(e.created_at)}
                                  </span>
                                  {e.note && <span className="truncate">· {e.note}</span>}
                                </div>
                              </div>

                              <div className="shrink-0 text-right">
                                <div className="font-mono text-sm font-bold text-[var(--foreground)]">
                                  {e.qty}{" "}
                                  <span className="text-[10px] font-normal text-[var(--muted-foreground)]">
                                    {e.unit}
                                  </span>
                                </div>
                                {e.qty !== e.original_qty && (
                                  <div className="font-mono text-[10px] text-amber-700">
                                    原 {e.original_qty}
                                  </div>
                                )}
                              </div>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* 未分組紀錄 */}
              {ungroupedEntries.length > 0 && (
                <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
                  <div className="bg-[var(--secondary)]/65 px-3.5 py-2 text-xs font-bold text-[var(--muted-foreground)] border-b border-[var(--border)]">
                    未分組盤點紀錄 ({ungroupedEntries.length} 筆)
                  </div>
                  <div className="divide-y divide-[var(--border)]">
                    {ungroupedEntries.map((e) => (
                      <button
                        key={e.id}
                        type="button"
                        onClick={() => void openEntryDetail(e)}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-[var(--secondary)]/50 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${getSiteBadgeClass(
                                e.site_code,
                                activeSites
                              )}`}
                            >
                              {getSiteLabel(e.site_code, activeSites)}
                            </span>
                            <span className="font-bold text-[var(--foreground)]">
                              {e.spec_summary}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                            {e.sku && <span className="font-mono text-[10px] mr-2">{e.sku}</span>}
                            {e.counted_by} · {formatShortTime(e.created_at)}
                          </div>
                        </div>
                        <div className="font-mono text-sm font-bold shrink-0">
                          {e.qty} {e.unit}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
          </div>
        </div>
      )}

      {/* === 1. 新增盤點彈窗 === */}
      <SafeFormModal
        open={addOpen}
        title="新增盤點紀錄"
        subtitle={activeSession?.title}
        maxWidthClass="max-w-lg"
        isDirty={Boolean(addSku || addSpec.trim() || addNote.trim())}
        onClose={() => setAddOpen(false)}
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setAddOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              關閉
            </button>
            <button
              type="button"
              disabled={addSaving}
              onClick={() => void handleSaveEntry(true)}
              className="rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-3 py-1.5 text-xs font-bold text-[var(--site-js1-text)] disabled:opacity-40"
            >
              儲存並續盤
            </button>
            <button
              type="button"
              disabled={addSaving}
              onClick={() => void handleSaveEntry(false)}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {addSaving && <Loader2 className="h-3 w-3 animate-spin" />}
              儲存
            </button>
          </div>
        }
      >
        <div className="space-y-3.5 text-xs">
          {/* 盤點廠區 & 小組（一般組員依分組設定唯讀鎖定，僅管理者／指派組長可彈性調整） */}
          {(() => {
            const canPickSite = isAdmin || myLeaderGroupIds.includes(addGroupId);
            const selectableGroups = isAdmin ? groups : myAssignedGroups;
            const canPickGroup = isAdmin || selectableGroups.length > 1;
            const currentGroupObj =
              groups.find((g) => g.id === addGroupId) ?? selectableGroups[0] ?? null;
            return (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block font-semibold">盤點廠區</label>
                  {canPickSite ? (
                    <select
                      value={addSite}
                      onChange={(e) => setAddSite(e.target.value)}
                      className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs font-bold"
                    >
                      {activeSites.map((s) => (
                        <option key={s.code} value={s.code}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div
                      title="已依組長分組設定鎖定廠區"
                      className="h-9 w-full flex items-center justify-between gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--secondary)]/70 px-2.5 text-xs font-bold text-[var(--foreground)] select-none"
                    >
                      <span className="truncate">{getSiteLabel(addSite, activeSites)}</span>
                      <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                    </div>
                  )}
                </div>
                <div>
                  <label className="mb-1 block font-semibold">所屬小組</label>
                  {canPickGroup && selectableGroups.length > 0 ? (
                    <select
                      value={addGroupId}
                      onChange={(e) => {
                        const gid = e.target.value;
                        setAddGroupId(gid);
                        const g = selectableGroups.find((x) => x.id === gid);
                        if (g?.default_site_code) setAddSite(g.default_site_code);
                        if (g) {
                          setAddCatFilter(
                            inferCatFilterFromAreaTab(g.area_tab, activeSession?.scope_mode)
                          );
                        }
                      }}
                      className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs font-semibold"
                    >
                      {selectableGroups.map((g) => (
                        <option key={g.id} value={g.id} disabled={!isAdmin && g.is_confirmed}>
                          {areaTabs.length > 1 ? `[${normalizeAreaTab(g.area_tab)}] ` : ""}
                          {g.group_name}
                          {g.is_confirmed ? "（組長已鎖定）" : ""}
                        </option>
                      ))}
                    </select>
                  ) : currentGroupObj ? (
                    <div
                      title="已依組長分組設定鎖定小組"
                      className="h-9 w-full flex items-center justify-between gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--secondary)]/70 px-2.5 text-xs font-bold text-[var(--foreground)] select-none"
                    >
                      <span className="truncate">
                        {areaTabs.length > 1 ? `[${normalizeAreaTab(currentGroupObj.area_tab)}] ` : ""}
                        {currentGroupObj.group_name}
                      </span>
                      <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                    </div>
                  ) : (
                    <div className="h-9 flex items-center rounded-lg border border-[var(--border)] bg-[var(--secondary)]/50 px-2.5 text-[var(--muted-foreground)]">
                      未分組（{operatorName}）
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* 切換：已建檔產編 vs 臨時新品 */}
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold">選擇盤點品項</span>
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px] text-[var(--muted-foreground)]">
              <input
                type="checkbox"
                checked={addUnlisted}
                onChange={(e) => {
                  setAddUnlisted(e.target.checked);
                  setAddSku("");
                  setAddSpec("");
                  setAddUnit("只");
                  setAddSkuQuery("");
                  setAddSkuResults([]);
                }}
                className="rounded border-[var(--border)]"
              />
              現場未建檔臨時新品
            </label>
          </div>

          {addUnlisted ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={addSpec}
                  onChange={(e) => setAddSpec(e.target.value)}
                  placeholder="請輸入臨時新品完整品名／規格"
                  className="flex-1 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
                />
                <select
                  value={addUnit}
                  onChange={(e) => setAddUnit(e.target.value)}
                  aria-label="單位"
                  className="h-9 w-16 shrink-0 rounded-lg border border-[var(--border)] bg-[var(--background)] px-1.5 text-xs font-bold"
                >
                  {["只", "支", "片", "組", "盒", "包", "個"].map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
              <div className="rounded-lg border border-[var(--border)] bg-[var(--secondary)]/50 px-2.5 py-1.5 text-[10.5px] text-[var(--muted-foreground)]">
                僅記錄於本次盤點表單與匯出 Excel 備查，不會建入正式產編；併入庫存時系統會自動比對產編並排除。
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {/* 類別快選（預設配件＋燈槽優先，含原料／板料） */}
              <div className="flex flex-wrap gap-1">
                {(["配件", "燈槽", "線架", "線槽", "原料", "全部"] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => searchCatalog(addSkuQuery, cat)}
                    className={`rounded-md border px-2.5 py-1 text-[11px] font-bold transition-colors ${
                      addCatFilter === cat
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]"
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              {addSku ? (
                <div className="flex items-start justify-between gap-2 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)]/50 p-2.5">
                  <div className="min-w-0">
                    <div className="font-bold text-[var(--foreground)]">{addSpec}</div>
                    <div className="mt-0.5 font-mono text-[10px] text-[var(--muted-foreground)]">
                      {addSku} · 單位：{addUnit}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAddSku("");
                      setAddSpec("");
                      setAddNature("");
                      setAddAttr("");
                      setAddSheetW("");
                      setAddSheetL("");
                      setAddSkuQuery("");
                    }}
                    className="shrink-0 rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[11px]"
                  >
                    重選
                  </button>
                </div>
              ) : (
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
                  <input
                    type="text"
                    value={addSkuQuery}
                    onChange={(e) => searchCatalog(e.target.value)}
                    placeholder="輸入產編或關鍵字（如 吊束、連接片、100）"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-2 pl-8 pr-3 text-xs focus:border-[var(--primary)] focus:outline-none"
                  />
                  {addSkuSearching && (
                    <Loader2 className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-[var(--muted-foreground)]" />
                  )}
                  {addSkuResults.length > 0 && (
                    <div className="mt-1 max-h-48 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)] shadow-lg scrollbar-thin">
                      {addSkuResults.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setAddSku(c.sku);
                            setAddSpec(c.spec_summary || c.sku);
                            setAddNature(c.nature || "");
                            setAddAttr(c.attribute || "");
                            setAddUnit(c.unit || "只");
                            setAddSkuResults([]);
                          }}
                          className="w-full px-3 py-2 text-left hover:bg-[var(--secondary)]"
                        >
                          <div className="font-semibold text-[var(--foreground)]">
                            {c.spec_summary}
                          </div>
                          <div className="font-mono text-[10px] text-[var(--muted-foreground)]">
                            {c.sku} · {c.nature} {c.attribute}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 板料專屬尺寸欄位 W × L（選到板料產編時顯示） */}
          {addIsSheetItem && (
            <div className="rounded-xl border border-teal-300/90 bg-teal-50/45 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="font-bold text-teal-950">
                  板料尺寸 W × L（mm） <span className="text-[var(--error)]">*</span>
                </span>
                {addSheetSizeLabel ? (
                  <span
                    className={`rounded-md border px-2 py-0.5 font-mono text-[10.5px] font-bold ${
                      isStandardSheetSize(addSheetSizeLabel)
                        ? "border-teal-400 bg-teal-100 text-teal-900"
                        : "border-amber-400 bg-amber-100 text-amber-900"
                    }`}
                  >
                    {isStandardSheetSize(addSheetSizeLabel) ? "整板" : "餘料"} {addSheetSizeLabel}
                  </span>
                ) : (
                  <span className="text-[10.5px] text-teal-800">可點標準整板或手填餘料尺寸</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10.5px] font-semibold text-[var(--muted-foreground)]">
                  標準整板：
                </span>
                {STANDARD_SHEET_PRESETS.map((preset) => {
                  const presetStr = formatSheetSize(preset.w, preset.l);
                  const activePreset = addSheetSizeLabel === presetStr;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setAddSheetW(String(preset.w));
                        setAddSheetL(String(preset.l));
                      }}
                      className={`rounded-md border px-2.5 py-1 font-mono text-[11px] font-bold transition-colors ${
                        activePreset
                          ? "border-teal-700 bg-teal-700 text-white"
                          : "border-teal-300 bg-white text-teal-900 hover:bg-teal-100"
                      }`}
                    >
                      {preset.w}W × {preset.l}L
                    </button>
                  );
                })}
              </div>
              <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                <div>
                  <label className="mb-1 block text-[10.5px] font-semibold text-[var(--secondary-foreground)]">
                    寬度 W（mm）
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={addSheetW}
                    onChange={(e) => setAddSheetW(e.target.value.replace(/[^0-9]/g, ""))}
                    placeholder="如 1250 或餘料寬"
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-white px-2.5 font-mono text-xs font-bold text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
                  />
                </div>
                <span className="pt-5 font-bold text-[var(--muted-foreground)]">×</span>
                <div>
                  <label className="mb-1 block text-[10.5px] font-semibold text-[var(--secondary-foreground)]">
                    長度 L（mm）
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={addSheetL}
                    onChange={(e) => setAddSheetL(e.target.value.replace(/[^0-9]/g, ""))}
                    placeholder="如 3000 或餘料長"
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-white px-2.5 font-mono text-xs font-bold text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none"
                  />
                </div>
              </div>
            </div>
          )}

          {/* 盤點數量 ＋ 手機箱數快算（常駐展開：每箱數 × 箱數 ＋ 散裝） */}
          <div className="space-y-2">
            <label className="block font-semibold">盤點數量</label>
            <div className="rounded-lg border border-[var(--primary)]/50 bg-[var(--site-js1-bg)]/45 p-2.5 space-y-1.5">
              <div className="grid grid-cols-[1fr_auto_1fr_auto_1fr] items-center gap-1.5">
                <div>
                  <div className="mb-0.5 text-[10px] text-[var(--muted-foreground)] text-center">
                    每箱數
                  </div>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={boxPerUnit}
                    onChange={(e) => {
                      const v = e.target.value.replace(/[^0-9]/g, "");
                      setBoxPerUnit(v);
                      const total =
                        (parseInt(v || "0", 10) || 0) * (parseInt(boxCount || "0", 10) || 0) +
                        (parseInt(boxLoose || "0", 10) || 0);
                      setAddQty(total);
                    }}
                    placeholder="50"
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2 text-center font-mono text-sm font-bold"
                  />
                </div>
                <span className="pt-4 font-bold text-[var(--muted-foreground)]">×</span>
                <div>
                  <div className="mb-0.5 text-[10px] text-[var(--muted-foreground)] text-center">
                    箱數
                  </div>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={boxCount}
                    onChange={(e) => {
                      const v = e.target.value.replace(/[^0-9]/g, "");
                      setBoxCount(v);
                      const total =
                        (parseInt(boxPerUnit || "0", 10) || 0) * (parseInt(v || "0", 10) || 0) +
                        (parseInt(boxLoose || "0", 10) || 0);
                      setAddQty(total);
                    }}
                    placeholder="8"
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2 text-center font-mono text-sm font-bold"
                  />
                </div>
                <span className="pt-4 font-bold text-[var(--muted-foreground)]">＋</span>
                <div>
                  <div className="mb-0.5 text-[10px] text-[var(--muted-foreground)] text-center">
                    散裝
                  </div>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={boxLoose}
                    onChange={(e) => {
                      const v = e.target.value.replace(/[^0-9]/g, "");
                      setBoxLoose(v);
                      const total =
                        (parseInt(boxPerUnit || "0", 10) || 0) *
                          (parseInt(boxCount || "0", 10) || 0) +
                        (parseInt(v || "0", 10) || 0);
                      setAddQty(total);
                    }}
                    placeholder="12"
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2 text-center font-mono text-sm font-bold"
                  />
                </div>
              </div>
              <div className="text-right font-mono text-[11px] font-bold text-[var(--primary)]">
                自動加總 ＝ {addQty} {addUnit || "只"}（儲存時自動附記算式至備註）
              </div>
            </div>
            <QuantityInput
              size="md"
              min={0}
              value={addQty}
              rightLabel={addUnit || "只"}
              onChange={setAddQty}
            />
          </div>

          {/* 備註 */}
          <div>
            <label className="mb-1 block font-semibold">備註（選填，如架位／箱數）</label>
            <input
              type="text"
              value={addNote}
              onChange={(e) => setAddNote(e.target.value)}
              placeholder="例如：A區第3層、共5箱"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
            />
          </div>

          {addError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {addError}
            </div>
          )}
        </div>
      </SafeFormModal>

      {/* === 2. 單筆盤點詳情＆修正浮窗（含修正歷史紀錄） === */}
      <SafeFormModal
        open={Boolean(detailEntry)}
        title="盤點明細與修正"
        subtitle={
          detailEntry
            ? `${detailEntry.group_name || "未分組"} · ${detailEntry.counted_by} · ${formatShortTime(
                detailEntry.created_at
              )}`
            : undefined
        }
        maxWidthClass="max-w-lg"
        isDirty={canEditDetail && detailDirty}
        closeOnBackdropClick={true}
        onClose={() => {
          if (detailSkuTimerRef.current) clearTimeout(detailSkuTimerRef.current);
          setDetailEntry(null);
        }}
        footer={
          detailEntry && (
            <div className="flex w-full items-center justify-between gap-2">
              <div>
                {canEditDetail && (
                  <button
                    type="button"
                    onClick={() => setDeleteEntryConfirm(detailEntry)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--error)] bg-[var(--card)] px-2.5 py-1.5 text-xs font-semibold text-[var(--error)] hover:bg-red-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    刪除
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {canCheckDetail && (
                  <button
                    type="button"
                    onClick={() => void handleToggleCheck(detailEntry)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-bold ${
                      detailEntry.is_checked
                        ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--site-jsh-text)]"
                        : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)]"
                    }`}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {detailEntry.is_checked ? "已抽查" : "標記抽查"}
                  </button>
                )}
                {canEditDetail && (
                  <button
                    type="button"
                    disabled={detailSaving}
                    onClick={() => void handleUpdateDetailEntry()}
                    className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
                  >
                    {detailSaving && <Loader2 className="h-3 w-3 animate-spin" />}
                    儲存修正
                  </button>
                )}
              </div>
            </div>
          )
        }
      >
        {detailEntry && (
          <div className="space-y-3.5 text-xs">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="font-bold text-sm text-[var(--foreground)] break-words">
                    {detailSpec || detailEntry.spec_summary}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--muted-foreground)]">
                    <span>
                      {detailIsUnlisted
                        ? "臨時新品（未建檔）"
                        : detailSku || "尚未選擇產編"}
                    </span>
                    <span>
                      初盤：{detailEntry.original_qty} {detailUnit || detailEntry.unit}
                    </span>
                    {detailItemChanged && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 font-sans text-[10px] font-bold text-amber-800">
                        品項已變更（尚未儲存）
                      </span>
                    )}
                  </div>
                </div>
                {canEditDetail && (
                  <button
                    type="button"
                    onClick={() => {
                      setDetailEditingItem((prev) => !prev);
                      setDetailError("");
                    }}
                    className={`shrink-0 inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-colors ${
                      detailEditingItem
                        ? "border-[var(--primary)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                        : "border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                    }`}
                  >
                    <Pencil className="h-3 w-3" />
                    {detailEditingItem ? "收合" : "更換品項"}
                  </button>
                )}
              </div>

              {canEditDetail && detailEditingItem && (
                <div className="border-t border-[var(--border)] pt-2.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold cursor-pointer text-[var(--primary)]">
                      <input
                        type="checkbox"
                        checked={detailIsUnlisted}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setDetailIsUnlisted(checked);
                          setDetailError("");
                          setDetailSkuResults([]);
                          setDetailSkuQuery("");
                          if (checked) {
                            setDetailSku("");
                          } else {
                            // 切回正式產編時若原紀錄本來就是正式產編則帶回，否則清空等待重新搜尋點選
                            if (!detailEntry.is_unlisted && detailEntry.sku) {
                              setDetailSku(detailEntry.sku);
                              setDetailSpec(detailEntry.spec_summary);
                              setDetailNature(detailEntry.nature || "");
                              setDetailAttr(detailEntry.attribute || "");
                              setDetailUnit(detailEntry.unit || "只");
                            } else {
                              setDetailSku("");
                            }
                          }
                        }}
                      />
                      現場未建檔臨時新品
                    </label>
                    {detailItemChanged && (
                      <button
                        type="button"
                        onClick={() => {
                          setDetailIsUnlisted(Boolean(detailEntry.is_unlisted || !detailEntry.sku));
                          setDetailSku(detailEntry.sku || "");
                          setDetailSpec(detailEntry.spec_summary || "");
                          setDetailNature(detailEntry.nature || "");
                          setDetailAttr(detailEntry.attribute || "");
                          setDetailUnit(detailEntry.unit || "只");
                          setDetailSkuQuery("");
                          setDetailSkuResults([]);
                          setDetailError("");
                        }}
                        className="text-[11px] font-semibold text-[var(--muted-foreground)] underline hover:text-[var(--foreground)]"
                      >
                        還原原品項
                      </button>
                    )}
                  </div>

                  {detailIsUnlisted ? (
                    <div className="grid grid-cols-[1fr_84px] gap-2">
                      <input
                        type="text"
                        value={detailSpec}
                        onChange={(e) => setDetailSpec(e.target.value)}
                        placeholder="輸入臨時新品品名／規格"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
                      />
                      <select
                        value={detailUnit}
                        onChange={(e) => setDetailUnit(e.target.value)}
                        className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-2 py-2 text-xs font-semibold"
                      >
                        {["只", "支", "片", "組", "個", "包", "盒", "米"].map((u) => (
                          <option key={u} value={u}>
                            {u}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap gap-1">
                        {(["配件", "燈槽", "線架", "線槽", "原料", "全部"] as const).map((cat) => (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => searchDetailCatalog(detailSkuQuery, cat)}
                            className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                              detailCatFilter === cat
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
                          value={detailSkuQuery}
                          onChange={(e) => searchDetailCatalog(e.target.value)}
                          placeholder="搜尋正確產編或關鍵字（如 吊束、連接片、100）"
                          className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] py-2 pl-8 pr-8 text-xs focus:border-[var(--primary)] focus:outline-none"
                        />
                        {detailSkuSearching && (
                          <Loader2 className="absolute right-2.5 top-2.5 h-3.5 w-3.5 animate-spin text-[var(--muted-foreground)]" />
                        )}
                        {detailSkuResults.length > 0 && (
                          <div className="mt-1 max-h-44 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)] shadow-lg scrollbar-thin">
                            {detailSkuResults.map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => {
                                  setDetailIsUnlisted(false);
                                  setDetailSku(c.sku);
                                  setDetailSpec(c.spec_summary || c.sku);
                                  setDetailNature(c.nature || "");
                                  setDetailAttr(c.attribute || "");
                                  setDetailUnit(c.unit || "只");
                                  setDetailSkuResults([]);
                                  setDetailSkuQuery("");
                                  setDetailError("");
                                }}
                                className="w-full px-3 py-2 text-left hover:bg-[var(--secondary)]"
                              >
                                <div className="font-semibold text-[var(--foreground)]">
                                  {c.spec_summary}
                                </div>
                                <div className="font-mono text-[10px] text-[var(--muted-foreground)]">
                                  {c.sku} · {c.nature} {c.attribute}
                                </div>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {detailError && (
              <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-[11px] font-semibold text-[var(--error)]">
                {detailError}
              </div>
            )}

            {detailGroup?.is_confirmed && !isAdmin && (
              <div className="flex items-center gap-1.5 rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-900">
                <Lock className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                <span>
                  本組已由組長（{detailGroup.confirmed_by}）確認無誤並鎖定，組員不可再修改或刪除盤點內容（如需調整請聯繫組長解鎖）。
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-semibold">修正數量</label>
                <div className={!canEditDetail ? "pointer-events-none opacity-60" : ""}>
                  <QuantityInput
                    size="md"
                    min={0}
                    value={detailQty}
                    rightLabel={detailUnit || detailEntry.unit}
                    onChange={setDetailQty}
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-semibold">盤點廠區</label>
                {canEditDetailSite ? (
                  <select
                    value={detailSite}
                    onChange={(e) => setDetailSite(e.target.value)}
                    className="h-10 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-bold"
                  >
                    {activeSites.map((s) => (
                      <option key={s.code} value={s.code}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div
                    title="已依組長分組設定鎖定廠區"
                    className="h-10 w-full flex items-center justify-between gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--secondary)]/70 px-2.5 text-xs font-bold text-[var(--foreground)] select-none"
                  >
                    <span className="truncate">{getSiteLabel(detailSite, activeSites)}</span>
                    <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                  </div>
                )}
              </div>
            </div>

            {detailIsSheetItem && (
              <div className="rounded-xl border border-teal-300/90 bg-teal-50/45 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-bold text-teal-950">
                    板料尺寸 W × L（mm） <span className="text-[var(--error)]">*</span>
                  </span>
                  {detailSheetSizeLabel && (
                    <span
                      className={`rounded-md border px-2 py-0.5 font-mono text-[10.5px] font-bold ${
                        isStandardSheetSize(detailSheetSizeLabel)
                          ? "border-teal-400 bg-teal-100 text-teal-900"
                          : "border-amber-400 bg-amber-100 text-amber-900"
                      }`}
                    >
                      {isStandardSheetSize(detailSheetSizeLabel) ? "整板" : "餘料"}{" "}
                      {detailSheetSizeLabel}
                    </span>
                  )}
                </div>
                {canEditDetail && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10.5px] font-semibold text-[var(--muted-foreground)]">
                      標準整板：
                    </span>
                    {STANDARD_SHEET_PRESETS.map((preset) => {
                      const presetStr = formatSheetSize(preset.w, preset.l);
                      const activePreset = detailSheetSizeLabel === presetStr;
                      return (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => {
                            setDetailSheetW(String(preset.w));
                            setDetailSheetL(String(preset.l));
                          }}
                          className={`rounded-md border px-2.5 py-1 font-mono text-[11px] font-bold transition-colors ${
                            activePreset
                              ? "border-teal-700 bg-teal-700 text-white"
                              : "border-teal-300 bg-white text-teal-900 hover:bg-teal-100"
                          }`}
                        >
                          {preset.w}W × {preset.l}L
                        </button>
                      );
                    })}
                  </div>
                )}
                <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                  <div>
                    <label className="mb-1 block text-[10.5px] font-semibold text-[var(--secondary-foreground)]">
                      寬度 W（mm）
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      disabled={!canEditDetail}
                      value={detailSheetW}
                      onChange={(e) => setDetailSheetW(e.target.value.replace(/[^0-9]/g, ""))}
                      placeholder="如 1250 或餘料寬"
                      className="h-9 w-full rounded-lg border border-[var(--border)] bg-white px-2.5 font-mono text-xs font-bold text-[var(--foreground)] disabled:opacity-60"
                    />
                  </div>
                  <span className="pt-5 font-bold text-[var(--muted-foreground)]">×</span>
                  <div>
                    <label className="mb-1 block text-[10.5px] font-semibold text-[var(--secondary-foreground)]">
                      長度 L（mm）
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      disabled={!canEditDetail}
                      value={detailSheetL}
                      onChange={(e) => setDetailSheetL(e.target.value.replace(/[^0-9]/g, ""))}
                      placeholder="如 3000 或餘料長"
                      className="h-9 w-full rounded-lg border border-[var(--border)] bg-white px-2.5 font-mono text-xs font-bold text-[var(--foreground)] disabled:opacity-60"
                    />
                  </div>
                </div>
              </div>
            )}

            <div>
              <label className="mb-1 block font-semibold">備註</label>
              <input
                type="text"
                disabled={!canEditDetail}
                value={detailNote}
                onChange={(e) => setDetailNote(e.target.value)}
                placeholder="輸入備註"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs disabled:opacity-60"
              />
            </div>

            {/* 修正歷史紀錄 */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-2">
              <div className="flex items-center gap-1.5 font-bold text-[var(--foreground)]">
                <History className="h-3.5 w-3.5 text-[var(--primary)]" />
                盤點與修正歷史紀錄
              </div>
              {detailLogsLoading ? (
                <div className="text-[11px] text-[var(--muted-foreground)]">讀取紀錄中...</div>
              ) : detailLogs.length === 0 ? (
                <div className="text-[11px] text-[var(--muted-foreground)]">尚無異動紀錄</div>
              ) : (
                <div className="space-y-1.5 max-h-40 overflow-y-auto scrollbar-thin">
                  {detailLogs.map((lg) => (
                    <div
                      key={lg.id}
                      className="flex items-start justify-between gap-2 border-t border-[var(--border)]/70 pt-1.5 first:border-0 first:pt-0 text-[11px]"
                    >
                      <div className="min-w-0">
                        <span className="font-bold text-[var(--foreground)]">{lg.action}</span>
                        {(lg.action === "修正數量" || lg.action === "更換品項並修正") &&
                          lg.prev_qty !== null &&
                          lg.next_qty !== null && (
                            <span className="ml-1.5 font-mono font-bold text-[var(--primary)]">
                              {lg.prev_qty} → {lg.next_qty}
                            </span>
                          )}
                        {lg.action === "新增" && lg.next_qty !== null && (
                          <span className="ml-1.5 font-mono font-bold text-[var(--success)]">
                            {lg.next_qty}
                          </span>
                        )}
                        {lg.note && (
                          <div className="text-[10px] text-[var(--muted-foreground)]">
                            {lg.note}
                          </div>
                        )}
                      </div>
                      <div className="shrink-0 text-right text-[10px] text-[var(--muted-foreground)]">
                        <div>{lg.actor_name}</div>
                        <div className="font-mono">{formatShortTime(lg.created_at)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </SafeFormModal>

      {/* === 3. 建立新盤點批次彈窗 === */}
      <SafeFormModal
        open={newSessionOpen}
        title="建立新盤點批次"
        maxWidthClass="max-w-md"
        onClose={() => setNewSessionOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setNewSessionOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={creatingSession || !newSessionTitle.trim()}
              onClick={() => void handleCreateSession()}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {creatingSession && <Loader2 className="h-3 w-3 animate-spin" />}
              建立批次
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block font-semibold">批次名稱</label>
            <input
              type="text"
              value={newSessionTitle}
              onChange={(e) => setNewSessionTitle(e.target.value)}
              placeholder="例如：2026-12 半年度盤點"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold">預設盤點篩選範圍</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setNewSessionScope("accessories_light")}
                className={`rounded-lg border py-2 text-xs font-bold ${
                  newSessionScope === "accessories_light"
                    ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border-[var(--border)] bg-[var(--background)]"
                }`}
              >
                配件 ＋ 燈槽（推薦）
              </button>
              <button
                type="button"
                onClick={() => setNewSessionScope("all")}
                className={`rounded-lg border py-2 text-xs font-bold ${
                  newSessionScope === "all"
                    ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border-[var(--border)] bg-[var(--background)]"
                }`}
              >
                全部品項
              </button>
            </div>
          </div>
        </div>
      </SafeFormModal>

      {/* === 4. 分組設定彈窗（兩人一組 ＋ 指派確認組長） === */}
      <SafeFormModal
        open={groupModalOpen}
        title={editingGroupId ? "編輯盤點小組" : "新增盤點小組"}
        subtitle={activeSession?.title}
        maxWidthClass="max-w-xl"
        onClose={() => setGroupModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setGroupModalOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              關閉
            </button>
            <button
              type="button"
              disabled={savingGroup || !grpName.trim()}
              onClick={() => void handleSaveGroup()}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {savingGroup && <Loader2 className="h-3 w-3 animate-spin" />}
              儲存小組
            </button>
          </>
        }
      >
        <div className="space-y-4 text-xs">
          {/* 1. 所屬頁籤／分區（分區 ＞ 小組別：最上方先選擇分區） */}
          <div className="space-y-1.5">
            <label className="block font-semibold">
              所屬頁籤／分區（同半年度依此欄位動態產生頂部頁籤）
            </label>
            <input
              type="text"
              value={grpAreaTab}
              onChange={(e) => {
                const nextVal = e.target.value;
                setGrpAreaTab(nextVal);
                if (!editingGroupId && /^第.+組$/.test(grpName.trim())) {
                  const cleanNext = normalizeAreaTab(nextVal);
                  const cnt = groups.filter((x) => normalizeAreaTab(x.area_tab) === cleanNext).length;
                  setGrpName(formatDefaultGroupName(cnt));
                }
              }}
              placeholder="例如：配件、線槽、線架、和睦廠、本廠、新廠"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs font-bold"
            />
            <div className="flex flex-wrap gap-1">
              {Array.from(new Set([...areaTabs, ...AREA_TAB_PRESETS])).map((preset) => {
                const picked = grpAreaTab.trim() === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setGrpAreaTab(preset);
                      if (!editingGroupId && /^第.+組$/.test(grpName.trim())) {
                        const cnt = groups.filter((x) => normalizeAreaTab(x.area_tab) === preset).length;
                        setGrpName(formatDefaultGroupName(cnt));
                      }
                    }}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                      picked
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                    }`}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. 該分區已建立小組（僅顯示目前選定分區的小組別） */}
          {(() => {
            const currentAreaTabName = normalizeAreaTab(grpAreaTab);
            const currentAreaGroups = groups.filter(
              (g) => normalizeAreaTab(g.area_tab) === currentAreaTabName
            );
            return (
              <div className="space-y-1.5 border-y border-[var(--border)] py-3">
                <div className="font-semibold text-[var(--muted-foreground)]">
                  「{currentAreaTabName}」已建立小組（{currentAreaGroups.length}）
                </div>
                {currentAreaGroups.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[var(--border)] bg-[var(--background)]/60 px-3 py-2 text-[11px] text-[var(--muted-foreground)]">
                    「{currentAreaTabName}」分區尚未建立小組
                  </div>
                ) : (
                  <div className="space-y-1">
                    {currentAreaGroups.map((g) => (
                      <div
                        key={g.id}
                        className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 ${
                          editingGroupId === g.id
                            ? "border-[var(--primary)] bg-[var(--site-js1-bg)]"
                            : "border-[var(--border)] bg-[var(--background)]"
                        }`}
                      >
                        <div className="min-w-0 truncate">
                          <span className="font-bold">{g.group_name}</span>
                          <span className="ml-1.5 text-[var(--primary)]">
                            ({g.member_names.join(" & ") || "未指定組員"})
                          </span>
                          <span className="ml-1.5 text-[10px] text-[var(--muted-foreground)]">
                            {getSiteLabel(g.default_site_code, activeSites)} · 組長：
                            {g.leader_names.join("、") || "-"}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => openGroupEditor(g)}
                            className="rounded border border-[var(--border)] bg-[var(--card)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                            aria-label="編輯"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteGroupTarget(g)}
                            className="rounded border border-[var(--border)] bg-[var(--card)] p-1 text-[var(--muted-foreground)] hover:text-[var(--error)]"
                            aria-label="刪除"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}

          {/* 3. 小組名稱 ＋ 預設盤點廠區 */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block font-semibold">小組名稱</label>
              <input
                type="text"
                value={grpName}
                onChange={(e) => setGrpName(e.target.value)}
                placeholder="例如：第一組"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">預設盤點廠區</label>
              <select
                value={grpSite}
                onChange={(e) => setGrpSite(e.target.value)}
                className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs font-bold"
              >
                {activeSites.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 4. 分配盤點組員（僅顯示具「半年度盤點／可盤點」權限之同事，等寬網格左右對齊、單行顯示） */}
          {(() => {
            const memberCandidates = staff.filter(
              (s) => canStaffDoStocktake(s) || grpMembers.includes(s.display_name)
            );
            return (
              <div>
                <label className="mb-1.5 block font-semibold">
                  分配盤點組員（僅顯示開放「可盤點」權限同事，建議兩人一組）
                </label>
                {memberCandidates.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[var(--border)] bg-[var(--background)]/60 px-3 py-2.5 text-[11px] text-[var(--muted-foreground)]">
                    尚無於「權限管理」開放「半年度盤點／可盤點」的在職同事
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                    {memberCandidates.map((s) => {
                      const picked = grpMembers.includes(s.display_name);
                      const otherGroups = groups.filter(
                        (g) => g.id !== editingGroupId && g.member_names.includes(s.display_name)
                      );
                      const otherTag = otherGroups
                        .map((g) => `${normalizeAreaTab(g.area_tab)}${g.group_name}`)
                        .join("/");
                      return (
                        <button
                          key={s.id}
                          type="button"
                          title={otherTag ? `${s.display_name}(${otherTag})` : s.display_name}
                          onClick={() =>
                            setGrpMembers((prev) =>
                              prev.includes(s.display_name)
                                ? prev.filter((x) => x !== s.display_name)
                                : [...prev, s.display_name]
                            )
                          }
                          className={`w-full min-w-0 flex items-center justify-center rounded-lg border px-1.5 py-1.5 text-xs leading-tight whitespace-nowrap transition-colors ${
                            picked
                              ? "border-[var(--primary)] bg-[var(--site-js1-bg)] font-bold text-[var(--site-js1-text)]"
                              : otherTag
                              ? "border-amber-300 bg-amber-50/60 text-[var(--muted-foreground)] hover:bg-[var(--secondary)]"
                              : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
                          }`}
                        >
                          <span className="truncate">
                            {s.display_name}
                            {otherTag && !picked && (
                              <span className="text-[9px] font-normal text-amber-800">
                                ({otherTag})
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}

          {/* 5. 指派抽查與確認組長（僅顯示勾選「盤點核准」權限同事，等寬網格左右對齊） */}
          {(() => {
            const leaderCandidates = staff.filter(
              (s) => canStaffApproveStocktake(s) || grpLeaders.includes(s.display_name)
            );
            return (
              <div>
                <label className="mb-1.5 block font-semibold">
                  指派抽查與確認組長（僅顯示勾選「盤點核准」權限同事）
                </label>
                {leaderCandidates.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[var(--border)] bg-[var(--background)]/60 px-3 py-2.5 text-[11px] text-[var(--muted-foreground)]">
                    尚無於「權限管理」勾選「盤點核准」的在職同事
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                    {leaderCandidates.map((s) => {
                      const picked = grpLeaders.includes(s.display_name);
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() =>
                            setGrpLeaders((prev) =>
                              prev.includes(s.display_name)
                                ? prev.filter((x) => x !== s.display_name)
                                : [...prev, s.display_name]
                            )
                          }
                          className={`w-full min-w-0 flex items-center justify-center rounded-lg border px-2 py-1.5 text-xs leading-tight whitespace-nowrap truncate transition-colors ${
                            picked
                              ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] font-bold text-[var(--site-jsh-text)]"
                              : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
                          }`}
                        >
                          <span className="truncate">{s.display_name}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      </SafeFormModal>

      {/* === 4.5 匯出 Excel 頁籤選擇浮窗（單選／複選／全選） === */}
      <SafeFormModal
        open={exportModalOpen}
        title="匯出盤點報表（選擇頁籤）"
        subtitle={activeSession?.title}
        maxWidthClass="max-w-md"
        closeOnBackdropClick
        onClose={() => setExportModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setExportModalOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!activeSession || exportSelectedTabs.length === 0}
              onClick={() => {
                if (!activeSession || exportSelectedTabs.length === 0) return;
                const url = `/api/stocktake/export?sessionId=${encodeURIComponent(
                  activeSession.id
                )}&tabs=${encodeURIComponent(exportSelectedTabs.join(","))}`;
                window.location.href = url;
                setExportModalOpen(false);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              下載 Excel（{exportSelectedTabs.length} 個頁籤）
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--foreground)]">
              請勾選要下載的盤點頁籤（可單選、複選或全選）：
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() =>
                  setExportSelectedTabs(areaTabs.length > 0 ? [...areaTabs] : ["配件"])
                }
                className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] font-semibold hover:bg-[var(--secondary)]"
              >
                全選
              </button>
              <button
                type="button"
                onClick={() => setExportSelectedTabs([])}
                className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)] hover:bg-[var(--secondary)]"
              >
                清空
              </button>
            </div>
          </div>

          <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--background)] max-h-64 overflow-y-auto scrollbar-thin">
            {(areaTabs.length > 0 ? areaTabs : ["配件"]).map((tabName) => {
              const checked = exportSelectedTabs.includes(tabName);
              const tabGrps = groups.filter((g) => normalizeAreaTab(g.area_tab) === tabName);
              const tabGrpIds = new Set(tabGrps.map((g) => g.id));
              const tabEntryCount = entries.filter(
                (e) =>
                  (e.group_id && tabGrpIds.has(e.group_id)) ||
                  (!e.group_id && tabName === (areaTabs[0] || "配件"))
              ).length;
              return (
                <label
                  key={tabName}
                  className="flex items-center justify-between gap-2 px-3 py-2.5 cursor-pointer hover:bg-[var(--secondary)]/60"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setExportSelectedTabs((prev) =>
                            prev.includes(tabName) ? prev : [...prev, tabName]
                          );
                        } else {
                          setExportSelectedTabs((prev) => prev.filter((x) => x !== tabName));
                        }
                      }}
                    />
                    <span className="font-bold text-[var(--foreground)] truncate">{tabName}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-[var(--muted-foreground)]">
                    {tabGrps.length} 組 · {tabEntryCount} 筆
                  </span>
                </label>
              );
            })}
          </div>

          <div className="rounded-lg border border-[var(--border)] bg-[var(--secondary)]/55 px-3 py-2 text-[11px] text-[var(--muted-foreground)] space-y-1">
            {exportSelectedTabs.length === 0 ? (
              <div className="text-[var(--error)] font-semibold">請至少勾選 1 個頁籤</div>
            ) : exportSelectedTabs.length === 1 ? (
              <div>
                將輸出：<strong>{exportSelectedTabs[0]}_彙總</strong>、
                <strong>{exportSelectedTabs[0]}_明細</strong>、
                <strong>{exportSelectedTabs[0]}_臨時新品</strong>
              </div>
            ) : (
              <div>
                將輸出：<strong>全部總彙總</strong>、<strong>全部臨時新品</strong>，以及各勾選頁籤獨立的{" "}
                <strong>_彙總</strong> 與 <strong>_明細</strong> 分頁
              </div>
            )}
            <div className="text-[10px]">
              排序規則：明細依「小組別 → 產編 0→9→A→Z」；彙總依「產編 0→9→A→Z → 臨時新品」，並依人工備註自動分列。
            </div>
          </div>
        </div>
      </SafeFormModal>

      {/* === 5. 匯入 Excel ／ 併入正式庫存彈窗 === */}
      <SafeFormModal
        open={importOpen}
        title="匯入盤點並併入正式庫存"
        subtitle={activeSession?.title}
        maxWidthClass="max-w-2xl"
        onClose={() => setImportOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setImportOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={
                importApplying ||
                !importPreview ||
                (importPreview.changeCount === 0 && importPreview.customTotalCount === 0) ||
                (importPreview.customTotalCount > 0 && !importPreview.customTableReady) ||
                (importPreview.unconfirmedGroups.length > 0 &&
                  !(isAdmin && forceOverrideUnconfirmed))
              }
              onClick={() => void handleApplyImport()}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {importApplying && <Loader2 className="h-3 w-3 animate-spin" />}
              確認併入庫存（正式 {importPreview?.changeCount ?? 0} 筆
              {(importPreview?.customTotalCount ?? 0) > 0
                ? ` ＋ 客製/特殊 ${importPreview?.customTotalCount} 項`
                : ""}
              ）
            </button>
          </>
        }
      >
        <div className="space-y-3.5 text-xs">
          {/* 兩種來源：上傳 Excel 或直接帶入本批次盤點統整 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="cursor-pointer rounded-xl border border-dashed border-[var(--primary)] bg-[var(--site-js1-bg)]/40 p-3 text-center hover:bg-[var(--site-js1-bg)]/70 transition-colors">
              <Upload className="mx-auto h-5 w-5 text-[var(--primary)]" />
              <div className="mt-1 font-bold text-[var(--foreground)]">上傳修正後的盤點 Excel</div>
              <div className="text-[10px] text-[var(--muted-foreground)]">
                支援精簡盤點報表或全品項範本（.xlsx）
              </div>
              <input
                type="file"
                accept=".xlsx,.xls"
                onChange={(e) => void handleUploadExcel(e)}
                className="hidden"
              />
            </label>

            <button
              type="button"
              onClick={() => void handleUseCurrentSessionForImport()}
              className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 text-center hover:bg-[var(--secondary)] transition-colors"
            >
              <Package className="mx-auto h-5 w-5 text-[var(--primary)]" />
              <div className="mt-1 font-bold text-[var(--foreground)]">直接預覽本批次盤點結果</div>
              <div className="text-[10px] text-[var(--muted-foreground)]">
                免上傳，直接由線上盤點統整併入
              </div>
            </button>
          </div>

          {activeSession && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--secondary)]/45 px-3 py-2 text-[11px]">
              <span className="text-[var(--muted-foreground)]">
                如需離線填寫未盤品項，可下載全品項空白範本（含 5.8 萬筆單體產編、已壓縮）：
              </span>
              <a
                href={`/api/stocktake/export?sessionId=${encodeURIComponent(activeSession.id)}&mode=full`}
                className="inline-flex items-center gap-1 font-bold text-[var(--primary)] hover:underline whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                下載全品項範本
              </a>
            </div>
          )}

          {/* 空白格處理規則（預設安全模式：略過不動） */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2">
            <span className="font-semibold">Excel 空白格（未盤點品項）處理方式：</span>
            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="radio"
                  name="blankPolicy"
                  checked={importBlankPolicy === "skip"}
                  onChange={() => {
                    setImportBlankPolicy("skip");
                    if (importRows.length > 0 || specialCandidates.length > 0) {
                      void runImportPreview(importRows, specialCandidates, "skip");
                    }
                  }}
                />
                <span className="font-bold text-[var(--primary)]">略過不動（推薦）</span>
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="radio"
                  name="blankPolicy"
                  checked={importBlankPolicy === "zero"}
                  onChange={() => {
                    setImportBlankPolicy("zero");
                    if (importRows.length > 0 || specialCandidates.length > 0) {
                      void runImportPreview(importRows, specialCandidates, "zero");
                    }
                  }}
                />
                <span>視為 0（歸零）</span>
              </label>
            </div>
          </div>

          {importPreviewLoading && (
            <div className="py-6 flex items-center justify-center text-[var(--muted-foreground)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              比對現有庫存與防呆檢核中...
            </div>
          )}

          {importError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-[var(--error)]">
              {importError}
            </div>
          )}

          {importPreview && (
            <div className="space-y-2.5">
              <div className="rounded-lg border border-[var(--border)] bg-[var(--secondary)]/60 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold">來源：{importSourceName}</span>
                <span className="font-mono text-[11px]">
                  對應 {importPreview.matchedSkuCount} 品項 · 需更新{" "}
                  <strong className="text-[var(--primary)]">{importPreview.changeCount}</strong> 筆
                  · 未變動 {importPreview.unchangedCellCount} · 略過空白{" "}
                  {importPreview.skippedBlankCount}
                </span>
              </div>

              {importPreview.unconfirmedGroups.length > 0 && (
                <div className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-amber-900 space-y-1.5">
                  <div className="font-bold">
                    尚有小組未由組長確認無誤：{importPreview.unconfirmedGroups.join("、")}
                  </div>
                  {isAdmin && (
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px]">
                      <input
                        type="checkbox"
                        checked={forceOverrideUnconfirmed}
                        onChange={(e) => setForceOverrideUnconfirmed(e.target.checked)}
                      />
                      管理者覆核確認：直接略過未確認限制並併入庫存
                    </label>
                  )}
                </div>
              )}

              {importPreview.customTotalCount > 0 && !importPreview.customTableReady && (
                <div className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900">
                  偵測到尚未建立「客製／特殊品庫存」資料表，請先在 Supabase SQL Editor 執行{" "}
                  <code className="font-mono">021_custom_inventory_items.sql</code>{" "}
                  後方可併入客製／特殊品項目（或先將下方項目設為略過）。
                </div>
              )}

              {specialCandidates.length > 0 && (
                <div className="rounded-xl border border-amber-300 bg-amber-50/55 p-2.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="font-bold text-amber-950">
                        特殊備註品與臨時新品去向確認（共 {specialCandidates.length} 項）
                      </div>
                      <div className="text-[10px] text-amber-900/80">
                        預設併入獨立的「客製／特殊品庫存」（會於廠房庫存同屏搜尋顯示、不混入標準產編數量）；若為純架位備註可選「併回標準產編」，誤盤可選「略過」。
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleBulkSpecialDecision("custom")}
                        className="rounded-md border border-amber-400 bg-white px-2 py-0.5 text-[10px] font-bold text-amber-900 hover:bg-amber-100"
                      >
                        全部併入客製
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBulkSpecialDecision("skip")}
                        className="rounded-md border border-[var(--border)] bg-white px-2 py-0.5 text-[10px] font-semibold text-[var(--muted-foreground)] hover:bg-[var(--secondary)]"
                      >
                        全部略過
                      </button>
                    </div>
                  </div>

                  <div className="max-h-52 overflow-y-auto rounded-lg border border-amber-200 bg-[var(--card)] divide-y divide-[var(--border)] scrollbar-thin">
                    {specialCandidates.map((c) => {
                      const siteText = activeSites
                        .filter((s) => c.site_quantities[s.code] !== null && c.site_quantities[s.code] !== undefined)
                        .map((s) => `${s.name}:${c.site_quantities[s.code]}`)
                        .join(" · ");
                      return (
                        <div
                          key={c.id}
                          className={`px-2.5 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] ${
                            c.decision === "skip" ? "opacity-55 bg-[var(--secondary)]/40" : ""
                          }`}
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                  c.item_kind === "remark_variant"
                                    ? "bg-amber-100 text-amber-900"
                                    : "bg-indigo-100 text-indigo-900"
                                }`}
                              >
                                {c.item_kind === "remark_variant" ? "特殊規格" : "臨時新品"}
                              </span>
                              {c.base_sku && (
                                <span className="font-mono font-bold text-[var(--foreground)]">
                                  {c.base_sku}
                                </span>
                              )}
                              <span className="font-semibold text-[var(--foreground)] truncate max-w-[260px]">
                                {c.spec_summary}
                              </span>
                              {c.remark_label && (
                                <span className="rounded bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--site-js1-text)]">
                                  備註：{c.remark_label}
                                </span>
                              )}
                            </div>
                            <div className="font-mono text-[10px] text-[var(--muted-foreground)]">
                              {siteText || `合計 ${c.total_qty}`} {c.unit}
                            </div>
                          </div>

                          <select
                            value={c.decision}
                            onChange={(e) =>
                              handleChangeSpecialDecision(
                                c.id,
                                e.target.value as SpecialImportDecision
                              )
                            }
                            className="h-7 shrink-0 rounded-md border border-[var(--border)] bg-[var(--background)] px-2 text-[11px] font-bold text-[var(--foreground)]"
                          >
                            <option value="custom">併入客製／特殊庫存</option>
                            {c.item_kind === "remark_variant" && c.base_sku && (
                              <option value="merge_standard">併回標準產編庫存</option>
                            )}
                            <option value="skip">略過不入庫</option>
                          </select>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {importPreview.customTotalCount > 0 && importPreview.customTableReady && (
                <div className="rounded-lg border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)]/55 px-3 py-2 text-[11px] font-medium text-[var(--site-js1-text)]">
                  本次將寫入 <strong>{importPreview.customTotalCount}</strong> 項客製／特殊品庫存（新增{" "}
                  <strong>{importPreview.customNewCount}</strong> 項、覆蓋更新既有{" "}
                  <strong>{importPreview.customUpdateCount}</strong> 項），並同步於「廠房庫存」搜尋顯示。
                </div>
              )}

              {importPreview.unknownSkuCount > 0 && (
                <div className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                  有 {importPreview.unknownSkuCount} 筆產編不存在於產編主檔（已自動略過）：
                  <span className="font-mono ml-1">
                    {importPreview.unknownSkus.slice(0, 10).join("、")}
                  </span>
                </div>
              )}

              {importPreview.sampleChanges.length > 0 && (
                <div className="max-h-56 overflow-y-auto rounded-lg border border-[var(--border)] scrollbar-thin">
                  <table className="w-full text-left text-[11px]">
                    <thead className="sticky top-0 bg-[var(--secondary)] text-[var(--muted-foreground)]">
                      <tr>
                        <th className="px-2.5 py-1.5">產編／規格</th>
                        <th className="px-2 py-1.5">廠區</th>
                        <th className="px-2 py-1.5 text-right">原庫存</th>
                        <th className="px-2 py-1.5 text-right">盤點後</th>
                        <th className="px-2.5 py-1.5 text-right">差異</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {importPreview.sampleChanges.map((ch) => (
                        <tr key={`${ch.sku}-${ch.site_code}`}>
                          <td className="px-2.5 py-1.5">
                            <div className="font-mono font-bold">{ch.sku}</div>
                            <div className="truncate max-w-[240px] text-[10px] text-[var(--muted-foreground)]">
                              {ch.spec_summary}
                            </div>
                          </td>
                          <td className="px-2 py-1.5 font-semibold">
                            {getSiteLabel(ch.site_code, activeSites)}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono">{ch.current_qty}</td>
                          <td className="px-2 py-1.5 text-right font-mono font-bold">
                            {ch.target_qty}
                          </td>
                          <td
                            className={`px-2.5 py-1.5 text-right font-mono font-bold ${
                              ch.delta_qty > 0 ? "text-[var(--success)]" : "text-[var(--error)]"
                            }`}
                          >
                            {ch.delta_qty > 0 ? `+${ch.delta_qty}` : ch.delta_qty}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </SafeFormModal>

      <NoticeDialog
        open={Boolean(deleteEntryConfirm)}
        mode="confirm"
        title="貼心提醒"
        message={`確定要刪除「${deleteEntryConfirm?.spec_summary}（${deleteEntryConfirm?.qty} ${deleteEntryConfirm?.unit}）」這筆盤點紀錄嗎？系統仍會保留刪除異動紀錄。`}
        confirmText="確認刪除"
        cancelText="取消"
        danger
        onConfirm={() => void handleDeleteEntry()}
        onCancel={() => setDeleteEntryConfirm(null)}
      />

      <NoticeDialog
        open={Boolean(deleteGroupTarget)}
        mode="confirm"
        title="貼心提醒"
        message={`確定要刪除小組「${deleteGroupTarget?.group_name}」嗎？（既有的盤點紀錄會保留為未分組，不會遺失）`}
        confirmText="確認刪除"
        cancelText="取消"
        danger
        onConfirm={() => void handleDeleteGroup()}
        onCancel={() => setDeleteGroupTarget(null)}
      />
      {/* 手機端左下角懸浮「新增盤點」按鈕 */}
      {activeSession && !isSessionApplied && (
        <button
          type="button"
          disabled={!isOnline || isMemberFullyLocked}
          onClick={openAddModal}
          className="md:hidden fixed left-3 mobile-fab-bottom z-30 inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 py-3 text-xs font-bold text-[var(--primary-foreground)] shadow-lg active:scale-95 transition-transform disabled:opacity-45"
        >
          {isUnassignedMember ? (
            <>
              <Lock className="h-4 w-4" />
              尚未分組
            </>
          ) : isMemberFullyLocked ? (
            <>
              <Lock className="h-4 w-4" />
              已確認鎖定
            </>
          ) : (
            <>
              <Plus className="h-4 w-4" />
              新增盤點
            </>
          )}
        </button>
      )}
    </div>
  );
}
