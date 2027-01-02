"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Plus,
  Loader2,
  AlertCircle,
  Search,
  Check,
  Trash2,
  ArrowUp,
  ArrowDown,
  Eye,
  Building2,
  GripVertical,
  X,
  Warehouse,
  ChevronDown,
  ChevronRight,
  LogOut,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { NoticeDialog } from "@/components/NoticeDialog";
import { CatalogBatchTools } from "@/components/CatalogBatchTools";
import { DataManagementPanel } from "@/components/DataManagementPanel";
import { TestResetPanel } from "@/components/TestResetPanel";
import {
  ALL_PRODUCTION_LINES,
  DEFAULT_SITES,
  getSiteProductionLines,
  SITE_THEME_CLASSES,
  type CatalogItem,
  type DepartmentItem,
  type DispatchAssignmentItem,
  type DispatchLineType,
  type JobTitleItem,
  type ProductionLineType,
  type SiteColorTheme,
  type SiteItem,
  type SiteType,
  type StaffMemberItem,
  type SupplierContactItem,
  type SupplierItem,
} from "@/types/erp";
import {
  findConsecutiveTwoCharMatches,
  type PersonNameEntry,
  type SimilarNameMatch,
} from "@/lib/nameSimilarity";

type AdminTab = "org" | "staff" | "suppliers" | "sku" | "data" | "test_reset";

const SUPPLIER_TYPES = ["配件廠", "折彎廠", "表面處理", "原物料廠", "沖孔廠", "其他"] as const;
const DISPATCH_LINES: DispatchLineType[] = ["線槽", "線架", "燈槽", "配件"];
const SITE_COLOR_OPTIONS: Array<{ id: SiteColorTheme; label: string }> = [
  { id: "blue", label: "藍灰" },
  { id: "green", label: "草綠" },
  { id: "stone", label: "石紋" },
  { id: "amber", label: "暖褐" },
  { id: "teal", label: "青綠" },
  { id: "purple", label: "淡紫" },
];

const BASIC_DEFAULT_TABS = ["catalog", "calendar", "comms"];

interface PagePermConfig {
  id: string;
  label: string;
  viewLabel: string;
  opKey?: keyof StaffMemberItem;
  opLabel?: string;
}

const PAGE_PERM_MATRIX: PagePermConfig[] = [
  { id: "catalog", label: "產編查詢", viewLabel: "僅查詢", opKey: "can_manage_catalog", opLabel: "維護協力廠" },
  { id: "inventory", label: "廠房庫存", viewLabel: "僅檢視", opKey: "can_stock_tx", opLabel: "可入出庫" },
  { id: "stocktake", label: "半年度盤點", viewLabel: "可盤點" },
  { id: "calendar", label: "整合月曆", viewLabel: "可檢視" },
  { id: "schedules", label: "生產排程", viewLabel: "僅檢視", opKey: "can_schedule", opLabel: "可排程" },
  { id: "stock_plan", label: "備庫排程", viewLabel: "僅檢視", opKey: "can_stock_plan", opLabel: "可排備庫" },
  { id: "reservations", label: "客戶預扣", viewLabel: "僅檢視", opKey: "can_reserve", opLabel: "可新增/修改" },
  { id: "kiosk", label: "客戶取貨", viewLabel: "僅檢視", opKey: "can_ship_kiosk", opLabel: "可確認出貨" },
  { id: "driver_delivery", label: "外務配送", viewLabel: "僅檢視", opKey: "can_driver", opLabel: "外務接單" },
  { id: "carrier_delivery", label: "外車配送", viewLabel: "僅檢視", opKey: "can_external_carrier", opLabel: "可裝車結單" },
  { id: "suppliers", label: "協力廠下訂", viewLabel: "僅檢視", opKey: "can_order_supplier", opLabel: "可下訂/收貨" },
  { id: "comms", label: "通聯與備忘", viewLabel: "可使用" },
  { id: "audit_logs", label: "稽核紀錄", viewLabel: "僅檢視" },
];

const HIGH_RISK_PERMS: Array<{ key: keyof StaffMemberItem; label: string }> = [
  { key: "can_dispatch", label: "外務派單" },
  { key: "can_unship", label: "撤銷出貨" },
  { key: "can_approve_audit", label: "盤點核准" },
  { key: "can_reverse_tx", label: "帳務沖銷" },
  { key: "can_void_docs", label: "作廢單據" },
];

const ALL_STANDARD_TABS = PAGE_PERM_MATRIX.map((t) => t.id);

function getStaffDisplayBadges(
  m: StaffMemberItem
): Array<{ key: string; label: string; highlight?: boolean }> {
  const tabs = Array.isArray(m.visible_tabs) ? m.visible_tabs : ALL_STANDARD_TABS;
  const badges: Array<{ key: string; label: string; highlight?: boolean }> = [];

  for (const cfg of PAGE_PERM_MATRIX) {
    if (!tabs.includes(cfg.id)) continue;
    const hasWriteOp = Boolean(cfg.opKey && m[cfg.opKey]);
    if (hasWriteOp && cfg.opLabel) {
      badges.push({
        key: `tab_${cfg.id}`,
        label: `${cfg.label}(${cfg.opLabel})`,
        highlight: true,
      });
    } else if (cfg.opKey) {
      badges.push({
        key: `tab_${cfg.id}`,
        label: `${cfg.label}(${cfg.viewLabel})`,
      });
    } else {
      badges.push({
        key: `tab_${cfg.id}`,
        label: cfg.label,
      });
    }
    if (cfg.id === "inventory" && m.can_transfer) {
      badges.push({ key: "perm_transfer", label: "廠間調撥", highlight: true });
    }
    if (cfg.id === "stocktake" && m.can_export_stocktake) {
      badges.push({ key: "perm_export_stocktake", label: "匯出盤點報表", highlight: true });
    }
    if (cfg.id === "schedules" && m.can_confirm_mo) {
      badges.push({ key: "perm_confirm_mo", label: "組長接單", highlight: true });
    }
    if (cfg.id === "carrier_delivery") {
      if (m.can_manage_carriers) {
        badges.push({ key: "perm_manage_carriers", label: "外車檔案(建立/觀看)", highlight: true });
      } else if (m.can_view_carriers) {
        badges.push({ key: "perm_view_carriers", label: "外車檔案(觀看)" });
      }
      if (m.can_export_carrier_photos) {
        badges.push({ key: "perm_export_carrier_photos", label: "外車照片下載", highlight: true });
      }
    }
    if (cfg.id === "suppliers" && m.can_prepare_material) {
      badges.push({ key: "perm_prepare_material", label: "待載原料備料", highlight: true });
    }
    if (cfg.id === "comms" && m.can_announce) {
      badges.push({ key: "perm_announce", label: "群組/@all公告", highlight: true });
    }
  }

  for (const hp of HIGH_RISK_PERMS) {
    if (m[hp.key]) {
      badges.push({
        key: `hr_${String(hp.key)}`,
        label: hp.label,
        highlight: true,
      });
    }
  }
  return badges;
}

interface AdminPanelProps {
  refreshSignal: number;
  isAdmin?: boolean;
  onEnterSupplierPortal?: (supplierName: string) => void;
  onOrgChanged: () => void;
  onTestResetDone?: () => void;
}

