"use client";

import React, { useEffect, useState } from "react";
import { Plus, Minus } from "lucide-react";

interface QuantityInputProps {
  value: number;
  min?: number;
  onChange: (nextValue: number) => void;
  size?: "sm" | "md" | "lg";
  rightLabel?: string;
  className?: string;
}

/**
 * 全站共用數量輸入元件：
 * - 點擊或 Focus 時自動全選文字（按 5 直接變 5，絕不進位變 15）
 * - 允許暫時清空重新輸入，失焦時才自動補回最小值
 * - 隱藏瀏覽器原生上下小箭頭
 */
export function QuantityInput({
  value,
  min = 1,
  onChange,
  size = "md",
  rightLabel,
  className = "",
}: QuantityInputProps) {
  const [text, setText] = useState<string>(String(value));

  useEffect(() => {
    setText(String(value));
  }, [value]);

  const btnCls =
    size === "sm"
      ? "h-8 w-8 rounded-md border"
      : size === "lg"
      ? "h-12 w-14 rounded-xl border-2"
      : "h-10 w-10 rounded-lg border";

  const iconCls = size === "sm" ? "h-3.5 w-3.5" : size === "lg" ? "h-5 w-5" : "h-4 w-4";

  const inputCls =
    size === "sm"
      ? "h-8 w-24 rounded-md border text-sm"
      : size === "lg"
      ? "h-12 flex-1 rounded-xl border-2 text-xl"
      : "h-10 flex-1 rounded-lg border text-base";

  const commit = (raw: string) => {
    const cleaned = raw.replace(/[^0-9]/g, "");
    if (!cleaned) {
      setText(String(min));
      onChange(min);
      return;
    }
    const parsed = Math.max(min, parseInt(cleaned, 10) || min);
    setText(String(parsed));
    onChange(parsed);
  };

  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <button
        type="button"
        onClick={() => {
          const next = Math.max(min, value - 1);
          setText(String(next));
          onChange(next);
        }}
        className={`flex shrink-0 items-center justify-center border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)] ${btnCls}`}
      >
        <Minus className={iconCls} />
      </button>

      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        value={text}
        onFocus={(e) => e.currentTarget.select()}
        onClick={(e) => e.currentTarget.select()}
        onChange={(e) => {
          const raw = e.target.value.replace(/[^0-9]/g, "");
          setText(raw);
          if (raw !== "") {
            const parsed = parseInt(raw, 10);
            if (!Number.isNaN(parsed) && parsed >= min) {
              onChange(parsed);
            }
          }
        }}
        onBlur={() => commit(text)}
        className={`border-[var(--border)] bg-[var(--background)] px-2 text-center font-mono font-bold text-[var(--foreground)] focus:border-[var(--primary)] focus:outline-none ${inputCls}`}
      />

      <button
        type="button"
        onClick={() => {
          const next = value + 1;
          setText(String(next));
          onChange(next);
        }}
        className={`flex shrink-0 items-center justify-center border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)] ${btnCls}`}
      >
        <Plus className={iconCls} />
      </button>

      {rightLabel && (
        <span className="shrink-0 text-xs font-medium text-[var(--muted-foreground)]">
          {rightLabel}
        </span>
      )}
    </div>
  );
}
