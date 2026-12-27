"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarClock,
  CheckCircle2,
  Loader2,
  Plus,
  Search,
  Send,
  Trash2,
  AlertCircle,
  PauseCircle,
  PlayCircle,
  Pencil,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { NoticeDialog } from "@/components/NoticeDialog";
import { QuantityInput } from "@/components/QuantityInput";
import type { CatalogItem, RecurringPoRuleItem, SupplierItem } from "@/types/erp";

interface RecurringPoPanelProps {
  suppliers: SupplierItem[];
  canOrderSupplier: boolean;
  isOnline: boolean;
  refreshSignal: number;
  onSubmitted: () => void;
  onDueCountChange?: (count: number) => void;
}

/**
 * 每月定期下訂工作台（模式 B：預設每月 25 號遇假日自動提前產生待確認清單，支援大小月即時改量後一鍵送出正式訂單）
 */
export function RecurringPoPanel({
  suppliers,
  canOrderSupplier,
  isOnline,
  refreshSignal,
  onSubmitted,
  onDueCountChange,
}: RecurringPoPanelProps) {
  const [rules, setRules] = useState<RecurringPoRuleItem[]>([]);
  const [currentYm, setCurrentYm] = useState("");
  const [todayIso, setTodayIso] = useState("");
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [loading, setLoading] = useState(true);
  const hasLoadedRef = useRef(false);

  // 本月大小月臨時數量草稿 + 勾選清單
  const [qtyDrafts, setQtyDrafts] = useState<Record<string, number>>({});
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [submittingBatch, setSubmittingBatch] = useState(false);
  const [confirmSendOpen, setConfirmSendOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // 新增／編輯規則彈窗
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<RecurringPoRuleItem | null>(null);
  const [ruleSku, setRuleSku] = useState("");
  const [ruleSpec, setRuleSpec] = useState("");
  const [ruleUnit, setRuleUnit] = useState("支");
  const [skuQuery, setSkuQuery] = useState("");
  const [skuResults, setSkuResults] = useState<CatalogItem[]>([]);
  const [skuSearching, setSkuSearching] = useState(false);
  const [ruleSupplier, setRuleSupplier] = useState("");
  const [ruleDefaultQty, setRuleDefaultQty] = useState(100);
  const [ruleDay, setRuleDay] = useState(25);
  const [ruleLeadDays, setRuleLeadDays] = useState(7);
  const [ruleSupNote, setRuleSupNote] = useState("");
  const [ruleIntNote, setRuleIntNote] = useState("");
  const [savingRule, setSavingRule] = useState(false);
  const [ruleError, setRuleError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<RecurringPoRuleItem | null>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeSuppliers = useMemo(() => suppliers.filter((s) => s.is_active), [suppliers]);

  const loadRules = useCallback(async () => {
    const isInitial = !hasLoadedRef.current;
    if (isInitial) setLoading(true);
    try {
      const res = await fetch("/api/recurring-po", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        items?: RecurringPoRuleItem[];
        dueCount?: number;
        currentYm?: string;
        todayIso?: string;
        migrationRequired?: boolean;
      };
      const list = json.items ?? [];
      setRules(list);
      setCurrentYm(json.currentYm || "");
      setTodayIso(json.todayIso || "");
      setMigrationRequired(Boolean(json.migrationRequired));
      onDueCountChange?.(json.dueCount ?? 0);

      const drafts: Record<string, number> = {};
      const autoCheck: string[] = [];
      for (const r of list) {
        drafts[r.id] = r.effective_qty ?? r.default_qty;
        if (r.is_active && !r.is_submitted_this_month && !r.is_skipped_this_month) {
          autoCheck.push(r.id);
        }
      }
      setQtyDrafts(drafts);
      setCheckedIds(autoCheck);
      hasLoadedRef.current = true;
    } finally {
      if (isInitial) setLoading(false);
    }
  }, [onDueCountChange]);

  useEffect(() => {
    void loadRules();
  }, [loadRules, refreshSignal]);

  const searchCatalog = (qText: string) => {
    setSkuQuery(qText);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    const trimmed = qText.trim();
    if (!trimmed) {
      setSkuResults([]);
      setSkuSearching(false);
      return;
    }
    searchTimerRef.current = setTimeout(async () => {
      setSkuSearching(true);
      try {
        const res = await fetch(
          `/api/catalog?q=${encodeURIComponent(trimmed)}&attribute=${encodeURIComponent("配件")}&pageSize=20&stockableOnly=true&smartPrefix=true`,
          { cache: "no-store" }
        );
        const json = (await res.json()) as { items?: CatalogItem[] };
        setSkuResults(json.items ?? []);
      } finally {
        setSkuSearching(false);
      }
    }, 240);
  };

  const openModal = (r?: RecurringPoRuleItem) => {
    setEditingRule(r ?? null);
    setRuleSku(r?.sku || "");
    setRuleSpec(r?.spec_summary || "");
    setRuleUnit(r?.unit || "支");
    setSkuQuery("");
    setSkuResults([]);
    setRuleSupplier(r?.supplier_name || activeSuppliers[0]?.name || "");
    setRuleDefaultQty(r?.default_qty || 100);
    setRuleDay(r?.day_of_month || 25);
    setRuleLeadDays(r?.lead_days ?? 7);
    setRuleSupNote(r?.supplier_note || "");
    setRuleIntNote(r?.internal_note || "");
    setRuleError("");
    setModalOpen(true);
  };

  const handleSaveRule = async () => {
    setRuleError("");
    if (!ruleSku) {
      setRuleError("請選擇產品編號");
      return;
    }
    if (!ruleSupplier) {
      setRuleError("請選擇協力廠");
      return;
    }
    if (ruleDefaultQty <= 0) {
      setRuleError("預設數量須大於 0");
      return;
    }
    setSavingRule(true);
    try {
      const res = await fetch("/api/recurring-po", {
        method: editingRule ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          editingRule
            ? {
                action: "update",
                id: editingRule.id,
                supplier_name: ruleSupplier,
                default_qty: ruleDefaultQty,
                day_of_month: ruleDay,
                lead_days: ruleLeadDays,
                supplier_note: ruleSupNote,
                internal_note: ruleIntNote,
              }
            : {
                sku: ruleSku,
                supplier_name: ruleSupplier,
                default_qty: ruleDefaultQty,
                day_of_month: ruleDay,
                lead_days: ruleLeadDays,
                supplier_note: ruleSupNote,
                internal_note: ruleIntNote,
              }
        ),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setRuleError(json.error || "儲存失敗");
        return;
      }
      setModalOpen(false);
      setFeedback({ kind: "ok", text: `已儲存定期下訂規則：${ruleSku}` });
      void loadRules();
    } catch {
      setRuleError("連線失敗");
    } finally {
      setSavingRule(false);
    }
  };

  const handlePersistMonthOverride = async (r: RecurringPoRuleItem, nextQty: number) => {
    const cleanQty = Math.max(1, Math.floor(nextQty || r.default_qty));
    setQtyDrafts((prev) => ({ ...prev, [r.id]: cleanQty }));
    await fetch("/api/recurring-po", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "update",
        id: r.id,
        month_override_qty: cleanQty === r.default_qty ? null : cleanQty,
      }),
    });
  };

  const handleToggleSkipMonth = async (r: RecurringPoRuleItem) => {
    const nextSkip = !r.is_skipped_this_month;
    await fetch("/api/recurring-po", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "update",
        id: r.id,
        skip_this_month: nextSkip,
      }),
    });
    void loadRules();
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    await fetch("/api/recurring-po", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: deleteTarget.id }),
    });
    setDeleteTarget(null);
    void loadRules();
  };

  const submitCheckedBatch = async () => {
    const targets = rules.filter(
      (r) =>
        checkedIds.includes(r.id) &&
        r.is_active &&
        !r.is_submitted_this_month &&
        !r.is_skipped_this_month
    );
    if (targets.length === 0) return;
    setConfirmSendOpen(false);
    setSubmittingBatch(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/recurring-po", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "submit_batch",
          items: targets.map((t) => ({
            id: t.id,
            qty: qtyDrafts[t.id] ?? t.effective_qty ?? t.default_qty,
          })),
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        createdCount?: number;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setFeedback({ kind: "err", text: json.error || "送出訂單失敗" });
        return;
      }
      setFeedback({
        kind: "ok",
        text: `已成功送出 ${json.createdCount ?? 0} 張本月定期協力廠訂單（協力廠端已即時同步）`,
      });
      onSubmitted();
      void loadRules();
    } catch {
      setFeedback({ kind: "err", text: "連線失敗，請稍後重試" });
    } finally {
      setSubmittingBatch(false);
    }
  };

  const selectableRules = rules.filter(
    (r) => r.is_active && !r.is_submitted_this_month && !r.is_skipped_this_month
  );
  const dueRules = selectableRules.filter((r) => r.is_due);
  const selectedReadyCount = selectableRules.filter((r) => checkedIds.includes(r.id)).length;

  return (
    <div className="space-y-3 text-xs">
      {migrationRequired && (
        <div className="flex items-start gap-2 rounded-xl border border-[var(--warning)] bg-amber-50/70 px-3.5 py-2.5 text-xs text-[var(--foreground)]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" />
          <span>
            請先至 Supabase SQL Editor 執行{" "}
            <code className="rounded bg-[var(--secondary)] px-1 font-mono text-[11px]">
              012_transfer_perm_and_auto_po.sql
            </code>{" "}
            以啟用每月定期下訂清單。
          </span>
        </div>
      )}

      {feedback && (
        <div
          className={`flex items-center gap-1.5 rounded-xl border px-3.5 py-2.5 font-medium ${
            feedback.kind === "ok"
              ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--success)]"
              : "border-[var(--error)] bg-red-50 text-[var(--error)]"
          }`}
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 模式 B 頂部操作與大小月調整說明條 */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5 font-bold text-[var(--foreground)]">
              <CalendarClock className="h-4 w-4 text-[var(--primary)]" />
              <span>每月定期協力廠下訂（{currentYm || "本月"} · 模式 B 確認送出）</span>
            </div>
            <div className="text-[11px] text-[var(--muted-foreground)]">
              預設每月 25 號下單（遇週末或國定假日自動提前至前一個上班日）；大小月可直接於下方調整「本月數量」或按「暫停本月」，確認後一鍵正式送出給協力廠。
            </div>
          </div>

          {canOrderSupplier && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => openModal()}
                className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)]"
              >
                <Plus className="h-3.5 w-3.5" />
                新增定期項目
              </button>
              <button
                type="button"
                disabled={!isOnline || submittingBatch || selectedReadyCount === 0}
                onClick={() => setConfirmSendOpen(true)}
                className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
              >
                {submittingBatch ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                一鍵確認送出訂單 ({selectedReadyCount})
              </button>
            </div>
          )}
        </div>

        {dueRules.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--warning)] bg-amber-50/80 px-3 py-2 text-[11px] font-semibold text-[var(--warning)]">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>
              今日（{todayIso}）已達本月定期下訂日，共有 {dueRules.length} 項待確認！請核對大小月數量後點選「一鍵確認送出訂單」。
            </span>
          </div>
        )}
      </div>

      {/* 清單 */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center py-12 text-[var(--muted-foreground)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            載入中...
          </div>
        ) : rules.length === 0 ? (
          <div className="py-12 text-center text-[var(--muted-foreground)] space-y-1">
            <div>尚未設定任何每月定期下訂產品</div>
            <div className="text-[11px]">
              可點右上角「+ 新增定期項目」，或於「產編查詢」詳情內直接開啟該產品的每月自動下訂。
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {rules.map((r) => {
              const disabledRow =
                !r.is_active || r.is_submitted_this_month || r.is_skipped_this_month;
              const checked = !disabledRow && checkedIds.includes(r.id);
              const draftQty = qtyDrafts[r.id] ?? r.effective_qty ?? r.default_qty;
              const isOverridden = draftQty !== r.default_qty;

              return (
                <div
                  key={r.id}
                  className={`p-3 flex flex-col md:flex-row md:items-center justify-between gap-2.5 ${
                    disabledRow ? "bg-[var(--background)]/60 opacity-70" : ""
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    {canOrderSupplier && (
                      <input
                        type="checkbox"
                        disabled={disabledRow}
                        checked={checked}
                        onChange={() =>
                          setCheckedIds((prev) =>
                            prev.includes(r.id) ? prev.filter((x) => x !== r.id) : [...prev, r.id]
                          )
                        }
                        className="mt-1 h-4 w-4 shrink-0"
                      />
                    )}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-bold text-[var(--foreground)]">
                          {r.sku}
                        </span>
                        <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] font-semibold">
                          {r.supplier_name}
                        </span>
                        <span className="font-mono text-[10.5px] text-[var(--muted-foreground)]">
                          本月下單日 {r.effective_date?.slice(5)}（每月 {r.day_of_month} 號）
                        </span>
                        {r.shifted_earlier && (
                          <span
                            title={r.shift_reason}
                            className="rounded border border-[var(--warning)]/60 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--warning)]"
                          >
                            遇假日提前
                          </span>
                        )}
                        {r.is_submitted_this_month && (
                          <span className="text-[10.5px] font-bold text-[var(--success)]">
                            本月已送出
                          </span>
                        )}
                        {r.is_skipped_this_month && !r.is_submitted_this_month && (
                          <span className="text-[10.5px] font-bold text-[var(--muted-foreground)]">
                            本月已暫停
                          </span>
                        )}
                        {r.is_due && (
                          <span className="text-[10.5px] font-bold text-[var(--error)]">
                            已到期待確認
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-medium text-[var(--foreground)] break-words">
                        {r.spec_summary}
                      </div>
                      {r.supplier_note && (
                        <div className="text-[10.5px] text-[var(--muted-foreground)]">
                          備註：{r.supplier_note}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 大小月本月下訂量即時調整 + 暫停/編輯/刪除 */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0 justify-end">
                    <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1">
                      <span className="text-[10.5px] text-[var(--muted-foreground)] whitespace-nowrap">
                        本月量
                      </span>
                      <input
                        type="number"
                        min={1}
                        disabled={!canOrderSupplier || r.is_submitted_this_month}
                        value={draftQty}
                        onChange={(e) => {
                          const v = parseInt(e.target.value || "0", 10);
                          setQtyDrafts((prev) => ({
                            ...prev,
                            [r.id]: Number.isFinite(v) && v > 0 ? v : 1,
                          }));
                        }}
                        onBlur={() => void handlePersistMonthOverride(r, draftQty)}
                        className={`w-16 rounded border bg-[var(--card)] px-1.5 py-0.5 text-right font-mono text-xs font-bold focus:border-[var(--primary)] focus:outline-none ${
                          isOverridden
                            ? "border-[var(--warning)] text-[var(--warning)]"
                            : "border-[var(--border)] text-[var(--foreground)]"
                        }`}
                      />
                      <span className="text-[10.5px] text-[var(--muted-foreground)]">
                        {r.unit || "支"}
                      </span>
                      <span className="text-[10px] text-[var(--muted-foreground)]">
                        (常態 {r.default_qty})
                      </span>
                    </div>

                    {canOrderSupplier && (
                      <div className="flex items-center gap-1">
                        {!r.is_submitted_this_month && (
                          <button
                            type="button"
                            onClick={() => void handleToggleSkipMonth(r)}
                            title={r.is_skipped_this_month ? "恢復本月下訂" : "本月暫停一次"}
                            className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px] font-medium hover:bg-[var(--secondary)]"
                          >
                            {r.is_skipped_this_month ? (
                              <>
                                <PlayCircle className="h-3 w-3 text-[var(--success)]" />
                                恢復
                              </>
                            ) : (
                              <>
                                <PauseCircle className="h-3 w-3 text-[var(--muted-foreground)]" />
                                暫停本月
                              </>
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openModal(r)}
                          title="編輯常態規則"
                          className="rounded-md border border-[var(--border)] bg-[var(--background)] p-1.5 hover:bg-[var(--secondary)]"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(r)}
                          title="刪除規則"
                          className="rounded-md border border-[var(--error)]/50 bg-[var(--background)] p-1.5 text-[var(--error)] hover:bg-red-50"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 新增 / 編輯定期規則彈窗 */}
      <SafeFormModal
        open={modalOpen}
        title={editingRule ? `編輯定期下訂 · ${editingRule.sku}` : "新增每月定期下訂項目"}
        isDirty={Boolean(ruleSku || skuQuery.trim())}
        onClose={() => setModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={savingRule || !ruleSku || !ruleSupplier}
              onClick={() => void handleSaveRule()}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {savingRule && <Loader2 className="h-3 w-3 animate-spin" />}
              儲存規則
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs min-h-[300px]">
          <div>
            <label className="mb-1 block font-semibold">產品編號</label>
            {ruleSku ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--primary)] bg-[var(--background)] px-2.5 py-1.5">
                <div className="min-w-0">
                  <div className="font-mono font-bold">{ruleSku}</div>
                  <div className="truncate text-[11px] text-[var(--secondary-foreground)]">
                    {ruleSpec}
                  </div>
                </div>
                {!editingRule && (
                  <button
                    type="button"
                    onClick={() => {
                      setRuleSku("");
                      setRuleSpec("");
                    }}
                    className="shrink-0 rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[11px]"
                  >
                    重選
                  </button>
                )}
              </div>
            ) : (
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
                <input
                  type="text"
                  value={skuQuery}
                  onChange={(e) => searchCatalog(e.target.value)}
                  placeholder="搜尋配件或產編"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-1.5 pl-8 pr-7 text-xs focus:border-[var(--primary)] focus:outline-none"
                />
                {skuSearching && (
                  <Loader2 className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-[var(--muted-foreground)]" />
                )}
                {skuResults.length > 0 && (
                  <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-44 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)] shadow-xl scrollbar-thin">
                    {skuResults.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setRuleSku(c.sku);
                          setRuleSpec(c.spec_summary);
                          setRuleUnit(c.unit || "支");
                          if (c.default_supplier) setRuleSupplier(c.default_supplier);
                          setSkuResults([]);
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
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">協力廠</label>
              <select
                value={ruleSupplier}
                onChange={(e) => setRuleSupplier(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                <option value="">請選擇協力廠</option>
                {activeSuppliers.map((s) => (
                  <option key={s.id} value={s.name}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold">常態下訂量（{ruleUnit}）</label>
              <QuantityInput
                size="sm"
                min={1}
                value={ruleDefaultQty}
                rightLabel={ruleUnit}
                onChange={setRuleDefaultQty}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">每月下訂日（1～28 號）</label>
              <input
                type="number"
                min={1}
                max={28}
                value={ruleDay}
                onChange={(e) =>
                  setRuleDay(Math.max(1, Math.min(28, parseInt(e.target.value || "25", 10) || 25)))
                }
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 font-mono text-xs"
              />
              <div className="mt-0.5 text-[10px] text-[var(--muted-foreground)]">
                預設 25 號，遇假日自動提前
              </div>
            </div>
            <div>
              <label className="mb-1 block font-semibold">預交天數（下單後 +天）</label>
              <input
                type="number"
                min={0}
                max={90}
                value={ruleLeadDays}
                onChange={(e) =>
                  setRuleLeadDays(
                    Math.max(0, Math.min(90, parseInt(e.target.value || "7", 10) || 0))
                  )
                }
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 font-mono text-xs"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block font-semibold">給協力廠備註（選填）</label>
            <input
              type="text"
              value={ruleSupNote}
              onChange={(e) => setRuleSupNote(e.target.value)}
              placeholder="例：每月例行備料"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>

          <div>
            <label className="mb-1 block font-semibold">內部備註（選填，協力廠不可見）</label>
            <input
              type="text"
              value={ruleIntNote}
              onChange={(e) => setRuleIntNote(e.target.value)}
              placeholder="輸入內部備註"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
            />
          </div>

          {ruleError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {ruleError}
            </div>
          )}
        </div>
      </SafeFormModal>

      <NoticeDialog
        open={confirmSendOpen}
        mode="confirm"
        title="貼心提醒 · 確認送出定期下訂"
        message={`確定要依目前調整後的本月數量，一次送出 ${selectedReadyCount} 張正式協力廠訂單嗎？送出後協力廠端將立即看到這些訂單，且本月不會重複觸發。`}
        confirmText="確認送出訂單"
        cancelText="取消"
        onConfirm={() => void submitCheckedBatch()}
        onCancel={() => setConfirmSendOpen(false)}
      />

      <NoticeDialog
        open={Boolean(deleteTarget)}
        mode="confirm"
        title="貼心提醒"
        message={`確定要移除「${deleteTarget?.sku || ""}」的每月定期下訂規則嗎？（不影響已成立的歷史訂單）`}
        confirmText="確定移除"
        cancelText="取消"
        danger
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
