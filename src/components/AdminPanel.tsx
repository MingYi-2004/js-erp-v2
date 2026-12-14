"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Plus,
  RefreshCw,
  Loader2,
  AlertCircle,
  Search,
  Check,
  Trash2,
  ArrowUp,
  ArrowDown,
  Eye,
  Building2,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { NoticeDialog } from "@/components/NoticeDialog";
import type {
  CatalogItem,
  DepartmentItem,
  JobTitleItem,
  StaffMemberItem,
  SupplierItem,
} from "@/types/erp";

type AdminTab = "org" | "staff" | "suppliers" | "sku";

const SUPPLIER_TYPES = ["配件廠", "折彎廠", "表面處理", "原物料廠", "沖孔廠", "其他"] as const;

const FACTORY_SCOPES = [
  { id: "ALL", label: "全部廠區" },
  { id: "JS1", label: "JS1" },
  { id: "JSH", label: "JSH" },
  { id: "W3", label: "倉庫" },
] as const;

const LINE_SCOPES = ["ALL", "線槽", "線架", "燈槽", "配件"] as const;

const PERM_FLAGS: Array<{ key: keyof StaffMemberItem; label: string }> = [
  { key: "can_schedule", label: "排程" },
  { key: "can_confirm_mo", label: "組長接單" },
  { key: "can_order_supplier", label: "協力下訂" },
  { key: "can_approve_audit", label: "盤點核准" },
  { key: "can_reverse_tx", label: "帳務沖銷" },
  { key: "can_void_docs", label: "作廢單據" },
  { key: "can_manage_catalog", label: "型錄維護" },
];

const VISIBLE_TAB_OPTIONS: Array<{ id: string; label: string }> = [
  { id: "catalog", label: "產編查詢" },
  { id: "inventory", label: "廠房庫存" },
  { id: "calendar", label: "整合月曆" },
  { id: "schedules", label: "生產排程" },
  { id: "reservations", label: "客戶預扣" },
  { id: "kiosk", label: "客戶取貨" },
  { id: "suppliers", label: "協力廠下訂" },
  { id: "comms", label: "通聯與備忘" },
];
const ALL_STANDARD_TABS = VISIBLE_TAB_OPTIONS.map((t) => t.id);

interface AdminPanelProps {
  refreshSignal: number;
  isAdmin?: boolean;
  onEnterSupplierPortal?: (supplierName: string) => void;
  onOrgChanged: () => void;
}

