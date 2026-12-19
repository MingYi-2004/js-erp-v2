"use client";

import React from "react";
import { Archive } from "lucide-react";
import { YearMonthPopover } from "@/components/YearMonthPopover";

export interface HistoryPeriodState {
  mode: "recent2m" | "month";
  year: number;
  monthIndex: number; // 0-11
}

export function createDefaultHistoryPeriod(): HistoryPeriodState {
  const now = new Date();
  return {
    mode: "recent2m",
    year: now.getFullYear(),
    monthIndex: now.getMonth(),
  };
}

/**
 * 判斷日期字串（ISO 或 YYYY-MM-DD）是否落於「近 2 個月」或「指定年月」範圍內
 */
export function isDateInHistoryPeriod(
  iso: string | null | undefined,
  period: HistoryPeriodState
): boolean {
  if (!iso) return period.mode === "recent2m";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  let y: number;
  let mo: number; // 1-12
  let d: number;
  if (m) {
    y = Number(m[1]);
    mo = Number(m[2]);
    d = Number(m[3]);
  } else {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return period.mode === "recent2m";
    y = dt.getFullYear();
    mo = dt.getMonth() + 1;
    d = dt.getDate();
  }

  if (period.mode === "month") {
    return y === period.year && mo === period.monthIndex + 1;
  }

  // 近 2 個月（含今天往前推 62 天，兼顧月底跨月緩衝）
  const target = new Date(y, mo - 1, d).getTime();
  const cutoff = new Date();
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - 62);
  return target >= cutoff.getTime();
}

interface HistoryPeriodFilterProps {
  value: HistoryPeriodState;
  onChange: (next: HistoryPeriodState) => void;
  totalCount: number;
  visibleCount: number;
}

/**
 * 歷史資料預設 2 個月預覽，更早資料半隱藏並可點擊任意年月即時調出
 */
export function HistoryPeriodFilter({
  value,
  onChange,
  totalCount,
  visibleCount,
}: HistoryPeriodFilterProps) {
  const hiddenCount = Math.max(0, totalCount - visibleCount);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-xs">
      <div className="flex items-center gap-1.5">
        <div className="inline-flex h-8 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
          <button
            type="button"
            onClick={() => onChange({ ...value, mode: "recent2m" })}
            className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 text-xs font-bold transition-colors ${
              value.mode === "recent2m"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            近 2 個月
          </button>
          <button
            type="button"
            onClick={() => onChange({ ...value, mode: "month" })}
            className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 text-xs font-bold transition-colors ${
              value.mode === "month"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            指定年月
          </button>
        </div>

        {value.mode === "month" && (
          <YearMonthPopover
            year={value.year}
            monthIndex={value.monthIndex}
            onChange={(nextY, nextM) =>
              onChange({ mode: "month", year: nextY, monthIndex: nextM })
            }
          />
        )}
      </div>

      <div className="inline-flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
        <Archive className="h-3.5 w-3.5 shrink-0" />
        {value.mode === "recent2m" ? (
          hiddenCount > 0 ? (
            <span>
              顯示近 2 個月（尚有 <strong className="font-mono text-[var(--foreground)]">{hiddenCount}</strong> 筆更早歷史，點「指定年月」可調出）
            </span>
          ) : (
            <span>顯示近 2 個月歷史紀錄</span>
          )
        ) : (
          <span>
            已調出 {value.year} 年 {String(value.monthIndex + 1).padStart(2, "0")} 月紀錄
          </span>
        )}
      </div>
    </div>
  );
}
