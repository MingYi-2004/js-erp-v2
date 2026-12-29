"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Plus,
  Loader2,
  Send,
  Pencil,
  Trash2,
  AlertCircle,
  CheckCircle2,
  Factory,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { NoticeDialog } from "@/components/NoticeDialog";
import { QuantityInput } from "@/components/QuantityInput";
import { DatePickerInput } from "@/components/DatePickerInput";
import {
  DEFAULT_SITES,
  getSiteBadgeClass,
  isDefaultJs1Product,
  resolveJs1SiteCode,
  type CatalogItem,
  type SiteItem,
  type StockReplenishRuleItem,
} from "@/types/erp";

interface StockReplenishPanelProps {
  sites: SiteItem[];
  canStockPlan: boolean;
  isOnline: boolean;
  refreshSignal: number;
  onSubmitted: () => void;
  modalOnly?: boolean;
  externalOpen?: boolean;
  initialShipDate?: string;
  onExternalClose?: () => void;
  onSwitchToAdhocSchedule?: (shipDate: string) => void;
}

function getDefaultShipDate(): string {
  const d = new Date();
  d.setDate(d.getDate() + 3);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

export function StockReplenishPanel({
  sites,
  canStockPlan,
  isOnline,
  refreshSignal,
  onSubmitted,
  modalOnly = false,
  externalOpen = false,
  initialShipDate,
  onExternalClose,
  onSwitchToAdhocSchedule,
}: StockReplenishPanelProps) {
  const activeSites = sites.length > 0 ? sites : DEFAULT_SITES;
  const activeFactories = useMemo(
    () => activeSites.filter((s) => s.is_active && s.site_type === "factory"),
    [activeSites]
  );
  const activeFactoriesRef = useRef(activeFactories);
  activeFactoriesRef.current = activeFactories;
  const hasLoadedRef = useRef(false);

  const [rules, setRules] = useState<StockReplenishRuleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [q, setQ] = useState("");
  const [lineFilter, setLineFilter] = useState<"全部" | "線槽" | "線架" | "燈槽">("全部");
  const [shipDate, setShipDate] = useState(getDefaultShipDate);

  // 即時勾選與數量／廠區草稿（大小月免改基準即可調整本次補產量）
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [qtyDrafts, setQtyDrafts] = useState<Record<string, number>>({});
  const [factoryDrafts, setFactoryDrafts] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // 新增／編輯固定備庫品項彈窗
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<StockReplenishRuleItem | null>(null);
  const [ruleSku, setRuleSku] = useState("");
  const [ruleSpec, setRuleSpec] = useState("");
  const [ruleUnit, setRuleUnit] = useState("支");
  const [skuQuery, setSkuQuery] = useState("");
  const [skuResults, setSkuResults] = useState<CatalogItem[]>([]);
  const [skuSearching, setSkuSearching] = useState(false);
  const [ruleDefaultQty, setRuleDefaultQty] = useState(50);
  const [ruleFactory, setRuleFactory] = useState("");
  const [ruleNote, setRuleNote] = useState("");
  const [savingRule, setSavingRule] = useState(false);
  const [ruleError, setRuleError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<StockReplenishRuleItem | null>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadRules = useCallback(async () => {
    const isInitial = !hasLoadedRef.current;
    if (isInitial) setLoading(true);
    try {
      const res = await fetch("/api/stock-plan", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        items?: StockReplenishRuleItem[];
        migrationRequired?: boolean;
      };
      const list = json.items ?? [];
      setRules(list);
      setMigrationRequired(Boolean(json.migrationRequired));

      const fallbackFactory = activeFactoriesRef.current[0]?.code || "JS1";
      setQtyDrafts((prev) => {
        const next: Record<string, number> = {};
        for (const r of list) {
          next[r.id] = prev[r.id] ?? r.effective_qty ?? r.default_qty;
        }
        return next;
      });
      setFactoryDrafts((prev) => {
        const next: Record<string, string> = {};
        for (const r of list) {
          next[r.id] = prev[r.id] || r.suggested_factory || fallbackFactory;
        }
        return next;
      });
      setCheckedIds((prev) => prev.filter((id) => list.some((r) => r.id === id)));
      hasLoadedRef.current = true;
    } finally {
      if (isInitial) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (modalOnly && !externalOpen) return;
    void loadRules();
  }, [loadRules, refreshSignal, modalOnly, externalOpen]);

  useEffect(() => {
    if (modalOnly && externalOpen) {
      if (initialShipDate) setShipDate(initialShipDate);
      setCheckedIds([]);
      setFeedback(null);
    }
  }, [modalOnly, externalOpen, initialShipDate]);

  const filteredRules = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return rules.filter((r) => {
      if (lineFilter !== "全部" && r.nature !== lineFilter) return false;
      if (!kw) return true;
      const hay = `${r.sku} ${r.spec_summary || ""} ${r.note || ""}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [rules, q, lineFilter]);

  const toggleCheck = (id: string) => {
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAllVisible = () => {
    const ids = filteredRules.map((r) => r.id);
    const allChecked = ids.length > 0 && ids.every((id) => checkedIds.includes(id));
    if (allChecked) {
      setCheckedIds((prev) => prev.filter((id) => !ids.includes(id)));
    } else {
      setCheckedIds((prev) => Array.from(new Set([...prev, ...ids])));
    }
  };

  const selectedRules = useMemo(
    () => rules.filter((r) => checkedIds.includes(r.id) && (qtyDrafts[r.id] ?? r.default_qty) > 0),
    [rules, checkedIds, qtyDrafts]
  );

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
          `/api/catalog?q=${encodeURIComponent(trimmed)}&pageSize=25&stockableOnly=true&smartPrefix=true`,
          { cache: "no-store" }
        );
        const json = (await res.json()) as { items?: CatalogItem[] };
        // 僅顯示自製主體／彎頭（排除配件）
        const nonAcc = (json.items ?? []).filter(
          (c) => c.attribute !== "配件" && c.nature !== "配件"
        );
        setSkuResults(nonAcc);
      } finally {
        setSkuSearching(false);
      }
    }, 240);
  };

  const openModal = (r?: StockReplenishRuleItem) => {
    setEditingRule(r ?? null);
    setRuleSku(r?.sku || "");
    setRuleSpec(r?.spec_summary || "");
    setRuleUnit(r?.unit || "支");
    setSkuQuery("");
    setSkuResults([]);
    setRuleDefaultQty(r?.default_qty || 50);
    setRuleFactory(r?.preferred_factory || "");
    setRuleNote(r?.note || "");
    setRuleError("");
    setModalOpen(true);
  };

  const handleSaveRule = async () => {
    if (!ruleSku || ruleDefaultQty <= 0) {
      setRuleError("請選擇主體／彎頭產品編號並填寫基準補產量");
      return;
    }
    setSavingRule(true);
    setRuleError("");
    try {
      const res = await fetch("/api/stock-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sku: ruleSku,
          default_qty: ruleDefaultQty,
          preferred_factory: ruleFactory,
          note: ruleNote.trim(),
          is_active: true,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setRuleError(json.error || "儲存失敗");
        return;
      }
      setModalOpen(false);
      void loadRules();
    } catch {
      setRuleError("連線失敗");
    } finally {
      setSavingRule(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    await fetch(`/api/stock-plan?id=${encodeURIComponent(deleteTarget.id)}`, {
      method: "DELETE",
    });
    setDeleteTarget(null);
    void loadRules();
  };

  const handleSubmitBatch = async () => {
    setConfirmOpen(false);
    if (selectedRules.length === 0) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/stock-plan", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "submit_batch",
          ship_date: shipDate,
          items: selectedRules.map((r) => ({
            rule_id: r.id,
            sku: r.sku,
            qty: qtyDrafts[r.id] ?? r.default_qty,
            factory_code: factoryDrafts[r.id] || r.suggested_factory || "JS1",
            note: r.note || "",
          })),
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        createdCount?: number;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setFeedback({ kind: "err", text: json.error || "送入生產排程失敗" });
        return;
      }
      setFeedback({
        kind: "ok",
        text: `已將 ${json.createdCount ?? selectedRules.length} 項備庫單送入「生產排程」（標記：廠內備庫；組長點製作完成後將自動入庫結單）`,
      });
      setCheckedIds([]);
      onSubmitted();
      if (modalOnly) {
        onExternalClose?.();
      } else {
        void loadRules();
      }
    } catch {
      setFeedback({ kind: "err", text: "連線失敗，請稍後重試" });
    } finally {
      setSubmitting(false);
    }
  };

  if (modalOnly) {
    return (
      <SafeFormModal
        open={Boolean(externalOpen)}
        title="備庫排程快速送單"
        subtitle="勾選固定備庫常備品一鍵送入生產排程（標記：廠內備庫）"
        maxWidthClass="max-w-2xl"
        headerExtra={
          onSwitchToAdhocSchedule ? (
            <button
              type="button"
              onClick={() => onSwitchToAdhocSchedule(shipDate)}
              className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-2.5 py-1 text-[11px] font-bold text-[var(--site-js1-text)] hover:opacity-90"
            >
              <Plus className="h-3 w-3" />
              臨時指定其他品項
            </button>
          ) : undefined
        }
        onClose={() => onExternalClose?.()}
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <span className="text-[11px] text-[var(--muted-foreground)]">
              已選 <strong className="text-[var(--foreground)]">{selectedRules.length}</strong> 項
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onExternalClose?.()}
                className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button
                type="button"
                disabled={submitting || !isOnline || selectedRules.length === 0}
                onClick={() => void handleSubmitBatch()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-bold text-[var(--primary-foreground)] disabled:opacity-40"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                送出生產排程 ({selectedRules.length})
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          {/* 頂部：目標交期 + 產線快篩 + 搜尋 */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-[var(--muted-foreground)] whitespace-nowrap">
                目標交期
              </span>
              <DatePickerInput
                value={shipDate}
                onChange={setShipDate}
                className="w-[138px]"
              />
            </div>

            <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
              {(["全部", "線槽", "線架", "燈槽"] as const).map((ln) => (
                <button
                  key={ln}
                  type="button"
                  onClick={() => setLineFilter(ln)}
                  className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
                    lineFilter === ln
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  }`}
                >
                  {ln}
                </button>
              ))}
            </div>

            <div className="relative flex-1 min-w-[140px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜尋固定備庫品項"
                className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>
          </div>

          {feedback && (
            <div
              className={`rounded-lg border px-3 py-2 text-xs font-semibold ${
                feedback.kind === "ok"
                  ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--site-jsh-text)]"
                  : "border-[var(--error)] bg-red-50 text-[var(--error)]"
              }`}
            >
              {feedback.text}
            </div>
          )}

          {loading ? (
            <div className="py-10 flex items-center justify-center text-[var(--muted-foreground)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              讀取固定備庫清單中...
            </div>
          ) : filteredRules.length === 0 ? (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] py-8 px-4 text-center space-y-2 text-[var(--muted-foreground)]">
              <div>
                {rules.length === 0
                  ? "目前尚未建立固定備庫常備品清單"
                  : "查無符合篩選條件的備庫品項"}
              </div>
              {onSwitchToAdhocSchedule && (
                <button
                  type="button"
                  onClick={() => onSwitchToAdhocSchedule(shipDate)}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-bold text-[var(--primary-foreground)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  改為臨時指定其他品項（廠內備庫）
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-1 text-[11px] text-[var(--muted-foreground)]">
                <button
                  type="button"
                  onClick={toggleAllVisible}
                  className="font-semibold text-[var(--primary)] hover:underline"
                >
                  {filteredRules.every((r) => checkedIds.includes(r.id))
                    ? "取消全選目前清單"
                    : `全選目前清單 (${filteredRules.length})`}
                </button>
                <span>可自由調整本次補產數量與廠區</span>
              </div>

              <div className="max-h-[340px] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--background)] divide-y divide-[var(--border)] scrollbar-thin">
                {filteredRules.map((r) => {
                  const isChecked = checkedIds.includes(r.id);
                  const curQty = qtyDrafts[r.id] ?? r.effective_qty ?? r.default_qty;
                  const curFac =
                    factoryDrafts[r.id] ||
                    r.suggested_factory ||
                    activeFactories[0]?.code ||
                    "JS1";
                  const avail = r.available_qty ?? 0;
                  const safety = r.safety_stock ?? 0;
                  const isLow = safety > 0 && avail < safety;
                  return (
                    <div
                      key={r.id}
                      className={`px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                        isChecked ? "bg-[var(--site-js1-bg)]/45" : ""
                      }`}
                    >
                      <label className="flex items-start gap-2 min-w-0 flex-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleCheck(r.id)}
                          className="mt-1 shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--foreground)] break-words">
                            {r.spec_summary || r.sku}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[10px] text-[var(--muted-foreground)]">
                            <span>{r.sku}</span>
                            <span className={isLow ? "font-bold text-[var(--error)]" : ""}>
                              可用 {avail} / 安全 {safety}
                            </span>
                            {(r.in_production_qty ?? 0) > 0 && (
                              <span className="text-[var(--primary)]">
                                排產中 +{r.in_production_qty}
                              </span>
                            )}
                          </div>
                        </div>
                      </label>

                      <div className="flex items-center gap-1.5 shrink-0 pl-5 sm:pl-0">
                        <select
                          value={curFac}
                          onChange={(e) =>
                            setFactoryDrafts((prev) => ({ ...prev, [r.id]: e.target.value }))
                          }
                          className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2 text-[11px] font-bold"
                        >
                          {activeFactories.map((f) => (
                            <option key={f.code} value={f.code}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          inputMode="numeric"
                          value={String(curQty)}
                          onChange={(e) => {
                            const v = parseInt(e.target.value.replace(/[^0-9]/g, "") || "0", 10) || 0;
                            setQtyDrafts((prev) => ({ ...prev, [r.id]: v }));
                            if (v > 0 && !checkedIds.includes(r.id)) {
                              setCheckedIds((prev) => [...prev, r.id]);
                            }
                          }}
                          className="h-8 w-16 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2 text-right font-mono text-xs font-bold"
                        />
                        <span className="text-[11px] text-[var(--muted-foreground)]">
                          {r.unit || "支"}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </SafeFormModal>
    );
  }

  return (
    <div className="space-y-2.5 md:space-y-3">
      {/* 頂部工具列（手機兩排緊湊固定；電腦單排） */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex flex-col md:flex-row md:flex-wrap md:items-center gap-2 shadow-sm md:shadow-none">
          <div className="flex items-center gap-1.5 md:contents">
            <div className="relative flex-1 min-w-0 md:min-w-[160px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜尋備庫編號或規格"
                className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs focus:border-[var(--primary)] focus:outline-none"
              />
            </div>

            {canStockPlan && (
              <button
                type="button"
                onClick={() => openModal()}
                className="hidden md:inline-flex shrink-0 h-8 whitespace-nowrap items-center gap-1 rounded-lg border border-[var(--primary)] bg-[var(--site-js1-bg)] px-2.5 text-xs font-bold text-[var(--site-js1-text)] hover:bg-[var(--primary)] hover:text-[var(--primary-foreground)] transition-colors"
              >
                <Plus className="h-3.5 w-3.5" />
                加入備庫品項
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-1.5 md:contents">
            <div className="inline-flex h-8 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
              {(["全部", "線槽", "線架", "燈槽"] as const).map((ln) => (
                <button
                  key={ln}
                  type="button"
                  onClick={() => setLineFilter(ln)}
                  className={`whitespace-nowrap inline-flex items-center rounded-md px-2 text-xs font-bold transition-colors ${
                    lineFilter === ln
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  }`}
                >
                  {ln}
                </button>
              ))}
            </div>

            {canStockPlan && (
              <button
                type="button"
                disabled={submitting || !isOnline || selectedRules.length === 0}
                onClick={() => setConfirmOpen(true)}
                className="shrink-0 h-8 md:ml-auto whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 md:px-3 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                <span>送排程 ({selectedRules.length})</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 預計完成日設定與說明列 */}
      {canStockPlan && rules.length > 0 && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-[var(--muted-foreground)]">
            <Factory className="h-3.5 w-3.5 text-[var(--primary)] shrink-0" />
            <span>
              僅顯示已加入的固定常備主體／彎頭，送出後標記「<strong className="text-[var(--foreground)]">廠內備庫</strong>」且組長完工即自動入庫結單。
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[11px] font-semibold text-[var(--foreground)] whitespace-nowrap">
              預定完成日
            </span>
            <div className="w-[144px]">
              <DatePickerInput value={shipDate} onChange={setShipDate} className="h-7 py-1 text-xs" />
            </div>
          </div>
        </div>
      )}

      {migrationRequired && (
        <div className="rounded-xl border border-amber-400 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          尚未建立備庫排程資料表，請先至 Supabase SQL Editor 執行 <code>013_order_workflow_and_stock_replenish.sql</code>。
        </div>
      )}

      {feedback && (
        <div
          className={`rounded-xl border px-3.5 py-2 text-xs font-medium flex items-center gap-1.5 ${
            feedback.kind === "ok"
              ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--success)]"
              : "border-[var(--error)] bg-red-50 text-[var(--error)]"
          }`}
        >
          {feedback.kind === "ok" ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 對照清單本體 */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center py-14 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            載入對照資料中...
          </div>
        ) : filteredRules.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-14 px-4 text-center text-xs text-[var(--muted-foreground)]">
            <Factory className="h-7 w-7 opacity-40" />
            <span>
              {rules.length === 0
                ? "尚未加入固定備庫品項，請點右上角「加入備庫品項」或在「產編查詢／廠房庫存」詳情內勾選加入。"
                : "查無符合篩選條件的備庫品項"}
            </span>
          </div>
        ) : (
          <>
            {/* 手機版：緊湊對照卡片 */}
            <div className="md:hidden divide-y divide-[var(--border)]">
              <div className="flex items-center justify-between bg-[var(--secondary)] px-3 py-2 text-[11px]">
                <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={
                      filteredRules.length > 0 &&
                      filteredRules.every((r) => checkedIds.includes(r.id))
                    }
                    onChange={toggleAllVisible}
                    className="h-3.5 w-3.5 accent-[var(--primary)]"
                  />
                  <span>全選本頁 ({filteredRules.length})</span>
                </label>
                <span className="text-[var(--muted-foreground)]">勾選後改量即可送排程</span>
              </div>
              {filteredRules.map((r) => {
                const checked = checkedIds.includes(r.id);
                const avail = r.available_qty ?? 0;
                const safety = r.safety_stock ?? 0;
                const inProd = r.in_production_qty ?? 0;
                const isShort = safety > 0 && avail + inProd < safety;
                return (
                  <div
                    key={r.id}
                    className={`p-3 space-y-2 text-xs ${
                      checked ? "bg-[var(--site-js1-bg)]/45" : ""
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleCheck(r.id)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--primary)]"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-[var(--foreground)] leading-snug break-words">
                          {r.spec_summary || r.sku}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[var(--muted-foreground)]">
                          <span>{r.sku}</span>
                          {isShort && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 font-sans font-bold text-amber-800">
                              低於安全庫存
                            </span>
                          )}
                        </div>
                      </div>
                      {canStockPlan && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => openModal(r)}
                            className="rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--muted-foreground)]"
                            aria-label="編輯"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(r)}
                            className="rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--muted-foreground)] hover:text-[var(--error)]"
                            aria-label="移除"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* 即時水位對照列 */}
                    <div className="grid grid-cols-3 gap-1 rounded-lg bg-[var(--background)] p-1.5 text-center font-mono text-[10px]">
                      <div>
                        <div className="text-[var(--muted-foreground)]">各廠可用</div>
                        <div
                          className={`font-bold ${
                            avail < 0 ? "text-[var(--error)]" : "text-[var(--foreground)]"
                          }`}
                        >
                          {avail}
                        </div>
                        {(r.reserved_qty ?? 0) > 0 && (
                          <div className="text-[9px] text-[var(--muted-foreground)]">
                            預扣 {r.reserved_qty}
                          </div>
                        )}
                      </div>
                      <div>
                        <div className="text-[var(--muted-foreground)]">製作中</div>
                        <div className="font-bold text-[var(--primary)]">{inProd}</div>
                      </div>
                      <div>
                        <div className="text-[var(--muted-foreground)]">安全庫存</div>
                        <div className="font-bold text-[var(--muted-foreground)]">{safety}</div>
                      </div>
                    </div>

                    {/* 廠區＋本次補產量 */}
                    <div className="flex items-center justify-between gap-2">
                      <select
                        value={factoryDrafts[r.id] || r.suggested_factory || "JS1"}
                        onChange={(e) =>
                          setFactoryDrafts((prev) => ({ ...prev, [r.id]: e.target.value }))
                        }
                        className="h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs font-semibold"
                      >
                        {activeFactories.map((f) => (
                          <option key={f.code} value={f.code}>
                            {f.name}
                          </option>
                        ))}
                      </select>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-[var(--muted-foreground)]">補產量</span>
                        <input
                          type="number"
                          min={1}
                          value={qtyDrafts[r.id] ?? r.default_qty}
                          onChange={(e) => {
                            const n = Math.max(1, parseInt(e.target.value || "1", 10) || 1);
                            setQtyDrafts((prev) => ({ ...prev, [r.id]: n }));
                            if (!checked) setCheckedIds((prev) => [...prev, r.id]);
                          }}
                          className="h-8 w-20 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-right font-mono text-xs font-bold"
                        />
                        <span className="text-[11px] text-[var(--muted-foreground)]">
                          {r.unit || "支"}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 電腦／平板版：對照表格 */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]">
                    <th className="w-10 px-3 py-2 text-center">
                      <input
                        type="checkbox"
                        checked={
                          filteredRules.length > 0 &&
                          filteredRules.every((r) => checkedIds.includes(r.id))
                        }
                        onChange={toggleAllVisible}
                        className="h-3.5 w-3.5 accent-[var(--primary)]"
                      />
                    </th>
                    <th className="px-3 py-2 font-semibold">主體／彎頭規格</th>
                    <th className="w-[180px] px-2 py-2 text-right font-semibold">各廠庫存</th>
                    <th className="w-[74px] px-2 py-2 text-right font-semibold">製作中</th>
                    <th className="w-[82px] px-2 py-2 text-right font-semibold">安全庫存</th>
                    <th className="w-[100px] px-2 py-2 font-semibold">指派廠區</th>
                    <th className="w-[126px] px-2 py-2 text-right font-semibold">本次補產量</th>
                    <th className="w-[76px] px-2 py-2 text-center font-semibold">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filteredRules.map((r) => {
                    const checked = checkedIds.includes(r.id);
                    const avail = r.available_qty ?? 0;
                    const safety = r.safety_stock ?? 0;
                    const inProd = r.in_production_qty ?? 0;
                    const isShort = safety > 0 && avail + inProd < safety;
                    return (
                      <tr
                        key={r.id}
                        className={
                          checked
                            ? "bg-[var(--site-js1-bg)]/50"
                            : isShort
                            ? "bg-amber-50/40 hover:bg-amber-50/70"
                            : "hover:bg-[var(--secondary)]/50"
                        }
                      >
                        <td className="px-3 py-2.5 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCheck(r.id)}
                            className="h-3.5 w-3.5 accent-[var(--primary)]"
                          />
                        </td>
                        <td className="px-3 py-2.5 min-w-0">
                          <div className="font-semibold text-[var(--foreground)]">
                            {r.spec_summary || r.sku}
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--muted-foreground)]">
                            <span className="font-mono text-[10px]">{r.sku}</span>
                            {r.note && <span>· {r.note}</span>}
                            {isShort && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                                缺口 {safety - (avail + inProd)}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-2.5 text-right">
                          <div className="flex flex-wrap justify-end gap-1 font-mono text-[10px]">
                            {activeSites.map((s) => {
                              const sq =
                                r.site_available_quantities?.[s.code] ??
                                r.site_quantities?.[s.code] ??
                                0;
                              return (
                                <span
                                  key={s.code}
                                  className={`rounded border px-1.5 py-0.5 font-semibold ${getSiteBadgeClass(
                                    s.code,
                                    activeSites
                                  )}`}
                                >
                                  {s.name}{" "}
                                  <strong className={sq < 0 ? "text-[var(--error)]" : ""}>
                                    {sq}
                                  </strong>
                                </span>
                              );
                            })}
                          </div>
                          {(r.reserved_qty ?? 0) > 0 && (
                            <div className="mt-0.5 font-mono text-[10px] text-[var(--muted-foreground)]">
                              預扣 {r.reserved_qty}
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-2.5 text-right font-mono font-bold text-[var(--primary)]">
                          {inProd}
                        </td>
                        <td className="px-2 py-2.5 text-right font-mono text-[var(--muted-foreground)]">
                          {safety}
                        </td>
                        <td className="px-2 py-2.5">
                          <select
                            value={factoryDrafts[r.id] || r.suggested_factory || "JS1"}
                            onChange={(e) =>
                              setFactoryDrafts((prev) => ({ ...prev, [r.id]: e.target.value }))
                            }
                            className="h-7 w-full rounded border border-[var(--border)] bg-[var(--background)] px-1.5 text-xs font-semibold"
                          >
                            {activeFactories.map((f) => (
                              <option key={f.code} value={f.code}>
                                {f.name}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-2 py-2.5 text-right">
                          <div className="inline-flex items-center gap-1">
                            <input
                              type="number"
                              min={1}
                              value={qtyDrafts[r.id] ?? r.default_qty}
                              onChange={(e) => {
                                const n = Math.max(1, parseInt(e.target.value || "1", 10) || 1);
                                setQtyDrafts((prev) => ({ ...prev, [r.id]: n }));
                                if (!checked) setCheckedIds((prev) => [...prev, r.id]);
                              }}
                              className="h-7 w-16 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-right font-mono text-xs font-bold"
                            />
                            <span className="text-[11px] text-[var(--muted-foreground)]">
                              {r.unit || "支"}
                            </span>
                          </div>
                        </td>
                        <td className="px-2 py-2.5 text-center whitespace-nowrap">
                          {canStockPlan && (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openModal(r)}
                                className="rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                                title="編輯基準量"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(r)}
                                className="rounded border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--muted-foreground)] hover:text-[var(--error)]"
                                title="從清單移除"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* 加入／編輯固定備庫品項彈窗 */}
      <SafeFormModal
        open={modalOpen}
        title={editingRule ? "編輯備庫品項" : "加入備庫排程品項（主體／彎頭）"}
        onClose={() => setModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-2 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={savingRule || !ruleSku}
              onClick={() => void handleSaveRule()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-4 py-2 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {savingRule && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              儲存
            </button>
          </>
        }
      >
        <div className="space-y-3.5 text-xs min-h-[280px]">
          <div>
            <label className="mb-1 block font-semibold">主體／彎頭產品編號</label>
            {ruleSku ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--primary)] bg-[var(--background)] px-3 py-2">
                <div className="min-w-0">
                  <div className="font-mono font-bold">{ruleSku}</div>
                  <div className="truncate text-[11px] text-[var(--muted-foreground)]">{ruleSpec}</div>
                </div>
                {!editingRule && (
                  <button
                    type="button"
                    onClick={() => {
                      setRuleSku("");
                      setRuleSpec("");
                      setSkuQuery("");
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
                  placeholder="輸入編號或規格（自動排除配件）"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-2 pl-8 pr-3 text-xs"
                />
                {skuSearching && (
                  <Loader2 className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-[var(--muted-foreground)]" />
                )}
                {skuResults.length > 0 && (
                  <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-48 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)] shadow-xl">
                    {skuResults.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setRuleSku(c.sku);
                          setRuleSpec(c.spec_summary);
                          setRuleUnit(c.unit || "支");
                          if (!editingRule) {
                            const js1Code = resolveJs1SiteCode(activeFactories);
                            if (isDefaultJs1Product(c) && js1Code) {
                              setRuleFactory(js1Code);
                            }
                          }
                          setSkuResults([]);
                        }}
                        className="w-full px-3 py-1.5 text-left hover:bg-[var(--secondary)]"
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

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-semibold">基準補產量</label>
              <QuantityInput
                size="sm"
                min={1}
                value={ruleDefaultQty}
                rightLabel={ruleUnit}
                onChange={setRuleDefaultQty}
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">預設生產廠區</label>
              <select
                value={ruleFactory}
                onChange={(e) => setRuleFactory(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
              >
                <option value="">自動依產線決定</option>
                {activeFactories.map((f) => (
                  <option key={f.code} value={f.code}>
                    {f.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block font-semibold">備註（選填）</label>
            <input
              type="text"
              value={ruleNote}
              onChange={(e) => setRuleNote(e.target.value)}
              placeholder="例如：常備主力規格"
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
        open={confirmOpen}
        mode="confirm"
        title="貼心提醒"
        message={`確定將已勾選的 ${selectedRules.length} 項常備品項送入「生產排程」（預定完成日 ${shipDate}，標記為「廠內備庫」，組長按製作完成後自動入庫結單）？`}
        confirmText="確認送入排程"
        cancelText="取消"
        onConfirm={() => void handleSubmitBatch()}
        onCancel={() => setConfirmOpen(false)}
      />

      <NoticeDialog
        open={Boolean(deleteTarget)}
        mode="confirm"
        title="貼心提醒"
        danger
        message={`確定將「${deleteTarget?.sku} · ${deleteTarget?.spec_summary || ""}」從備庫排程固定清單移除？`}
        confirmText="移除"
        cancelText="取消"
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
      {/* 手機端左下角懸浮「加入備庫品項」按鈕 */}
      {canStockPlan && (
        <button
          type="button"
          onClick={() => openModal()}
          className="md:hidden fixed left-3 mobile-fab-bottom z-30 inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 py-3 text-xs font-bold text-[var(--primary-foreground)] shadow-lg active:scale-95 transition-transform"
        >
          <Plus className="h-4 w-4" />
          加入備庫
        </button>
      )}
    </div>
  );
}
