"use client";

import React, { useMemo } from "react";
import { Megaphone, Search, X } from "lucide-react";

export interface CommsStaffOption {
  id: string;
  name: string;
  department?: string;
}

interface CommsRecipientInputProps {
  staff: CommsStaffOption[];
  recipients: string[];
  isBroadcast: boolean;
  query: string;
  onChangeRecipients: (next: string[]) => void;
  onChangeBroadcast: (next: boolean) => void;
  onChangeQuery: (next: string) => void;
}

export function CommsRecipientInput({
  staff,
  recipients,
  isBroadcast,
  query,
  onChangeRecipients,
  onChangeBroadcast,
  onChangeQuery,
}: CommsRecipientInputProps) {
  const trimmed = query.trim();
  const isExactAtAll = trimmed.toLowerCase() === "@all";

  const matchedStaff = useMemo(() => {
    if (isBroadcast || !trimmed || trimmed.startsWith("@")) return [];
    const lower = trimmed.toLowerCase();
    return staff
      .filter((s) => !recipients.includes(s.name) && s.name.toLowerCase().includes(lower))
      .slice(0, 12);
  }, [staff, recipients, trimmed, isBroadcast]);

  const addRecipient = (name: string) => {
    if (recipients.includes(name)) return;
    onChangeBroadcast(false);
    onChangeRecipients([...recipients, name]);
    onChangeQuery("");
  };

  const removeRecipient = (name: string) => {
    onChangeRecipients(recipients.filter((n) => n !== name));
  };

  const confirmBroadcast = () => {
    onChangeBroadcast(true);
    onChangeRecipients([]);
    onChangeQuery("");
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      if (isExactAtAll) {
        e.preventDefault();
        confirmBroadcast();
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
        <span className="font-semibold text-[var(--foreground)]">通聯對象（可複選多位同事）</span>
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

      {/* 單一輸入欄（@all 須完整輸入，不自動補全；輸入姓名任一字即自動帶出符合同事） */}
      {!isBroadcast && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => onChangeQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="請輸入姓名指定同事或者@all選擇公告"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] py-2 pl-8 pr-3 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none"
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
                  {s.department && (
                    <span className="text-[10px] text-[var(--muted-foreground)]">
                      {s.department}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}

          {trimmed.length > 0 && !trimmed.startsWith("@") && matchedStaff.length === 0 && (
            <div className="mt-1 text-[11px] text-[var(--muted-foreground)]">
              查無姓名包含「{trimmed}」的未選同事
            </div>
          )}
        </div>
      )}
    </div>
  );
}
