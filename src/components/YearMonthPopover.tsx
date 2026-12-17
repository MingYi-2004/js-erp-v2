"use client";

import React, { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

interface YearMonthPopoverProps {
  year: number;
  monthIndex: number; // 0-11
  onChange: (year: number, monthIndex: number) => void;
}

export function YearMonthPopover({
  year,
  monthIndex,
  onChange,
}: YearMonthPopoverProps) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"month" | "year">("month");
  const [viewYear, setViewYear] = useState(year);
  const [decadeStart, setDecadeStart] = useState(() => Math.floor(year / 12) * 12);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const toggleOpen = () => {
    if (!open) {
      setViewYear(year);
      setDecadeStart(Math.floor(year / 12) * 12);
      setMode("month");
      setOpen(true);
    } else {
      setOpen(false);
    }
  };

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        type="button"
        onClick={toggleOpen}
        title="點選快速切換年份與月份"
        className="h-8 min-w-[112px] inline-flex items-center justify-center rounded-lg border border-transparent px-2.5 text-center font-mono text-xs font-bold text-[var(--foreground)] hover:border-[var(--border)] hover:bg-[var(--secondary)] transition-colors"
      >
        {year} 年 {String(monthIndex + 1).padStart(2, "0")} 月
      </button>

      {open && (
        <div className="absolute left-1/2 top-full z-50 mt-1.5 w-60 -translate-x-1/2 rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 shadow-xl text-xs">
          {mode === "month" ? (
            <>
              <div className="mb-2 flex items-center justify-between gap-1">
                <button
                  type="button"
                  onClick={() => setViewYear((y) => y - 1)}
                  className="rounded-md border border-[var(--border)] bg-[var(--background)] p-1 hover:bg-[var(--secondary)]"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDecadeStart(Math.floor(viewYear / 12) * 12);
                    setMode("year");
                  }}
                  title="點選切換年份"
                  className="rounded-md px-2.5 py-1 font-mono font-bold text-[var(--foreground)] hover:bg-[var(--secondary)]"
                >
                  {viewYear} 年
                </button>
                <button
                  type="button"
                  onClick={() => setViewYear((y) => y + 1)}
                  className="rounded-md border border-[var(--border)] bg-[var(--background)] p-1 hover:bg-[var(--secondary)]"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {Array.from({ length: 12 }, (_, m) => {
                  const isCurrent = viewYear === year && m === monthIndex;
                  return (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        onChange(viewYear, m);
                        setOpen(false);
                      }}
                      className={`rounded-lg border py-2 font-mono text-xs font-semibold transition-colors ${
                        isCurrent
                          ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                      }`}
                    >
                      {m + 1} 月
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <>
              <div className="mb-2 flex items-center justify-between gap-1">
                <button
                  type="button"
                  onClick={() => setDecadeStart((d) => d - 12)}
                  className="rounded-md border border-[var(--border)] bg-[var(--background)] p-1 hover:bg-[var(--secondary)]"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="font-mono font-bold text-[var(--foreground)]">
                  {decadeStart} ~ {decadeStart + 11}
                </span>
                <button
                  type="button"
                  onClick={() => setDecadeStart((d) => d + 12)}
                  className="rounded-md border border-[var(--border)] bg-[var(--background)] p-1 hover:bg-[var(--secondary)]"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {Array.from({ length: 12 }, (_, idx) => {
                  const y = decadeStart + idx;
                  const isCurrent = y === year;
                  return (
                    <button
                      key={y}
                      type="button"
                      onClick={() => {
                        setViewYear(y);
                        setMode("month");
                      }}
                      className={`rounded-lg border py-2 font-mono text-xs font-semibold transition-colors ${
                        isCurrent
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
        </div>
      )}
    </div>
  );
}
