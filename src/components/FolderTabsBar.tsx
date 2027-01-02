"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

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
  /** 頁籤列最右側尾端自訂操作按鈕（例如廠房庫存「+」自訂頁籤鈕） */
  trailingAction?: React.ReactNode;
  /** 啟用頁籤拖曳排序（PC 滑鼠按住拖曳；平板／手機手指長按 2 秒拖曳） */
  reorderable?: boolean;
  /** 不可移動且不可被覆蓋位置的固定頁籤 ID（如 ["all"]） */
  lockedTabIds?: T[];
  /** 拖曳完成後的完整頁籤 ID 順序（含 lockedTabIds） */
  onReorder?: (nextOrder: T[]) => void;
  /** 平板／手機觸控長按啟動拖曳的毫秒數（預設 2000ms） */
  touchLongPressMs?: number;
  children: React.ReactNode;
}

interface DragSession<T extends string> {
  kind: "mouse" | "touch";
  tabId: T;
  pointerId?: number;
  startX: number;
  startY: number;
  dragActive: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * 全站統一資料夾式頁籤＋整合下移外框（比照生產排程與半年度盤點）
 * - 電腦／平板（sm+）：單排資料夾頁籤（色點＋標題＋數字徽章）
 * - 手機（< sm）：
 *   - 4 個以上頁籤：自動採「標題在上、色點＋數字在下」單排撐滿收進畫面寬度不超出
 *   - 2～3 個頁籤：單排撐滿均分寬度、單行呈現
 * - 選用功能：尾端自訂按鈕（trailingAction）、PC 滑鼠按住拖曳／手機平板長按 2 秒拖曳排序
 */
export function FolderTabsBar<T extends string>({
  tabs,
  activeTab,
  onSelect,
  bodyClassName = "p-2 sm:p-2.5 space-y-2.5",
  trailingAction,
  reorderable = false,
  lockedTabIds,
  onReorder,
  touchLongPressMs = 2000,
  children,
}: FolderTabsBarProps<T>) {
  const [dragOrder, setDragOrder] = useState<T[] | null>(null);
  const [draggingId, setDraggingId] = useState<T | null>(null);
  const [pressingId, setPressingId] = useState<T | null>(null);

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const lockedSet = useMemo(() => new Set<T>(lockedTabIds ?? []), [lockedTabIds]);
  const lockedSetRef = useRef(lockedSet);
  lockedSetRef.current = lockedSet;

  const tabElMapRef = useRef<Map<T, HTMLButtonElement>>(new Map());
  const dragOrderRef = useRef<T[] | null>(null);
  const suppressClickRef = useRef(false);
  const sessionRef = useRef<DragSession<T> | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);

  const displayTabs = useMemo(() => {
    if (!dragOrder) return tabs;
    const byId = new Map(tabs.map((t) => [t.id, t]));
    const ordered = dragOrder
      .map((id) => byId.get(id))
      .filter((t): t is FolderTabItem<T> => Boolean(t));
    return ordered.length === tabs.length ? ordered : tabs;
  }, [tabs, dragOrder]);

  const reorderByClientX = useCallback((activeId: T, clientX: number) => {
    const cur = dragOrderRef.current ?? tabsRef.current.map((t) => t.id);
    const fromIdx = cur.indexOf(activeId);
    if (fromIdx < 0) return;

    const movableEntries: Array<{ idx: number; midX: number }> = [];
    for (let i = 0; i < cur.length; i++) {
      if (lockedSetRef.current.has(cur[i])) continue;
      const el = tabElMapRef.current.get(cur[i]);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      movableEntries.push({ idx: i, midX: rect.left + rect.width / 2 });
    }
    if (movableEntries.length <= 1) return;

    let targetIdx = fromIdx;
    for (const entry of movableEntries) {
      if (fromIdx < entry.idx && clientX > entry.midX) {
        targetIdx = entry.idx;
      } else if (fromIdx > entry.idx && clientX < entry.midX) {
        targetIdx = entry.idx;
        break;
      }
    }

    if (targetIdx !== fromIdx) {
      const next = [...cur];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(targetIdx, 0, moved);
      dragOrderRef.current = next;
      setDragOrder(next);
    }
  }, []);