export function AdminPanel({
  refreshSignal,
  isAdmin = false,
  onEnterSupplierPortal,
  onOrgChanged,
  onTestResetDone,
}: AdminPanelProps) {
  const [subTab, setSubTab] = useState<AdminTab>("staff");
  const [oldDataCount, setOldDataCount] = useState(0);
  const [departments, setDepartments] = useState<DepartmentItem[]>([]);
  const [jobTitles, setJobTitles] = useState<JobTitleItem[]>([]);
  const [staff, setStaff] = useState<StaffMemberItem[]>([]);
  const [dispatchAssignments, setDispatchAssignments] = useState<DispatchAssignmentItem[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierItem[]>([]);
  const [sites, setSites] = useState<SiteItem[]>(DEFAULT_SITES);
  const [siteStockCounts, setSiteStockCounts] = useState<Record<string, number>>({});
  const [sitesMigrationRequired, setSitesMigrationRequired] = useState(false);
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [migration007Required, setMigration007Required] = useState(false);
  const [contactsMigrationRequired, setContactsMigrationRequired] = useState(false);
  const [loading, setLoading] = useState(true);

  // 廠房新增／編輯彈窗與停用防呆提醒
  const [siteModalOpen, setSiteModalOpen] = useState(false);
  const [editingSite, setEditingSite] = useState<SiteItem | null>(null);
  const [siteCodeInput, setSiteCodeInput] = useState("");
  const [siteNameInput, setSiteNameInput] = useState("");
  const [siteTypeInput, setSiteTypeInput] = useState<SiteType>("warehouse");
  const [siteColorInput, setSiteColorInput] = useState<SiteColorTheme>("amber");
  const [siteLinesInput, setSiteLinesInput] = useState<ProductionLineType[]>([
    ...ALL_PRODUCTION_LINES,
  ]);
  const [siteDefaultAccInput, setSiteDefaultAccInput] = useState(false);
  const [siteSaving, setSiteSaving] = useState(false);
  const [siteError, setSiteError] = useState("");
  const [siteAlertMsg, setSiteAlertMsg] = useState("");
  const [siteInitialSnap, setSiteInitialSnap] = useState("");

  // 同事拖曳排序狀態（滑鼠＋手指觸控通用）
  const [draggingStaffId, setDraggingStaffId] = useState<string | null>(null);
  const [savingOrder, setSavingOrder] = useState(false);
  const staffOrderDirtyRef = React.useRef(false);
  const latestStaffRef = React.useRef<StaffMemberItem[]>([]);
  latestStaffRef.current = staff;

  // 廠房別拖曳排序狀態（滑鼠＋手指觸控通用，直接同步 sites.sort_order）
  const [draggingSiteCode, setDraggingSiteCode] = useState<string | null>(null);
  const siteOrderDirtyRef = React.useRef(false);
  const latestSitesRef = React.useRef<SiteItem[]>(DEFAULT_SITES);
  latestSitesRef.current = sites;

  // 廠房別批次勾選移入模式
  const [batchTargetSite, setBatchTargetSite] = useState<{ code: string; name: string } | null>(
    null
  );
  const [batchSelectedIds, setBatchSelectedIds] = useState<string[]>([]);
  const [batchMoving, setBatchMoving] = useState(false);

  // 協力廠與聯絡人新增／編輯彈窗（支援同一協力廠下複數建立多位獨立人員帳號）
  const [supModalOpen, setSupModalOpen] = useState(false);
  const [supModalMode, setSupModalMode] = useState<"add" | "edit_contact" | "edit_company">("add");
  const [editingSup, setEditingSup] = useState<SupplierItem | null>(null);
  const [editingContact, setEditingContact] = useState<SupplierContactItem | null>(null);
  const [supName, setSupName] = useState("");
  const [supType, setSupType] = useState<string>("配件廠");
  const [supContact, setSupContact] = useState("");
  const [supLoginId, setSupLoginId] = useState("");
  const [supCanConfirmPickup, setSupCanConfirmPickup] = useState(true);
  const [supPhone, setSupPhone] = useState("");
  const [supNote, setSupNote] = useState("");
  const [supSaving, setSupSaving] = useState(false);
  const [supError, setSupError] = useState("");
  const [supInitialSnap, setSupInitialSnap] = useState("");

  // 連續兩字相同撞名防呆確認浮窗（跨內部同事與協力廠人員互查）
  const [similarNamePrompt, setSimilarNamePrompt] = useState<{
    targetName: string;
    matches: SimilarNameMatch[];
    onProceed: () => void;
  } | null>(null);

  // 重設密碼確認（方案 A：管理端一律只顯示 **** 避嫌，重設即清除密碼回免密碼登入）
  const [resetPwdTarget, setResetPwdTarget] = useState<{
    kind: "staff" | "supplier" | "supplier_contact";
    id: string;
    name: string;
  } | null>(null);
  const [resetPwdBusy, setResetPwdBusy] = useState(false);
  const [resetPwdNotice, setResetPwdNotice] = useState("");

  // 一鍵強制所有同事登出
  const [forceLogoutConfirmOpen, setForceLogoutConfirmOpen] = useState(false);
  const [forceLogoutBusy, setForceLogoutBusy] = useState(false);

  // 單位 / 職位 共用新增編輯彈窗
  const [dictModalOpen, setDictModalOpen] = useState(false);
  const [dictKind, setDictKind] = useState<"department" | "job_title">("department");
  const [editingDict, setEditingDict] = useState<{ id: string; name: string; sort_order: number } | null>(null);
  const [dictName, setDictName] = useState("");
  const [dictSort, setDictSort] = useState("10");
  const [dictSaving, setDictSaving] = useState(false);
  const [dictError, setDictError] = useState("");
  const [dictInitialSnap, setDictInitialSnap] = useState("");

  // 刪除確認
  const [deleteTarget, setDeleteTarget] = useState<{
    kind: "department" | "job_title" | "staff";
    id: string;
    name: string;
  } | null>(null);

  // 同事彈窗
  const [staffModalOpen, setStaffModalOpen] = useState(false);
  const [editingStaff, setEditingStaff] = useState<StaffMemberItem | null>(null);
  const [stName, setStName] = useState("");
  const [stDeptId, setStDeptId] = useState<string>("");
  const [stJobTitle, setStJobTitle] = useState<string>("");
  const [stFactoryScope, setStFactoryScope] = useState<string>("ALL");
  const [stPerms, setStPerms] = useState<Record<string, boolean>>({});
  const [stVisibleTabs, setStVisibleTabs] = useState<string[]>(BASIC_DEFAULT_TABS);
  const [stSaving, setStSaving] = useState(false);
  const [stError, setStError] = useState("");
  const [staffInitialSnap, setStaffInitialSnap] = useState("");

  // 產編單筆修正與單筆追加
  const SKU_NATURE_OPTIONS = ["線架", "線槽", "燈槽", "通用", "原料", "地板插座", "其他"];
  const SKU_ATTRIBUTE_OPTIONS = ["直式主體", "彎頭", "另件", "配件", "原料", "鋁擠料", "板料", "加工", "邊片", "其他"];
  const SKU_UNIT_OPTIONS = ["支", "只", "片", "組", "捲", "包", "個", "米"];
  const SKU_MATERIAL_OPTIONS = ["鋁製", "黑鐵製", "鍍鋅製", "不鏽鋼製", "銅製", "PP製", "原料", "其他"];
  const SKU_SURFACE_OPTIONS = ["-", "陽極處理", "粉體烤漆", "熱浸鍍鋅", "毛料"];
  const SKU_BODY_STRUCTURE_OPTIONS = ["", "無", "槽體", "沖孔槽體", "單出密閉底板", "單出沖孔底板"];
  const SKU_COVER_OPTION_OPTIONS = ["", "無蓋板", "附蓋板", "單出蓋板"];
  const SKU_RUNG_SPACING_OPTIONS = ["", "300mm", "250mm", "200mm"];
  const SKU_FORM_PRESETS = [
    "直式",
    "水平L型",
    "水平T型",
    "水平X型",
    "水平45°L型",
    "垂直U型",
    "垂直D型",
    "垂直45°U型",
    "垂直45°D型",
    "異T型",
    "置中大小頭",
    "偏左大小頭",
    "偏右大小頭",
    "連接片",
    "垂直(上下)可調連接片",
    "水平(左右)可調連接片",
    "外側式固定勾",
    "終端封板",
    "門型吊束",
    "吊架",
    "D型彎用",
    "U型彎用",
  ];
  const [skuQuery, setSkuQuery] = useState("");
  const [skuResults, setSkuResults] = useState<CatalogItem[]>([]);
  const [skuSearching, setSkuSearching] = useState(false);
  const [pickedSku, setPickedSku] = useState<CatalogItem | null>(null);
  const [editSkuCode, setEditSkuCode] = useState("");
  const [editSkuNature, setEditSkuNature] = useState("其他");
  const [editSkuAttribute, setEditSkuAttribute] = useState("其他");
  const [editSkuSpec, setEditSkuSpec] = useState("");
  const [editSkuUnit, setEditSkuUnit] = useState("支");
  const [editSkuDisabled, setEditSkuDisabled] = useState(false);
  const [skuSaving, setSkuSaving] = useState(false);
  const [skuFeedback, setSkuFeedback] = useState("");
  const [skuConfirmOpen, setSkuConfirmOpen] = useState(false);

  // 單筆追加新產編彈窗
  const [addSkuOpen, setAddSkuOpen] = useState(false);
  const [newSkuCode, setNewSkuCode] = useState("");
  const [newSkuNature, setNewSkuNature] = useState("線槽");
  const [newSkuAttribute, setNewSkuAttribute] = useState("直式主體");
  const [newSkuMaterial, setNewSkuMaterial] = useState("鋁製");
  const [newSkuCategory, setNewSkuCategory] = useState("");
  const [newSkuFormType, setNewSkuFormType] = useState("");
  const [newSkuBodyStructure, setNewSkuBodyStructure] = useState("");
  const [newSkuCoverOption, setNewSkuCoverOption] = useState("");
  const [newSkuRungSpacing, setNewSkuRungSpacing] = useState("");
  const [newSkuW1, setNewSkuW1] = useState("");
  const [newSkuH, setNewSkuH] = useState("");
  const [newSkuThick, setNewSkuThick] = useState("");
  const [newSkuSurface, setNewSkuSurface] = useState("陽極處理");
  const [newSkuUnit, setNewSkuUnit] = useState("支");
  const [newSkuSupplier, setNewSkuSupplier] = useState("");
  const [newSkuSpec, setNewSkuSpec] = useState("");
  const [newSkuSaving, setNewSkuSaving] = useState(false);
  const [newSkuError, setNewSkuError] = useState("");

  const hasLoadedOrgRef = React.useRef(false);

  const loadOrg = useCallback(async (opts?: { includeOverview?: boolean }) => {
    const isInitial = !hasLoadedOrgRef.current;
    if (isInitial) setLoading(true);
    try {
      const needOverview = isInitial || Boolean(opts?.includeOverview);
      const [orgRes, supRes, siteRes, dataRes] = await Promise.all([
        fetch("/api/admin/org", { cache: "no-store" }),
        fetch("/api/suppliers?includeInactive=true", { cache: "no-store" }),
        fetch("/api/admin/sites", { cache: "no-store" }),
        needOverview
          ? fetch("/api/admin/data?mode=overview", { cache: "no-store" })
          : Promise.resolve(null),
      ]);
      const json = (await orgRes.json()) as {
        departments?: DepartmentItem[];
        jobTitles?: JobTitleItem[];
        staff?: StaffMemberItem[];
        dispatchAssignments?: DispatchAssignmentItem[];
        migrationRequired?: boolean;
        migration007Required?: boolean;
      };
      setDepartments(json.departments ?? []);
      setJobTitles(json.jobTitles ?? []);
      setStaff(json.staff ?? []);
      setDispatchAssignments(json.dispatchAssignments ?? []);
      setMigrationRequired(Boolean(json.migrationRequired));
      setMigration007Required(Boolean(json.migration007Required));

      if (supRes.ok) {
        const supJson = (await supRes.json()) as {
          suppliers?: SupplierItem[];
          contactsMigrationRequired?: boolean;
        };
        setSuppliers(supJson.suppliers ?? []);
        setContactsMigrationRequired(Boolean(supJson.contactsMigrationRequired));
      }
      if (siteRes.ok) {
        const siteJson = (await siteRes.json()) as {
          sites?: SiteItem[];
          stockCounts?: Record<string, number>;
          migrationRequired?: boolean;
        };
        setSites(siteJson.sites && siteJson.sites.length > 0 ? siteJson.sites : DEFAULT_SITES);
        setSiteStockCounts(siteJson.stockCounts ?? {});
        setSitesMigrationRequired(Boolean(siteJson.migrationRequired));
      }
      if (dataRes && dataRes.ok) {
        const dataJson = (await dataRes.json()) as { totalOldCount?: number };
        setOldDataCount(dataJson.totalOldCount ?? 0);
      }
      hasLoadedOrgRef.current = true;
    } finally {
      if (isInitial) setLoading(false);
    }
  }, []);

  const openSiteModal = (s?: SiteItem) => {
    const nextCode = s?.code || "";
    const nextName = s?.name || "";
    const nextType: SiteType = s?.site_type || "factory";
    const nextColor: SiteColorTheme = s?.color_theme || "teal";
    const nextLines: ProductionLineType[] =
      s && s.site_type === "factory"
        ? getSiteProductionLines(s)
        : [...ALL_PRODUCTION_LINES];
    const nextDefaultAcc = Boolean(s?.is_default_accessory_site);
    setEditingSite(s ?? null);
    setSiteCodeInput(nextCode);
    setSiteNameInput(nextName);
    setSiteTypeInput(nextType);
    setSiteColorInput(nextColor);
    setSiteLinesInput(nextLines);
    setSiteDefaultAccInput(nextDefaultAcc);
    setSiteInitialSnap(
      JSON.stringify({
        code: nextCode.trim(),
        name: nextName.trim(),
        type: nextType,
        color: nextColor,
        lines: [...nextLines].sort(),
        defaultAcc: nextDefaultAcc,
      })
    );
    setSiteError("");
    setSiteModalOpen(true);
  };

  const toggleSiteLine = (line: ProductionLineType) => {
    setSiteLinesInput((prev) =>
      prev.includes(line) ? prev.filter((x) => x !== line) : [...prev, line]
    );
  };

  const handleSaveSite = async () => {
    setSiteError("");
    if (!siteCodeInput.trim()) {
      setSiteError("請填寫廠房代號（例：JS2、W4）");
      return;
    }
    if (!siteNameInput.trim()) {
      setSiteError("請填寫顯示名稱");
      return;
    }
    if (siteTypeInput === "factory" && siteLinesInput.length === 0) {
      setSiteError("生產廠區請至少勾選一項製作內容");
      return;
    }
    setSiteSaving(true);
    try {
      const res = await fetch("/api/admin/sites", {
        method: editingSite ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: siteCodeInput.trim().toUpperCase(),
          name: siteNameInput.trim(),
          site_type: siteTypeInput,
          color_theme: siteColorInput,
          production_lines: siteTypeInput === "factory" ? siteLinesInput : [],
          is_default_accessory_site: siteDefaultAccInput,
          ...(editingSite ? {} : { sort_order: (sites.length + 1) * 10 }),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setSiteError(json.error || "儲存失敗");
        return;
      }
      setSiteModalOpen(false);
      onOrgChanged();
    } catch {
      setSiteError("連線失敗");
    } finally {
      setSiteSaving(false);
    }
  };

  const handleToggleSiteActive = async (s: SiteItem) => {
    const res = await fetch("/api/admin/sites", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: s.code, is_active: !s.is_active }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) {
      setSiteAlertMsg(json.error || "無法變更廠房狀態");
      return;
    }
    onOrgChanged();
  };

  const handleMoveSite = async (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= sites.length) return;
    const a = sites[index];
    const b = sites[targetIdx];
    const nextOrderA = b.sort_order === a.sort_order ? targetIdx * 10 + 10 : b.sort_order;
    const nextOrderB = b.sort_order === a.sort_order ? index * 10 + 10 : a.sort_order;
    await Promise.all([
      fetch("/api/admin/sites", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: a.code, sort_order: nextOrderA }),
      }),
      fetch("/api/admin/sites", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: b.code, sort_order: nextOrderB }),
      }),
    ]);
    onOrgChanged();
  };

  // 彙整全系統所有人員姓名（內部同事 ＋ 協力廠聯絡人），供「連續兩字相同」跨表防呆檢查
  const allExistingPersonNames = useMemo<PersonNameEntry[]>(() => {
    const list: PersonNameEntry[] = [];
    for (const m of staff) {
      if (!m.display_name?.trim()) continue;
      list.push({
        id: m.id,
        name: m.display_name.trim(),
        roleLabel: `內部同事 · ${m.department_name || "未分配"}`,
        kind: "staff",
      });
    }
    for (const s of suppliers) {
      const contacts = Array.isArray(s.contacts) && s.contacts.length > 0
        ? s.contacts
        : s.contact_name
        ? [
            {
              id: s.id,
              supplier_id: s.id,
              contact_name: s.contact_name,
              login_id: s.login_id || "",
              phone: s.phone || "",
              can_confirm_material_pickup: s.can_confirm_material_pickup !== false,
              note: s.note || "",
              is_active: s.is_active,
              has_password: Boolean(s.has_password),
            },
          ]
        : [];
      for (const c of contacts) {
        if (!c.contact_name?.trim()) continue;
        list.push({
          id: c.id,
          name: c.contact_name.trim(),
          roleLabel: `協力廠 · ${s.name}`,
          kind: "supplier_contact",
        });
      }
    }
    return list;
  }, [staff, suppliers]);

  const totalSupplierContacts = useMemo(
    () =>
      suppliers.reduce(
        (sum, s) => sum + (Array.isArray(s.contacts) ? s.contacts.length : s.contact_name ? 1 : 0),
        0
      ),
    [suppliers]
  );

  const openSupplierModal = (prefillSupplier?: SupplierItem) => {
    const nextName = prefillSupplier?.name || "";
    const nextType = prefillSupplier?.supplier_type || "配件廠";
    setSupModalMode("add");
    setEditingSup(prefillSupplier ?? null);
    setEditingContact(null);
    setSupName(nextName);
    setSupType(nextType);
    setSupContact("");
    setSupLoginId("");
    setSupCanConfirmPickup(true);
    setSupPhone("");
    setSupNote("");
    setSupInitialSnap(
      JSON.stringify({
        name: nextName.trim(),
        type: nextType.trim(),
        contact: "",
        loginId: "",
        canConfirmPickup: true,
        phone: "",
        note: "",
      })
    );
    setSupError("");
    setSupModalOpen(true);
  };

  const openEditContactModal = (sup: SupplierItem, contact: SupplierContactItem) => {
    const nextType = sup.supplier_type || "配件廠";
    const nextContact = contact.contact_name || "";
    const nextLoginId = contact.login_id || "";
    const nextCanConfirmPickup = contact.can_confirm_material_pickup !== false;
    const nextPhone = contact.phone || "";
    const nextNote = contact.note || "";
    setSupModalMode("edit_contact");
    setEditingSup(sup);
    setEditingContact(contact);
    setSupName(sup.name);
    setSupType(nextType);
    setSupContact(nextContact);
    setSupLoginId(nextLoginId);
    setSupCanConfirmPickup(nextCanConfirmPickup);
    setSupPhone(nextPhone);
    setSupNote(nextNote);
    setSupInitialSnap(
      JSON.stringify({
        name: sup.name.trim(),
        type: nextType.trim(),
        contact: nextContact.trim(),
        loginId: nextLoginId.trim(),
        canConfirmPickup: nextCanConfirmPickup,
        phone: nextPhone.trim(),
        note: nextNote.trim(),
      })
    );
    setSupError("");
    setSupModalOpen(true);
  };

  const openEditCompanyModal = (sup: SupplierItem) => {
    const nextName = sup.name || "";
    const nextType = sup.supplier_type || "配件廠";
    setSupModalMode("edit_company");
    setEditingSup(sup);
    setEditingContact(null);
    setSupName(nextName);
    setSupType(nextType);
    setSupContact("");
    setSupLoginId("");
    setSupCanConfirmPickup(true);
    setSupPhone("");
    setSupNote("");
    setSupInitialSnap(
      JSON.stringify({
        name: nextName.trim(),
        type: nextType.trim(),
        contact: "",
        loginId: "",
        canConfirmPickup: true,
        phone: "",
        note: "",
      })
    );
    setSupError("");
    setSupModalOpen(true);
  };

  const handleConfirmResetPassword = async () => {
    if (!resetPwdTarget) return;
    setResetPwdBusy(true);
    try {
      const res = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "admin_reset",
          target_kind: resetPwdTarget.kind,
          target_id: resetPwdTarget.id,
          clear_password: true,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setResetPwdNotice(json.error || "重設密碼失敗");
        return;
      }
      if (resetPwdTarget.kind === "staff" && editingStaff?.id === resetPwdTarget.id) {
        setEditingStaff({ ...editingStaff, has_password: false });
      }
      if (resetPwdTarget.kind === "supplier_contact" && editingContact?.id === resetPwdTarget.id) {
        setEditingContact({ ...editingContact, has_password: false });
      }
      if (resetPwdTarget.kind === "supplier" && editingSup?.id === resetPwdTarget.id) {
        setEditingSup({ ...editingSup, has_password: false });
      }
      setResetPwdNotice(`已重設「${resetPwdTarget.name}」的密碼，該帳號現在可直接免密碼登入並自行設定新密碼。`);
      if (resetPwdTarget.kind === "staff") {
        setStaff((prev) =>
          prev.map((m) => (m.id === resetPwdTarget.id ? { ...m, has_password: false } : m))
        );
      } else if (resetPwdTarget.kind === "supplier_contact") {
        setSuppliers((prev) =>
          prev.map((s) => ({
            ...s,
            contacts: (s.contacts ?? []).map((c) =>
              c.id === resetPwdTarget.id ? { ...c, has_password: false } : c
            ),
          }))
        );
      } else {
        setSuppliers((prev) =>
          prev.map((s) => (s.id === resetPwdTarget.id ? { ...s, has_password: false } : s))
        );
      }
      onOrgChanged();
    } catch {
      setResetPwdNotice("連線失敗，請稍後重試");
    } finally {
      setResetPwdBusy(false);
      setResetPwdTarget(null);
    }
  };

  const handleConfirmForceLogoutAll = async () => {
    setForceLogoutBusy(true);
    try {
      const res = await fetch("/api/auth/force-logout", { method: "POST" });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setResetPwdNotice(json.error || "執行全員強制登出失敗");
        setForceLogoutConfirmOpen(false);
        return;
      }
      setForceLogoutConfirmOpen(false);
      setResetPwdNotice("已將所有同事與協力廠強制踢回登入畫面（不含您本人），對方所有裝置須重新登入。");
    } catch {
      setForceLogoutConfirmOpen(false);
      setResetPwdNotice("連線失敗，請稍後重試");
    } finally {
      setForceLogoutBusy(false);
    }
  };

  const handleSaveSupplier = async (skipSimilarCheck = false) => {
    setSupError("");
    const trimmedSupName = supName.trim();
    const trimmedType = supType.trim() || "配件廠";
    const trimmedContact = supContact.trim();
    const trimmedLoginId = supLoginId.trim();

    if (!trimmedSupName) {
      setSupError("請填寫協力廠名稱");
      return;
    }
    if (supModalMode !== "edit_company" && !trimmedContact) {
      setSupError("請填寫聯絡人姓名（登入帳號）");
      return;
    }

    // 連續兩字相同（或完全同名）撞名防呆浮窗檢查
    if (
      !skipSimilarCheck &&
      supModalMode !== "edit_company" &&
      (!editingContact || trimmedContact !== (editingContact.contact_name || "").trim())
    ) {
      const matches = findConsecutiveTwoCharMatches(
        trimmedContact,
        allExistingPersonNames,
        editingContact?.id ?? null
      );
      if (matches.length > 0) {
        setSimilarNamePrompt({
          targetName: trimmedContact,
          matches,
          onProceed: () => {
            setSimilarNamePrompt(null);
            void handleSaveSupplier(true);
          },
        });
        return;
      }
    }

    setSupSaving(true);
    try {
      let method: "POST" | "PATCH" = "POST";
      let payload: Record<string, unknown>;

      if (supModalMode === "edit_company" && editingSup) {
        method = "PATCH";
        payload = {
          target: "supplier",
          id: editingSup.id,
          name: trimmedSupName,
          supplier_type: trimmedType,
        };
      } else if (supModalMode === "edit_contact" && editingContact) {
        method = "PATCH";
        if (contactsMigrationRequired && editingSup) {
          payload = {
            target: "supplier",
            id: editingSup.id,
            supplier_type: trimmedType,
            contact_name: trimmedContact,
            login_id: trimmedLoginId,
            can_confirm_material_pickup: supCanConfirmPickup,
            phone: supPhone.trim(),
            note: supNote.trim(),
          };
        } else {
          payload = {
            target: "contact",
            contact_id: editingContact.id,
            supplier_type: trimmedType,
            contact_name: trimmedContact,
            login_id: trimmedLoginId,
            can_confirm_material_pickup: supCanConfirmPickup,
            phone: supPhone.trim(),
            note: supNote.trim(),
          };
        }
      } else {
        method = "POST";
        const matchedExisting = suppliers.find((s) => s.name.trim() === trimmedSupName);
        payload = {
          ...(matchedExisting ? { supplier_id: matchedExisting.id } : {}),
          name: trimmedSupName,
          supplier_type: trimmedType,
          contact_name: trimmedContact,
          login_id: trimmedLoginId,
          can_confirm_material_pickup: supCanConfirmPickup,
          phone: supPhone.trim(),
          note: supNote.trim(),
        };
      }

      const res = await fetch("/api/suppliers", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setSupError(json.error || "儲存失敗");
        return;
      }
      setSupModalOpen(false);
      void loadOrg();
      onOrgChanged();
    } catch {
      setSupError("連線失敗");
    } finally {
      setSupSaving(false);
    }
  };

  const toggleSupplierActive = async (sup: SupplierItem) => {
    const nextActive = !sup.is_active;
    setSuppliers((prev) =>
      prev.map((s) => (s.id === sup.id ? { ...s, is_active: nextActive } : s))
    );
    await fetch("/api/suppliers", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "supplier", id: sup.id, is_active: nextActive }),
    });
    onOrgChanged();
  };

  const toggleSupplierContactActive = async (sup: SupplierItem, contact: SupplierContactItem) => {
    if (contactsMigrationRequired) {
      await toggleSupplierActive(sup);
      return;
    }
    const nextActive = !contact.is_active;
    setSuppliers((prev) =>
      prev.map((s) =>
        s.id === sup.id
          ? {
              ...s,
              contacts: (s.contacts ?? []).map((c) =>
                c.id === contact.id ? { ...c, is_active: nextActive } : c
              ),
            }
          : s
      )
    );
    await fetch("/api/suppliers", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "contact", contact_id: contact.id, is_active: nextActive }),
    });
    onOrgChanged();
  };

  useEffect(() => {
    void loadOrg();
  }, [loadOrg, refreshSignal]);

  const openDictModal = (
    kind: "department" | "job_title",
    item?: { id: string; name: string; sort_order: number }
  ) => {
    const listLen = kind === "department" ? departments.length : jobTitles.length;
    const nextName = item?.name || "";
    setDictKind(kind);
    setEditingDict(item ?? null);
    setDictName(nextName);
    setDictSort(String(item?.sort_order ?? (listLen + 1) * 10));
    setDictInitialSnap(nextName.trim());
    setDictError("");
    setDictModalOpen(true);
  };

  const handleSaveDict = async () => {
    setDictError("");
    if (!dictName.trim()) {
      setDictError(dictKind === "department" ? "請填寫單位名稱" : "請填寫職位名稱");
      return;
    }
    setDictSaving(true);
    try {
      const res = await fetch("/api/admin/org", {
        method: editingDict ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          editingDict
            ? {
                target: dictKind,
                id: editingDict.id,
                name: dictName.trim(),
                sort_order: Number(dictSort) || 10,
              }
            : {
                target: dictKind,
                name: dictName.trim(),
                sort_order: Number(dictSort) || 10,
              }
        ),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setDictError(json.error || "儲存失敗");
        return;
      }
      setDictModalOpen(false);
      onOrgChanged();
    } catch {
      setDictError("連線失敗");
    } finally {
      setDictSaving(false);
    }
  };

  const handleMoveDict = async (
    kind: "department" | "job_title",
    index: number,
    direction: -1 | 1
  ) => {
    const list = kind === "department" ? departments : jobTitles;
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= list.length) return;
    const a = list[index];
    const b = list[targetIdx];
    const nextOrderA = b.sort_order === a.sort_order ? targetIdx * 10 + 10 : b.sort_order;
    const nextOrderB = b.sort_order === a.sort_order ? index * 10 + 10 : a.sort_order;
    await Promise.all([
      fetch("/api/admin/org", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: kind, id: a.id, sort_order: nextOrderA }),
      }),
      fetch("/api/admin/org", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: kind, id: b.id, sort_order: nextOrderB }),
      }),
    ]);
    onOrgChanged();
  };

  const handleConfirmDeleteDict = async () => {
    if (!deleteTarget) return;
    const isStaffDel = deleteTarget.kind === "staff";
    const res = await fetch("/api/admin/org", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: deleteTarget.kind, id: deleteTarget.id }),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      setSiteAlertMsg(json.error || "刪除失敗");
      setDeleteTarget(null);
      return;
    }
    const deletedId = deleteTarget.id;
    setDeleteTarget(null);
    if (isStaffDel) {
      setStaffModalOpen(false);
      setStaff((prev) => prev.filter((m) => m.id !== deletedId));
    }
    onOrgChanged();
  };

  const openStaffModal = (m?: StaffMemberItem) => {
    const nextName = m?.display_name || "";
    const nextDept = m?.department_id || departments[0]?.id || "";
    const nextTitle = (m?.job_title || "").trim();
    const nextFactory = (m?.factory_scope || "ALL").trim() || "ALL";
    const nextPerms: Record<string, boolean> = {
      can_schedule: Boolean(m?.can_schedule),
      can_confirm_mo: Boolean(m?.can_confirm_mo),
      can_order_supplier: Boolean(m?.can_order_supplier),
      can_prepare_material: Boolean(m?.can_prepare_material),
      can_approve_audit: Boolean(m?.can_approve_audit),
      can_reverse_tx: Boolean(m?.can_reverse_tx),
      can_void_docs: Boolean(m?.can_void_docs),
      can_manage_catalog: Boolean(m?.can_manage_catalog),
      can_stock_tx: Boolean(m?.can_stock_tx),
      can_transfer: Boolean(m?.can_transfer),
      can_stock_plan: Boolean(m?.can_stock_plan),
      can_dispatch: Boolean(m?.can_dispatch),
      can_driver: Boolean(m?.can_driver),
      can_external_carrier: Boolean(m?.can_external_carrier),
      can_view_carriers: Boolean(m?.can_view_carriers || m?.can_manage_carriers),
      can_manage_carriers: Boolean(m?.can_manage_carriers),
      can_export_carrier_photos: Boolean(m?.can_export_carrier_photos),
      can_export_stocktake: Boolean(m?.can_export_stocktake),
      can_reserve: Boolean(m?.can_reserve),
      can_ship_kiosk: Boolean(m?.can_ship_kiosk),
      can_unship: Boolean(m?.can_unship),
      can_announce: Boolean(m?.can_announce),
    };
    const nextTabs = m
      ? Array.isArray(m.visible_tabs)
        ? m.visible_tabs
        : [...ALL_STANDARD_TABS]
      : [...BASIC_DEFAULT_TABS];

    setEditingStaff(m ?? null);
    setStName(nextName);
    setStDeptId(nextDept);
    setStJobTitle(nextTitle);
    setStFactoryScope(nextFactory);
    setStPerms(nextPerms);
    setStVisibleTabs(nextTabs);
    setStaffInitialSnap(
      JSON.stringify({
        name: nextName.trim(),
        dept: nextDept,
        jobTitle: nextTitle,
        factoryScope: nextFactory,
        perms: nextPerms,
        tabs: [...nextTabs].sort(),
      })
    );
    setStError("");
    setStaffModalOpen(true);
  };

  const isStaffDirty = useMemo(() => {
    if (!staffModalOpen) return false;
    const currentSnap = JSON.stringify({
      name: stName.trim(),
      dept: stDeptId,
      jobTitle: stJobTitle.trim(),
      factoryScope: stFactoryScope || "ALL",
      perms: stPerms,
      tabs: [...stVisibleTabs].sort(),
    });
    return currentSnap !== staffInitialSnap;
  }, [
    staffModalOpen,
    stName,
    stDeptId,
    stJobTitle,
    stFactoryScope,
    stPerms,
    stVisibleTabs,
    staffInitialSnap,
  ]);

  const isDictDirty = dictModalOpen && dictName.trim() !== dictInitialSnap;

  const isSupDirty = useMemo(() => {
    if (!supModalOpen) return false;
    const cur = JSON.stringify({
      name: supName.trim(),
      type: supType.trim(),
      contact: supContact.trim(),
      loginId: supLoginId.trim(),
      canConfirmPickup: supCanConfirmPickup,
      phone: supPhone.trim(),
      note: supNote.trim(),
    });
    return cur !== supInitialSnap;
  }, [
    supModalOpen,
    supName,
    supType,
    supContact,
    supLoginId,
    supCanConfirmPickup,
    supPhone,
    supNote,
    supInitialSnap,
  ]);

  const isSiteDirty = useMemo(() => {
    if (!siteModalOpen) return false;
    const cur = JSON.stringify({
      code: siteCodeInput.trim(),
      name: siteNameInput.trim(),
      type: siteTypeInput,
      color: siteColorInput,
      lines: [...siteLinesInput].sort(),
      defaultAcc: siteDefaultAccInput,
    });
    return cur !== siteInitialSnap;
  }, [siteModalOpen, siteCodeInput, siteNameInput, siteTypeInput, siteColorInput, siteLinesInput, siteDefaultAccInput, siteInitialSnap]);

  const handleSaveStaff = async (skipSimilarCheck = false) => {
    setStError("");
    const trimmedName = stName.trim();
    if (!trimmedName) {
      setStError("請填寫同事姓名");
      return;
    }

    // 連續兩字相同（或完全同名）跨表防呆浮窗檢查（內部同事 ＋ 所有協力廠人員）
    if (
      !skipSimilarCheck &&
      (!editingStaff || trimmedName !== editingStaff.display_name.trim())
    ) {
      const matches = findConsecutiveTwoCharMatches(
        trimmedName,
        allExistingPersonNames,
        editingStaff?.id ?? null
      );
      if (matches.length > 0) {
        setSimilarNamePrompt({
          targetName: trimmedName,
          matches,
          onProceed: () => {
            setSimilarNamePrompt(null);
            void handleSaveStaff(true);
          },
        });
        return;
      }
    }

    setStSaving(true);
    try {
      // 隱藏的頁面自動清空其對應操作權限，杜絕殘留舊旗標造成列表與設定不符
      const cleanedPerms: Record<string, boolean> = { ...stPerms };
      for (const cfg of PAGE_PERM_MATRIX) {
        if (!stVisibleTabs.includes(cfg.id)) {
          if (cfg.opKey) cleanedPerms[String(cfg.opKey)] = false;
          if (cfg.id === "inventory") cleanedPerms.can_transfer = false;
          if (cfg.id === "stocktake") cleanedPerms.can_export_stocktake = false;
          if (cfg.id === "schedules") cleanedPerms.can_confirm_mo = false;
          if (cfg.id === "carrier_delivery") {
            cleanedPerms.can_view_carriers = false;
            cleanedPerms.can_manage_carriers = false;
            cleanedPerms.can_export_carrier_photos = false;
          }
          if (cfg.id === "suppliers") {
            cleanedPerms.can_prepare_material = false;
          }
          if (cfg.id === "comms") {
            cleanedPerms.can_announce = false;
          }
        }
      }
      const payload = {
        target: "staff",
        ...(editingStaff ? { id: editingStaff.id } : { sort_order: (staff.length + 1) * 10 }),
        display_name: stName.trim(),
        department_id: stDeptId || null,
        job_title: stJobTitle.trim(),
        factory_scope: stFactoryScope || "ALL",
        visible_tabs: stVisibleTabs,
        ...cleanedPerms,
      };
      const res = await fetch("/api/admin/org", {
        method: editingStaff ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        member?: StaffMemberItem;
      };
      if (!res.ok || !json.ok) {
        setStError(json.error || "儲存失敗");
        return;
      }
      // 即時原地更新清單（不清空畫面、不觸發捲軸跳回頂部）
      if (json.member) {
        const deptName = json.member.department_id
          ? departments.find((d) => d.id === json.member!.department_id)?.name || "未分配"
          : "未分配";
        const mergedMember: StaffMemberItem = {
          ...json.member,
          department_name: deptName,
          job_title: typeof json.member.job_title === "string" ? json.member.job_title.trim() : "",
        };
        setStaff((prev) =>
          editingStaff
            ? prev.map((m) => (m.id === mergedMember.id ? { ...m, ...mergedMember } : m))
            : [...prev, mergedMember]
        );
      }
      setStaffModalOpen(false);
      onOrgChanged();
    } catch {
      setStError("連線失敗");
    } finally {
      setStSaving(false);
    }
  };

  const getDispatchAssignees = (factory: string, line: DispatchLineType): string[] => {
    return (
      dispatchAssignments.find((d) => d.factory_code === factory && d.line_type === line)
        ?.staff_names ?? []
    );
  };

  const updateDispatchAssignees = async (
    factory: string,
    line: DispatchLineType,
    nextNames: string[]
  ) => {
    setDispatchAssignments((prev) => {
      const filtered = prev.filter((d) => !(d.factory_code === factory && d.line_type === line));
      return [...filtered, { factory_code: factory, line_type: line, staff_names: nextNames }];
    });
    await fetch("/api/admin/org", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target: "dispatch_assignment",
        factory_code: factory,
        line_type: line,
        staff_names: nextNames,
      }),
    });
    onOrgChanged();
  };

  // 廠區×產線指派（預設收合）、各廠房與各單位折疊狀態
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [collapsedSites, setCollapsedSites] = useState<Record<string, boolean>>({});
  const [collapsedDepts, setCollapsedDepts] = useState<Record<string, boolean>>({});

  // 上下兩層結構：廠房別（JS1 > JSH > 倉庫 > 未來新廠房，左可拖曳上下順序、右可展開縮小）→ 各廠內所屬單位折疊清單
  const staffBySiteGroups = useMemo(() => {
    const activeSitesList = sites.filter((s) => s.is_active);
    const activeCodeSet = new Set(activeSitesList.map((s) => s.code));

    const buildDeptSubGroups = (membersPool: StaffMemberItem[]) => {
      const usedIds = new Set<string>();
      const sub: Array<{ key: string; name: string; members: StaffMemberItem[] }> = [];
      for (const d of departments) {
        const list = membersPool.filter(
          (m) => m.department_id === d.id || (!m.department_id && m.department_name === d.name)
        );
        for (const m of list) usedIds.add(m.id);
        if (list.length > 0) {
          sub.push({ key: d.id, name: d.name, members: list });
        }
      }
      const unassignedDept = membersPool.filter((m) => !usedIds.has(m.id));
      if (unassignedDept.length > 0) {
        sub.push({ key: "__unassigned__", name: "未分配", members: unassignedDept });
      }
      return sub;
    };

    const groups: Array<{
      key: string;
      site: SiteItem | null;
      name: string;
      draggable: boolean;
      members: StaffMemberItem[];
      deptGroups: Array<{ key: string; name: string; members: StaffMemberItem[] }>;
    }> = [];

    for (const s of activeSitesList) {
      const siteMembers = staff.filter((m) => (m.factory_scope || "ALL") === s.code);
      groups.push({
        key: s.code,
        site: s,
        name: s.name,
        draggable: true,
        members: siteMembers,
        deptGroups: buildDeptSubGroups(siteMembers),
      });
    }

    const unassignedSiteMembers = staff.filter((m) => {
      const scope = (m.factory_scope || "ALL").trim();
      return !scope || scope === "ALL" || !activeCodeSet.has(scope);
    });
    if (unassignedSiteMembers.length > 0) {
      groups.push({
        key: "__unassigned_site__",
        site: null,
        name: "未指定廠房",
        draggable: false,
        members: unassignedSiteMembers,
        deptGroups: buildDeptSubGroups(unassignedSiteMembers),
      });
    }

    return groups;
  }, [sites, departments, staff]);

  const activeAssignedLineCount = useMemo(
    () => dispatchAssignments.filter((d) => d.staff_names && d.staff_names.length > 0).length,
    [dispatchAssignments]
  );

  const allSitesCollapsed =
    staffBySiteGroups.length > 0 &&
    staffBySiteGroups.every((g) => Boolean(collapsedSites[g.key]));

  const toggleAllSites = () => {
    if (allSitesCollapsed) {
      setCollapsedSites({});
      setCollapsedDepts({});
    } else {
      const next: Record<string, boolean> = {};
      for (const g of staffBySiteGroups) next[g.key] = true;
      setCollapsedSites(next);
    }
  };

  const startSiteDrag = (siteCode: string, e: React.PointerEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    siteOrderDirtyRef.current = false;
    setDraggingSiteCode(siteCode);
  };

  const moveSiteDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (!draggingSiteCode) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const card = el?.closest?.("[data-site-drag-code]") as HTMLElement | null;
    const targetCode = card?.getAttribute("data-site-drag-code");
    if (!targetCode || targetCode === draggingSiteCode) return;

    setSites((prev) => {
      const fromIdx = prev.findIndex((s) => s.code === draggingSiteCode);
      const toIdx = prev.findIndex((s) => s.code === targetCode);
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      siteOrderDirtyRef.current = true;
      return next;
    });
  };

  const finishSiteDrag = async () => {
    if (!draggingSiteCode) return;
    setDraggingSiteCode(null);
    if (!siteOrderDirtyRef.current) return;
    siteOrderDirtyRef.current = false;
    setSavingOrder(true);
    try {
      const curSites = latestSitesRef.current;
      await Promise.all(
        curSites.map((s, idx) =>
          fetch("/api/admin/sites", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: s.code, sort_order: (idx + 1) * 10 }),
          })
        )
      );
      onOrgChanged();
    } finally {
      setSavingOrder(false);
    }
  };

  const startBatchMoveToSite = (code: string, name: string) => {
    setBatchTargetSite({ code, name });
    setBatchSelectedIds([]);
    // 自動展開其他廠房與「未指定廠房」，方便直接勾選
    setCollapsedSites((prev) => {
      const next = { ...prev };
      for (const g of staffBySiteGroups) {
        if (g.key !== code) next[g.key] = false;
      }
      return next;
    });
  };

  const cancelBatchMove = () => {
    setBatchTargetSite(null);
    setBatchSelectedIds([]);
  };

  const toggleBatchStaff = (id: string) => {
    setBatchSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleBatchDept = (memberIds: string[]) => {
    if (memberIds.length === 0) return;
    const allPicked = memberIds.every((id) => batchSelectedIds.includes(id));
    if (allPicked) {
      const removeSet = new Set(memberIds);
      setBatchSelectedIds((prev) => prev.filter((id) => !removeSet.has(id)));
    } else {
      setBatchSelectedIds((prev) => Array.from(new Set([...prev, ...memberIds])));
    }
  };

  const handleConfirmBatchMove = async () => {
    if (!batchTargetSite || batchSelectedIds.length === 0) return;
    setBatchMoving(true);
    try {
      const res = await fetch("/api/admin/org", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target: "staff_factory_batch",
          ids: batchSelectedIds,
          factory_scope: batchTargetSite.code,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setSiteAlertMsg(json.error || "批次移動失敗");
        return;
      }
      const movedSet = new Set(batchSelectedIds);
      const destCode = batchTargetSite.code;
      setStaff((prev) =>
        prev.map((m) => (movedSet.has(m.id) ? { ...m, factory_scope: destCode } : m))
      );
      setCollapsedSites((prev) => ({ ...prev, [destCode]: false }));
      setBatchTargetSite(null);
      setBatchSelectedIds([]);
      onOrgChanged();
    } catch {
      setSiteAlertMsg("連線失敗，請稍後重試");
    } finally {
      setBatchMoving(false);
    }
  };

  const startStaffDrag = (staffId: string, e: React.PointerEvent<HTMLElement>) => {
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    staffOrderDirtyRef.current = false;
    setDraggingStaffId(staffId);
  };

  const moveStaffDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (!draggingStaffId) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const row = el?.closest?.("[data-staff-drag-id]") as HTMLElement | null;
    const targetId = row?.getAttribute("data-staff-drag-id");
    if (!targetId || targetId === draggingStaffId) return;

    setStaff((prev) => {
      const fromIdx = prev.findIndex((s) => s.id === draggingStaffId);
      const toIdx = prev.findIndex((s) => s.id === targetId);
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return prev;
      // 僅允許於同一廠房且同一所屬單位內調整前後順序
      const fromFac = prev[fromIdx].factory_scope || "ALL";
      const toFac = prev[toIdx].factory_scope || "ALL";
      const fromDept = prev[fromIdx].department_id || prev[fromIdx].department_name || "";
      const toDept = prev[toIdx].department_id || prev[toIdx].department_name || "";
      if (fromFac !== toFac || fromDept !== toDept) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      staffOrderDirtyRef.current = true;
      return next;
    });
  };

  const finishStaffDrag = async () => {
    if (!draggingStaffId) return;
    setDraggingStaffId(null);
    if (!staffOrderDirtyRef.current) return;
    staffOrderDirtyRef.current = false;
    setSavingOrder(true);
    try {
      // 依「單位順序 → 單位內排序」產生全公司一致的 sort_order
      const curStaff = latestStaffRef.current;
      const usedIds = new Set<string>();
      const orderedIds: string[] = [];
      for (const d of departments) {
        for (const m of curStaff) {
          if (m.department_id === d.id || (!m.department_id && m.department_name === d.name)) {
            if (!usedIds.has(m.id)) {
              usedIds.add(m.id);
              orderedIds.push(m.id);
            }
          }
        }
      }
      for (const m of curStaff) {
        if (!usedIds.has(m.id)) orderedIds.push(m.id);
      }
      await fetch("/api/admin/org", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: "staff_reorder", orderedIds }),
      });
      onOrgChanged();
    } finally {
      setSavingOrder(false);
    }
  };

  const toggleStaffActive = async (m: StaffMemberItem) => {
    const nextActive = !m.is_active;
    setStaff((prev) =>
      prev.map((x) => (x.id === m.id ? { ...x, is_active: nextActive } : x))
    );
    await fetch("/api/admin/org", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "staff", id: m.id, is_active: nextActive }),
    });
    onOrgChanged();
  };

  const handleSearchSku = async () => {
    const trimmed = skuQuery.trim();
    if (!trimmed) return;
    setSkuSearching(true);
    setSkuFeedback("");
    try {
      const res = await fetch(
        `/api/catalog?q=${encodeURIComponent(trimmed)}&pageSize=20&smartPrefix=true`,
        { cache: "no-store" }
      );
      const json = (await res.json()) as { items?: CatalogItem[] };
      setSkuResults(json.items ?? []);
    } finally {
      setSkuSearching(false);
    }
  };

  const executeSkuUpdate = async () => {
    if (!pickedSku) return;
    setSkuSaving(true);
    setSkuFeedback("");
    try {
      const res = await fetch("/api/admin/sku", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          current_sku: pickedSku.sku,
          new_sku: editSkuCode.trim(),
          nature: editSkuNature.trim(),
          attribute: editSkuAttribute.trim(),
          spec_summary: editSkuSpec.trim(),
          unit: editSkuUnit.trim(),
          is_disabled: editSkuDisabled,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; item?: CatalogItem };
      if (!res.ok || !json.ok) {
        setSkuFeedback(`修改失敗：${json.error || "未知錯誤"}`);
        return;
      }
      setSkuFeedback(
        `已更新產編：${json.item?.sku || editSkuCode}（${json.item?.nature || editSkuNature} / ${
          json.item?.attribute || editSkuAttribute
        }，關聯單據與查詢已同步）`
      );
      setPickedSku(null);
      setSkuResults([]);
      onOrgChanged();
    } catch {
      setSkuFeedback("連線失敗");
    } finally {
      setSkuSaving(false);
    }
  };

  const resetAddSkuForm = () => {
    setNewSkuCode("");
    setNewSkuNature("線槽");
    setNewSkuAttribute("直式主體");
    setNewSkuMaterial("鋁製");
    setNewSkuCategory("");
    setNewSkuFormType("");
    setNewSkuBodyStructure("");
    setNewSkuCoverOption("");
    setNewSkuRungSpacing("");
    setNewSkuW1("");
    setNewSkuH("");
    setNewSkuThick("");
    setNewSkuSurface("陽極處理");
    setNewSkuUnit("支");
    setNewSkuSupplier("");
    setNewSkuSpec("");
    setNewSkuError("");
  };

  const buildAutoSkuSpec = () => {
    const parts: string[] = [];
    if (newSkuMaterial.trim()) parts.push(newSkuMaterial.trim());
    const catText = newSkuCategory.trim() || (newSkuNature === "燈槽" ? "擠型線槽" : newSkuNature);
    if (catText) parts.push(catText);
    const dimText = [newSkuW1.trim(), newSkuH.trim()].filter(Boolean).join("×");
    if (dimText) parts.push(dimText);
    if (newSkuFormType.trim()) {
      const formWithSpacing =
        newSkuFormType.trim() === "直式" && newSkuRungSpacing.trim()
          ? `直式(間距${newSkuRungSpacing.trim()})`
          : newSkuFormType.trim();
      parts.push(formWithSpacing);
    }
    if (newSkuCoverOption === "單出蓋板") {
      parts.push("/ 蓋板");
    } else if (newSkuBodyStructure && newSkuBodyStructure !== "無") {
      parts.push(`/ ${newSkuBodyStructure}`);
    } else if (newSkuCoverOption === "附蓋板") {
      parts.push("附蓋板");
    }
    if (newSkuThick.trim()) parts.push(newSkuThick.trim());
    if (newSkuSurface && newSkuSurface !== "-") parts.push(newSkuSurface);
    setNewSkuSpec(parts.join(" ").trim());
  };

  const handleCreateSingleSku = async (continueNext: boolean) => {
    setNewSkuError("");
    if (!newSkuCode.trim()) {
      setNewSkuError("請填寫產品編號");
      return;
    }
    if (!newSkuSpec.trim()) {
      setNewSkuError("請填寫規格組合名稱（或點右上角「自動組合規格名稱」）");
      return;
    }
    setNewSkuSaving(true);
    try {
      const res = await fetch("/api/admin/sku", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sku: newSkuCode.trim(),
          nature: newSkuNature,
          attribute: newSkuAttribute,
          material: newSkuMaterial.trim(),
          product_category: newSkuCategory.trim(),
          form_type: newSkuFormType.trim(),
          body_structure: newSkuBodyStructure,
          cover_option: newSkuCoverOption,
          rung_spacing: newSkuRungSpacing,
          w1_label: newSkuW1.trim(),
          h_label: newSkuH.trim(),
          body_thickness: newSkuThick.trim(),
          surface_treatment: newSkuSurface,
          unit: newSkuUnit,
          default_supplier: newSkuSupplier.trim() || null,
          spec_summary: newSkuSpec.trim(),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; item?: CatalogItem };
      if (!res.ok || !json.ok) {
        setNewSkuError(json.error || "新增產編失敗");
        return;
      }
      const createdSku = json.item?.sku || newSkuCode.trim();
      setSkuFeedback(`已新增產編：${createdSku}（${newSkuSpec.trim()}）`);
      onOrgChanged();
      if (continueNext) {
        setNewSkuCode("");
        setNewSkuSpec("");
        setNewSkuError("");
      } else {
        setAddSkuOpen(false);
      }
    } catch {
      setNewSkuError("連線失敗，請稍後重試");
    } finally {
      setNewSkuSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      {migrationRequired && (
        <div className="flex items-start gap-2 rounded-xl border border-[var(--warning)] bg-amber-50/70 px-3.5 py-2.5 text-xs text-[var(--foreground)]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" />
          <span>
            目前為預設範本名單。請至 Supabase SQL Editor 執行{" "}
            <code className="rounded bg-[var(--secondary)] px-1 font-mono text-[11px]">
              004_stage4_tables.sql
            </code>{" "}
            後，即可自由新增／修改／刪除單位別、職位別與同事權限。
          </span>
        </div>
      )}

      {migration007Required && (
        <div className="flex items-start gap-2 rounded-xl border border-[var(--warning)] bg-amber-50/70 px-3.5 py-2.5 text-xs text-[var(--foreground)]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" />
          <span>
            請至 Supabase SQL Editor 執行{" "}
            <code className="rounded bg-[var(--secondary)] px-1 font-mono text-[11px]">
              007_staff_permissions_and_dispatch.sql
            </code>{" "}
            以啟用同事拖曳排序、廠區產線接單指派表與庫存／預扣／取貨細項權限。
          </span>
        </div>
      )}

      {sitesMigrationRequired && subTab === "org" && (
        <div className="flex items-start gap-2 rounded-xl border border-[var(--warning)] bg-amber-50/70 px-3.5 py-2.5 text-xs text-[var(--foreground)]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" />
          <span>
            請至 Supabase SQL Editor 執行{" "}
            <code className="rounded bg-[var(--secondary)] px-1 font-mono text-[11px]">
              008_dynamic_sites.sql
            </code>{" "}
            後，即可自由新增租賃廠房／倉庫並解除舊廠區限制。
          </span>
        </div>
      )}

      {/* 頂部書籤列（全 4 頁籤統一乾淨單排，各頁新增按鈕皆整合進卡片標題列） */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex items-center justify-between gap-2 shadow-sm md:shadow-none">
        <div className="inline-flex h-8 items-stretch flex-nowrap overflow-x-auto max-w-full rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 scrollbar-thin">
          <button
            type="button"
            onClick={() => setSubTab("staff")}
            className={`whitespace-nowrap shrink-0 inline-flex items-center rounded-md px-2.5 md:px-3 text-xs font-bold transition-colors ${
              subTab === "staff"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            同事與權限 ({staff.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("org")}
            className={`whitespace-nowrap shrink-0 inline-flex items-center rounded-md px-2.5 md:px-3 text-xs font-bold transition-colors ${
              subTab === "org"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            廠房與單位
          </button>
          <button
            type="button"
            onClick={() => setSubTab("suppliers")}
            className={`whitespace-nowrap shrink-0 inline-flex items-center rounded-md px-2.5 md:px-3 text-xs font-bold transition-colors ${
              subTab === "suppliers"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            協力廠名單 ({suppliers.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("sku")}
            className={`whitespace-nowrap shrink-0 inline-flex items-center rounded-md px-2.5 md:px-3 text-xs font-bold transition-colors ${
              subTab === "sku"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            產編修正
          </button>
          <button
            type="button"
            onClick={() => setSubTab("data")}
            className={`whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded-md px-2.5 md:px-3 text-xs font-bold transition-colors ${
              subTab === "data"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            資料管理
            {oldDataCount > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] font-bold ${
                  subTab === "data"
                    ? "bg-white/25 text-white"
                    : "bg-[var(--warning)] text-white"
                }`}
              >
                {oldDataCount}
              </span>
            )}
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setSubTab("test_reset")}
              className={`whitespace-nowrap shrink-0 inline-flex items-center rounded-md px-2.5 md:px-3 text-xs font-bold transition-colors ${
                subTab === "test_reset"
                  ? "bg-[var(--error)] text-white"
                  : "text-[var(--error)]/80 hover:bg-red-50 hover:text-[var(--error)]"
              }`}
            >
              測試清理
            </button>
          )}
        </div>
      </div>
      </div>

      {oldDataCount > 0 && subTab !== "data" && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--warning)] bg-amber-50/80 px-3.5 py-2 text-xs text-[var(--foreground)]">
          <span className="inline-flex items-center gap-1.5">
            <AlertCircle className="h-4 w-4 shrink-0 text-[var(--warning)]" />
            系統偵測到 <strong className="font-mono">{oldDataCount}</strong> 筆超過 3 年的已結案舊資料，可至「資料管理」備份並選年清理。
          </span>
          <button
            type="button"
            onClick={() => setSubTab("data")}
            className="whitespace-nowrap rounded-md border border-[var(--warning)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--warning)] hover:bg-amber-100/60"
          >
            前往資料管理
          </button>
        </div>
      )}

      {/* 分頁：廠房管理與所屬單位（整合為同一頁、比照所屬單位統一卡片標頭） */}
      {subTab === "org" && (
        loading ? (
          <div className="flex items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--card)] py-12 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            載入中...
          </div>
        ) : (
          <div className="space-y-3">
            {/* 區塊 1：廠房管理（+新增廠房整合於卡片標題列右側） */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
              <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-xs">
                <span className="font-bold text-[var(--foreground)]">
                  廠房管理 ({sites.filter((s) => s.is_active).length})
                </span>
                <button
                  type="button"
                  onClick={() => openSiteModal()}
                  className="whitespace-nowrap inline-flex items-center gap-1 rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary-foreground)]"
                >
                  <Plus className="h-3 w-3" />
                  新增廠房
                </button>
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full table-fixed text-left text-xs">
                  <colgroup>
                    <col className="w-[74px]" />
                    <col className="w-[88px]" />
                    <col className="w-[120px]" />
                    <col className="w-[96px]" />
                    <col className="w-[92px]" />
                    <col />
                    <col className="w-[124px]" />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]">
                      <th className="px-2 py-2 text-center font-semibold">順序</th>
                      <th className="px-3 py-2 font-semibold">代號</th>
                      <th className="px-3 py-2 font-semibold">顯示名稱</th>
                      <th className="px-3 py-2 font-semibold">場地類型</th>
                      <th className="px-3 py-2 text-right font-semibold">在庫料號數</th>
                      <th className="px-3 py-2 font-semibold">製作內容</th>
                      <th className="px-2 py-2 text-center font-semibold">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {sites.map((s, idx) => (
                      <tr key={s.code} className={s.is_active ? "" : "opacity-55"}>
                        <td className="px-2 py-2.5 text-center whitespace-nowrap space-x-0.5">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => void handleMoveSite(idx, -1)}
                            title="上移"
                            className="inline-flex items-center rounded border border-[var(--border)] bg-[var(--background)] p-1 disabled:opacity-25"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === sites.length - 1}
                            onClick={() => void handleMoveSite(idx, 1)}
                            title="下移"
                            className="inline-flex items-center rounded border border-[var(--border)] bg-[var(--background)] p-1 disabled:opacity-25"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-block rounded border px-2 py-0.5 font-mono text-[11px] font-bold ${
                              SITE_THEME_CLASSES[s.color_theme] || SITE_THEME_CLASSES.stone
                            }`}
                          >
                            {s.code}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-bold text-[var(--foreground)] truncate">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="truncate">{s.name}</span>
                            {s.is_default_accessory_site && (
                              <span className="shrink-0 rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-bold text-amber-800">
                                預設配件廠
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="rounded bg-[var(--secondary)] px-2 py-0.5 text-[11px] font-medium">
                            {s.site_type === "factory" ? "生產廠區" : "純倉庫"}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-semibold">
                          {siteStockCounts[s.code] ?? 0}
                        </td>
                        <td className="px-3 py-2.5 text-[11px]">
                          {s.site_type === "factory" ? (
                            <div className="flex flex-wrap gap-1">
                              {getSiteProductionLines(s).map((ln) => (
                                <span
                                  key={ln}
                                  className="rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--foreground)]"
                                >
                                  {ln}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="text-[var(--muted-foreground)]">純倉庫（僅庫存/調撥/預扣）</span>
                          )}
                        </td>
                        <td className="px-2 py-2.5 text-center whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() => openSiteModal(s)}
                            className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] hover:bg-[var(--secondary)]"
                          >
                            編輯
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleSiteActive(s)}
                            className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                          >
                            {s.is_active ? "停用" : "啟用"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="md:hidden divide-y divide-[var(--border)]">
                {sites.map((s, idx) => (
                  <div key={s.code} className={`p-3 space-y-1.5 text-xs ${s.is_active ? "" : "opacity-55"}`}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[11px] font-bold ${
                            SITE_THEME_CLASSES[s.color_theme] || SITE_THEME_CLASSES.stone
                          }`}
                        >
                          {s.code}
                        </span>
                        <span className="font-bold text-[var(--foreground)] truncate">{s.name}</span>
                        {s.is_default_accessory_site && (
                          <span className="shrink-0 rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-bold text-amber-800">
                            預設配件廠
                          </span>
                        )}
                        <span className="shrink-0 rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[10px]">
                          {s.site_type === "factory" ? "生產廠區" : "純倉庫"}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => void handleMoveSite(idx, -1)}
                          className="rounded border border-[var(--border)] bg-[var(--background)] p-1 disabled:opacity-25"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === sites.length - 1}
                          onClick={() => void handleMoveSite(idx, 1)}
                          className="rounded border border-[var(--border)] bg-[var(--background)] p-1 disabled:opacity-25"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openSiteModal(s)}
                          className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px]"
                        >
                          編輯
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleSiteActive(s)}
                          className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)]"
                        >
                          {s.is_active ? "停用" : "啟用"}
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted-foreground)]">
                      <div className="flex flex-wrap items-center gap-1 min-w-0">
                        {s.site_type === "factory" ? (
                          getSiteProductionLines(s).map((ln) => (
                            <span
                              key={ln}
                              className="rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--foreground)]"
                            >
                              {ln}
                            </span>
                          ))
                        ) : (
                          <span>純倉庫・庫存/調撥/預扣</span>
                        )}
                      </div>
                      <span className="shrink-0 font-mono">在庫 {siteStockCounts[s.code] ?? 0}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 區塊 2：所屬單位 */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
              <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-xs">
                <span className="font-bold text-[var(--foreground)]">
                  所屬單位 ({departments.length})
                </span>
                <button
                  type="button"
                  onClick={() => openDictModal("department")}
                  className="whitespace-nowrap inline-flex items-center gap-1 rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary-foreground)]"
                >
                  <Plus className="h-3 w-3" />
                  新增單位
                </button>
              </div>
              <table className="w-full table-fixed text-left text-xs">
                <colgroup>
                  <col className="w-[74px]" />
                  <col />
                  <col className="w-[116px]" />
                </colgroup>
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]">
                    <th className="px-2 py-2 text-center font-semibold">順序</th>
                    <th className="px-3 py-2 font-semibold">單位名稱</th>
                    <th className="px-2 py-2 text-center font-semibold">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {departments.map((d, idx) => (
                    <tr key={d.id}>
                      <td className="px-2 py-2 text-center whitespace-nowrap space-x-0.5">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => void handleMoveDict("department", idx, -1)}
                          title="上移"
                          className="inline-flex items-center rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--foreground)] hover:bg-[var(--secondary)] disabled:opacity-25"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === departments.length - 1}
                          onClick={() => void handleMoveDict("department", idx, 1)}
                          title="下移"
                          className="inline-flex items-center rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--foreground)] hover:bg-[var(--secondary)] disabled:opacity-25"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                      </td>
                      <td className="px-3 py-2 font-bold text-[var(--foreground)] truncate">
                        {d.name}
                      </td>
                      <td className="px-2 py-2 text-center whitespace-nowrap space-x-1">
                        <button
                          type="button"
                          onClick={() => openDictModal("department", d)}
                          className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] hover:bg-[var(--secondary)]"
                        >
                          修改
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setDeleteTarget({ kind: "department", id: d.id, name: d.name })
                          }
                          className="inline-flex items-center rounded border border-[var(--error)]/50 bg-[var(--background)] px-1.5 py-0.5 text-[11px] text-[var(--error)] hover:bg-red-50"
                          title="刪除單位"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* 職位管理（所屬職位，供外車缺貨自動通聯「生管課長」等角色動態連動） */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-xs">
                <div className="min-w-0">
                  <span className="font-bold">所屬職位 ({jobTitles.length})</span>
                  <span className="hidden sm:inline ml-2 text-[11px] text-[var(--muted-foreground)]">
                    可自由增減職位（例：生管課長、廠務組長、行政、外務）
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => openDictModal("job_title")}
                  className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary-foreground)]"
                >
                  <Plus className="h-3 w-3" />
                  新增職位
                </button>
              </div>
              {jobTitles.length === 0 ? (
                <div className="py-5 text-center text-xs text-[var(--muted-foreground)]">
                  尚無職位設定，請點右上角「+ 新增職位」建立（如：生管課長）
                </div>
              ) : (
                <table className="w-full table-fixed text-left text-xs">
                  <colgroup>
                    <col className="w-[74px]" />
                    <col />
                    <col className="w-[104px]" />
                  </colgroup>
                  <tbody className="divide-y divide-[var(--border)]">
                    {jobTitles.map((jt, idx) => (
                      <tr key={jt.id}>
                        <td className="px-2 py-2 whitespace-nowrap space-x-0.5">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => void handleMoveDict("job_title", idx, -1)}
                            title="上移"
                            className="inline-flex items-center rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--foreground)] hover:bg-[var(--secondary)] disabled:opacity-25"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === jobTitles.length - 1}
                            onClick={() => void handleMoveDict("job_title", idx, 1)}
                            title="下移"
                            className="inline-flex items-center rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--foreground)] hover:bg-[var(--secondary)] disabled:opacity-25"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                        </td>
                        <td className="px-3 py-2 font-bold text-[var(--foreground)] truncate">
                          {jt.name}
                        </td>
                        <td className="px-2 py-2 text-center whitespace-nowrap space-x-1">
                          <button
                            type="button"
                            onClick={() => openDictModal("job_title", jt)}
                            className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] hover:bg-[var(--secondary)]"
                          >
                            修改
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setDeleteTarget({ kind: "job_title", id: jt.id, name: jt.name })
                            }
                            className="inline-flex items-center rounded border border-[var(--error)]/50 bg-[var(--background)] px-1.5 py-0.5 text-[11px] text-[var(--error)] hover:bg-red-50"
                            title="刪除職位"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )
      )}

      {/* 分頁 2：同事與權限（廠區×產線指派預設收合 ＋ 整公司大介面內分各單位可折疊清單） */}
      {subTab === "staff" && (
        <div className="space-y-3">
          {/* 廠區 × 產線接單指派表（預設收合，點標題列展開設定） */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
            <button
              type="button"
              onClick={() => setDispatchOpen((v) => !v)}
              className="w-full flex items-center justify-between gap-2 bg-[var(--secondary)] px-3.5 py-2.5 text-left text-xs hover:bg-[var(--sidebar)] transition-colors"
            >
              <div className="min-w-0">
                <span className="font-bold text-[var(--foreground)]">
                  廠區 × 產線接單指派
                </span>
                <span className="hidden sm:inline ml-2 text-[11px] text-[var(--muted-foreground)]">
                  輪調廠區直接換人即可，未指派則具接單權限皆可接
                </span>
              </div>
              <div className="shrink-0 flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                <span>
                  {activeAssignedLineCount > 0 ? `已指派 ${activeAssignedLineCount} 條` : "展開設定"}
                </span>
                {dispatchOpen ? (
                  <ChevronDown className="h-4 w-4" />
                ) : (
                  <ChevronRight className="h-4 w-4" />
                )}
              </div>
            </button>

            {dispatchOpen && (
              <div className="border-t border-[var(--border)] divide-y divide-[var(--border)] p-3 space-y-2.5 text-xs">
                {sites
                  .filter((s) => s.is_active && s.site_type === "factory")
                  .map((factorySite) => {
                    const factory = factorySite.code;
                    const facLines = getSiteProductionLines(factorySite);
                    const linesToRender = facLines.length > 0 ? facLines : DISPATCH_LINES;
                    return (
                      <div key={factory} className="pt-2.5 first:pt-0 space-y-1.5">
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded border px-2 py-0.5 font-mono text-[11px] font-bold ${
                              SITE_THEME_CLASSES[factorySite.color_theme] || SITE_THEME_CLASSES.stone
                            }`}
                          >
                            {factorySite.name}
                          </span>
                          <span className="text-[10px] text-[var(--muted-foreground)]">
                            製作：{linesToRender.join("・")}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                          {linesToRender.map((line) => {
                            const assigned = getDispatchAssignees(factory, line);
                            const candidates = staff.filter(
                              (s) => s.is_active && !assigned.includes(s.display_name)
                            );
                            return (
                              <div
                                key={`${factory}-${line}`}
                                className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-2 space-y-1.5"
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span className="font-bold text-[var(--foreground)]">{line}</span>
                                  <select
                                    value=""
                                    onChange={(e) => {
                                      const name = e.target.value;
                                      if (!name) return;
                                      void updateDispatchAssignees(factory, line, [...assigned, name]);
                                    }}
                                    className="max-w-[110px] rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[11px] text-[var(--foreground)]"
                                  >
                                    <option value="">+ 指派</option>
                                    {candidates.map((c) => (
                                      <option key={c.id} value={c.display_name}>
                                        {c.display_name}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <div className="flex flex-wrap gap-1 min-h-[22px]">
                                  {assigned.length === 0 ? (
                                    <span className="text-[10px] text-[var(--muted-foreground)]">
                                      不限（具接單權限皆可）
                                    </span>
                                  ) : (
                                    assigned.map((name) => (
                                      <span
                                        key={name}
                                        className="inline-flex items-center gap-1 rounded-full border border-[var(--primary)]/40 bg-[var(--site-js1-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--site-js1-text)]"
                                      >
                                        <span>{name}</span>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void updateDispatchAssignees(
                                              factory,
                                              line,
                                              assigned.filter((x) => x !== name)
                                            )
                                          }
                                          aria-label={`移除 ${name}`}
                                          className="hover:text-[var(--error)]"
                                        >
                                          <X className="h-2.5 w-2.5" />
                                        </button>
                                      </span>
                                    ))
                                  )}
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

          {/* 整公司大介面：內分各所屬單位可縮放小介面（+新增同事整合於大卡片標題列） */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-bold text-[var(--foreground)] truncate">
                  同事名單與權限 ({staff.length})
                </span>
                {savingOrder && (
                  <span className="text-[10px] text-[var(--primary)]">儲存順序中...</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {staffBySiteGroups.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleAllSites}
                    className="whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px] font-medium text-[var(--foreground)] hover:bg-[var(--background)]"
                  >
                    {allSitesCollapsed ? "全部展開" : "全部收合"}
                  </button>
                )}
                <button
                  type="button"
                  disabled={forceLogoutBusy}
                  onClick={() => setForceLogoutConfirmOpen(true)}
                  title="立即作廢所有同事與協力廠的登入狀態，踢回登入畫面"
                  className="whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--error)]/55 bg-[var(--card)] px-2 py-1 text-[11px] font-semibold text-[var(--error)] hover:bg-red-50 disabled:opacity-40"
                >
                  <LogOut className="h-3 w-3" />
                  全員登出
                </button>
                <button
                  type="button"
                  onClick={() => openStaffModal()}
                  className="whitespace-nowrap inline-flex items-center gap-1 rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary-foreground)]"
                >
                  <Plus className="h-3 w-3" />
                  新增同事
                </button>
              </div>
            </div>

            {batchTargetSite && (
              <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--primary)]/35 bg-[var(--site-js1-bg)] px-3.5 py-2 text-xs shadow-sm">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-bold text-[var(--site-js1-text)]">
                    批次移入「{batchTargetSite.name}」
                  </span>
                  <span className="text-[11px] text-[var(--foreground)]">
                    請勾選下方其他區塊同仁左側方框（已選{" "}
                    <strong className="font-mono text-[var(--primary)]">
                      {batchSelectedIds.length}
                    </strong>{" "}
                    人）
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={batchMoving}
                    onClick={cancelBatchMove}
                    className="whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-medium text-[var(--foreground)] hover:bg-[var(--background)]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={batchMoving || batchSelectedIds.length === 0}
                    onClick={() => void handleConfirmBatchMove()}
                    className="whitespace-nowrap inline-flex items-center gap-1 rounded-md bg-[var(--primary)] px-3 py-1 text-[11px] font-bold text-[var(--primary-foreground)] disabled:opacity-40"
                  >
                    {batchMoving ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Check className="h-3 w-3" />
                    )}
                    確認移入 {batchTargetSite.name} ({batchSelectedIds.length})
                  </button>
                </div>
              </div>
            )}

            {loading ? (
              <div className="flex items-center justify-center py-12 text-xs text-[var(--muted-foreground)]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                載入中...
              </div>
            ) : (
              <div className="p-2.5 md:p-3 space-y-3">
                {staffBySiteGroups.map((siteGroup) => {
                  const isSiteCollapsed = Boolean(collapsedSites[siteGroup.key]);
                  const isDraggingThisSite =
                    siteGroup.draggable && draggingSiteCode === siteGroup.key;
                  const isBatchTarget =
                    Boolean(batchTargetSite) && batchTargetSite?.code === siteGroup.key;
                  const canPickInThisGroup =
                    Boolean(batchTargetSite) && batchTargetSite?.code !== siteGroup.key;
                  return (
                    <div
                      key={siteGroup.key}
                      data-site-drag-code={siteGroup.draggable ? siteGroup.key : undefined}
                      className={`rounded-xl border-2 overflow-hidden transition-colors ${
                        isDraggingThisSite || isBatchTarget
                          ? "border-[var(--primary)] bg-[var(--site-js1-bg)]/40 ring-1 ring-[var(--primary)]"
                          : "border-[var(--border)] bg-[var(--background)]"
                      }`}
                    >
                      {/* 中間層（廠房別）：左邊可拖曳上下位置 ＋ 右邊批次移入與展開／縮小 */}
                      <div className="flex items-center justify-between gap-2 bg-[var(--secondary)] px-2.5 py-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          {siteGroup.draggable ? (
                            <button
                              type="button"
                              onPointerDown={(e) => startSiteDrag(siteGroup.key, e)}
                              onPointerMove={moveSiteDrag}
                              onPointerUp={() => void finishSiteDrag()}
                              onPointerCancel={() => void finishSiteDrag()}
                              style={{ touchAction: "none" }}
                              title="按住上下拖曳廠房位置"
                              aria-label="按住上下拖曳廠房位置"
                              className="inline-flex shrink-0 cursor-grab active:cursor-grabbing items-center justify-center rounded border border-[var(--border)] bg-[var(--card)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                            >
                              <GripVertical className="h-3.5 w-3.5" />
                            </button>
                          ) : (
                            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-dashed border-[var(--border)] text-[var(--muted-foreground)]">
                              <Building2 className="h-3.5 w-3.5" />
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedSites((prev) => ({
                                ...prev,
                                [siteGroup.key]: !prev[siteGroup.key],
                              }))
                            }
                            className="flex items-center gap-2 min-w-0 flex-1 text-left"
                          >
                            {siteGroup.site ? (
                              <span
                                className={`shrink-0 rounded border px-2 py-0.5 font-mono text-[11px] font-bold ${
                                  SITE_THEME_CLASSES[siteGroup.site.color_theme] ||
                                  SITE_THEME_CLASSES.stone
                                }`}
                              >
                                {siteGroup.name}
                              </span>
                            ) : (
                              <span className="font-bold text-[var(--foreground)]">
                                {siteGroup.name}
                              </span>
                            )}
                            <span className="font-mono text-[11px] font-semibold text-[var(--muted-foreground)]">
                              ({siteGroup.members.length} 人)
                            </span>
                            {!siteGroup.site && !batchTargetSite && (
                              <span className="hidden sm:inline text-[10px] text-[var(--muted-foreground)]">
                                可點上方廠房「批次移入」快速勾選歸類
                              </span>
                            )}
                          </button>
                        </div>
                        <div className="shrink-0 flex items-center gap-1.5">
                          {siteGroup.site && (
                            isBatchTarget ? (
                              <>
                                <button
                                  type="button"
                                  disabled={batchMoving || batchSelectedIds.length === 0}
                                  onClick={() => void handleConfirmBatchMove()}
                                  className="whitespace-nowrap inline-flex items-center gap-1 rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-bold text-[var(--primary-foreground)] disabled:opacity-40"
                                >
                                  <Check className="h-3 w-3" />
                                  確認移入 ({batchSelectedIds.length})
                                </button>
                                <button
                                  type="button"
                                  disabled={batchMoving}
                                  onClick={cancelBatchMove}
                                  className="whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px] font-medium text-[var(--foreground)] hover:bg-[var(--background)]"
                                >
                                  取消
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  startBatchMoveToSite(siteGroup.site!.code, siteGroup.name)
                                }
                                className="whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--primary)]/50 bg-[var(--card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary)] hover:bg-[var(--site-js1-bg)]"
                              >
                                批次移入
                              </button>
                            )
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedSites((prev) => ({
                                ...prev,
                                [siteGroup.key]: !prev[siteGroup.key],
                              }))
                            }
                            aria-label={isSiteCollapsed ? "展開廠房" : "收合廠房"}
                            className="shrink-0 inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px] font-medium text-[var(--foreground)] hover:bg-[var(--background)]"
                          >
                            <span className="hidden sm:inline">
                              {isSiteCollapsed ? "展開" : "縮小"}
                            </span>
                            {isSiteCollapsed ? (
                              <ChevronRight className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      {/* 下層：該廠房內的所屬單位折疊清單 */}
                      {!isSiteCollapsed && (
                        <div className="border-t border-[var(--border)] p-2 md:p-2.5 space-y-2 bg-[var(--background)]">
                          {siteGroup.deptGroups.length === 0 ? (
                            <div className="rounded-lg border border-dashed border-[var(--border)] bg-[var(--card)] py-4 text-center text-[11px] text-[var(--muted-foreground)]">
                              此廠房尚無指派同事
                            </div>
                          ) : (
                            siteGroup.deptGroups.map((deptGroup) => {
                              const deptCollapseKey = `${siteGroup.key}::${deptGroup.key}`;
                              const isCollapsed = Boolean(collapsedDepts[deptCollapseKey]);
                              const deptMemberIds = deptGroup.members.map((m) => m.id);
                              const allDeptSelected =
                                canPickInThisGroup &&
                                deptMemberIds.length > 0 &&
                                deptMemberIds.every((id) => batchSelectedIds.includes(id));
                              return (
                                <div
                                  key={deptCollapseKey}
                                  className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden"
                                >
                                  <div className="flex items-center justify-between gap-2 bg-[var(--secondary)]/65 px-3 py-2 text-xs">
                                    <div className="flex items-center gap-2 min-w-0 flex-1">
                                      {canPickInThisGroup && (
                                        <input
                                          type="checkbox"
                                          checked={allDeptSelected}
                                          onChange={() => toggleBatchDept(deptMemberIds)}
                                          aria-label={`全選 ${deptGroup.name}`}
                                          className="h-4 w-4 shrink-0 accent-[var(--primary)] cursor-pointer"
                                        />
                                      )}
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setCollapsedDepts((prev) => ({
                                            ...prev,
                                            [deptCollapseKey]: !prev[deptCollapseKey],
                                          }))
                                        }
                                        className="flex-1 text-left font-bold text-[var(--foreground)] truncate"
                                      >
                                        {deptGroup.name} ({deptGroup.members.length})
                                      </button>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setCollapsedDepts((prev) => ({
                                          ...prev,
                                          [deptCollapseKey]: !prev[deptCollapseKey],
                                        }))
                                      }
                                      className="flex items-center gap-2 shrink-0 text-[10px] text-[var(--muted-foreground)]"
                                    >
                                      {canPickInThisGroup ? (
                                        <span className="text-[var(--primary)] font-semibold">
                                          勾選移入 {batchTargetSite?.name}
                                        </span>
                                      ) : (
                                        <span className="hidden sm:inline">按住 ⠿ 拖曳單位內順序</span>
                                      )}
                                      {isCollapsed ? (
                                        <ChevronRight className="h-4 w-4" />
                                      ) : (
                                        <ChevronDown className="h-4 w-4" />
                                      )}
                                    </button>
                                  </div>

                                  {!isCollapsed && (
                                    <>
                                      {/* 電腦／平板表格 */}
                                      <div className="hidden md:block border-t border-[var(--border)] bg-[var(--card)] overflow-x-auto">
                                        <table className="w-full table-fixed text-left text-xs">
                                          <colgroup>
                                            <col className="w-[42px]" />
                                            <col className="w-[170px]" />
                                            <col />
                                            <col className="w-[120px]" />
                                          </colgroup>
                                          <thead>
                                            <tr className="border-b border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]">
                                              <th className="px-2 py-1.5 text-center font-semibold">
                                                {canPickInThisGroup ? "選" : "序"}
                                              </th>
                                              <th className="px-3 py-1.5 font-semibold">姓名 / 職位</th>
                                              <th className="px-3 py-1.5 font-semibold">操作權限</th>
                                              <th className="px-2 py-1.5 text-center font-semibold">操作</th>
                                            </tr>
                                          </thead>
                                          <tbody className="divide-y divide-[var(--border)]">
                                            {deptGroup.members.map((m) => {
                                              const isChecked = batchSelectedIds.includes(m.id);
                                              const badges =
                                                m.display_name.trim() === "陳明義"
                                                  ? []
                                                  : getStaffDisplayBadges(m);
                                              const showNoPwdWarn =
                                                m.is_active &&
                                                !m.has_password &&
                                                m.display_name.trim() !== "靖聖金屬" &&
                                                (m.display_name.trim() === "陳明義" ||
                                                  badges.length > 0);
                                              return (
                                                <tr
                                                  key={m.id}
                                                  data-staff-drag-id={m.id}
                                                  onClick={
                                                    canPickInThisGroup
                                                      ? () => toggleBatchStaff(m.id)
                                                      : undefined
                                                  }
                                                  className={`transition-colors ${
                                                    canPickInThisGroup ? "cursor-pointer" : ""
                                                  } ${
                                                    draggingStaffId === m.id || isChecked
                                                      ? "bg-[var(--site-js1-bg)] ring-1 ring-inset ring-[var(--primary)]"
                                                      : canPickInThisGroup
                                                      ? "hover:bg-[var(--secondary)]/45"
                                                      : ""
                                                  } ${m.is_active ? "" : "opacity-55"}`}
                                                >
                                                  <td
                                                    className="px-2 py-2 text-center"
                                                    onClick={(e) => {
                                                      if (canPickInThisGroup) e.stopPropagation();
                                                    }}
                                                  >
                                                    {canPickInThisGroup ? (
                                                      <input
                                                        type="checkbox"
                                                        checked={isChecked}
                                                        onChange={() => toggleBatchStaff(m.id)}
                                                        aria-label={`勾選 ${m.display_name}`}
                                                        className="h-4 w-4 accent-[var(--primary)] cursor-pointer align-middle"
                                                      />
                                                    ) : (
                                                      <button
                                                        type="button"
                                                        onPointerDown={(e) => startStaffDrag(m.id, e)}
                                                        onPointerMove={moveStaffDrag}
                                                        onPointerUp={() => void finishStaffDrag()}
                                                        onPointerCancel={() => void finishStaffDrag()}
                                                        style={{ touchAction: "none" }}
                                                        title="按住上下拖曳排序"
                                                        className="inline-flex cursor-grab active:cursor-grabbing items-center justify-center rounded p-1 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)]"
                                                      >
                                                        <GripVertical className="h-4 w-4" />
                                                      </button>
                                                    )}
                                                  </td>
                                                  <td className="px-3 py-2 font-bold text-[var(--foreground)] truncate">
                                                    <span>{m.display_name}</span>
                                                    {m.job_title && (
                                                      <span className="ml-1.5 inline-block rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0 text-[10px] font-medium text-[var(--muted-foreground)]">
                                                        {m.job_title}
                                                      </span>
                                                    )}
                                                    {showNoPwdWarn && (
                                                      <span
                                                        title="此帳號已開通權限但尚未設定登入密碼"
                                                        className="ml-1 inline-block rounded border border-amber-400/80 bg-amber-50 px-1.5 py-0 text-[10px] font-semibold text-amber-800"
                                                      >
                                                        未設密碼
                                                      </span>
                                                    )}
                                                  </td>
                                                  <td className="px-3 py-2">
                                                    {m.display_name.trim() === "陳明義" ? (
                                                      <div className="flex flex-wrap gap-1">
                                                        <span className="rounded bg-[var(--primary)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--primary-foreground)]">
                                                          最高權限（全開放）
                                                        </span>
                                                        {m.can_confirm_mo && (
                                                          <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--foreground)]">
                                                            組長接單
                                                          </span>
                                                        )}
                                                      </div>
                                                    ) : (
                                                      <div className="flex flex-wrap gap-1">
                                                        {badges.length === 0 ? (
                                                          <span className="text-[11px] text-[var(--muted-foreground)]">
                                                            全部關閉（無權限）
                                                          </span>
                                                        ) : (
                                                          badges.map((b) => (
                                                            <span
                                                              key={b.key}
                                                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                                                b.highlight
                                                                  ? "border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)] font-semibold"
                                                                  : "bg-[var(--secondary)] text-[var(--foreground)]"
                                                              }`}
                                                            >
                                                              {b.label}
                                                            </span>
                                                          ))
                                                        )}
                                                      </div>
                                                    )}
                                                  </td>
                                                  <td
                                                    className="px-2 py-2 text-center whitespace-nowrap space-x-1.5"
                                                    onClick={(e) => {
                                                      if (canPickInThisGroup) e.stopPropagation();
                                                    }}
                                                  >
                                                    <button
                                                      type="button"
                                                      onClick={() => openStaffModal(m)}
                                                      className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] hover:bg-[var(--secondary)]"
                                                    >
                                                      編輯
                                                    </button>
                                                    <button
                                                      type="button"
                                                      onClick={() => void toggleStaffActive(m)}
                                                      className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] hover:bg-[var(--secondary)]"
                                                    >
                                                      {m.is_active ? "停用" : "啟用"}
                                                    </button>
                                                  </td>
                                                </tr>
                                              );
                                            })}
                                          </tbody>
                                        </table>
                                      </div>

                                      {/* 手機直向單位內卡片清單 */}
                                      <div className="md:hidden border-t border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)]">
                                        {deptGroup.members.map((m) => {
                                          const activeBadges = getStaffDisplayBadges(m);
                                          const isChecked = batchSelectedIds.includes(m.id);
                                          const showNoPwdWarn =
                                            m.is_active &&
                                            !m.has_password &&
                                            m.display_name.trim() !== "靖聖金屬" &&
                                            (m.display_name.trim() === "陳明義" ||
                                              activeBadges.length > 0);
                                          return (
                                            <div
                                              key={m.id}
                                              data-staff-drag-id={m.id}
                                              onClick={
                                                canPickInThisGroup
                                                  ? () => toggleBatchStaff(m.id)
                                                  : undefined
                                              }
                                              className={`flex items-start gap-2 p-2.5 text-xs transition-colors ${
                                                canPickInThisGroup ? "cursor-pointer" : ""
                                              } ${
                                                draggingStaffId === m.id || isChecked
                                                  ? "bg-[var(--site-js1-bg)] ring-1 ring-inset ring-[var(--primary)]"
                                                  : ""
                                              } ${m.is_active ? "" : "opacity-55"}`}
                                            >
                                              {canPickInThisGroup ? (
                                                <input
                                                  type="checkbox"
                                                  checked={isChecked}
                                                  onClick={(e) => e.stopPropagation()}
                                                  onChange={() => toggleBatchStaff(m.id)}
                                                  aria-label={`勾選 ${m.display_name}`}
                                                  className="mt-1 h-4 w-4 shrink-0 accent-[var(--primary)] cursor-pointer"
                                                />
                                              ) : (
                                                <button
                                                  type="button"
                                                  onPointerDown={(e) => startStaffDrag(m.id, e)}
                                                  onPointerMove={moveStaffDrag}
                                                  onPointerUp={() => void finishStaffDrag()}
                                                  onPointerCancel={() => void finishStaffDrag()}
                                                  style={{ touchAction: "none" }}
                                                  aria-label="按住上下拖曳排序"
                                                  className="mt-0.5 inline-flex shrink-0 cursor-grab active:cursor-grabbing items-center justify-center rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--muted-foreground)]"
                                                >
                                                  <GripVertical className="h-3.5 w-3.5" />
                                                </button>
                                              )}
                                              <div className="min-w-0 flex-1 space-y-1.5">
                                                <div className="flex items-center justify-between gap-2">
                                                  <span className="font-bold text-[var(--foreground)] truncate">
                                                    {m.display_name}
                                                    {m.job_title && (
                                                      <span className="ml-1.5 inline-block rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0 text-[10px] font-medium text-[var(--muted-foreground)]">
                                                        {m.job_title}
                                                      </span>
                                                    )}
                                                    {showNoPwdWarn && (
                                                      <span className="ml-1 inline-block rounded border border-amber-400/80 bg-amber-50 px-1.5 py-0 text-[10px] font-semibold text-amber-800">
                                                        未設密碼
                                                      </span>
                                                    )}
                                                  </span>
                                                  <div
                                                    className="flex items-center gap-1 shrink-0"
                                                    onClick={(e) => {
                                                      if (canPickInThisGroup) e.stopPropagation();
                                                    }}
                                                  >
                                                    <button
                                                      type="button"
                                                      onClick={() => openStaffModal(m)}
                                                      className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px]"
                                                    >
                                                      編輯
                                                    </button>
                                                    <button
                                                      type="button"
                                                      onClick={() => void toggleStaffActive(m)}
                                                      className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)]"
                                                    >
                                                      {m.is_active ? "停用" : "啟用"}
                                                    </button>
                                                  </div>
                                                </div>
                                                <div className="flex flex-wrap gap-1">
                                                  {m.display_name.trim() === "陳明義" ? (
                                                    <>
                                                      <span className="rounded bg-[var(--primary)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--primary-foreground)]">
                                                        最高權限（全開放）
                                                      </span>
                                                      {m.can_confirm_mo && (
                                                        <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--foreground)]">
                                                          組長接單
                                                        </span>
                                                      )}
                                                    </>
                                                  ) : activeBadges.length === 0 ? (
                                                    <span className="text-[10px] text-[var(--muted-foreground)]">
                                                      全部關閉（無權限）
                                                    </span>
                                                  ) : (
                                                    activeBadges.map((b) => (
                                                      <span
                                                        key={b.key}
                                                        className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                                          b.highlight
                                                            ? "border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)] font-semibold"
                                                            : "bg-[var(--secondary)] text-[var(--foreground)]"
                                                        }`}
                                                      >
                                                        {b.label}
                                                      </span>
                                                    ))
                                                  )}
                                                </div>
                                              </div>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </>
                                  )}
                                </div>
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 分頁 3：產編匯出／批次匯入與單筆修正工具 */}
      {subTab === "sku" && (
        <div className="space-y-3">
        <CatalogBatchTools onUpdated={onOrgChanged} />
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="font-bold text-[var(--foreground)]">單筆產編快速修正／追加</div>
            <button
              type="button"
              onClick={() => {
                resetAddSkuForm();
                setAddSkuOpen(true);
              }}
              className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-bold text-[var(--primary-foreground)] hover:opacity-90"
            >
              <Plus className="h-3.5 w-3.5" />
              單筆追加產編
            </button>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <input
                type="text"
                value={skuQuery}
                onChange={(e) => setSkuQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSearchSku();
                }}
                placeholder="搜尋編號或規格"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-1.5 pl-8 pr-3 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => void handleSearchSku()}
              className="whitespace-nowrap rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
            >
              {skuSearching ? "搜尋中..." : "查詢"}
            </button>
          </div>

          {skuFeedback && (
            <div className="rounded-lg border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-3 py-2 font-semibold text-[var(--success)]">
              {skuFeedback}
            </div>
          )}

          {skuResults.length > 0 && !pickedSku && (
            <div className="max-h-64 overflow-y-auto rounded-lg border border-[var(--border)] divide-y divide-[var(--border)]">
              {skuResults.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setPickedSku(item);
                    setEditSkuCode(item.sku);
                    setEditSkuNature(item.nature || "其他");
                    setEditSkuAttribute(item.attribute || "其他");
                    setEditSkuSpec(item.spec_summary);
                    setEditSkuUnit(item.unit || "支");
                    setEditSkuDisabled(item.is_disabled);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left hover:bg-[var(--secondary)]/60"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono font-bold">{item.sku}</span>
                      <span className="rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0 text-[10px] font-medium text-[var(--foreground)]">
                        {item.nature || "其他"}
                      </span>
                      <span className="text-[10.5px] text-[var(--muted-foreground)]">
                        {item.attribute || "其他"}
                      </span>
                    </div>
                    <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                      {item.spec_summary}
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-[var(--muted-foreground)]">
                    {item.unit}
                  </span>
                </button>
              ))}
            </div>
          )}

          {pickedSku && (
            <div className="rounded-xl border border-[var(--primary)] bg-[var(--background)] p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-bold">修改產編：{pickedSku.sku}</span>
                <button
                  type="button"
                  onClick={() => setPickedSku(null)}
                  className="text-[11px] text-[var(--muted-foreground)] hover:underline"
                >
                  重選
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="col-span-2 sm:col-span-1">
                  <label className="mb-1 block font-semibold">產品編號</label>
                  <input
                    type="text"
                    value={editSkuCode}
                    onChange={(e) => setEditSkuCode(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold">性質</label>
                  <select
                    value={editSkuNature}
                    onChange={(e) => setEditSkuNature(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-xs"
                  >
                    {SKU_NATURE_OPTIONS.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                    {editSkuNature && !SKU_NATURE_OPTIONS.includes(editSkuNature) && (
                      <option value={editSkuNature}>{editSkuNature}</option>
                    )}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-semibold">屬性</label>
                  <select
                    value={editSkuAttribute}
                    onChange={(e) => setEditSkuAttribute(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-xs"
                  >
                    {SKU_ATTRIBUTE_OPTIONS.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                    {editSkuAttribute && !SKU_ATTRIBUTE_OPTIONS.includes(editSkuAttribute) && (
                      <option value={editSkuAttribute}>{editSkuAttribute}</option>
                    )}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-semibold">單位</label>
                  <select
                    value={editSkuUnit}
                    onChange={(e) => setEditSkuUnit(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-xs"
                  >
                    {SKU_UNIT_OPTIONS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                    {editSkuUnit && !SKU_UNIT_OPTIONS.includes(editSkuUnit) && (
                      <option value={editSkuUnit}>{editSkuUnit}</option>
                    )}
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block font-semibold">規格組合名稱</label>
                <input
                  type="text"
                  value={editSkuSpec}
                  onChange={(e) => setEditSkuSpec(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 py-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editSkuDisabled}
                    onChange={(e) => setEditSkuDisabled(e.target.checked)}
                  />
                  <span>停用此料號</span>
                </label>
                <button
                  type="button"
                  disabled={skuSaving}
                  onClick={() => setSkuConfirmOpen(true)}
                  className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
                >
                  <Check className="h-3.5 w-3.5" />
                  確認修改
                </button>
              </div>
            </div>
          )}
        </div>
        </div>
      )}

      {/* 分頁 5：資料管理（帳務 Excel 備份匯出、滿 3 年舊資料清理、系統操作稽核紀錄） */}
      {subTab === "data" && (
        <DataManagementPanel
          refreshSignal={refreshSignal}
          onOldCountLoaded={setOldDataCount}
        />
      )}

      {/* 分頁 6：測試資料清理（僅最高管理者陳明義可見，不觸碰主檔、設定與半年度盤點） */}
      {subTab === "test_reset" && isAdmin && (
        <TestResetPanel
          refreshSignal={refreshSignal}
          onResetDone={() => {
            onOrgChanged();
            onTestResetDone?.();
          }}
        />
      )}

      {/* 單位 / 職位 新增與修改彈窗 */}
      <SafeFormModal
        open={dictModalOpen}
        title={
          dictKind === "department"
            ? editingDict
              ? "修改所屬單位"
              : "新增所屬單位"
            : editingDict
            ? "修改職位別"
            : "新增職位別"
        }
        isDirty={isDictDirty}
        onClose={() => setDictModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setDictModalOpen(false)}
              className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={dictSaving || !dictName.trim()}
              onClick={() => void handleSaveDict()}
              className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {dictSaving && <Loader2 className="h-3 w-3 animate-spin" />}
              儲存
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block font-semibold">
              {dictKind === "department" ? "單位名稱" : "職位名稱"}
            </label>
            <input
              type="text"
              value={dictName}
              onChange={(e) => setDictName(e.target.value)}
              placeholder={
                dictKind === "department" ? "例：生管課、JS1廠務" : "例：課長、組長、廠務"
              }
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>
          {dictError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {dictError}
            </div>
          )}
        </div>
      </SafeFormModal>

      {/* 同事與權限彈窗 */}
      <SafeFormModal
        open={staffModalOpen}
        title={editingStaff ? "編輯同事權限" : "新增同事"}
        isDirty={isStaffDirty}
        onClose={() => setStaffModalOpen(false)}
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <div>
              {editingStaff &&
                editingStaff.display_name.trim() !== "陳明義" && (
                  <button
                    type="button"
                    onClick={() =>
                      setDeleteTarget({
                        kind: "staff",
                        id: editingStaff.id,
                        name: editingStaff.display_name,
                      })
                    }
                    className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--error)] bg-[var(--card)] px-3 py-1.5 text-xs font-semibold text-[var(--error)] hover:bg-red-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    刪除同事
                  </button>
                )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setStaffModalOpen(false)}
                className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button
                type="button"
                disabled={stSaving || !stName.trim()}
                onClick={() => void handleSaveStaff()}
                className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
              >
                {stSaving && <Loader2 className="h-3 w-3 animate-spin" />}
                儲存
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">姓名 / 顯示名稱</label>
              <input
                type="text"
                value={stName}
                onChange={(e) => setStName(e.target.value)}
                placeholder="例：王組長"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">所屬廠房</label>
              <select
                value={stFactoryScope}
                onChange={(e) => setStFactoryScope(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                <option value="ALL">未指定廠房</option>
                {sites
                  .filter((s) => s.is_active)
                  .map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.name}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold">所屬單位</label>
              <select
                value={stDeptId}
                onChange={(e) => setStDeptId(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                <option value="">未分配</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold">所屬職位</label>
              <select
                value={stJobTitle}
                onChange={(e) => setStJobTitle(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                <option value="">未設定</option>
                {jobTitles.map((jt) => (
                  <option key={jt.id} value={jt.name}>
                    {jt.name}
                  </option>
                ))}
                {stJobTitle && !jobTitles.some((jt) => jt.name === stJobTitle) && (
                  <option value={stJobTitle}>{stJobTitle}</option>
                )}
              </select>
            </div>
          </div>

          {editingStaff?.display_name.trim() === "陳明義" ? (
            <div className="space-y-2.5 border-t border-[var(--border)] pt-2.5">
              <div className="rounded-lg border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] px-3 py-2 text-xs text-[var(--site-js1-text)]">
                <strong>最高權限管理者</strong>：全站頁面與所有操作權限一律開放，無需逐項調整。
              </div>
              <label className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 cursor-pointer">
                <div>
                  <div className="font-semibold text-[var(--foreground)]">組長接單開關</div>
                  <div className="text-[11px] text-[var(--muted-foreground)]">
                    開啟後可於組長看板執行接單確認與完工回報；關閉時僅檢視避免誤觸
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(stPerms.can_confirm_mo)}
                  onChange={(e) =>
                    setStPerms((prev) => ({
                      ...prev,
                      can_confirm_mo: e.target.checked,
                    }))
                  }
                  className="h-4 w-4 accent-[var(--primary)]"
                />
              </label>
            </div>
          ) : (
            <>
              <div className="space-y-2 border-t border-[var(--border)] pt-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">頁面與操作權限</span>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setStVisibleTabs([]);
                        setStPerms((prev) => ({
                          ...prev,
                          can_manage_catalog: false,
                          can_stock_tx: false,
                          can_transfer: false,
                          can_schedule: false,
                          can_confirm_mo: false,
                          can_stock_plan: false,
                          can_reserve: false,
                          can_ship_kiosk: false,
                          can_dispatch: false,
                          can_driver: false,
                          can_external_carrier: false,
                          can_view_carriers: false,
                          can_manage_carriers: false,
                          can_export_carrier_photos: false,
                          can_export_stocktake: false,
                          can_announce: false,
                          can_order_supplier: false,
                          can_prepare_material: false,
                          can_approve_audit: false,
                          can_reverse_tx: false,
                          can_void_docs: false,
                        }));
                      }}
                      className="font-medium text-[var(--error)] hover:underline"
                    >
                      全部關閉
                    </button>
                    <span className="text-[var(--border)]">|</span>
                    <button
                      type="button"
                      onClick={() => {
                        setStVisibleTabs([...BASIC_DEFAULT_TABS]);
                        setStPerms((prev) => ({
                          ...prev,
                          can_manage_catalog: false,
                          can_stock_tx: false,
                          can_schedule: false,
                          can_confirm_mo: false,
                          can_reserve: false,
                          can_ship_kiosk: false,
                          can_order_supplier: false,
                          can_prepare_material: false,
                        }));
                      }}
                      className="font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                    >
                      基本三頁
                    </button>
                    <span className="text-[var(--border)]">|</span>
                    <button
                      type="button"
                      onClick={() => setStVisibleTabs([...ALL_STANDARD_TABS])}
                      className="font-medium text-[var(--primary)] hover:underline"
                    >
                      全部可見
                    </button>
                  </div>
                </div>

                <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--background)]">
                  {PAGE_PERM_MATRIX.map((cfg) => {
                    const isVisible = stVisibleTabs.includes(cfg.id);
                    const isOp = cfg.opKey ? Boolean(stPerms[String(cfg.opKey)]) : false;
                    const mode: "hide" | "view" | "op" = !isVisible
                      ? "hide"
                      : cfg.opKey && isOp
                      ? "op"
                      : "view";

                    const setMode = (next: "hide" | "view" | "op") => {
                      if (next === "hide") {
                        setStVisibleTabs((prev) => prev.filter((x) => x !== cfg.id));
                        if (cfg.opKey) {
                          setStPerms((prev) => ({ ...prev, [String(cfg.opKey)]: false }));
                        }
                        if (cfg.id === "schedules") {
                          setStPerms((prev) => ({ ...prev, can_confirm_mo: false }));
                        }
                        if (cfg.id === "inventory") {
                          setStPerms((prev) => ({ ...prev, can_transfer: false }));
                        }
                        if (cfg.id === "stocktake") {
                          setStPerms((prev) => ({ ...prev, can_export_stocktake: false }));
                        }
                        if (cfg.id === "carrier_delivery") {
                          setStPerms((prev) => ({
                            ...prev,
                            can_view_carriers: false,
                            can_manage_carriers: false,
                            can_export_carrier_photos: false,
                          }));
                        }
                        if (cfg.id === "suppliers") {
                          setStPerms((prev) => ({ ...prev, can_prepare_material: false }));
                        }
                        if (cfg.id === "comms") {
                          setStPerms((prev) => ({ ...prev, can_announce: false }));
                        }
                      } else if (next === "view") {
                        setStVisibleTabs((prev) => (prev.includes(cfg.id) ? prev : [...prev, cfg.id]));
                        if (cfg.opKey) {
                          setStPerms((prev) => ({ ...prev, [String(cfg.opKey)]: false }));
                        }
                      } else {
                        setStVisibleTabs((prev) => (prev.includes(cfg.id) ? prev : [...prev, cfg.id]));
                        if (cfg.opKey) {
                          setStPerms((prev) => ({ ...prev, [String(cfg.opKey)]: true }));
                        }
                      }
                    };

                    const hasOp = Boolean(cfg.opKey && cfg.opLabel);
                    return (
                      <div
                        key={cfg.id}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1">
                          <span className="font-medium text-[var(--foreground)] whitespace-nowrap">
                            {cfg.label}
                          </span>
                          {cfg.id === "inventory" && isVisible && (
                            <label className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] whitespace-nowrap cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(stPerms.can_transfer)}
                                onChange={(e) =>
                                  setStPerms((prev) => ({
                                    ...prev,
                                    can_transfer: e.target.checked,
                                  }))
                                }
                              />
                              <span>廠間調撥</span>
                            </label>
                          )}
                          {cfg.id === "schedules" && isVisible && (
                            <label className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] whitespace-nowrap cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(stPerms.can_confirm_mo)}
                                onChange={(e) =>
                                  setStPerms((prev) => ({
                                    ...prev,
                                    can_confirm_mo: e.target.checked,
                                  }))
                                }
                              />
                              <span>組長接單</span>
                            </label>
                          )}
                          {cfg.id === "carrier_delivery" && isVisible && (
                            <>
                              <label className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] whitespace-nowrap cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(
                                    stPerms.can_view_carriers || stPerms.can_manage_carriers
                                  )}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    setStPerms((prev) => ({
                                      ...prev,
                                      can_view_carriers: checked,
                                      ...(checked ? {} : { can_manage_carriers: false }),
                                    }));
                                  }}
                                />
                                <span>外車檔案觀看</span>
                              </label>
                              <label className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] whitespace-nowrap cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(stPerms.can_manage_carriers)}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    setStPerms((prev) => ({
                                      ...prev,
                                      can_manage_carriers: checked,
                                      ...(checked ? { can_view_carriers: true } : {}),
                                    }));
                                  }}
                                />
                                <span>外車檔案建立</span>
                              </label>
                              <label className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] whitespace-nowrap cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(stPerms.can_export_carrier_photos)}
                                  onChange={(e) =>
                                    setStPerms((prev) => ({
                                      ...prev,
                                      can_export_carrier_photos: e.target.checked,
                                    }))
                                  }
                                />
                                <span>照片歸檔下載</span>
                              </label>
                            </>
                          )}
                          {cfg.id === "stocktake" && isVisible && (
                            <label className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] whitespace-nowrap cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(stPerms.can_export_stocktake)}
                                onChange={(e) =>
                                  setStPerms((prev) => ({
                                    ...prev,
                                    can_export_stocktake: e.target.checked,
                                  }))
                                }
                              />
                              <span>匯出盤點報表</span>
                            </label>
                          )}
                          {cfg.id === "suppliers" && isVisible && (
                            <label className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] whitespace-nowrap cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(stPerms.can_prepare_material)}
                                onChange={(e) =>
                                  setStPerms((prev) => ({
                                    ...prev,
                                    can_prepare_material: e.target.checked,
                                  }))
                                }
                              />
                              <span>待載原料備料完成</span>
                            </label>
                          )}
                          {cfg.id === "comms" && isVisible && (
                            <label className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] whitespace-nowrap cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(stPerms.can_announce)}
                                onChange={(e) =>
                                  setStPerms((prev) => ({
                                    ...prev,
                                    can_announce: e.target.checked,
                                  }))
                                }
                              />
                              <span>@單位／@all 公告</span>
                            </label>
                          )}
                        </div>
                        <div className="grid w-[202px] sm:w-[224px] shrink-0 grid-cols-[42px_54px_1fr] sm:grid-cols-[46px_58px_1fr] rounded-md border border-[var(--border)] bg-[var(--card)] p-0.5 text-[10.5px] sm:text-[11px]">
                          <button
                            type="button"
                            onClick={() => setMode("hide")}
                            className={`rounded py-1 text-center font-medium whitespace-nowrap transition-colors ${
                              mode === "hide"
                                ? "bg-[var(--secondary)] text-[var(--foreground)] font-bold"
                                : "text-[var(--muted-foreground)]"
                            }`}
                          >
                            隱藏
                          </button>
                          <button
                            type="button"
                            onClick={() => setMode("view")}
                            className={`${
                              hasOp ? "" : "col-span-2"
                            } rounded py-1 text-center font-medium whitespace-nowrap transition-colors ${
                              mode === "view"
                                ? "bg-[var(--primary)] text-[var(--primary-foreground)] font-bold"
                                : "text-[var(--muted-foreground)]"
                            }`}
                          >
                            {cfg.viewLabel}
                          </button>
                          {hasOp && (
                            <button
                              type="button"
                              onClick={() => setMode("op")}
                              className={`rounded py-1 text-center font-medium whitespace-nowrap transition-colors ${
                                mode === "op"
                                  ? "bg-[var(--success)] text-white font-bold"
                                  : "text-[var(--muted-foreground)]"
                              }`}
                            >
                              {cfg.opLabel}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5">
                <div className="font-semibold">獨立派單與高風險特權</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {HIGH_RISK_PERMS.map((p) => (
                    <label
                      key={String(p.key)}
                      className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(stPerms[String(p.key)])}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setStPerms((prev) => ({
                            ...prev,
                            [String(p.key)]: checked,
                          }));
                          // 開啟「外務派單」時，自動開放檢視「外務配送」頁面以便進行派單
                          if (p.key === "can_dispatch" && checked) {
                            setStVisibleTabs((prev) =>
                              prev.includes("driver_delivery") ? prev : [...prev, "driver_delivery"]
                            );
                          }
                        }}
                      />
                      <span className="whitespace-nowrap">{p.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </>
          )}

          <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">登入密碼</span>
              {editingStaff && (
                <button
                  type="button"
                  disabled={resetPwdBusy}
                  onClick={() =>
                    setResetPwdTarget({
                      kind: "staff",
                      id: editingStaff.id,
                      name: editingStaff.display_name,
                    })
                  }
                  className="whitespace-nowrap rounded-md border border-[var(--error)]/50 bg-[var(--card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--error)] hover:bg-red-50 disabled:opacity-40"
                >
                  重設密碼
                </button>
              )}
            </div>
            {editingStaff ? (
              <div className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs">
                <span className="font-mono tracking-widest text-[var(--foreground)]">
                  {editingStaff.has_password ? "****" : "未設定"}
                </span>
                <span className="text-[10px] text-[var(--muted-foreground)]">
                  {editingStaff.has_password
                    ? "已加密保護・重設將恢復免密碼登入"
                    : "目前免密碼登入・同事登入後可自行設定"}
                </span>
              </div>
            ) : (
              <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-[11px] text-[var(--muted-foreground)]">
                新建帳號預設免密碼，同事登入後可自行設定個人密碼
              </div>
            )}
          </div>

          {stError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {stError}
            </div>
          )}
        </div>
      </SafeFormModal>

      {/* 分頁 3：協力廠名單與複數聯絡人帳號管理（一廠可建多位獨立人員） */}
      {subTab === "suppliers" && (
        <div className="space-y-3">
          {contactsMigrationRequired && (
            <div className="flex items-start gap-2 rounded-xl border border-[var(--warning)] bg-amber-50/80 px-3.5 py-2.5 text-xs text-[var(--foreground)]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" />
              <span>
                尚未建立協力廠多人帳號表，請至 Supabase SQL Editor 執行{" "}
                <code className="rounded bg-[var(--secondary)] px-1 font-mono text-[11px]">
                  026_supplier_contacts.sql
                </code>{" "}
                後，即可在同一家協力廠底下新增多位獨立人員帳號並支援自由手填廠商類別。
              </span>
            </div>
          )}

          <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-xs">
              <span className="font-bold text-[var(--foreground)]">
                協力廠名單 ({suppliers.length} 家 · {totalSupplierContacts} 位人員)
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {isAdmin && onEnterSupplierPortal && suppliers.some((s) => s.is_active) && (
                  <button
                    type="button"
                    onClick={() => {
                      const defaultSup =
                        suppliers.find((s) => s.is_active && s.name === "昌龍")?.name ||
                        suppliers.find((s) => s.is_active)?.name ||
                        "昌龍";
                      onEnterSupplierPortal(defaultSup);
                    }}
                    className="whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px] font-medium text-[var(--foreground)] hover:bg-[var(--background)]"
                  >
                    <Eye className="h-3 w-3 text-[var(--primary)]" />
                    協力廠預覽
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openSupplierModal()}
                  className="whitespace-nowrap inline-flex items-center gap-1 rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary-foreground)]"
                >
                  <Plus className="h-3 w-3" />
                  新增協力廠／人員
                </button>
              </div>
            </div>

            {loading ? (
              <div className="flex items-center justify-center py-12 text-xs text-[var(--muted-foreground)]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                載入中...
              </div>
            ) : suppliers.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-[var(--muted-foreground)]">
                <Building2 className="h-7 w-7 opacity-40" />
                <span>尚無協力廠資料</span>
              </div>
            ) : (
              <div className="p-2.5 sm:p-3 space-y-2.5 bg-[var(--background)]">
                {suppliers.map((s) => {
                  const contacts: SupplierContactItem[] =
                    Array.isArray(s.contacts) && s.contacts.length > 0
                      ? s.contacts
                      : s.contact_name
                      ? [
                          {
                            id: s.id,
                            supplier_id: s.id,
                            supplier_name: s.name,
                            contact_name: s.contact_name,
                            login_id: s.login_id || "",
                            phone: s.phone || "",
                            can_confirm_material_pickup: s.can_confirm_material_pickup !== false,
                            note: s.note || "",
                            is_active: s.is_active,
                            has_password: Boolean(s.has_password),
                          },
                        ]
                      : [];
                  return (
                    <div
                      key={s.id}
                      className={`rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden ${
                        s.is_active ? "" : "opacity-65"
                      }`}
                    >
                      {/* 協力廠公司標題列 */}
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--secondary)]/70 px-3 py-2 text-xs">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <Building2 className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
                          <span className="font-bold text-[var(--foreground)]">{s.name}</span>
                          <span className="rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-0 text-[10.5px] font-medium text-[var(--secondary-foreground)]">
                            {s.supplier_type}
                          </span>
                          <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                            ({contacts.length} 人)
                          </span>
                          {!s.is_active && (
                            <span className="rounded bg-[var(--error)]/15 px-1.5 py-0 text-[10px] font-bold text-[var(--error)]">
                              廠商已停用
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => openSupplierModal(s)}
                            className="whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--primary)]/50 bg-[var(--card)] px-2 py-0.5 text-[11px] font-semibold text-[var(--primary)] hover:bg-[var(--site-js1-bg)]"
                          >
                            <Plus className="h-3 w-3" />
                            新增人員
                          </button>
                          {isAdmin && onEnterSupplierPortal && s.is_active && (
                            <button
                              type="button"
                              onClick={() => onEnterSupplierPortal(s.name)}
                              className="whitespace-nowrap inline-flex items-center gap-0.5 rounded-md border border-[var(--primary)]/40 bg-[var(--site-js1-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--site-js1-text)]"
                            >
                              <Eye className="h-3 w-3" />
                              預覽
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditCompanyModal(s)}
                            className="whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[11px] hover:bg-[var(--background)]"
                          >
                            廠商設定
                          </button>
                          <button
                            type="button"
                            onClick={() => void toggleSupplierActive(s)}
                            className="whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                          >
                            {s.is_active ? "停用廠商" : "啟用廠商"}
                          </button>
                        </div>
                      </div>

                      {/* 旗下複數聯絡人清單 */}
                      {contacts.length === 0 ? (
                        <div className="py-5 text-center text-[11px] text-[var(--muted-foreground)]">
                          此協力廠尚未建立人員帳號，請點右上「+ 新增人員」
                        </div>
                      ) : (
                        <>
                          <div className="hidden md:block overflow-x-auto">
                            <table className="w-full table-fixed text-left text-xs">
                              <colgroup>
                                <col className="w-[180px]" />
                                <col className="w-[130px]" />
                                <col />
                                <col className="w-[135px]" />
                              </colgroup>
                              <thead>
                                <tr className="border-b border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]">
                                  <th className="px-3 py-1.5 font-semibold">聯絡人（登入ID）</th>
                                  <th className="px-3 py-1.5 font-semibold">電話</th>
                                  <th className="px-3 py-1.5 font-semibold">權限 / 備註</th>
                                  <th className="px-2 py-1.5 text-center font-semibold">操作</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[var(--border)]">
                                {contacts.map((c) => (
                                  <tr key={c.id} className={c.is_active ? "" : "opacity-55"}>
                                    <td className="px-3 py-2 text-[var(--foreground)]">
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <span className="font-bold truncate">
                                          {c.contact_name || (
                                            <span className="text-[var(--error)]">未設定</span>
                                          )}
                                        </span>
                                        {c.is_active && !c.has_password && (
                                          <span
                                            title="此人員尚未設定登入密碼"
                                            className="shrink-0 rounded border border-amber-400/80 bg-amber-50 px-1.5 py-0 text-[10px] font-semibold text-amber-800"
                                          >
                                            未設密碼
                                          </span>
                                        )}
                                      </div>
                                      {c.login_id && (
                                        <div className="truncate font-mono text-[10px] text-[var(--primary)]">
                                          登入ID：{c.login_id}
                                        </div>
                                      )}
                                    </td>
                                    <td className="px-3 py-2 font-mono text-[var(--foreground)] truncate">
                                      {c.phone || "-"}
                                    </td>
                                    <td className="px-3 py-2 text-[var(--muted-foreground)]">
                                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                        {c.can_confirm_material_pickup !== false && (
                                          <span className="shrink-0 rounded border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--site-jsh-text)]">
                                            可確認載料結案
                                          </span>
                                        )}
                                        <span className="truncate">{c.note || "-"}</span>
                                      </div>
                                    </td>
                                    <td className="px-2 py-2 text-center whitespace-nowrap space-x-1.5">
                                      <button
                                        type="button"
                                        onClick={() => openEditContactModal(s, c)}
                                        className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] hover:bg-[var(--secondary)]"
                                      >
                                        編輯
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void toggleSupplierContactActive(s, c)}
                                        className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                                      >
                                        {c.is_active ? "停用" : "啟用"}
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>

                          <div className="md:hidden divide-y divide-[var(--border)]">
                            {contacts.map((c) => (
                              <div
                                key={c.id}
                                className={`p-2.5 space-y-1 text-xs ${c.is_active ? "" : "opacity-55"}`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="min-w-0 flex items-center gap-1.5">
                                    <span className="font-bold text-[var(--foreground)] truncate">
                                      {c.contact_name || "未設定"}
                                    </span>
                                    {c.is_active && !c.has_password && (
                                      <span className="shrink-0 rounded border border-amber-400/80 bg-amber-50 px-1.5 py-0 text-[10px] font-semibold text-amber-800">
                                        未設密碼
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => openEditContactModal(s, c)}
                                      className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px]"
                                    >
                                      編輯
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void toggleSupplierContactActive(s, c)}
                                      className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)]"
                                    >
                                      {c.is_active ? "停用" : "啟用"}
                                    </button>
                                  </div>
                                </div>
                                {c.login_id && (
                                  <div className="font-mono text-[10px] text-[var(--primary)]">
                                    登入ID：{c.login_id}
                                  </div>
                                )}
                                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                                  {c.can_confirm_material_pickup !== false && (
                                    <span className="rounded border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-1.5 py-0 text-[10px] font-semibold text-[var(--site-jsh-text)]">
                                      可確認載料結案
                                    </span>
                                  )}
                                  {[c.phone, c.note].filter(Boolean).join(" · ")}
                                </div>
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 新增／編輯協力廠與人員彈窗 */}
      <SafeFormModal
        open={supModalOpen}
        title={
          supModalMode === "edit_company"
            ? `協力廠設定 · ${editingSup?.name || ""}`
            : supModalMode === "edit_contact"
            ? `編輯協力廠人員 · ${editingSup?.name || ""}`
            : "新增協力廠／人員"
        }
        isDirty={isSupDirty}
        onClose={() => setSupModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setSupModalOpen(false)}
              className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={
                supSaving ||
                !supName.trim() ||
                (supModalMode !== "edit_company" && !supContact.trim())
              }
              onClick={() => void handleSaveSupplier()}
              className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {supSaving && <Loader2 className="h-3 w-3 animate-spin" />}
              儲存
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          {/* 協力廠名稱 ＋ 廠商類別（支援手填＋快捷點選） */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">協力廠名稱</label>
              <input
                type="text"
                disabled={supModalMode === "edit_contact"}
                value={supName}
                onChange={(e) => {
                  const val = e.target.value;
                  setSupName(val);
                  if (supModalMode === "add") {
                    const matched = suppliers.find((s) => s.name === val.trim());
                    if (matched) setSupType(matched.supplier_type || "配件廠");
                  }
                }}
                placeholder="可點下方既有廠商或輸入新廠商名"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs disabled:opacity-65"
              />
              {supModalMode === "add" && suppliers.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {suppliers
                    .filter((s) => s.is_active)
                    .map((s) => {
                      const picked = supName.trim() === s.name;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => {
                            setSupName(s.name);
                            setSupType(s.supplier_type || "配件廠");
                          }}
                          className={`rounded-md border px-2 py-0.5 text-[10.5px] font-semibold transition-colors ${
                            picked
                              ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                              : "border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                          }`}
                        >
                          {s.name}
                        </button>
                      );
                    })}
                </div>
              )}
              {supModalMode === "add" && supName.trim() && (
                <div className="mt-1 text-[10.5px] text-[var(--primary)] font-medium">
                  {suppliers.some((s) => s.name.trim() === supName.trim())
                    ? `將歸屬至既有協力廠「${supName.trim()}」底下新增人員`
                    : `將建立全新協力廠「${supName.trim()}」並新增首位人員`}
                </div>
              )}
            </div>

            <div>
              <label className="mb-1 block font-semibold">廠商類別（可快選或手填）</label>
              <input
                type="text"
                value={supType}
                onChange={(e) => setSupType(e.target.value)}
                placeholder="例：配件廠、雷射切割廠、陽極廠"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
              <div className="mt-1.5 flex flex-wrap gap-1">
                {SUPPLIER_TYPES.map((t) => {
                  const active = supType.trim() === t;
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setSupType(t)}
                      className={`rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                        active
                          ? "border-[var(--primary)] bg-[var(--site-js1-bg)] font-bold text-[var(--site-js1-text)]"
                          : "border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                      }`}
                    >
                      {t}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {supModalMode !== "edit_company" && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 border-t border-[var(--border)] pt-2.5">
                <div>
                  <label className="mb-1 block font-semibold">聯絡人姓名（登入帳號）</label>
                  <input
                    type="text"
                    value={supContact}
                    onChange={(e) => setSupContact(e.target.value)}
                    placeholder="例：楊荃凱、蘇麗玉（以此姓名登入）"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[var(--muted-foreground)]">電話（選填）</label>
                  <input
                    type="text"
                    value={supPhone}
                    onChange={(e) => setSupPhone(e.target.value)}
                    placeholder="輸入電話"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[var(--muted-foreground)]">
                  防撞名登入識別帳號（選填，平時留空直接以聯絡人姓名登入）
                </label>
                <input
                  type="text"
                  value={supLoginId}
                  onChange={(e) => setSupLoginId(e.target.value)}
                  placeholder="僅與內部同事或其他人員完全同名時填寫（例：昌龍-陳大明）"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
                />
              </div>

              <label className="flex items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={supCanConfirmPickup}
                  onChange={(e) => setSupCanConfirmPickup(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--primary)]"
                />
                <div className="space-y-0.5">
                  <div className="font-semibold text-[var(--foreground)]">
                    允許確認「待載原料已載走結案」（含退回上一步）
                  </div>
                  <div className="text-[10.5px] text-[var(--muted-foreground)]">
                    開啟後，此人員於「待載原料」看到已備妥原料時，可點擊確認載走結案（誤按可退回）
                  </div>
                </div>
              </label>

              <div>
                <label className="mb-1 block text-[var(--muted-foreground)]">備註（選填）</label>
                <input
                  type="text"
                  value={supNote}
                  onChange={(e) => setSupNote(e.target.value)}
                  placeholder="輸入備註"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
                />
              </div>

              {isAdmin && (
                <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">登入密碼</span>
                    {supModalMode === "edit_contact" && editingContact && (
                      <button
                        type="button"
                        disabled={resetPwdBusy}
                        onClick={() =>
                          setResetPwdTarget({
                            kind: contactsMigrationRequired ? "supplier" : "supplier_contact",
                            id: contactsMigrationRequired && editingSup ? editingSup.id : editingContact.id,
                            name: `${editingSup?.name || ""} · ${editingContact.contact_name}`,
                          })
                        }
                        className="whitespace-nowrap rounded-md border border-[var(--error)]/50 bg-[var(--card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--error)] hover:bg-red-50 disabled:opacity-40"
                      >
                        重設密碼
                      </button>
                    )}
                  </div>
                  {supModalMode === "edit_contact" && editingContact ? (
                    <div className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs">
                      <span className="font-mono tracking-widest text-[var(--foreground)]">
                        {editingContact.has_password ? "****" : "未設定"}
                      </span>
                      <span className="text-[10px] text-[var(--muted-foreground)]">
                        {editingContact.has_password
                          ? "已加密保護・重設將恢復免密碼登入"
                          : "目前免密碼登入・登入後可自行設定"}
                      </span>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-[11px] text-[var(--muted-foreground)]">
                      新建帳號預設免密碼，對方登入後可自行設定個人密碼
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {supError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {supError}
            </div>
          )}
        </div>
      </SafeFormModal>

      {/* 新增 / 編輯廠房彈窗 */}
      <SafeFormModal
        open={siteModalOpen}
        title={editingSite ? `編輯廠房 · ${editingSite.code}` : "新增租賃廠房 / 倉庫"}
        isDirty={isSiteDirty}
        onClose={() => setSiteModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setSiteModalOpen(false)}
              className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={siteSaving || !siteCodeInput.trim() || !siteNameInput.trim()}
              onClick={() => void handleSaveSite()}
              className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {siteSaving && <Loader2 className="h-3 w-3 animate-spin" />}
              儲存
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">廠房代號（英數 2~12 碼）</label>
              <input
                type="text"
                disabled={Boolean(editingSite)}
                value={siteCodeInput}
                onChange={(e) => setSiteCodeInput(e.target.value.toUpperCase())}
                placeholder="例：JS2、W4"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 font-mono text-xs disabled:opacity-60"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">顯示名稱</label>
              <input
                type="text"
                value={siteNameInput}
                onChange={(e) => setSiteNameInput(e.target.value)}
                placeholder="例：JS2 二廠、中和倉庫"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block font-semibold">場地類型</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setSiteTypeInput("factory");
                  if (siteLinesInput.length === 0) {
                    setSiteLinesInput([...ALL_PRODUCTION_LINES]);
                  }
                }}
                className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                  siteTypeInput === "factory"
                    ? "border-[var(--primary)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                    : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]"
                }`}
              >
                <Building2 className="h-3.5 w-3.5" />
                生產廠區（含排程）
              </button>
              <button
                type="button"
                onClick={() => setSiteTypeInput("warehouse")}
                className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                  siteTypeInput === "warehouse"
                    ? "border-[var(--primary)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                    : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]"
                }`}
              >
                <Warehouse className="h-3.5 w-3.5" />
                純倉庫（僅庫存/預扣）
              </button>
            </div>
          </div>

          {siteTypeInput === "factory" && (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="font-semibold">廠區製作內容（可複選）</label>
                <span className="text-[10px] text-[var(--muted-foreground)]">
                  自動連動排程帶廠、週排統計、矩陣與接單指派
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {ALL_PRODUCTION_LINES.map((ln) => {
                  const checked = siteLinesInput.includes(ln);
                  return (
                    <button
                      key={ln}
                      type="button"
                      onClick={() => toggleSiteLine(ln)}
                      className={`rounded-lg border px-2 py-2 text-xs font-bold transition-colors ${
                        checked
                          ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:bg-[var(--secondary)]"
                      }`}
                    >
                      {ln}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <label className="flex items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 cursor-pointer">
            <input
              type="checkbox"
              checked={siteDefaultAccInput}
              onChange={(e) => setSiteDefaultAccInput(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--primary)]"
            />
            <div className="space-y-0.5">
              <div className="font-bold text-[var(--foreground)]">設為預設配件出貨／預扣廠</div>
              <div className="text-[10.5px] text-[var(--muted-foreground)]">
                上華 Excel 匯入配件預扣與庫存亮燈基準皆自動套用此廠（未來搬廠或退租倉庫時一鍵切換即可）
              </div>
            </div>
          </label>

          <div>
            <label className="mb-1 block font-semibold">識別色系</label>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
              {SITE_COLOR_OPTIONS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSiteColorInput(c.id)}
                  className={`rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-all ${
                    SITE_THEME_CLASSES[c.id]
                  } ${siteColorInput === c.id ? "ring-2 ring-[var(--primary)]" : "opacity-75"}`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          {siteError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {siteError}
            </div>
          )}
        </div>
      </SafeFormModal>

      <NoticeDialog
        open={Boolean(resetPwdTarget)}
        mode="confirm"
        title="貼心提醒"
        message={`確定要重設「${resetPwdTarget?.name || ""}」的登入密碼嗎？重設後會清除原密碼並恢復免密碼登入，對方登入後可自行設定新密碼。`}
        confirmText={resetPwdBusy ? "重設中..." : "確定重設"}
        cancelText="取消"
        danger
        onConfirm={() => void handleConfirmResetPassword()}
        onCancel={() => setResetPwdTarget(null)}
      />

      <NoticeDialog
        open={forceLogoutConfirmOpen}
        mode="confirm"
        title="貼心提醒"
        message="確定要將所有同事與協力廠（不含您本人）強制踢回登入畫面嗎？執行後對方目前手機與電腦裝置的登入狀態將立即失效，必須重新輸入帳號密碼登入。"
        confirmText={forceLogoutBusy ? "處理中..." : "確認全員登出"}
        cancelText="取消"
        danger
        onConfirm={() => void handleConfirmForceLogoutAll()}
        onCancel={() => {
          if (!forceLogoutBusy) setForceLogoutConfirmOpen(false);
        }}
      />

      <NoticeDialog
        open={Boolean(resetPwdNotice)}
        mode="alert"
        title="貼心提醒"
        message={resetPwdNotice}
        confirmText="知道了"
        onConfirm={() => setResetPwdNotice("")}
        onCancel={() => setResetPwdNotice("")}
      />

      <NoticeDialog
        open={Boolean(siteAlertMsg)}
        mode="alert"
        title="貼心提醒"
        message={siteAlertMsg}
        confirmText="知道了"
        onConfirm={() => setSiteAlertMsg("")}
        onCancel={() => setSiteAlertMsg("")}
      />

      <NoticeDialog
        open={Boolean(deleteTarget)}
        mode="confirm"
        title="貼心提醒"
        message={
          deleteTarget?.kind === "department"
            ? `確定要刪除所屬單位「${deleteTarget.name}」嗎？該單位下的同事會自動改為「未分配」，不會刪除同事資料。`
            : deleteTarget?.kind === "staff"
            ? `確定要刪除離職同事「${deleteTarget.name}」的登入帳號嗎？刪除後對方將無法登入系統（過去建立的單據與歷史紀錄仍會完整保留）。`
            : `確定要刪除職位「${deleteTarget?.name}」嗎？`
        }
        confirmText="確定刪除"
        cancelText="取消"
        danger
        onConfirm={() => void handleConfirmDeleteDict()}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* 單筆追加產編彈窗（完整對應原始產編欄位設計） */}
      <SafeFormModal
        open={addSkuOpen}
        title="單筆追加產編"
        subtitle="完整對應原始產編總表欄位，建立後全站查詢、庫存、排程與盤點立即生效"
        maxWidthClass="max-w-2xl"
        isDirty={Boolean(newSkuCode.trim() || newSkuSpec.trim())}
        onClose={() => setAddSkuOpen(false)}
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setAddSkuOpen(false)}
              className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={newSkuSaving}
              onClick={() => void handleCreateSingleSku(true)}
              className="whitespace-nowrap rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-3 py-1.5 text-xs font-bold text-[var(--site-js1-text)] disabled:opacity-40"
            >
              儲存並續建
            </button>
            <button
              type="button"
              disabled={newSkuSaving}
              onClick={() => void handleCreateSingleSku(false)}
              className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {newSkuSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              確認新增產編
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          {/* 第 1 排：核心必填欄位 */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="col-span-2 sm:col-span-1">
              <label className="mb-1 block font-semibold">
                產品編號 <span className="text-[var(--error)]">*</span>
              </label>
              <input
                type="text"
                value={newSkuCode}
                onChange={(e) => setNewSkuCode(e.target.value)}
                placeholder="如 AX10104"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 font-mono text-xs font-bold focus:border-[var(--primary)] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">性質</label>
              <select
                value={newSkuNature}
                onChange={(e) => setNewSkuNature(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                {SKU_NATURE_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold">屬性</label>
              <select
                value={newSkuAttribute}
                onChange={(e) => setNewSkuAttribute(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                {SKU_ATTRIBUTE_OPTIONS.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold">單位</label>
              <select
                value={newSkuUnit}
                onChange={(e) => setNewSkuUnit(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                {SKU_UNIT_OPTIONS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 第 2 排：材質／分類／型式／表面處理 */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">材質</label>
              <input
                type="text"
                list="sku-material-presets"
                value={newSkuMaterial}
                onChange={(e) => setNewSkuMaterial(e.target.value)}
                placeholder="如 鋁製、黑鐵製"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
              <datalist id="sku-material-presets">
                {SKU_MATERIAL_OPTIONS.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="mb-1 block font-semibold">產品分類（選填）</label>
              <input
                type="text"
                value={newSkuCategory}
                onChange={(e) => setNewSkuCategory(e.target.value)}
                placeholder="如 線槽用、線架用、邊片"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">主體型式</label>
              <input
                type="text"
                list="sku-form-presets"
                value={newSkuFormType}
                onChange={(e) => setNewSkuFormType(e.target.value)}
                placeholder="如 直式、連接片"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
              <datalist id="sku-form-presets">
                {SKU_FORM_PRESETS.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="mb-1 block font-semibold">表面處理</label>
              <select
                value={newSkuSurface}
                onChange={(e) => setNewSkuSurface(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                {SKU_SURFACE_OPTIONS.map((sf) => (
                  <option key={sf} value={sf}>
                    {sf === "-" ? "無 (-)" : sf}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 第 3 排：寬度／高度／厚度／橫桿間距 */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">寬度</label>
              <input
                type="text"
                value={newSkuW1}
                onChange={(e) => setNewSkuW1(e.target.value)}
                placeholder="如 100W、300W"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">高度</label>
              <input
                type="text"
                value={newSkuH}
                onChange={(e) => setNewSkuH(e.target.value)}
                placeholder="如 50H、100H"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">厚度</label>
              <input
                type="text"
                value={newSkuThick}
                onChange={(e) => setNewSkuThick(e.target.value)}
                placeholder="如 1.6t、2.0t、3.0t"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">橫桿間距</label>
              <select
                value={newSkuRungSpacing}
                onChange={(e) => setNewSkuRungSpacing(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                {SKU_RUNG_SPACING_OPTIONS.map((rs) => (
                  <option key={rs || "none"} value={rs}>
                    {rs || "無"}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 第 4 排：槽體／底板、蓋板配置、預設協力廠 */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">槽體／底板</label>
              <select
                value={newSkuBodyStructure}
                onChange={(e) => setNewSkuBodyStructure(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                {SKU_BODY_STRUCTURE_OPTIONS.map((bs) => (
                  <option key={bs || "empty"} value={bs}>
                    {bs === "" ? "不適用（空白）" : bs}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold">蓋板配置</label>
              <select
                value={newSkuCoverOption}
                onChange={(e) => setNewSkuCoverOption(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                {SKU_COVER_OPTION_OPTIONS.map((co) => (
                  <option key={co || "empty"} value={co}>
                    {co === "" ? "不適用（空白）" : co}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold">預設協力廠</label>
              <select
                value={newSkuSupplier}
                onChange={(e) => setNewSkuSupplier(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                <option value="">無</option>
                {suppliers
                  .filter((s) => s.is_active)
                  .map((s) => (
                    <option key={s.id} value={s.name}>
                      {s.name}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          {/* 第 5 排：規格組合名稱（必填＋自動組合輔助） */}
          <div className="border-t border-[var(--border)] pt-2.5">
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="font-semibold">
                規格組合名稱（規格摘要） <span className="text-[var(--error)]">*</span>
              </label>
              <button
                type="button"
                onClick={buildAutoSkuSpec}
                className="rounded-md border border-[var(--primary)]/50 bg-[var(--site-js1-bg)] px-2 py-0.5 text-[11px] font-bold text-[var(--site-js1-text)] hover:opacity-90"
              >
                依上方欄位自動組合
              </button>
            </div>
            <input
              type="text"
              value={newSkuSpec}
              onChange={(e) => setNewSkuSpec(e.target.value)}
              placeholder="如：鋁製 線架用 100H 連接片 4.0t 陽極處理"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
            />
          </div>

          {newSkuError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs font-semibold text-[var(--error)]">
              {newSkuError}
            </div>
          )}
        </div>
      </SafeFormModal>

      {/* 連續兩字相同撞名確認浮窗（跨內部同事與協力廠人員互查） */}
      {similarNamePrompt && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-md rounded-xl border border-amber-400 bg-[var(--card)] shadow-2xl overflow-hidden text-xs"
          >
            <div className="flex items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-3">
              <div className="flex items-center gap-1.5 font-bold text-sm text-amber-950">
                <AlertCircle className="h-4 w-4 shrink-0 text-amber-600" />
                <span>人員姓名相似提醒</span>
              </div>
              <button
                type="button"
                onClick={() => setSimilarNamePrompt(null)}
                aria-label="關閉提醒"
                className="rounded p-1 text-amber-800 hover:bg-amber-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <p className="leading-relaxed text-[var(--foreground)]">
                您即將建立的人員名稱「<strong className="text-[var(--primary)]">{similarNamePrompt.targetName}</strong>」與以下既有人員
                {similarNamePrompt.matches.some((m) => m.isExact)
                  ? "名稱相同或有連續兩字相同"
                  : "有連續兩字相同"}
                ，請問<strong>是否為同一人</strong>？
              </p>

              <div className="max-h-48 overflow-y-auto divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--background)] scrollbar-thin">
                {similarNamePrompt.matches.map((m) => (
                  <div
                    key={`${m.kind}_${m.id}`}
                    className="flex items-center justify-between gap-2 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-[var(--foreground)]">{m.name}</div>
                      <div className="text-[10.5px] text-[var(--muted-foreground)]">
                        {m.roleLabel}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                        m.isExact
                          ? "border-[var(--error)]/50 bg-red-50 text-[var(--error)]"
                          : "border-amber-300 bg-amber-50 text-amber-900"
                      }`}
                    >
                      {m.isExact ? "完全同名" : `相同「${m.matchedText}」`}
                    </span>
                  </div>
                ))}
              </div>

              {similarNamePrompt.matches.some((m) => m.isExact) && (
                <div className="rounded-lg border border-amber-300 bg-amber-50/70 px-3 py-2 text-[11px] leading-relaxed text-amber-900">
                  提醒：若確認為「不同人」但姓名完全相同，建議於表單加上區分字樣或填寫「防撞名登入識別帳號」，以免兩人登入時系統無法分辨。
                </div>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--secondary)] px-4 py-2.5">
              <button
                type="button"
                onClick={() => setSimilarNamePrompt(null)}
                className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--background)]"
              >
                是同一人（取消）
              </button>
              <button
                type="button"
                onClick={() => similarNamePrompt.onProceed()}
                className="whitespace-nowrap rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-bold text-[var(--primary-foreground)] hover:opacity-90"
              >
                非同一人，繼續建立
              </button>
            </div>
          </div>
        </div>
      )}

      <NoticeDialog
        open={skuConfirmOpen}
        mode="confirm"
        title="貼心提醒"
        message={`確定要將「${pickedSku?.sku}」更新為「${editSkuCode}」（性質：${editSkuNature} / 屬性：${editSkuAttribute} / 單位：${editSkuUnit}）嗎？所有關聯的庫存與單據會自動連動更新。`}
        confirmText="確認更新"
        cancelText="取消"
        onConfirm={() => {
          setSkuConfirmOpen(false);
          void executeSkuUpdate();
        }}
        onCancel={() => setSkuConfirmOpen(false)}
      />
    </div>
  );
}
