"use client";

import React, { useMemo } from "react";
import { Megaphone, Search, Users, X } from "lucide-react";

export interface CommsStaffOption {
  id: string;
  name: string;
  department?: string;
  jobTitle?: string;
}

interface CommsUnitGroupOption {
  unitName: string;
  label: string;
  members: string[];
}

interface CommsRecipientInputProps {
  staff: CommsStaffOption[];
  recipients: string[];
  isBroadcast: boolean;
  query: string;
  canAnnounce?: boolean;
  maxRecipients?: number;
  onChangeRecipients: (next: string[]) => void;
  onChangeBroadcast: (next: boolean) => void;
  onChangeQuery: (next: string) => void;
}

export function CommsRecipientInput({
  staff,
  recipients,
  isBroadcast,
  query,
  canAnnounce = false,
  maxRecipients,
  onChangeRecipients,
  onChangeBroadcast,
  onChangeQuery,
}: CommsRecipientInputProps) {
  const trimmed = query.trim();
  const isExactAtAll = canAnnounce && trimmed.toLowerCase() === "@all";
  const effectiveLimit = !canAnnounce && typeof maxRecipients === "number" && maxRecipients > 0
    ? maxRecipients
    : null;
  const isAtLimit = Boolean(effectiveLimit !== null && recipients.length >= effectiveLimit);

  const eligibleStaff = useMemo(
    () => staff.filter((s) => s.name.trim() !== "靖聖金屬"),
    [staff]
  );

  // 建立 @單位 群組（含跨部門職稱群組「@生管」，以及所有現有啟用所屬單位如 @管理部、@行政、@廠務、@外務）
  const unitGroups = useMemo<CommsUnitGroupOption[]>(() => {
    const groups: CommsUnitGroupOption[] = [];
    const seenUnits = new Set<string>();

    const plannerMembers = eligibleStaff
      .filter(
        (s) =>
          (s.department || "").includes("生管") || (s.jobTitle || "").includes("生管")
      )
      .map((s) => s.name);

    if (plannerMembers.length > 0) {
      groups.push({
        unitName: "生管",
        label: `@生管（生管端 · ${plannerMembers.length} 人）`,
        members: Array.from(new Set(plannerMembers)),
      });
      seenUnits.add("生管");
    }

    const byDept = new Map<string, string[]>();
    for (const s of eligibleStaff) {
      const dept = (s.department || "").trim();
      if (!dept || dept === "未分配") continue;
      const list = byDept.get(dept) ?? [];
      list.push(s.name);
      byDept.set(dept, list);
    }

    for (const [dept, names] of byDept.entries()) {
      if (seenUnits.has(dept)) continue;
      const uniqueNames = Array.from(new Set(names));
      if (uniqueNames.length === 0) continue;
      groups.push({
        unitName: dept,
        label: `@${dept}（${uniqueNames.length} 人）`,
        members: uniqueNames,
      });
      seenUnits.add(dept);
    }

    return groups;
  }, [eligibleStaff]);

  const matchedUnits = useMemo(() => {
    if (!canAnnounce || isBroadcast || !trimmed.startsWith("@") || isExactAtAll) return [];
    const kw = trimmed.slice(1).trim().toLowerCase();
    return unitGroups.filter((g) => !kw || g.unitName.toLowerCase().includes(kw));
  }, [canAnnounce, isBroadcast, trimmed, isExactAtAll, unitGroups]);

  const matchedStaff = useMemo(() => {
    if (isBroadcast || isAtLimit || !trimmed) return [];
    if (canAnnounce && trimmed.startsWith("@")) return [];
    const lower = trimmed.toLowerCase();
    return eligibleStaff
      .filter((s) => !recipients.includes(s.name) && s.name.toLowerCase().includes(lower))
      .slice(0, 12);
  }, [eligibleStaff, recipients, trimmed, isBroadcast, isAtLimit, canAnnounce]);

  const addRecipient = (name: string) => {
    if (recipients.includes(name)) return;
    if (effectiveLimit !== null && recipients.length >= effectiveLimit) return;
    onChangeBroadcast(false);
    onChangeRecipients([...recipients, name]);
    onChangeQuery("");
  };

  const addUnitRecipients = (memberNames: string[]) => {
    if (!canAnnounce) return;
    const merged = Array.from(new Set([...recipients, ...memberNames]));
    onChangeBroadcast(false);
    onChangeRecipients(merged);
    onChangeQuery("");
  };

  const removeRecipient = (name: string) => {
    onChangeRecipients(recipients.filter((n) => n !== name));
  };

  const confirmBroadcast = () => {
    if (!canAnnounce) return;
    onChangeBroadcast(true);
    onChangeRecipients([]);
    onChangeQuery("");
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      if (isExactAtAll) {
        e.preventDefault();
        confirmBroadcast();
      } else if (matchedUnits.length > 0) {
        e.preventDefault();
        addUnitRecipients(matchedUnits[0].members);
      } else if (matchedStaff.length > 0) {
        e.preventDefault();
        addRecipient(matchedStaff[0].name);
      }
    } else if (e.key === "Backspace" && !query) {
      if (isBroadcast) {
        onChangeBroadcast(false);
      } else if (recipients.length > 0) {
        onChangeRecipients(recipients.slice(0, -1));
      }
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-[var(--foreground)]">
          {canAnnounce
            ? "通聯對象（可複選同事、@單位或 @all）"
            : effectiveLimit !== null
            ? `通聯對象（最多 ${effectiveLimit} 人${
                recipients.length > 0 ? `・已選 ${recipients.length}/${effectiveLimit}` : ""
              }）`
            : "通聯對象"}
        </span>
        {(isBroadcast || recipients.length > 0) && (
          <button
            type="button"
            onClick={() => {
              onChangeBroadcast(false);
              onChangeRecipients([]);
              onChangeQuery("");
            }}
            className="text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          >
            清除對象
          </button>
        )}
      </div>

      {/* 已選通聯人／全體公告標籤列 */}
      {(isBroadcast || recipients.length > 0) && (
        <div className="flex flex-wrap gap-1.5">
          {isBroadcast ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--primary)] bg-[var(--primary)] px-2.5 py-1 text-[11px] font-bold text-[var(--primary-foreground)]">
              <Megaphone className="h-3 w-3" />
              全體公告 (@all)
              <button
                type="button"
                onClick={() => onChangeBroadcast(false)}
                aria-label="取消全體公告"
                className="ml-0.5 rounded-full hover:bg-white/20 p-0.5"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ) : (
            recipients.map((name) => (
              <span
                key={name}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--primary)] bg-[var(--site-js1-bg)] px-2.5 py-1 text-[11px] font-bold text-[var(--site-js1-text)]"
              >
                @{name}
                <button
                  type="button"
                  onClick={() => removeRecipient(name)}
                  aria-label={`移除 ${name}`}
                  className="ml-0.5 rounded-full hover:bg-black/10 p-0.5"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))
          )}
        </div>
      )}

      {/* 單一輸入欄：一般同事僅顯示「請輸入姓名」；獲開放公告權限者才顯示 @單位／@all 提示 */}
      {!isBroadcast && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
          <input
            type="text"
            value={query}
            disabled={isAtLimit}
            onChange={(e) => onChangeQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              isAtLimit && effectiveLimit !== null
                ? `已達單次最多 ${effectiveLimit} 位同事上限`
                : canAnnounce
                ? "請輸入姓名、@單位（如 @生管）或者 @all 全體公告"
                : "請輸入姓名"
            }
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-2 pl-8 pr-3 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none disabled:opacity-60"
          />

          {isExactAtAll && (
            <div className="absolute left-0 right-0 top-full z-40 mt-1 overflow-hidden rounded-lg border border-[var(--primary)] bg-[var(--card)] shadow-lg">
              <button
                type="button"
                onClick={confirmBroadcast}
                className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-bold text-[var(--primary)] hover:bg-[var(--secondary)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Megaphone className="h-3.5 w-3.5" />
                  確認選擇：@all 全體員工公告
                </span>
                <span className="text-[10px] font-normal text-[var(--muted-foreground)]">
                  點選或按 Enter
                </span>
              </button>
            </div>
          )}

          {matchedUnits.length > 0 && (
            <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-52 overflow-y-auto rounded-lg border border-[var(--primary)]/50 bg-[var(--card)] divide-y divide-[var(--border)] shadow-lg scrollbar-thin">
              {matchedUnits.map((g) => (
                <button
                  key={g.unitName}
                  type="button"
                  onClick={() => addUnitRecipients(g.members)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-[var(--secondary)]"
                >
                  <div className="min-w-0">
                    <div className="inline-flex items-center gap-1.5 font-bold text-[var(--primary)]">
                      <Users className="h-3.5 w-3.5 shrink-0" />
                      <span>{g.label}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-[var(--muted-foreground)]">
                      {g.members.join("、")}
                    </div>
                  </div>
                  <span className="shrink-0 text-[10px] text-[var(--muted-foreground)]">
                    整組帶入
                  </span>
                </button>
              ))}
            </div>
          )}

          {matchedStaff.length > 0 && (
            <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-48 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)] shadow-lg scrollbar-thin">
              {matchedStaff.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => addRecipient(s.name)}
                  className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-[var(--secondary)]"
                >
                  <span className="font-semibold text-[var(--foreground)]">{s.name}</span>
                  <span className="text-[10px] text-[var(--muted-foreground)]">
                    {[s.department, s.jobTitle].filter(Boolean).join(" · ")}
                  </span>
                </button>
              ))}
            </div>
          )}

          {trimmed.length > 0 && (!canAnnounce || !trimmed.startsWith("@")) && matchedStaff.length === 0 && (
            <div className="mt-1 text-[11px] text-[var(--muted-foreground)]">
              查無姓名包含「{trimmed}」的未選同事
            </div>
          )}

          {canAnnounce &&
            trimmed.startsWith("@") &&
            trimmed.length > 1 &&
            !isExactAtAll &&
            matchedUnits.length === 0 && (
              <div className="mt-1 text-[11px] text-[var(--muted-foreground)]">
                查無「{trimmed}」對應單位（可輸入 @生管、@行政、@管理部、@廠務、@外務 或完整 @all）
              </div>
            )}
        </div>
      )}
    </div>
  );
}