  const clearActiveSession = useCallback((commit: boolean) => {
    const session = sessionRef.current;
    if (session?.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }
    if (cleanupListenersRef.current) {
      cleanupListenersRef.current();
      cleanupListenersRef.current = null;
    }

    const wasDragActive = Boolean(session?.dragActive);
    const finalOrder = dragOrderRef.current;
    sessionRef.current = null;
    dragOrderRef.current = null;

    setPressingId(null);
    setDraggingId(null);
    setDragOrder(null);

    if (wasDragActive) {
      suppressClickRef.current = true;
      setTimeout(() => {
        suppressClickRef.current = false;
      }, 120);

      if (commit && finalOrder) {
        const origIds = tabsRef.current.map((t) => t.id);
        const changed =
          finalOrder.length === origIds.length &&
          finalOrder.some((id, idx) => id !== origIds[idx]);
        if (changed) {
          onReorderRef.current?.(finalOrder);
        }
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      clearActiveSession(false);
    };
  }, [clearActiveSession]);

  const handleMousePointerDown = (tabId: T, e: React.PointerEvent<HTMLButtonElement>) => {
    if (!reorderable || lockedSet.has(tabId)) return;
    if (e.pointerType !== "mouse" || e.button !== 0) return;

    clearActiveSession(false);
    const session: DragSession<T> = {
      kind: "mouse",
      tabId,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      dragActive: false,
      timer: null,
    };
    sessionRef.current = session;

    const onMove = (ev: PointerEvent) => {
      if (sessionRef.current !== session || ev.pointerId !== session.pointerId) return;
      if (!session.dragActive) {
        const dist = Math.hypot(ev.clientX - session.startX, ev.clientY - session.startY);
        if (dist < 6) return;
        session.dragActive = true;
        suppressClickRef.current = true;
        const initialOrder = tabsRef.current.map((t) => t.id);
        dragOrderRef.current = initialOrder;
        setDraggingId(session.tabId);
        setDragOrder(initialOrder);
      }
      reorderByClientX(session.tabId, ev.clientX);
    };

    const onUp = (ev: PointerEvent) => {
      if (sessionRef.current !== session || ev.pointerId !== session.pointerId) return;
      clearActiveSession(true);
    };

    const onCancel = (ev: PointerEvent) => {
      if (sessionRef.current !== session || ev.pointerId !== session.pointerId) return;
      clearActiveSession(false);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    cleanupListenersRef.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  };

  const handleTouchStart = (tabId: T, e: React.TouchEvent<HTMLButtonElement>) => {
    if (!reorderable || lockedSet.has(tabId)) return;
    if (e.touches.length !== 1) return;

    clearActiveSession(false);
    const t0 = e.touches[0];
    const session: DragSession<T> = {
      kind: "touch",
      tabId,
      startX: t0.clientX,
      startY: t0.clientY,
      dragActive: false,
      timer: null,
    };
    sessionRef.current = session;
    setPressingId(tabId);

    session.timer = setTimeout(() => {
      if (sessionRef.current !== session) return;
      session.dragActive = true;
      session.timer = null;
      suppressClickRef.current = true;
      const initialOrder = tabsRef.current.map((t) => t.id);
      dragOrderRef.current = initialOrder;
      setPressingId(null);
      setDraggingId(tabId);
      setDragOrder(initialOrder);
      try {
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          navigator.vibrate(35);
        }
      } catch {
        // ignore vibration unsupported
      }
    }, touchLongPressMs);

    const onTouchMove = (ev: TouchEvent) => {
      if (sessionRef.current !== session || ev.touches.length === 0) return;
      const pt = ev.touches[0];
      if (!session.dragActive) {
        const dist = Math.hypot(pt.clientX - session.startX, pt.clientY - session.startY);
        if (dist > 10) {
          // 尚未滿 2 秒即滑動頁面或頁籤列，立即取消長按以不影響正常捲動
          clearActiveSession(false);
        }
        return;
      }
      ev.preventDefault();
      reorderByClientX(session.tabId, pt.clientX);
    };

    const onTouchEnd = () => {
      if (sessionRef.current !== session) return;
      clearActiveSession(true);
    };

    const onTouchCancel = () => {
      if (sessionRef.current !== session) return;
      clearActiveSession(false);
    };

    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd);
    window.addEventListener("touchcancel", onTouchCancel);
    cleanupListenersRef.current = () => {
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchCancel);
    };
  };

  const stackOnMobile = displayTabs.length >= 4;
  const isLastActive =
    !trailingAction &&
    displayTabs.length > 0 &&
    displayTabs[displayTabs.length - 1].id === activeTab;

  return (
    <div className="pt-1 relative">
      {draggingId && (
        <div className="pointer-events-none absolute -top-6 left-1/2 -translate-x-1/2 z-30 whitespace-nowrap rounded-full bg-[var(--primary)] px-2.5 py-0.5 text-[10.5px] font-bold text-[var(--primary-foreground)] shadow-md">
          拖曳調整頁籤順序中，放開即完成
        </div>
      )}

      <div className="flex w-full items-stretch sm:items-end justify-between gap-1 px-0 sm:px-0.5 -mb-px relative z-10">
        <div className="flex min-w-0 flex-1 items-stretch sm:items-end gap-0.5 sm:gap-1 pt-0.5 overflow-x-auto scrollbar-none">
          {displayTabs.map((tab) => {
            const active = tab.id === activeTab;
            const showCount = typeof tab.count === "number";
            const isAlertCount = Boolean(tab.badgeAlert && showCount && (tab.count ?? 0) > 0);
            const isLocked = lockedSet.has(tab.id);
            const canDrag = reorderable && !isLocked;
            const isDragging = draggingId === tab.id;
            const isPressing = pressingId === tab.id;

            return (
              <button
                key={tab.id}
                ref={(el) => {
                  if (el) tabElMapRef.current.set(tab.id, el);
                  else tabElMapRef.current.delete(tab.id);
                }}
                type="button"
                title={
                  canDrag ? "按住拖曳可調整順序（手機／平板長按 2 秒）" : undefined
                }
                onPointerDown={(e) => handleMousePointerDown(tab.id, e)}
                onTouchStart={(e) => handleTouchStart(tab.id, e)}
                onContextMenu={canDrag ? (e) => e.preventDefault() : undefined}
                onClick={() => {
                  if (suppressClickRef.current) return;
                  onSelect(tab.id);
                }}
                style={
                  canDrag
                    ? {
                        WebkitTouchCallout: "none",
                        WebkitUserSelect: "none",
                        touchAction: isDragging ? "none" : undefined,
                      }
                    : undefined
                }
                className={`relative overflow-hidden flex-auto sm:flex-none whitespace-nowrap flex ${
                  stackOnMobile ? "flex-col sm:flex-row" : "flex-row"
                } items-center justify-center ${
                  stackOnMobile
                    ? "gap-0.5 sm:gap-1.5 px-1 sm:px-3.5 py-1 sm:py-2 text-[10.5px] sm:text-xs"
                    : "gap-1.5 px-2.5 sm:px-3.5 py-1.5 sm:py-2 text-xs"
                } rounded-t-lg sm:rounded-t-xl border leading-tight transition-all ${
                  canDrag ? "select-none" : ""
                } ${
                  isDragging
                    ? "z-20 cursor-grabbing border-[var(--primary)] bg-[var(--site-js1-bg)] font-bold text-[var(--primary)] shadow-md ring-2 ring-inset ring-[var(--primary)]/50"
                    : active
                    ? `border-[var(--border)] border-b-[var(--card)] bg-[var(--card)] font-bold text-[var(--primary)] shadow-sm ${
                        canDrag ? "sm:cursor-grab" : ""
                      }`
                    : `border-transparent bg-[var(--secondary)]/85 font-semibold text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)] ${
                        canDrag ? "sm:cursor-grab" : ""
                      }`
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
                      <span
                        className={`sm:hidden h-1.5 w-1.5 shrink-0 rounded-full ${tab.dotClass}`}
                      />
                    )}
                    <span
                      className={`rounded-full px-1 sm:px-1.5 py-0 font-mono text-[9.5px] sm:text-[10px] leading-[14px] sm:leading-4 ${
                        isAlertCount
                          ? "bg-amber-600 font-bold text-white"
                          : active || isDragging
                          ? "bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                          : "bg-[var(--background)] text-[var(--muted-foreground)]"
                      }`}
                    >
                      {tab.count}
                    </span>
                  </span>
                )}
                {isPressing && (
                  <span
                    aria-hidden="true"
                    style={{
                      transformOrigin: "left center",
                      animation: `folderTabHoldFill ${touchLongPressMs}ms linear forwards`,
                    }}
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-[var(--primary)]"
                  />
                )}
              </button>
            );
          })}
        </div>

        {trailingAction && (
          <div className="shrink-0 flex items-center sm:items-end pl-0.5 pb-1">
            {trailingAction}
          </div>
        )}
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
