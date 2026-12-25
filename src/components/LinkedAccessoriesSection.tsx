"use client";

import React, { useEffect, useState } from "react";
import { Package, MessageSquare, Loader2, CheckCircle2 } from "lucide-react";
import { getSiteLabel, type ReservationItem, type SiteItem } from "@/types/erp";

interface LinkedAccessoriesSectionProps {
  moNo?: string | null;
  customerName?: string;
  operatorName?: string;
  sites: SiteItem[];
  isOnline: boolean;
  onSelectionChange: (selectedItems: ReservationItem[]) => void;
}

/**
 * 同張 OO 製造單關聯配件預扣區塊（共用元件：客戶自取 / 外務配送 / 外車配送）
 * - 自動抓取相同 mo_no 的進行中配件預扣單
 * - 支援勾選與主體排程一併出貨扣庫結單
 * - 若配件庫存不足，可一鍵發通聯 @陳明義 提醒排單或調撥
 */
export function LinkedAccessoriesSection({
  moNo,
  customerName = "",
  operatorName = "",
  sites,
  isOnline,
  onSelectionChange,
}: LinkedAccessoriesSectionProps) {
  const cleanMo = (moNo || "").trim();
  const [items, setItems] = useState<ReservationItem[]>([]);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [notifyingId, setNotifyingId] = useState<string | null>(null);
  const [notifiedIds, setNotifiedIds] = useState<string[]>([]);

  useEffect(() => {
    if (!cleanMo) {
      setItems([]);
      setCheckedIds([]);
      onSelectionChange([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    fetch(
      `/api/reservations?activeOnly=true&includeVoided=false&moNo=${encodeURIComponent(cleanMo)}`,
      { cache: "no-store" }
    )
      .then((r) => r.json())
      .then((j: { items?: ReservationItem[] }) => {
        if (cancelled) return;
        const list = j.items ?? [];
        setItems(list);
        const allIds = list.map((x) => x.id);
        setCheckedIds(allIds);
        onSelectionChange(list);
      })
      .catch(() => {
        if (!cancelled) {
          setItems([]);
          setCheckedIds([]);
          onSelectionChange([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cleanMo]);

  const toggleId = (id: string) => {
    setCheckedIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      onSelectionChange(items.filter((x) => next.includes(x.id)));
      return next;
    });
  };

  const handleNotifyAdmin = async (r: ReservationItem) => {
    if (!isOnline) return;
    setNotifyingId(r.id);
    try {
      const siteLabel = getSiteLabel(r.site_code, sites);
      const onHand = r.site_on_hand_qty ?? 0;
      const avail = r.site_available_qty ?? 0;
      const content = [
        `【配件庫存不足提醒（請注意排單或調撥）】`,
        `單據：${r.customer_project || customerName}（單號 ${r.mo_no || cleanMo}｜預交 ${r.due_date}）`,
        `品項：${r.spec_summary || r.sku}（${r.sku}）`,
        `出貨需求：${r.remaining_qty} ${r.unit || "只"}（${siteLabel} 在庫 ${onHand}、可用淨量 ${avail}）`,
        `請協助確認是否需由他廠調撥或排單補貨。`,
      ].join("\n");

      const res = await fetch("/api/comms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "message",
          sender_name: operatorName || "系統",
          recipient_names: ["陳明義"],
          content,
          ref_type: "RESERVATION",
          ref_id: r.id,
          ref_label: `${r.mo_no || cleanMo} · ${r.sku}`,
          due_date: r.due_date || null,
          due_period: "不限",
        }),
      });
      if (res.ok) {
        setNotifiedIds((prev) => (prev.includes(r.id) ? prev : [...prev, r.id]));
      }
    } finally {
      setNotifyingId(null);
    }
  };

  if (!cleanMo) return null;
  if (loading) {
    return (
      <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-[11px] text-[var(--muted-foreground)]">
        <Loader2 className="h-3 w-3 animate-spin" />
        檢查同單號關聯配件預扣...
      </div>
    );
  }
  if (items.length === 0) return null;

  return (
    <div className="rounded-xl border border-[var(--site-js1-border)] bg-[var(--site-js1-bg)]/45 p-2.5 space-y-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 font-bold text-[var(--site-js1-text)]">
          <Package className="h-3.5 w-3.5 shrink-0" />
          同單關聯配件預扣（{checkedIds.length}/{items.length} 項，將隨主體一併扣庫結單）
        </span>
        {items.length > 1 && (
          <button
            type="button"
            onClick={() => {
              const allSelected = checkedIds.length === items.length;
              const nextIds = allSelected ? [] : items.map((x) => x.id);
              setCheckedIds(nextIds);
              onSelectionChange(allSelected ? [] : items);
            }}
            className="shrink-0 text-[11px] font-semibold text-[var(--primary)] hover:underline"
          >
            {checkedIds.length === items.length ? "取消全選" : "全選"}
          </button>
        )}
      </div>

      <div className="divide-y divide-[var(--border)]/70 rounded-lg border border-[var(--border)] bg-[var(--card)]">
        {items.map((r) => {
          const checked = checkedIds.includes(r.id);
          const onHand = r.site_on_hand_qty ?? 0;
          const isShort = onHand < r.remaining_qty;
          const isNotified = notifiedIds.includes(r.id);
          return (
            <div key={r.id} className="p-2 flex items-center justify-between gap-2">
              <label className="flex items-start gap-2 min-w-0 flex-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleId(r.id)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--primary)]"
                />
                <div className="min-w-0">
                  <div className="font-semibold text-[var(--foreground)] break-words">
                    {r.spec_summary || r.sku}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[var(--muted-foreground)]">
                    <span>
                      {getSiteLabel(r.site_code, sites)} · 扣庫{" "}
                      <strong className="text-[var(--foreground)]">
                        {r.remaining_qty} {r.unit || "只"}
                      </strong>
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 font-sans text-[9.5px] font-bold ${
                        isShort
                          ? "bg-red-100 text-[var(--error)]"
                          : "bg-[var(--site-jsh-bg)] text-[var(--success)]"
                      }`}
                    >
                      {isShort ? `🔴 在庫僅 ${onHand}` : `🟢 在庫 ${onHand}`}
                    </span>
                  </div>
                </div>
              </label>

              {isShort && (
                <button
                  type="button"
                  disabled={!isOnline || notifyingId === r.id || isNotified}
                  onClick={() => void handleNotifyAdmin(r)}
                  className={`shrink-0 whitespace-nowrap inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-bold ${
                    isNotified
                      ? "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--success)]"
                      : "border-amber-500 bg-amber-50 text-amber-900 hover:bg-amber-100"
                  } disabled:opacity-70`}
                >
                  {notifyingId === r.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : isNotified ? (
                    <CheckCircle2 className="h-3 w-3" />
                  ) : (
                    <MessageSquare className="h-3 w-3" />
                  )}
                  {isNotified ? "已通知" : "@陳明義"}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