export function AdminPanel({
  refreshSignal,
  isAdmin = false,
  onEnterSupplierPortal,
  onOrgChanged,
}: AdminPanelProps) {
  const [subTab, setSubTab] = useState<AdminTab>("org");
  const [departments, setDepartments] = useState<DepartmentItem[]>([]);
  const [jobTitles, setJobTitles] = useState<JobTitleItem[]>([]);
  const [staff, setStaff] = useState<StaffMemberItem[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierItem[]>([]);
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [loading, setLoading] = useState(true);

  // 協力廠新增／編輯彈窗
  const [supModalOpen, setSupModalOpen] = useState(false);
  const [editingSup, setEditingSup] = useState<SupplierItem | null>(null);
  const [supName, setSupName] = useState("");
  const [supType, setSupType] = useState<string>("配件廠");
  const [supContact, setSupContact] = useState("");
  const [supPhone, setSupPhone] = useState("");
  const [supNote, setSupNote] = useState("");
  const [supNewPassword, setSupNewPassword] = useState("");
  const [supClearPassword, setSupClearPassword] = useState(false);
  const [supSaving, setSupSaving] = useState(false);
  const [supError, setSupError] = useState("");

  // 單位 / 職位 共用新增編輯彈窗
  const [dictModalOpen, setDictModalOpen] = useState(false);
  const [dictKind, setDictKind] = useState<"department" | "job_title">("department");
  const [editingDict, setEditingDict] = useState<{ id: string; name: string; sort_order: number } | null>(null);
  const [dictName, setDictName] = useState("");
  const [dictSort, setDictSort] = useState("10");
  const [dictSaving, setDictSaving] = useState(false);
  const [dictError, setDictError] = useState("");

  // 刪除確認
  const [deleteTarget, setDeleteTarget] = useState<{
    kind: "department" | "job_title";
    id: string;
    name: string;
  } | null>(null);

  // 同事彈窗
  const [staffModalOpen, setStaffModalOpen] = useState(false);
  const [editingStaff, setEditingStaff] = useState<StaffMemberItem | null>(null);
  const [stName, setStName] = useState("");
  const [stDeptId, setStDeptId] = useState<string>("");
  const [stJobTitle, setStJobTitle] = useState<string>("行政");
  const [stFactory, setStFactory] = useState<StaffMemberItem["factory_scope"]>("ALL");
  const [stLine, setStLine] = useState<StaffMemberItem["line_scope"]>("ALL");
  const [stPerms, setStPerms] = useState<Record<string, boolean>>({});
  const [stVisibleTabs, setStVisibleTabs] = useState<string[]>(ALL_STANDARD_TABS);
  const [stNewPassword, setStNewPassword] = useState("");
  const [stClearPassword, setStClearPassword] = useState(false);
  const [stSaving, setStSaving] = useState(false);
  const [stError, setStError] = useState("");

  // 產編單筆修正
  const [skuQuery, setSkuQuery] = useState("");
  const [skuResults, setSkuResults] = useState<CatalogItem[]>([]);
  const [skuSearching, setSkuSearching] = useState(false);
  const [pickedSku, setPickedSku] = useState<CatalogItem | null>(null);
  const [editSkuCode, setEditSkuCode] = useState("");
  const [editSkuSpec, setEditSkuSpec] = useState("");
  const [editSkuUnit, setEditSkuUnit] = useState("支");
  const [editSkuDisabled, setEditSkuDisabled] = useState(false);
  const [skuSaving, setSkuSaving] = useState(false);
  const [skuFeedback, setSkuFeedback] = useState("");
  const [skuConfirmOpen, setSkuConfirmOpen] = useState(false);

  const loadOrg = useCallback(async () => {
    setLoading(true);
    try {
      const [orgRes, supRes] = await Promise.all([
        fetch("/api/admin/org", { cache: "no-store" }),
        fetch("/api/suppliers?includeInactive=true", { cache: "no-store" }),
      ]);
      const json = (await orgRes.json()) as {
        departments?: DepartmentItem[];
        jobTitles?: JobTitleItem[];
        staff?: StaffMemberItem[];
        migrationRequired?: boolean;
      };
      setDepartments(json.departments ?? []);
      setJobTitles(json.jobTitles ?? []);
      setStaff(json.staff ?? []);
      setMigrationRequired(Boolean(json.migrationRequired));

      if (supRes.ok) {
        const supJson = (await supRes.json()) as { suppliers?: SupplierItem[] };
        setSuppliers(supJson.suppliers ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const openSupplierModal = (sup?: SupplierItem) => {
    setEditingSup(sup ?? null);
    setSupName(sup?.name || "");
    setSupType(sup?.supplier_type || "配件廠");
    setSupContact(sup?.contact_name || "");
    setSupPhone(sup?.phone || "");
    setSupNote(sup?.note || "");
    setSupNewPassword("");
    setSupClearPassword(false);
    setSupError("");
    setSupModalOpen(true);
  };

  const handleSaveSupplier = async () => {
    setSupError("");
    if (!supName.trim()) {
      setSupError("請填寫協力廠名稱");
      return;
    }
    setSupSaving(true);
    try {
      const res = await fetch("/api/suppliers", {
        method: editingSup ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          editingSup
            ? {
                id: editingSup.id,
                name: supName.trim(),
                supplier_type: supType,
                contact_name: supContact.trim(),
                phone: supPhone.trim(),
                note: supNote.trim(),
              }
            : {
                name: supName.trim(),
                supplier_type: supType,
                contact_name: supContact.trim(),
                phone: supPhone.trim(),
                note: supNote.trim(),
              }
        ),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; supplier?: { id: string } };
      if (!res.ok || !json.ok) {
        setSupError(json.error || "儲存失敗");
        return;
      }
      const targetSupId = editingSup?.id || json.supplier?.id;
      if (isAdmin && targetSupId && (supNewPassword.trim() || supClearPassword)) {
        await fetch("/api/auth/password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "admin_reset",
            target_kind: "supplier",
            target_id: targetSupId,
            new_password: supNewPassword.trim(),
            clear_password: supClearPassword,
          }),
        });
      }
      setSupModalOpen(false);
      onOrgChanged();
      void loadOrg();
    } catch {
      setSupError("連線失敗");
    } finally {
      setSupSaving(false);
    }
  };

  const toggleSupplierActive = async (sup: SupplierItem) => {
    await fetch("/api/suppliers", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: sup.id, is_active: !sup.is_active }),
    });
    onOrgChanged();
    void loadOrg();
  };

  useEffect(() => {
    void loadOrg();
  }, [loadOrg, refreshSignal]);

  const openDictModal = (
    kind: "department" | "job_title",
    item?: { id: string; name: string; sort_order: number }
  ) => {
    const list = kind === "department" ? departments : jobTitles;
    setDictKind(kind);
    setEditingDict(item ?? null);
    setDictName(item?.name || "");
    setDictSort(String(item?.sort_order ?? (list.length + 1) * 10));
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
      void loadOrg();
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
    void loadOrg();
  };

  const handleConfirmDeleteDict = async () => {
    if (!deleteTarget) return;
    await fetch("/api/admin/org", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: deleteTarget.kind, id: deleteTarget.id }),
    });
    setDeleteTarget(null);
    onOrgChanged();
    void loadOrg();
  };

  const openStaffModal = (m?: StaffMemberItem) => {
    setEditingStaff(m ?? null);
    setStName(m?.display_name || "");
    setStDeptId(m?.department_id || departments[0]?.id || "");
    setStJobTitle(m?.job_title || jobTitles[0]?.name || "行政");
    setStFactory(m?.factory_scope || "ALL");
    setStLine(m?.line_scope || "ALL");
    setStPerms({
      can_schedule: Boolean(m?.can_schedule),
      can_confirm_mo: Boolean(m?.can_confirm_mo),
      can_order_supplier: Boolean(m?.can_order_supplier),
      can_approve_audit: Boolean(m?.can_approve_audit),
      can_reverse_tx: Boolean(m?.can_reverse_tx),
      can_void_docs: Boolean(m?.can_void_docs),
      can_manage_catalog: Boolean(m?.can_manage_catalog),
    });
    setStVisibleTabs(
      Array.isArray(m?.visible_tabs) && m.visible_tabs.length > 0
        ? m.visible_tabs
        : [...ALL_STANDARD_TABS]
    );
    setStNewPassword("");
    setStClearPassword(false);
    setStError("");
    setStaffModalOpen(true);
  };

  const handleSaveStaff = async () => {
    setStError("");
    if (!stName.trim()) {
      setStError("請填寫同事姓名");
      return;
    }
    setStSaving(true);
    try {
      const payload = {
        target: "staff",
        ...(editingStaff ? { id: editingStaff.id } : {}),
        display_name: stName.trim(),
        department_id: stDeptId || null,
        job_title: stJobTitle.trim() || "行政",
        factory_scope: stFactory,
        line_scope: stLine,
        visible_tabs: stVisibleTabs,
        ...stPerms,
      };
      const res = await fetch("/api/admin/org", {
        method: editingStaff ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; member?: { id: string } };
      if (!res.ok || !json.ok) {
        setStError(json.error || "儲存失敗");
        return;
      }
      const targetId = editingStaff?.id || json.member?.id;
      if (targetId && (stNewPassword.trim() || stClearPassword)) {
        await fetch("/api/auth/password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "admin_reset",
            target_kind: "staff",
            target_id: targetId,
            new_password: stNewPassword.trim(),
            clear_password: stClearPassword,
          }),
        });
      }
      setStaffModalOpen(false);
      onOrgChanged();
      void loadOrg();
    } catch {
      setStError("連線失敗");
    } finally {
      setStSaving(false);
    }
  };

  const toggleStaffActive = async (m: StaffMemberItem) => {
    await fetch("/api/admin/org", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "staff", id: m.id, is_active: !m.is_active }),
    });
    onOrgChanged();
    void loadOrg();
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
      setSkuFeedback(`已更新產編：${json.item?.sku || editSkuCode}（關聯單據已自動同步）`);
      setPickedSku(null);
      setSkuResults([]);
    } catch {
      setSkuFeedback("連線失敗");
    } finally {
      setSkuSaving(false);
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

      {/* 頂部書籤列 */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex flex-wrap rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
          <button
            type="button"
            onClick={() => setSubTab("org")}
            className={`whitespace-nowrap rounded-md px-2.5 md:px-3 py-1.5 text-xs font-bold transition-colors ${
              subTab === "org"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            單位與職位 ({departments.length}/{jobTitles.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("staff")}
            className={`whitespace-nowrap rounded-md px-2.5 md:px-3 py-1.5 text-xs font-bold transition-colors ${
              subTab === "staff"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            同事與權限 ({staff.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("suppliers")}
            className={`whitespace-nowrap rounded-md px-2.5 md:px-3 py-1.5 text-xs font-bold transition-colors ${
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
            className={`whitespace-nowrap rounded-md px-2.5 md:px-3 py-1.5 text-xs font-bold transition-colors ${
              subTab === "sku"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            產編修正工具
          </button>
        </div>

        <div className="flex items-center gap-2">
          {subTab !== "sku" && (
            <button
              type="button"
              onClick={() => void loadOrg()}
              aria-label="重新整理"
              className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          )}
          {subTab === "staff" && (
            <button
              type="button"
              onClick={() => openStaffModal()}
              className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
            >
              <Plus className="h-3.5 w-3.5" />
              新增同事
            </button>
          )}
          {subTab === "suppliers" && (
            <>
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
                  className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--secondary)]"
                >
                  <Eye className="h-3.5 w-3.5 text-[var(--primary)]" />
                  協力廠預覽
                </button>
              )}
              <button
                type="button"
                onClick={() => openSupplierModal()}
                className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
              >
                <Plus className="h-3.5 w-3.5" />
                新增協力廠
              </button>
            </>
          )}
        </div>
      </div>

      {/* 分頁 1：單位與職位管理（左右雙欄，皆支援新增／修改／刪除） */}
      {subTab === "org" && (
        loading ? (
          <div className="flex items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--card)] py-12 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            載入中...
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {/* 左：所屬單位 */}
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

            {/* 右：職位別 */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
              <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2 text-xs">
                <span className="font-bold text-[var(--foreground)]">
                  職位別 ({jobTitles.length})
                </span>
                <button
                  type="button"
                  onClick={() => openDictModal("job_title")}
                  className="whitespace-nowrap inline-flex items-center gap-1 rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary-foreground)]"
                >
                  <Plus className="h-3 w-3" />
                  新增職位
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
                    <th className="px-3 py-2 font-semibold">職位名稱</th>
                    <th className="px-2 py-2 text-center font-semibold">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {jobTitles.map((t, idx) => (
                    <tr key={t.id}>
                      <td className="px-2 py-2 text-center whitespace-nowrap space-x-0.5">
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
                        {t.name}
                      </td>
                      <td className="px-2 py-2 text-center whitespace-nowrap space-x-1">
                        <button
                          type="button"
                          onClick={() => openDictModal("job_title", t)}
                          className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] hover:bg-[var(--secondary)]"
                        >
                          修改
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setDeleteTarget({ kind: "job_title", id: t.id, name: t.name })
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
            </div>
          </div>
        )
      )}

      {/* 分頁 2：同事與權力下放 */}
      {subTab === "staff" && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              載入中...
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full table-fixed text-left text-xs">
                <colgroup>
                  <col className="w-[140px]" />
                  <col className="w-[100px]" />
                  <col className="w-[84px]" />
                  <col className="w-[132px]" />
                  <col />
                  <col className="w-[120px]" />
                </colgroup>
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                    <th className="px-3 py-2 font-semibold">姓名</th>
                    <th className="px-3 py-2 font-semibold">所屬單位</th>
                    <th className="px-3 py-2 font-semibold">職位</th>
                    <th className="px-2 py-2 font-semibold">
                      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1">
                        <span className="text-right">廠區</span>
                        <span className="text-center">×</span>
                        <span className="text-left">產線</span>
                      </div>
                    </th>
                    <th className="px-3 py-2 font-semibold">下放權限</th>
                    <th className="px-2 py-2 text-center font-semibold">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {staff.map((m) => (
                    <tr key={m.id} className={m.is_active ? "" : "opacity-55"}>
                      <td className="px-3 py-2.5 font-bold text-[var(--foreground)] truncate">
                        {m.display_name}
                      </td>
                      <td className="px-3 py-2.5 text-[var(--secondary-foreground)] truncate">
                        {m.department_name || "-"}
                      </td>
                      <td className="px-3 py-2.5 text-[var(--foreground)] truncate">
                        {m.job_title || "-"}
                      </td>
                      <td className="px-2 py-2.5 text-[11px] whitespace-nowrap">
                        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1">
                          <span className="text-right font-mono font-medium text-[var(--foreground)]">
                            {m.factory_scope === "ALL"
                              ? "全廠"
                              : m.factory_scope === "W3"
                              ? "倉庫"
                              : m.factory_scope}
                          </span>
                          <span className="text-center text-[var(--muted-foreground)]">·</span>
                          <span className="text-left text-[var(--secondary-foreground)]">
                            {m.line_scope === "ALL" ? "全產線" : m.line_scope}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {PERM_FLAGS.filter((p) => Boolean(m[p.key])).map((p) => (
                            <span
                              key={String(p.key)}
                              className="rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--foreground)]"
                            >
                              {p.label}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-2 py-2.5 text-center whitespace-nowrap space-x-1.5">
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
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 分頁 3：產編單筆修正工具 */}
      {subTab === "sku" && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-3 text-xs">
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
                    setEditSkuSpec(item.spec_summary);
                    setEditSkuUnit(item.unit || "支");
                    setEditSkuDisabled(item.is_disabled);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left hover:bg-[var(--secondary)]/60"
                >
                  <div className="min-w-0">
                    <div className="font-mono font-bold">{item.sku}</div>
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
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="mb-1 block font-semibold">產品編號</label>
                  <input
                    type="text"
                    value={editSkuCode}
                    onChange={(e) => setEditSkuCode(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold">單位</label>
                  <select
                    value={editSkuUnit}
                    onChange={(e) => setEditSkuUnit(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-xs"
                  >
                    {["支", "只", "片", "組", "捲", "包"].map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-end">
                  <label className="inline-flex items-center gap-2 py-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editSkuDisabled}
                      onChange={(e) => setEditSkuDisabled(e.target.checked)}
                    />
                    <span>停用此料號</span>
                  </label>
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
              <div className="flex justify-end">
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
        isDirty={Boolean(dictName.trim())}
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
        isDirty={Boolean(stName.trim())}
        onClose={() => setStaffModalOpen(false)}
        footer={
          <>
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
          </>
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
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">職位</label>
              <select
                value={stJobTitle}
                onChange={(e) => setStJobTitle(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                {jobTitles.map((t) => (
                  <option key={t.id} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold">廠區範圍</label>
              <select
                value={stFactory}
                onChange={(e) => setStFactory(e.target.value as StaffMemberItem["factory_scope"])}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                {FACTORY_SCOPES.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold">產線範圍（組長看板）</label>
              <select
                value={stLine}
                onChange={(e) => setStLine(e.target.value as StaffMemberItem["line_scope"])}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                {LINE_SCOPES.map((l) => (
                  <option key={l} value={l}>
                    {l === "ALL" ? "全產線" : l}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold">左側頁面可見權限</span>
              <button
                type="button"
                onClick={() =>
                  setStVisibleTabs(
                    stVisibleTabs.length === ALL_STANDARD_TABS.length
                      ? ["catalog"]
                      : [...ALL_STANDARD_TABS]
                  )
                }
                className="text-[11px] font-medium text-[var(--primary)] hover:underline"
              >
                {stVisibleTabs.length === ALL_STANDARD_TABS.length ? "僅留產編" : "全選"}
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              {VISIBLE_TAB_OPTIONS.map((t) => {
                const checked = stVisibleTabs.includes(t.id);
                return (
                  <label
                    key={t.id}
                    className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setStVisibleTabs((prev) =>
                            prev.includes(t.id) ? prev : [...prev, t.id]
                          );
                        } else {
                          setStVisibleTabs((prev) =>
                            prev.length > 1 ? prev.filter((x) => x !== t.id) : prev
                          );
                        }
                      }}
                    />
                    <span className="truncate">{t.label}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5">
            <div className="font-semibold">下放操作權限</div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {PERM_FLAGS.map((p) => (
                <label
                  key={String(p.key)}
                  className="flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={Boolean(stPerms[String(p.key)])}
                    onChange={(e) =>
                      setStPerms((prev) => ({
                        ...prev,
                        [String(p.key)]: e.target.checked,
                      }))
                    }
                  />
                  <span>{p.label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-2 border-t border-[var(--border)] pt-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold">登入密碼</span>
              {editingStaff && (
                <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={stClearPassword}
                    onChange={(e) => {
                      setStClearPassword(e.target.checked);
                      if (e.target.checked) setStNewPassword("");
                    }}
                  />
                  <span>清空密碼</span>
                </label>
              )}
            </div>
            <input
              type="password"
              disabled={stClearPassword}
              value={stNewPassword}
              onChange={(e) => setStNewPassword(e.target.value)}
              placeholder={editingStaff ? "輸入新密碼（留空不變）" : "設定密碼（留空可空白登入）"}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs disabled:opacity-40"
            />
          </div>

          {stError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {stError}
            </div>
          )}
        </div>
      </SafeFormModal>

      {/* 分頁 3：協力廠名單與協力廠預覽 */}
      {subTab === "suppliers" && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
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
            <>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full table-fixed text-left text-xs">
                  <colgroup>
                    <col className="w-[140px]" />
                    <col className="w-[100px]" />
                    <col className="w-[100px]" />
                    <col className="w-[130px]" />
                    <col />
                    <col className="w-[190px]" />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                      <th className="px-3 py-2 font-semibold">協力廠名稱</th>
                      <th className="px-3 py-2 font-semibold">類別</th>
                      <th className="px-3 py-2 font-semibold">聯絡人</th>
                      <th className="px-3 py-2 font-semibold">電話</th>
                      <th className="px-3 py-2 font-semibold">備註</th>
                      <th className="px-2 py-2 text-center font-semibold">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {suppliers.map((s) => (
                      <tr key={s.id} className={s.is_active ? "" : "opacity-55"}>
                        <td className="px-3 py-2.5 font-bold text-[var(--foreground)] truncate">
                          {s.name}
                        </td>
                        <td className="px-3 py-2.5 text-[var(--secondary-foreground)]">
                          {s.supplier_type}
                        </td>
                        <td className="px-3 py-2.5 text-[var(--foreground)] truncate">
                          {s.contact_name || "-"}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[var(--foreground)] truncate">
                          {s.phone || "-"}
                        </td>
                        <td className="px-3 py-2.5 text-[var(--muted-foreground)] truncate">
                          {s.note || "-"}
                        </td>
                        <td className="px-2 py-2.5 text-center whitespace-nowrap space-x-1.5">
                          {isAdmin && onEnterSupplierPortal && s.is_active && (
                            <button
                              type="button"
                              onClick={() => onEnterSupplierPortal(s.name)}
                              className="inline-flex items-center gap-0.5 rounded border border-[var(--primary)]/40 bg-[var(--site-js1-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--site-js1-text)]"
                            >
                              <Eye className="h-3 w-3" />
                              預覽
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openSupplierModal(s)}
                            className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] hover:bg-[var(--secondary)]"
                          >
                            編輯
                          </button>
                          <button
                            type="button"
                            onClick={() => void toggleSupplierActive(s)}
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
                {suppliers.map((s) => (
                  <div
                    key={s.id}
                    className={`p-3 space-y-1.5 text-xs ${s.is_active ? "" : "opacity-55"}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-bold text-[var(--foreground)]">{s.name}</span>
                        <span className="ml-2 text-[11px] text-[var(--muted-foreground)]">
                          {s.supplier_type}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {isAdmin && onEnterSupplierPortal && s.is_active && (
                          <button
                            type="button"
                            onClick={() => onEnterSupplierPortal(s.name)}
                            className="inline-flex items-center gap-0.5 rounded border border-[var(--primary)]/40 bg-[var(--site-js1-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--site-js1-text)]"
                          >
                            <Eye className="h-3 w-3" />
                            預覽
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openSupplierModal(s)}
                          className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px]"
                        >
                          編輯
                        </button>
                        <button
                          type="button"
                          onClick={() => void toggleSupplierActive(s)}
                          className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)]"
                        >
                          {s.is_active ? "停用" : "啟用"}
                        </button>
                      </div>
                    </div>
                    {(s.contact_name || s.phone || s.note) && (
                      <div className="text-[11px] text-[var(--muted-foreground)]">
                        {[s.contact_name, s.phone, s.note].filter(Boolean).join(" · ")}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* 新增 / 編輯協力廠彈窗 */}
      <SafeFormModal
        open={supModalOpen}
        title={editingSup ? "編輯協力廠" : "新增協力廠"}
        isDirty={Boolean(supName.trim())}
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
              disabled={supSaving || !supName.trim()}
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
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">協力廠名稱</label>
              <input
                type="text"
                value={supName}
                onChange={(e) => setSupName(e.target.value)}
                placeholder="例：昌龍"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">廠商類別</label>
              <select
                value={supType}
                onChange={(e) => setSupType(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                {SUPPLIER_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block text-[var(--muted-foreground)]">聯絡人（選填）</label>
              <input
                type="text"
                value={supContact}
                onChange={(e) => setSupContact(e.target.value)}
                placeholder="輸入聯絡人"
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
              <div className="flex items-center justify-between">
                <span className="font-semibold">協力廠登入密碼（選填）</span>
                {editingSup && (
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={supClearPassword}
                      onChange={(e) => {
                        setSupClearPassword(e.target.checked);
                        if (e.target.checked) setSupNewPassword("");
                      }}
                    />
                    <span>清空密碼</span>
                  </label>
                )}
              </div>
              <input
                type="password"
                disabled={supClearPassword}
                value={supNewPassword}
                onChange={(e) => setSupNewPassword(e.target.value)}
                placeholder="設定或重設協力廠登入密碼"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs disabled:opacity-40"
              />
            </div>
          )}

          {supError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {supError}
            </div>
          )}
        </div>
      </SafeFormModal>

      <NoticeDialog
        open={Boolean(deleteTarget)}
        mode="confirm"
        title="貼心提醒"
        message={
          deleteTarget?.kind === "department"
            ? `確定要刪除所屬單位「${deleteTarget.name}」嗎？該單位下的同事會自動改為「未分配」，不會刪除同事資料。`
            : `確定要刪除職位「${deleteTarget?.name}」嗎？`
        }
        confirmText="確定刪除"
        cancelText="取消"
        danger
        onConfirm={() => void handleConfirmDeleteDict()}
        onCancel={() => setDeleteTarget(null)}
      />

      <NoticeDialog
        open={skuConfirmOpen}
        mode="confirm"
        title="貼心提醒"
        message={`確定要將「${pickedSku?.sku}」更新為「${editSkuCode}」（單位：${editSkuUnit}）嗎？所有關聯的庫存與單據會自動連動更新。`}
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
