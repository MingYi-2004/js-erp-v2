"use client";

import React, { useEffect, useState } from "react";
import { Factory, Loader2, CheckCircle2 } from "lucide-react";
import {
  DEFAULT_SITES,
  type SiteItem,
  type StockReplenishRuleItem,
} from "@/types/erp";

interface SkuStockPlanCardProps {
  sku: string;
  unit: string;
  sites: SiteItem[];
  canStockPlan: boolean;
  dragHandle?: React.ReactNode;
}

/**
 * 產編／庫存詳情內「加入備庫排程固定清單」快速設定卡（僅限自製主體／彎頭）
 */
export function SkuStockPlanCard({
  sku,
  unit,
  sites,
  canStockPlan,
  dragHandle,
}: SkuStockPlanCardProps) {
  const factories = (sites.length > 0 ? sites : DEFAULT_SITES).filter(
    (s) => s.is_active && s.site_type === "factory"
  );
  const [rule, setRule] = useState<StockReplenishRuleItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [qty, setQty] = useState(50);
  const [preferredFactory, setPreferredFactory] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [tip, setTip] = useState("");

  useEffect(() => {
    if (!canStockPlan || !sku) return;
    let cancelled = false;
    setLoading(true);
    setTip("");
    fetch(`/api/stock-plan?sku=${encodeURIComponent(sku)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { rule?: StockReplenishRuleItem | null }) => {
        if (cancelled) return;
        const r = j.rule ?? null;
        setRule(r);
        if (r) {
          setEnabled(r.is_active);
          setQty(r.default_qty || 50);
          setPreferredFactory(r.preferred_factory || "");
          setNote(r.note || "");
        } else {
          setEnabled(false);
          setQty(50);
          setPreferredFactory("");
          setNote("");
        }
      })
      .catch(() => {
        if (!cancelled) setRule(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sku, canStockPlan]);

  if (!canStockPlan) return null;

  const handleSave = async () => {
    setSaving(true);
    setTip("");
    try {
      const res = await fetch("/api/stock-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sku,
          default_qty: Math.max(1, qty),
          preferred_factory: preferredFactory,
          note: note.trim(),
          is_active: enabled,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        rule?: StockReplenishRuleItem;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setTip(json.error || "儲存失敗");
        return;
      }
      setRule(json.rule ?? null);
      setTip("已儲存至備庫排程清單");
      setTimeout(() => setTip(""), 2200);
    } catch {
      setTip("連線失敗");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3.5 space-y-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--foreground)]">
          {dragHandle}
          <Factory className="h-3.5 w-3.5 text-[var(--primary)]" />
          備庫排程固定清單
        </span>
        {loading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--muted-foreground)]" />
        ) : (
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-[var(--primary)]"
            />
            <span className={enabled ? "font-bold text-[var(--primary)]" : "text-[var(--muted-foreground)]"}>
              {enabled ? "已加入" : "未加入"}
            </span>
          </label>
        )}
      </div>

      {!loading && (enabled || rule) && (
        <div className="space-y-2 border-t border-[var(--border)] pt-2">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block mb-0.5 text-[10px] text-[var(--muted-foreground)]">
                基準補產量（{unit}）
              </label>
              <input
                type="number"
                min={1}
                value={qty}
                onChange={(e) => setQty(Math.max(1, parseInt(e.target.value || "1", 10) || 1))}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-right font-mono text-xs font-bold"
              />
            </div>
            <div>
              <label className="block mb-0.5 text-[10px] text-[var(--muted-foreground)]">
                預設廠區
              </label>
              <select
                value={preferredFactory}
                onChange={(e) => setPreferredFactory(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-xs"
              >
                <option value="">自動依產線</option>
                {factories.map((f) => (
                  <option key={f.code} value={f.code}>
                    {f.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block mb-0.5 text-[10px] text-[var(--muted-foreground)]">
              備註（選填）
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例如：主力常備規格"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-xs"
            />
          </div>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            {tip ? (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--success)]">
                <CheckCircle2 className="h-3 w-3" />
                {tip}
              </span>
            ) : (
              <span className="text-[10px] text-[var(--muted-foreground)]">
                可在左側「備庫排程」集中對照並一鍵下單
              </span>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="shrink-0 whitespace-nowrap rounded-lg bg-[var(--primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {saving ? "儲存中..." : "儲存設定"}
            </button>
          </div>
        </div>
      )}

      {!loading && !enabled && !rule && (
        <p className="text-[10.5px] leading-relaxed text-[var(--muted-foreground)]">
          勾選「加入」後，本規格將出現在「備庫排程」集中對照庫存與製作中數量，方便一鍵送排程補庫。
        </p>
      )}
    </div>
  );
}
