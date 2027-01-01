"use client";

import React, { useEffect, useState } from "react";
import { CalendarClock, Loader2, CheckCircle2 } from "lucide-react";
import type { RecurringPoRuleItem } from "@/types/erp";

interface SkuRecurringPoCardProps {
  sku: string;
  unit: string;
  defaultSupplier: string | null;
  supplierNames: string[];
  canOrderSupplier: boolean;
  dragHandle?: React.ReactNode;
}

/**
 * 產編／庫存詳情內「每月定期自動下訂」快速設定卡（預設每月 25 號遇假日提前，模式 B 待確認）
 */
export function SkuRecurringPoCard({
  sku,
  unit,
  defaultSupplier,
  supplierNames,
  canOrderSupplier,
  dragHandle,
}: SkuRecurringPoCardProps) {
  const [rule, setRule] = useState<RecurringPoRuleItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [supplier, setSupplier] = useState(defaultSupplier || supplierNames[0] || "");
  const [qty, setQty] = useState(100);
  const [day, setDay] = useState(25);
  const [leadDays, setLeadDays] = useState(7);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [tip, setTip] = useState("");

  useEffect(() => {
    if (!canOrderSupplier || !sku) return;
    let cancelled = false;
    setLoading(true);
    setTip("");
    fetch(`/api/recurring-po?sku=${encodeURIComponent(sku)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { rule?: RecurringPoRuleItem | null }) => {
        if (cancelled) return;
        const r = j.rule ?? null;
        setRule(r);
        if (r) {
          setEnabled(r.is_active);
          setSupplier(r.supplier_name || defaultSupplier || supplierNames[0] || "");
          setQty(r.default_qty || 100);
          setDay(r.day_of_month || 25);
          setLeadDays(r.lead_days ?? 7);
          setNote(r.supplier_note || "");
        } else {
          setEnabled(false);
          setSupplier(defaultSupplier || supplierNames[0] || "");
          setQty(100);
          setDay(25);
          setLeadDays(7);
          setNote("");
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sku, canOrderSupplier, defaultSupplier, supplierNames]);

  if (!canOrderSupplier) return null;

  const handleSave = async () => {
    setTip("");
    if (enabled && (!supplier.trim() || qty <= 0)) {
      setTip("請先選擇協力廠並填入大於 0 的數量");
      return;
    }
    setSaving(true);
    try {
      if (!enabled && rule) {
        const res = await fetch("/api/recurring-po", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "update", id: rule.id, is_active: false }),
        });
        if (res.ok) {
          setRule({ ...rule, is_active: false });
          setTip("已停用此產品定期下訂");
        }
      } else if (enabled) {
        const res = await fetch("/api/recurring-po", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sku,
            supplier_name: supplier.trim(),
            default_qty: Math.max(1, Math.floor(qty)),
            day_of_month: Math.max(1, Math.min(28, Math.floor(day || 25))),
            lead_days: Math.max(0, Math.min(90, Math.floor(leadDays || 7))),
            supplier_note: note.trim(),
            is_active: true,
          }),
        });
        const json = (await res.json()) as { ok?: boolean; error?: string; rule?: RecurringPoRuleItem };
        if (!res.ok || !json.ok) {
          setTip(json.error || "儲存失敗");
        } else {
          if (json.rule) setRule(json.rule);
          setTip("已儲存定期下訂設定");
        }
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3.5 space-y-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--foreground)]">
          {dragHandle}
          <CalendarClock className="h-3.5 w-3.5 text-[var(--primary)]" />
          每月定期自動下訂
        </span>
        <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px] font-medium">
          <input
            type="checkbox"
            disabled={loading}
            checked={enabled}
            onChange={(e) => {
              setEnabled(e.target.checked);
              setTip("");
            }}
          />
          <span>{enabled ? "已啟用" : "未啟用"}</span>
        </label>
      </div>

      {loading ? (
        <div className="text-[11px] text-[var(--muted-foreground)]">讀取設定中...</div>
      ) : enabled ? (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-0.5 block text-[10.5px] text-[var(--muted-foreground)]">
                下訂協力廠
              </label>
              <select
                value={supplier}
                onChange={(e) => setSupplier(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px]"
              >
                <option value="">選擇協力廠</option>
                {supplierNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-0.5 block text-[10.5px] text-[var(--muted-foreground)]">
                每月常態數量（{unit || "支"}）
              </label>
              <input
                type="number"
                min={1}
                value={qty}
                onChange={(e) => setQty(Math.max(1, parseInt(e.target.value || "1", 10) || 1))}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1 font-mono text-[11px]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-0.5 block text-[10.5px] text-[var(--muted-foreground)]">
                每月下訂日（遇假日提前）
              </label>
              <input
                type="number"
                min={1}
                max={28}
                value={day}
                onChange={(e) =>
                  setDay(Math.max(1, Math.min(28, parseInt(e.target.value || "25", 10) || 25)))
                }
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1 font-mono text-[11px]"
              />
            </div>
            <div>
              <label className="mb-0.5 block text-[10.5px] text-[var(--muted-foreground)]">
                預交天數（+天）
              </label>
              <input
                type="number"
                min={0}
                max={90}
                value={leadDays}
                onChange={(e) =>
                  setLeadDays(Math.max(0, Math.min(90, parseInt(e.target.value || "7", 10) || 0)))
                }
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1 font-mono text-[11px]"
              />
            </div>
          </div>

          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="備註（選填，例：每月固定備料）"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px]"
          />

          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-[var(--muted-foreground)]">
              大小月可至「協力廠下訂 → 定期」統一調量後送出
            </span>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {saving && <Loader2 className="h-3 w-3 animate-spin" />}
              儲存設定
            </button>
          </div>
        </div>
      ) : rule?.is_active ? (
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-[var(--muted-foreground)]">按儲存即可停用</span>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-[11px] font-semibold"
          >
            儲存停用
          </button>
        </div>
      ) : (
        <div className="text-[11px] text-[var(--muted-foreground)]">
          勾選「啟用」即可設定每月固定日（預設 25 號遇假日自動提前）向協力廠定期備料。
        </div>
      )}

      {tip && (
        <div className="flex items-center gap-1 text-[11px] font-semibold text-[var(--success)]">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          <span>{tip}</span>
        </div>
      )}
    </div>
  );
}
