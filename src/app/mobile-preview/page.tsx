"use client";

import React, { useState } from "react";
import Link from "next/link";
import { Smartphone, Tablet, RotateCw, ArrowLeft, RefreshCw } from "lucide-react";

type DevicePreset = "phone-portrait" | "phone-landscape" | "tablet";

const PRESETS: Record<
  DevicePreset,
  { label: string; width: number; height: number; icon: "phone" | "landscape" | "tablet" }
> = {
  "phone-portrait": {
    label: "手機直向 (390×844)",
    width: 390,
    height: 844,
    icon: "phone",
  },
  "phone-landscape": {
    label: "手機橫向 (844×390)",
    width: 844,
    height: 390,
    icon: "landscape",
  },
  tablet: {
    label: "廠區平板 (768×1024)",
    width: 768,
    height: 1024,
    icon: "tablet",
  },
};

export default function MobilePreviewPage() {
  const [preset, setPreset] = useState<DevicePreset>("phone-portrait");
  const [reloadKey, setReloadKey] = useState(0);
  const current = PRESETS[preset];

  return (
    <div className="min-h-screen flex flex-col bg-[var(--sidebar)] text-[var(--foreground)]">
      {/* 頂部預覽工具列 */}
      <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--card)] px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <Link
            href="/"
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs font-semibold hover:bg-[var(--secondary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回電腦版
          </Link>
          <span className="text-xs font-bold text-[var(--foreground)]">
            行動裝置視角預覽
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
            {(Object.keys(PRESETS) as DevicePreset[]).map((key) => {
              const p = PRESETS[key];
              const active = preset === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPreset(key)}
                  className={`whitespace-nowrap inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-bold transition-colors ${
                    active
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  }`}
                >
                  {p.icon === "phone" && <Smartphone className="h-3.5 w-3.5" />}
                  {p.icon === "landscape" && <RotateCw className="h-3.5 w-3.5" />}
                  {p.icon === "tablet" && <Tablet className="h-3.5 w-3.5" />}
                  {p.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            aria-label="重新整理預覽"
            className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* 真實比例裝置外框 */}
      <main className="flex-1 overflow-auto p-6 flex items-start justify-center">
        <div
          className="rounded-[28px] border-[6px] border-[#3A3E3C] bg-[var(--background)] shadow-2xl overflow-hidden transition-all"
          style={{
            width: current.width + 12,
            height: current.height + 12,
          }}
        >
          <iframe
            key={reloadKey}
            src="/"
            title="靖聖 ERP 手機版預覽"
            style={{
              width: current.width,
              height: current.height,
            }}
            className="block border-0 bg-[var(--background)]"
          />
        </div>
      </main>
    </div>
  );
}
