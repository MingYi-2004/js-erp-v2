"use client";

import React from "react";

export interface FolderTabItem<T extends string = string> {
  id: T;
  label: string;
  /** 手機端精簡顯示文字（不傳則與 label 相同） */
  mobileLabel?: string;
  /** 傳入 number 時顯示圓角數字徽章；不傳（undefined）則不顯示數字（例：「全部」頁籤） */
  count?: number;
  /** 狀態小色點 Tailwind class（例："bg-[#F59E0B]"） */
  dotClass?: string;
  /** 當 count > 0 且非作用中時，以醒目琥珀色標示（例：定期下訂待處理提醒） */
  badgeAlert?: boolean;
}

interface FolderTabsBarProps<T extends string> {
  tabs: FolderTabItem<T>[];
  activeTab: T;
  onSelect: (tabId: T) => void;
  /** 外框額外 class（預設 p-2 sm:p-2.5 space-y-2.5） */
  bodyClassName?: string;
  children: React.ReactNode;
}

/**
 * 全站統一資料夾式頁籤＋整合下移外框（比照生產排程與半年度盤點）
 * - 電腦／平板（sm+）：單排資料夾頁籤（色點＋標題＋數字徽章）
 * - 手機（< sm）：
 *   - 4 個以上頁籤：自動採「標題在上、色點＋數字在下」單排撐滿收進畫面寬度不超出
 *   - 2～3 個頁籤：單排撐滿均分寬度、單行呈現
 */
export function FolderTabsBar<T extends string>({
  tabs,
  activeTab,
  onSelect,
  bodyClassName = "p-2 sm:p-2.5 space-y-2.5",
  children,
}: FolderTabsBarProps<T>) {
  const stackOnMobile = tabs.length >= 4;
  const isLastActive = tabs.length > 0 && tabs[tabs.length - 1].id === activeTab;

  return (
    <div className="pt-1">
      <div className="flex w-full items-stretch sm:items-end gap-0.5 sm:gap-1 px-0 sm:px-0.5 -mb-px relative z-10 overflow-x-auto scrollbar-none">
        {tabs.map((tab) => {
          const active = tab.id === activeTab;
          const showCount = typeof tab.count === "number";
          const isAlertCount = Boolean(tab.badgeAlert && showCount && (tab.count ?? 0) > 0);
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelect(tab.id)}
              className={`flex-auto sm:flex-none whitespace-nowrap flex ${
                stackOnMobile ? "flex-col sm:flex-row" : "flex-row"
              } items-center justify-center ${
                stackOnMobile ? "gap-0.5 sm:gap-1.5 px-1 sm:px-3.5 py-1 sm:py-2 text-[10.5px] sm:text-xs" : "gap-1.5 px-2.5 sm:px-3.5 py-1.5 sm:py-2 text-xs"
              } rounded-t-lg sm:rounded-t-xl border leading-tight transition-colors ${
                active
                  ? "border-[var(--border)] border-b-[var(--card)] bg-[var(--card)] font-bold text-[var(--primary)] shadow-sm"
                  : "border-transparent bg-[var(--secondary)]/85 font-semibold text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)]"
              }`}
            >
              {tab.dotClass && (
                <span
                  className={`${
                    stackOnMobile ? "hidden sm:inline-block" : "inline-block"
                  } h-1.5 w-1.5 shrink-0 rounded-full ${tab.dotClass}`}
                />
              )}
              {tab.mobileLabel ? (
                <>
                  <span className="sm:hidden">{tab.mobileLabel}</span>
                  <span className="hidden sm:inline">{tab.label}</span>
                </>
              ) : (
                <span>{tab.label}</span>
              )}
              {showCount && (
                <span
                  className={
                    stackOnMobile ? "inline-flex items-center gap-0.5 sm:contents" : "contents"
                  }
                >
                  {stackOnMobile && tab.dotClass && (
                    <span className={`sm:hidden h-1.5 w-1.5 shrink-0 rounded-full ${tab.dotClass}`} />
                  )}
                  <span
                    className={`rounded-full px-1 sm:px-1.5 py-0 font-mono text-[9.5px] sm:text-[10px] leading-[14px] sm:leading-4 ${
                      isAlertCount
                        ? "bg-amber-600 font-bold text-white"
                        : active
                        ? "bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                        : "bg-[var(--background)] text-[var(--muted-foreground)]"
                    }`}
                  >
                    {tab.count}
                  </span>
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div
        className={`rounded-xl rounded-tl-none border border-[var(--border)] bg-[var(--card)] ${
          isLastActive ? "rounded-tr-none sm:rounded-tr-xl" : ""
        } ${bodyClassName}`}
      >
        {children}
      </div>
    </div>
  );
}
