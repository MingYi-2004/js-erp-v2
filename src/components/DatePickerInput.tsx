"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, AlertCircle } from "lucide-react";
import { getRestDayInfo } from "@/lib/twHolidays";

interface DatePickerInputProps {
  value: string; // YYYY-MM-DD
  onChange: (nextDate: string) => void;
  placeholder?: string;
  showRestDayWarning?: boolean;
  className?: string;
}

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

function parseIso(iso: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]) };
}

function toIso(y: number, m: number, d: number): string {
  return `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function getTodayIso(): string {
  const now = new Date();
  return toIso(now.getFullYear(), now.getMonth(), now.getDate());
}

/**
 * 電子紙風格自訂日曆下拉選單：
 * - 內建台灣國定假日與六日紅字標示
 * - 選到假日或休息日時，自動於下方顯示提醒文字
 */
export function DatePickerInput({
  value,
  onChange,
  placeholder = "選擇日期",
  showRestDayWarning = false,
  className = "",
}: DatePickerInputProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [popupPos, setPopupPos] = useState<{ top: number; left: number } | null>(null);

  const todayIso = useMemo(() => getTodayIso(), []);
  const initialParsed = parseIso(value) || parseIso(todayIso)!;

  const [viewYear, setViewYear] = useState(initialParsed.y);
  const [viewMonth, setViewMonth] = useState(initialParsed.m);
  const [pickerMode, setPickerMode] = useState<"day" | "month" | "year">("day");
  const [decadeStart, setDecadeStart] = useState(() => Math.floor(initialParsed.y / 12) * 12);

  const restInfo = useMemo(() => getRestDayInfo(value), [value]);

  useEffect(() => {
    if (!open) {
      setPopupPos(null);
      return;
    }
    const p = parseIso(value) || parseIso(todayIso)!;
    setViewYear(p.y);
    setViewMonth(p.m);
    setDecadeStart(Math.floor(p.y / 12) * 12);
    setPickerMode("day");

    const updatePos = () => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const popupW = 256;
      const popupH = 304;
      const margin = 10;
      let left = rect.left;
      if (left + popupW > window.innerWidth - margin) {
        left = Math.max(margin, rect.right - popupW);
      }
      left = Math.max(margin, Math.min(left, window.innerWidth - popupW - margin));
      const spaceBelow = window.innerHeight - rect.bottom;
      const top =
        spaceBelow >= popupH + margin || spaceBelow >= rect.top
          ? Math.min(window.innerHeight - popupH - margin, rect.bottom + 6)
          : Math.max(margin, rect.top - popupH - 6);
      setPopupPos({ top: Math.max(margin, top), left });
    };

    updatePos();
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    return () => {
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
    };
  }, [open, value, todayIso]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      const targetNode = e.target as Node;
      if (
        containerRef.current?.contains(targetNode) ||
        popupRef.current?.contains(targetNode)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const calendarCells = useMemo(() => {
    const firstDay = new Date(viewYear, viewMonth, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: Array<{ day: number | null; iso: string }> = [];
    for (let i = 0; i < firstDay; i++) {
      cells.push({ day: null, iso: "" });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ day: d, iso: toIso(viewYear, viewMonth, d) });
    }
    return cells;
  }, [viewYear, viewMonth]);

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  const displayText = value ? value.replace(/-/g, "/") : "";

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`w-full flex items-center justify-between gap-2 rounded-lg border bg-[var(--background)] px-2.5 py-2 text-left text-xs text-[var(--foreground)] hover:border-[var(--primary)] transition-colors ${
          showRestDayWarning && restInfo.isRestDay
            ? "border-[var(--error)]"
            : "border-[var(--border)]"
        } ${className}`}
      >
        <span
          className={`font-mono ${
            displayText ? "text-[var(--foreground)]" : "text-[var(--muted-foreground)]"
          }`}
        >
          {displayText || placeholder}
        </span>
        <CalendarIcon className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
      </button>

      {showRestDayWarning && restInfo.isRestDay && (
        <div className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-[var(--error)]">
          <AlertCircle className="h-3 w-3 shrink-0" />
          <span>所選日期為休息日（{restInfo.label}）</span>
        </div>
      )}

      {open &&
        popupPos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popupRef}
            style={{ top: `${popupPos.top}px`, left: `${popupPos.left}px` }}
            className="fixed z-[95] w-64 rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 shadow-2xl"
          >
          {pickerMode === "day" ? (
            <>
              <div className="mb-2 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => shiftMonth(-1)}
                  className="rounded-md border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--foreground)] hover:bg-[var(--secondary)]"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setPickerMode("month")}
                  title="點選切換月份與年份"
                  className="rounded-md px-2 py-0.5 text-xs font-bold text-[var(--foreground)] hover:bg-[var(--secondary)]"
                >
                  {viewYear} 年 {viewMonth + 1} 月
                </button>
                <button
                  type="button"
                  onClick={() => shiftMonth(1)}
                  className="rounded-md border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--foreground)] hover:bg-[var(--secondary)]"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-7 gap-0.5 text-center text-[10px] font-semibold mb-1">
                {WEEKDAYS.map((w, idx) => (
                  <div
                    key={w}
                    className={`py-1 ${
                      idx === 0 || idx === 6 ? "text-[var(--error)]" : "text-[var(--muted-foreground)]"
                    }`}
                  >
                    {w}
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-7 gap-0.5 text-center">
                {calendarCells.map((cell, idx) => {
                  if (!cell.day) return <div key={`empty_${idx}`} />;
                  const isSelected = cell.iso === value;
                  const isToday = cell.iso === todayIso;
                  const cellRest = getRestDayInfo(cell.iso);
                  return (
                    <button
                      key={cell.iso}
                      type="button"
                      title={cellRest.holidayName || (cellRest.isWeekend ? cellRest.label : undefined)}
                      onClick={() => {
                        onChange(cell.iso);
                        setOpen(false);
                      }}
                      className={`relative h-7 rounded-md font-mono text-xs transition-colors ${
                        isSelected
                      ? "bg-[var(--primary)] font-bold text-[var(--primary-foreground)]"
                      : isToday
                      ? "border border-[var(--primary)] bg-[var(--site-js1-bg)] font-semibold text-[var(--site-js1-text)]"
                      : cellRest.isRestDay
                      ? "text-[var(--error)] hover:bg-red-50"
                      : "text-[var(--foreground)] hover:bg-[var(--secondary)]"
                  }`}
                >
                  {cell.day}
                  {cellRest.holidayName && !isSelected && (
                    <span className="absolute bottom-0.5 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-[var(--error)]" />
                  )}
                </button>
              );
            })}
            </div>
            </>
          ) : pickerMode === "month" ? (
            <>
              <div className="mb-2 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setViewYear((y) => y - 1)}
                  className="rounded-md border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--foreground)] hover:bg-[var(--secondary)]"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDecadeStart(Math.floor(viewYear / 12) * 12);
                    setPickerMode("year");
                  }}
                  title="點選切換年份"
                  className="rounded-md px-2 py-0.5 font-mono text-xs font-bold text-[var(--foreground)] hover:bg-[var(--secondary)]"
                >
                  {viewYear} 年
                </button>
                <button
                  type="button"
                  onClick={() => setViewYear((y) => y + 1)}
                  className="rounded-md border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--foreground)] hover:bg-[var(--secondary)]"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {Array.from({ length: 12 }, (_, m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      setViewMonth(m);
                      setPickerMode("day");
                    }}
                    className={`rounded-lg border py-2 font-mono text-xs font-semibold transition-colors ${
                      m === viewMonth
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                    }`}
                  >
                    {m + 1} 月
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="mb-2 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setDecadeStart((d) => d - 12)}
                  className="rounded-md border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--foreground)] hover:bg-[var(--secondary)]"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="font-mono text-xs font-bold text-[var(--foreground)]">
                  {decadeStart} ~ {decadeStart + 11}
                </span>
                <button
                  type="button"
                  onClick={() => setDecadeStart((d) => d + 12)}
                  className="rounded-md border border-[var(--border)] bg-[var(--background)] p-1 text-[var(--foreground)] hover:bg-[var(--secondary)]"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {Array.from({ length: 12 }, (_, idx) => {
                  const y = decadeStart + idx;
                  return (
                    <button
                      key={y}
                      type="button"
                      onClick={() => {
                        setViewYear(y);
                        setPickerMode("month");
                      }}
                      className={`rounded-lg border py-2 font-mono text-xs font-semibold transition-colors ${
                        y === viewYear
                          ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                      }`}
                    >
                      {y}
                    </button>
                  );
                })}
              </div>
            </>
          )}

          <div className="mt-2 flex items-center justify-between border-t border-[var(--border)] pt-2">
            <button
              type="button"
              onClick={() => {
                onChange(todayIso);
                setOpen(false);
              }}
              className="rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] font-medium text-[var(--primary)] hover:bg-[var(--secondary)]"
            >
              今天
            </button>
            <span className="text-[10px] text-[var(--muted-foreground)]">紅字為休假日</span>
            {value && (
              <button
                type="button"
                onClick={() => {
                  onChange("");
                  setOpen(false);
                }}
                className="text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              >
                清除
              </button>
            )}
          </div>
          </div>,
          document.body
        )}
    </div>
  );
}
