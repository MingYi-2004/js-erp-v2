"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Plus,
  Loader2,
  CheckCircle2,
  Circle,
  Pin,
  Trash2,
  Clock,
  MessageSquare,
  StickyNote,
  AlertCircle,
  Megaphone,
} from "lucide-react";
import { SafeFormModal } from "@/components/SafeFormModal";
import { DatePickerInput } from "@/components/DatePickerInput";
import { NoticeDialog } from "@/components/NoticeDialog";
import { CommsRecipientInput } from "@/components/CommsRecipientInput";
import { isMessageInboxForUser } from "@/lib/commsVisibility";
import {
  createDefaultHistoryPeriod,
  HistoryPeriodFilter,
  isDateInHistoryPeriod,
  type HistoryPeriodState,
} from "@/components/HistoryPeriodFilter";
import type {
  DepartmentItem,
  InternalMessageItem,
  StaffMemberItem,
  TeamMemoItem,
} from "@/types/erp";

type CommsTab = "messages" | "memos";

const TIME_PERIODS = ["不限", "上午", "下午", "指定時間"] as const;

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(
    2,
    "0"
  )} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

interface CommsPanelProps {
  operatorName: string;
  initialSubTab?: CommsTab;
  refreshSignal: number;
  onChanged: () => void;
}

export function CommsPanel({
  operatorName,
  initialSubTab = "messages",
  refreshSignal,
  onChanged,
}: CommsPanelProps) {
  const [subTab, setSubTab] = useState<CommsTab>(initialSubTab);
  const [messages, setMessages] = useState<InternalMessageItem[]>([]);
  const [memos, setMemos] = useState<TeamMemoItem[]>([]);
  const [departments, setDepartments] = useState<DepartmentItem[]>([]);
  const [staff, setStaff] = useState<StaffMemberItem[]>([]);
  const [migrationRequired, setMigrationRequired] = useState(false);

  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [msgScope, setMsgScope] = useState<"all" | "inbox" | "sent">("all");
  const [historyPeriod, setHistoryPeriod] = useState<HistoryPeriodState>(createDefaultHistoryPeriod);

  // 合併彈窗：通聯與備忘可於頂部隨時切換
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerMode, setComposerMode] = useState<CommsTab>("messages");
  const [msgRecipients, setMsgRecipients] = useState<string[]>([]);
  const [msgIsBroadcast, setMsgIsBroadcast] = useState(false);
  const [msgRecipientQuery, setMsgRecipientQuery] = useState("");
  const [missingRecipientOpen, setMissingRecipientOpen] = useState(false);
  const [emptyContentConfirmOpen, setEmptyContentConfirmOpen] = useState(false);
  const [msgDueDate, setMsgDueDate] = useState("");
  const [msgDuePeriod, setMsgDuePeriod] = useState<string>("不限");
  const [msgDueTime, setMsgDueTime] = useState("");
  const [msgContent, setMsgContent] = useState("");
  const [memoTitle, setMemoTitle] = useState("");
  const [memoContent, setMemoContent] = useState("");
  const [memoDueDate, setMemoDueDate] = useState("");
  const [memoPinned, setMemoPinned] = useState(false);
  const [composerSubmitting, setComposerSubmitting] = useState(false);
  const [composerError, setComposerError] = useState("");

  const [deleteMemoTarget, setDeleteMemoTarget] = useState<TeamMemoItem | null>(null);
  const [detailMsg, setDetailMsg] = useState<InternalMessageItem | null>(null);
  const [detailMemo, setDetailMemo] = useState<TeamMemoItem | null>(null);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const hasLoadedRef = useRef(false);

  const loadData = useCallback(async () => {
    const isInitial = !hasLoadedRef.current;
    if (isInitial) setLoading(true);
    try {
      const [commsRes, orgRes] = await Promise.all([
        fetch(`/api/comms?owner=${encodeURIComponent(operatorName)}`, { cache: "no-store" }),
        fetch("/api/admin/org", { cache: "no-store" }),
      ]);
      const commsJson = (await commsRes.json()) as {
        messages?: InternalMessageItem[];
        memos?: TeamMemoItem[];
        migrationRequired?: boolean;
      };
      const orgJson = (await orgRes.json()) as {
        departments?: DepartmentItem[];
        staff?: StaffMemberItem[];
        migrationRequired?: boolean;
      };
      setMessages(commsJson.messages ?? []);
      setMemos(commsJson.memos ?? []);
      setDepartments((orgJson.departments ?? []).filter((d) => d.is_active));
      setStaff((orgJson.staff ?? []).filter((s) => s.is_active));
      setMigrationRequired(Boolean(commsJson.migrationRequired || orgJson.migrationRequired));
      hasLoadedRef.current = true;
    } finally {
      if (isInitial) setLoading(false);
    }
  }, [operatorName]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshSignal]);

  const filteredMessagesAll = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return messages.filter((m) => {
      if (showDone ? !m.is_done : m.is_done) return false;
      if (!showDone) {
        const isInbox = isMessageInboxForUser(m, operatorName);
        if (msgScope === "inbox" && !isInbox) return false;
        if (msgScope === "sent" && isInbox) return false;
      }
      if (!kw) return true;
      const hay = `${m.sender_name} ${m.recipient_name} ${m.content} ${m.ref_label || ""}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [messages, msgScope, operatorName, q, showDone]);

  const filteredMessages = useMemo(
    () =>
      filteredMessagesAll.filter((m) =>
        !showDone || isDateInHistoryPeriod(m.created_at, historyPeriod)
      ),
    [filteredMessagesAll, historyPeriod, showDone]
  );

  const filteredMemosAll = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return memos.filter((n) => {
      if (showDone ? !n.is_done : n.is_done) return false;
      if (!kw) return true;
      const hay = `${n.title} ${n.content}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [memos, q, showDone]);

  const filteredMemos = useMemo(
    () =>
      filteredMemosAll.filter((n) =>
        !showDone || isDateInHistoryPeriod(n.created_at, historyPeriod)
      ),
    [filteredMemosAll, historyPeriod, showDone]
  );

  const openCountMsgs = useMemo(() => messages.filter((m) => !m.is_done).length, [messages]);
  const inboxOpenCount = useMemo(
    () => messages.filter((m) => !m.is_done && isMessageInboxForUser(m, operatorName)).length,
    [messages, operatorName]
  );
  const sentOpenCount = useMemo(
    () => messages.filter((m) => !m.is_done && !isMessageInboxForUser(m, operatorName)).length,
    [messages, operatorName]
  );
  const openCountMemos = useMemo(() => memos.filter((n) => !n.is_done).length, [memos]);
  const doneCountMsgs = useMemo(() => messages.filter((m) => m.is_done).length, [messages]);
  const doneCountMemos = useMemo(() => memos.filter((n) => n.is_done).length, [memos]);

  const staffOptions = useMemo(
    () =>
      staff
        .filter((s) => s.display_name.trim() !== "靖聖金屬")
        .map((s) => ({
          id: s.id,
          name: s.display_name,
          department: s.department_name || "",
          jobTitle: s.job_title || "",
        })),
    [staff]
  );

  const openComposer = (initialMode: CommsTab) => {
    setComposerMode(initialMode);
    setMsgRecipients([]);
    setMsgIsBroadcast(false);
    setMsgRecipientQuery("");
    setMsgDueDate("");
    setMsgDuePeriod("不限");
    setMsgDueTime("");
    setMsgContent("");
    setMemoTitle("");
    setMemoContent("");
    setMemoDueDate("");
    setMemoPinned(false);
    setComposerError("");
    setComposerOpen(true);
  };

  const switchComposerMode = (nextMode: CommsTab) => {
    if (nextMode === composerMode) return;
    // 若另一邊尚無內容，自動同步目前輸入文字，避免切換重打
    if (nextMode === "memos" && !memoContent.trim() && msgContent.trim()) {
      setMemoContent(msgContent);
    } else if (nextMode === "messages" && !msgContent.trim() && memoContent.trim()) {
      setMsgContent(memoContent);
    }
    setComposerError("");
    setComposerMode(nextMode);
  };

  const executeSendMessage = async (effectiveBroadcast: boolean, allowEmpty: boolean) => {
    setComposerSubmitting(true);
    try {
      const res = await fetch("/api/comms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "message",
          sender_name: operatorName,
          is_broadcast: effectiveBroadcast,
          allow_empty_content: allowEmpty,
          recipient_names: effectiveBroadcast ? [] : msgRecipients,
          content: msgContent.trim(),
          due_date: msgDueDate || null,
          due_period: msgDuePeriod,
          due_time: msgDuePeriod === "指定時間" ? msgDueTime : "",
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setComposerError(json.error || "送出失敗");
        return;
      }
      setComposerOpen(false);
      setSubTab("messages");
      onChanged();
      void loadData();
    } catch {
      setComposerError("連線失敗");
    } finally {
      setComposerSubmitting(false);
    }
  };

  const handleSubmitComposer = async () => {
    setComposerError("");
    if (composerMode === "messages") {
      const effectiveBroadcast =
        msgIsBroadcast || msgRecipientQuery.trim().toLowerCase() === "@all";
      if (!effectiveBroadcast && msgRecipients.length === 0) {
        setMissingRecipientOpen(true);
        return;
      }
      if (!msgContent.trim()) {
        setEmptyContentConfirmOpen(true);
        return;
      }
      await executeSendMessage(effectiveBroadcast, false);
      return;
    }

    if (!memoContent.trim()) {
      setComposerError("請輸入備忘內容");
      return;
    }
    setComposerSubmitting(true);
    try {
      const res = await fetch("/api/comms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "memo",
          owner_name: operatorName,
          title: memoTitle.trim(),
          content: memoContent.trim(),
          due_date: memoDueDate || null,
          is_pinned: memoPinned,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setComposerError(json.error || "儲存失敗");
        return;
      }
      setComposerOpen(false);
      setSubTab("memos");
      onChanged();
      void loadData();
    } catch {
      setComposerError("連線失敗");
    } finally {
      setComposerSubmitting(false);
    }
  };

  const toggleMsgDone = async (m: InternalMessageItem) => {
    const nextDone = !m.is_done;
    setMessages((prev) =>
      prev.map((x) => (x.id === m.id ? { ...x, is_done: nextDone, is_read: true } : x))
    );
    setDetailMsg((prev) =>
      prev && prev.id === m.id ? { ...prev, is_done: nextDone, is_read: true } : prev
    );
    await fetch("/api/comms", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "message", id: m.id, is_done: nextDone, is_read: true }),
    });
    onChanged();
    void loadData();
  };

  const toggleMemoPatch = async (n: TeamMemoItem, patch: { is_done?: boolean; is_pinned?: boolean }) => {
    setMemos((prev) => prev.map((x) => (x.id === n.id ? { ...x, ...patch } : x)));
    setDetailMemo((prev) => (prev && prev.id === n.id ? { ...prev, ...patch } : prev));
    await fetch("/api/comms", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "memo", id: n.id, ...patch }),
    });
    onChanged();
    void loadData();
  };

  const handleDeleteMemo = async () => {
    if (!deleteMemoTarget) return;
    const deletedId = deleteMemoTarget.id;
    await fetch("/api/comms", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "memo", id: deletedId, delete: true }),
    });
    setDeleteMemoTarget(null);
    if (detailMemo?.id === deletedId) setDetailMemo(null);
    onChanged();
    void loadData();
  };

  return (
    <div className="space-y-3">
      {migrationRequired && (
        <div className="flex items-start gap-2 rounded-xl border border-[var(--warning)] bg-amber-50/70 px-3.5 py-2.5 text-xs text-[var(--foreground)]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" />
          <span>
            尚未於 Supabase 執行{" "}
            <code className="rounded bg-[var(--secondary)] px-1 font-mono text-[11px]">
              004_stage4_tables.sql
            </code>
            ，請至 Supabase SQL Editor 執行後即可完整啟用備忘錄、自訂單位別與通聯到期時間欄位。
          </span>
        </div>
      )}

      {/* 頂部書籤列與搜尋（手機緊貼頂部固定＋實底遮罩；電腦維持單排） */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex flex-col md:flex-row md:flex-wrap md:items-center gap-2 shadow-sm md:shadow-none">
        <div className="flex items-center gap-1.5 md:contents">
          <div className="relative flex-1 min-w-0 md:min-w-[180px] md:order-2">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={subTab === "messages" ? "搜尋同事或內容" : "搜尋標題或內容"}
              className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs focus:border-[var(--primary)] focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => openComposer(subTab)}
            className="hidden md:inline-flex shrink-0 h-8 whitespace-nowrap items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-foreground)] md:order-5"
          >
            <Plus className="h-3.5 w-3.5" />
            {subTab === "messages" ? "發送通聯" : "新增備忘"}
          </button>
        </div>

        <div className="flex items-center justify-between gap-1.5 md:contents">
          <div className="inline-flex h-8 items-stretch rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 md:order-1">
            <button
              type="button"
              onClick={() => setSubTab("messages")}
              className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 md:px-3 text-xs font-bold transition-colors ${
                subTab === "messages"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <span className="md:hidden">
                通聯 ({showDone ? doneCountMsgs : inboxOpenCount})
              </span>
              <span className="hidden md:inline">
                {showDone ? `通聯歷史 (${doneCountMsgs})` : `同事通聯 (${inboxOpenCount})`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab("memos")}
              className={`whitespace-nowrap inline-flex items-center rounded-md px-2.5 md:px-3 text-xs font-bold transition-colors ${
                subTab === "memos"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <span className="md:hidden">
                備忘 ({showDone ? doneCountMemos : openCountMemos})
              </span>
              <span className="hidden md:inline">
                {showDone ? `備忘歷史 (${doneCountMemos})` : `個人備忘錄 (${openCountMemos})`}
              </span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowDone((v) => !v)}
            className={`shrink-0 h-8 whitespace-nowrap inline-flex items-center rounded-lg border px-2 md:px-2.5 text-xs font-semibold md:order-3 transition-colors ${
              showDone
                ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
            }`}
          >
            {showDone ? "返回待處理" : "歷史紀錄"}
          </button>
        </div>
      </div>
      </div>

      {/* 待處理通聯子篩選：清楚區分「收到的待辦」與「我發出的追蹤」 */}
      {subTab === "messages" && !showDone && (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setMsgScope("all")}
            className={`h-7 whitespace-nowrap inline-flex items-center rounded-lg border px-2.5 text-xs font-semibold transition-colors ${
              msgScope === "all"
                ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            全部 ({openCountMsgs})
          </button>
          <button
            type="button"
            onClick={() => setMsgScope("inbox")}
            className={`h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold transition-colors ${
              msgScope === "inbox"
                ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            收到的待辦 ({inboxOpenCount})
          </button>
          <button
            type="button"
            onClick={() => setMsgScope("sent")}
            className={`h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold transition-colors ${
              msgScope === "sent"
                ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            我發出的追蹤 ({sentOpenCount})
          </button>
        </div>
      )}

      {/* 顯示已完成時：預設顯示近 2 個月已完成紀錄，可切換年月調出舊紀錄 */}
      {showDone && (
        <HistoryPeriodFilter
          value={historyPeriod}
          onChange={setHistoryPeriod}
          totalCount={subTab === "messages" ? filteredMessagesAll.length : filteredMemosAll.length}
          visibleCount={subTab === "messages" ? filteredMessages.length : filteredMemos.length}
        />
      )}

      {/* 主內容 */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center py-14 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            載入中...
          </div>
        ) : subTab === "messages" ? (
          filteredMessages.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
              <MessageSquare className="h-7 w-7 opacity-40" />
              <span>
                {showDone
                  ? "此區間尚無通聯歷史紀錄"
                  : msgScope === "inbox"
                  ? "目前無收到的待處理通聯"
                  : msgScope === "sent"
                  ? "目前無我發出的未完成追蹤通聯"
                  : "目前無待處理通聯"}
              </span>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {filteredMessages.map((m) => {
                const isInbox = isMessageInboxForUser(m, operatorName);
                const dueLabel = [
                  m.due_date || "",
                  m.due_period && m.due_period !== "不限" ? m.due_period : "",
                  m.due_time || "",
                ]
                  .filter(Boolean)
                  .join(" ");

                const isLongText =
                  (m.content || "").length > 90 || (m.content || "").split("\n").length > 3;

                return (
                  <div
                    key={m.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setDetailMsg(m)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setDetailMsg(m);
                      }
                    }}
                    className={`cursor-pointer flex items-start gap-3 px-4 py-3 text-xs transition-colors ${
                      m.is_done ? "opacity-60 hover:bg-[var(--secondary)]/30" : "hover:bg-[var(--secondary)]/45 active:bg-[var(--secondary)]/60"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void toggleMsgDone(m);
                      }}
                      aria-label={m.is_done ? "標記未完成" : "標記完成"}
                      className="mt-0.5 shrink-0 text-[var(--primary)]"
                    >
                      {m.is_done ? (
                        <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
                      ) : (
                        <Circle className="h-4 w-4 text-[var(--muted-foreground)] hover:text-[var(--primary)]" />
                      )}
                    </button>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {!m.is_done && (
                            isInbox ? (
                              <span className="rounded border border-amber-300/80 bg-amber-100/85 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                                收到的待辦
                              </span>
                            ) : (
                              <span className="rounded border border-[var(--border)] bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--muted-foreground)]">
                                我發出的追蹤
                              </span>
                            )
                          )}
                          <span className="font-bold text-[var(--foreground)]">
                            發件人：{m.sender_name || "系統"}
                          </span>
                          <span className="text-[var(--muted-foreground)]">→</span>
                          {m.recipient_name === "全體公告" ||
                          m.recipient_name === "全體同事" ||
                          (Array.isArray(m.recipient_names) &&
                            m.recipient_names.includes("@all")) ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--primary)] px-2 py-0.5 text-[10px] font-bold text-[var(--primary-foreground)]">
                              <Megaphone className="h-2.5 w-2.5" />
                              全體公告
                            </span>
                          ) : (
                            <span className="font-semibold text-[var(--primary)]">
                              @{m.recipient_name}
                            </span>
                          )}
                          {m.ref_label && (
                            <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 font-mono text-[10px]">
                              {m.ref_label}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 font-mono text-[10px] text-[var(--muted-foreground)]">
                          {dueLabel && (
                            <span className="inline-flex items-center gap-1 font-bold text-[var(--error)]">
                              <Clock className="h-3 w-3" />
                              期限 {dueLabel}
                            </span>
                          )}
                          <span>指派 {formatShortTime(m.created_at)}</span>
                        </div>
                      </div>
                      <div
                        className={`whitespace-pre-wrap break-words line-clamp-3 text-xs leading-relaxed ${
                          m.is_done ? "line-through text-[var(--muted-foreground)]" : "text-[var(--foreground)]"
                        }`}
                      >
                        {m.content || (
                          <span className="italic text-[var(--muted-foreground)]">（無內容）</span>
                        )}
                      </div>
                      {isLongText && (
                        <div className="text-[10.5px] font-semibold text-[var(--primary)]">
                          點擊檢視完整內容
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : filteredMemos.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-[var(--muted-foreground)]">
            <StickyNote className="h-7 w-7 opacity-40" />
            <span>{showDone ? "此區間尚無備忘歷史紀錄" : "目前無待辦備忘錄"}</span>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {filteredMemos.map((n) => {
              const isLongText =
                (n.content || "").length > 90 || (n.content || "").split("\n").length > 3;
              return (
              <div
                key={n.id}
                role="button"
                tabIndex={0}
                onClick={() => setDetailMemo(n)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setDetailMemo(n);
                  }
                }}
                className={`cursor-pointer flex items-start gap-3 px-4 py-3 text-xs transition-colors ${
                  n.is_done ? "opacity-60 hover:bg-[var(--secondary)]/30" : "hover:bg-[var(--secondary)]/45 active:bg-[var(--secondary)]/60"
                }`}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void toggleMemoPatch(n, { is_done: !n.is_done });
                  }}
                  className="mt-0.5 shrink-0"
                >
                  {n.is_done ? (
                    <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
                  ) : (
                    <Circle className="h-4 w-4 text-[var(--muted-foreground)] hover:text-[var(--primary)]" />
                  )}
                </button>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {n.is_pinned && <Pin className="h-3 w-3 shrink-0 text-[var(--primary)]" />}
                      <span
                        className={`font-bold truncate ${
                          n.is_done ? "line-through text-[var(--muted-foreground)]" : "text-[var(--foreground)]"
                        }`}
                      >
                        {n.title || "個人備忘"}
                      </span>
                    </div>
                    <div
                      className="flex items-center gap-2 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {n.due_date && (
                        <span className="font-mono text-[10px] font-semibold text-[var(--primary)]">
                          {n.due_date}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void toggleMemoPatch(n, { is_pinned: !n.is_pinned })}
                        title={n.is_pinned ? "取消置頂" : "置頂"}
                        className={`rounded p-1 hover:bg-[var(--secondary)] ${
                          n.is_pinned ? "text-[var(--primary)]" : "text-[var(--muted-foreground)]"
                        }`}
                      >
                        <Pin className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteMemoTarget(n)}
                        title="刪除"
                        className="rounded p-1 text-[var(--muted-foreground)] hover:text-[var(--error)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="whitespace-pre-wrap break-words line-clamp-3 text-xs text-[var(--secondary-foreground)]">
                    {n.content}
                  </div>
                  {isLongText && (
                    <div className="text-[10.5px] font-semibold text-[var(--primary)]">
                      點擊檢視完整內容
                    </div>
                  )}
                </div>
              </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 合併放大版彈窗：頂部可隨時切換「同事通聯 ↔ 個人備忘錄」 */}
      <SafeFormModal
        open={composerOpen}
        title={composerMode === "messages" ? "發送通聯" : "新增備忘"}
        maxWidthClass="max-w-2xl"
        headerExtra={
          <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5">
            <button
              type="button"
              onClick={() => switchComposerMode("messages")}
              className={`whitespace-nowrap rounded-md px-3 py-1 text-xs font-bold transition-colors ${
                composerMode === "messages"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              同事通聯
            </button>
            <button
              type="button"
              onClick={() => switchComposerMode("memos")}
              className={`whitespace-nowrap rounded-md px-3 py-1 text-xs font-bold transition-colors ${
                composerMode === "memos"
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              個人備忘錄
            </button>
          </div>
        }
        isDirty={Boolean(
          msgContent.trim() ||
            msgRecipients.length > 0 ||
            msgIsBroadcast ||
            msgRecipientQuery.trim() ||
            memoTitle.trim() ||
            memoContent.trim()
        )}
        onClose={() => setComposerOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setComposerOpen(false)}
              className="whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={
                composerSubmitting ||
                (composerMode === "memos" && !memoContent.trim())
              }
              onClick={() => void handleSubmitComposer()}
              className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {composerSubmitting && <Loader2 className="h-3 w-3 animate-spin" />}
              {composerMode === "messages"
                ? msgIsBroadcast || msgRecipientQuery.trim().toLowerCase() === "@all"
                  ? "送出 (全體公告)"
                  : msgRecipients.length > 0
                  ? `送出 (${msgRecipients.length} 人)`
                  : "送出"
                : "儲存備忘"}
            </button>
          </>
        }
      >
        <div className="min-h-[430px] pb-14 space-y-4 text-xs">
          {composerMode === "messages" ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-semibold">希望完成 / 到達日期（選填）</label>
                  <DatePickerInput value={msgDueDate} onChange={setMsgDueDate} />
                </div>
                <div>
                  <label className="mb-1 block font-semibold">時段 / 指定時間</label>
                  <div className="flex gap-1.5">
                    <select
                      value={msgDuePeriod}
                      onChange={(e) => setMsgDuePeriod(e.target.value)}
                      className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-xs"
                    >
                      {TIME_PERIODS.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                    {msgDuePeriod === "指定時間" && (
                      <input
                        type="time"
                        value={msgDueTime}
                        onChange={(e) => setMsgDueTime(e.target.value)}
                        className="w-28 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-2 font-mono text-xs"
                      />
                    )}
                  </div>
                </div>
              </div>

              <CommsRecipientInput
                staff={staffOptions}
                recipients={msgRecipients}
                isBroadcast={msgIsBroadcast}
                query={msgRecipientQuery}
                onChangeRecipients={setMsgRecipients}
                onChangeBroadcast={setMsgIsBroadcast}
                onChangeQuery={setMsgRecipientQuery}
              />

              <div>
                <label className="mb-1 block font-semibold">事件內容</label>
                <textarea
                  rows={5}
                  value={msgContent}
                  onChange={(e) => setMsgContent(e.target.value)}
                  placeholder="輸入交辦事件"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
                />
              </div>
            </>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-semibold">標題（選填）</label>
                  <input
                    type="text"
                    value={memoTitle}
                    onChange={(e) => setMemoTitle(e.target.value)}
                    placeholder="輸入標題"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold">提醒日期（選填）</label>
                  <DatePickerInput value={memoDueDate} onChange={setMemoDueDate} />
                </div>
              </div>

              <div>
                <label className="mb-1 block font-semibold">備忘內容</label>
                <textarea
                  rows={7}
                  value={memoContent}
                  onChange={(e) => setMemoContent(e.target.value)}
                  placeholder="輸入備忘事項"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs focus:border-[var(--primary)] focus:outline-none"
                />
              </div>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={memoPinned}
                  onChange={(e) => setMemoPinned(e.target.checked)}
                  className="rounded border-[var(--border)]"
                />
                <span>置頂此備忘</span>
              </label>
            </>
          )}

          {composerError && (
            <div className="rounded-lg border border-[var(--error)] bg-red-50 px-3 py-2 text-xs text-[var(--error)]">
              {composerError}
            </div>
          )}
        </div>
      </SafeFormModal>

      {/* === 通聯完整內容檢視浮窗（手機＆電腦通用） === */}
      <SafeFormModal
        open={Boolean(detailMsg)}
        title="通聯詳細內容"
        subtitle={detailMsg ? `指派時間：${formatShortTime(detailMsg.created_at)}` : undefined}
        maxWidthClass="max-w-lg"
        closeOnBackdropClick={true}
        onClose={() => setDetailMsg(null)}
        footer={
          detailMsg && (
            <div className="flex w-full items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => void toggleMsgDone(detailMsg)}
                className={`h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg px-3 text-xs font-bold ${
                  detailMsg.is_done
                    ? "border border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                    : "bg-[var(--success)] text-white"
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {detailMsg.is_done ? "恢復待處理" : "標記已完成"}
              </button>
              <button
                type="button"
                onClick={() => setDetailMsg(null)}
                className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs"
              >
                關閉
              </button>
            </div>
          )
        }
      >
        {detailMsg && (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-bold text-[var(--foreground)]">
                    發件人：{detailMsg.sender_name || "系統"}
                  </span>
                  <span className="text-[var(--muted-foreground)]">→</span>
                  {detailMsg.recipient_name === "全體公告" ||
                  detailMsg.recipient_name === "全體同事" ||
                  (Array.isArray(detailMsg.recipient_names) &&
                    detailMsg.recipient_names.includes("@all")) ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--primary)] px-2 py-0.5 text-[10px] font-bold text-[var(--primary-foreground)]">
                      <Megaphone className="h-2.5 w-2.5" />
                      全體公告
                    </span>
                  ) : (
                    <span className="font-bold text-[var(--primary)]">
                      @{detailMsg.recipient_name}
                    </span>
                  )}
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    detailMsg.is_done
                      ? "bg-[var(--site-jsh-bg)] text-[var(--success)]"
                      : "bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                  }`}
                >
                  {detailMsg.is_done ? "已完成" : "待處理"}
                </span>
              </div>

              {(detailMsg.due_date ||
                (detailMsg.due_period && detailMsg.due_period !== "不限") ||
                detailMsg.ref_label) && (
                <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[var(--border)]/60 text-[11px]">
                  {(detailMsg.due_date ||
                    (detailMsg.due_period && detailMsg.due_period !== "不限")) && (
                    <span className="inline-flex items-center gap-1 font-mono font-bold text-[var(--error)]">
                      <Clock className="h-3 w-3" />
                      期限：
                      {[
                        detailMsg.due_date || "",
                        detailMsg.due_period && detailMsg.due_period !== "不限"
                          ? detailMsg.due_period
                          : "",
                        detailMsg.due_time || "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    </span>
                  )}
                  {detailMsg.ref_label && (
                    <span className="rounded bg-[var(--card)] border border-[var(--border)] px-1.5 py-0.5 font-mono text-[10.5px]">
                      關聯：{detailMsg.ref_label}
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3.5 max-h-[55vh] overflow-y-auto scrollbar-thin">
              <div className="whitespace-pre-wrap break-words select-text text-xs leading-relaxed text-[var(--foreground)]">
                {detailMsg.content || (
                  <span className="italic text-[var(--muted-foreground)]">（無內容）</span>
                )}
              </div>
            </div>
          </div>
        )}
      </SafeFormModal>

      {/* === 個人備忘錄完整內容檢視浮窗（手機＆電腦通用） === */}
      <SafeFormModal
        open={Boolean(detailMemo)}
        title={detailMemo?.title || "個人備忘"}
        subtitle={
          detailMemo
            ? `建立時間：${formatShortTime(detailMemo.created_at)}${
                detailMemo.due_date ? ` · 提醒日期：${detailMemo.due_date}` : ""
              }`
            : undefined
        }
        maxWidthClass="max-w-lg"
        closeOnBackdropClick={true}
        onClose={() => setDetailMemo(null)}
        footer={
          detailMemo && (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void toggleMemoPatch(detailMemo, { is_done: !detailMemo.is_done })}
                  className={`h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg px-2.5 text-xs font-bold ${
                    detailMemo.is_done
                      ? "border border-[var(--border)] bg-[var(--card)] text-[var(--foreground)]"
                      : "bg-[var(--success)] text-white"
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {detailMemo.is_done ? "恢復待辦" : "標記完成"}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void toggleMemoPatch(detailMemo, { is_pinned: !detailMemo.is_pinned })
                  }
                  className={`h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold ${
                    detailMemo.is_pinned
                      ? "border-[var(--primary)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                      : "border-[var(--border)] bg-[var(--card)] text-[var(--foreground)]"
                  }`}
                >
                  <Pin className="h-3 w-3" />
                  {detailMemo.is_pinned ? "取消置頂" : "置頂"}
                </button>
                <button
                  type="button"
                  onClick={() => setDeleteMemoTarget(detailMemo)}
                  className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--error)]/70 bg-[var(--card)] px-2.5 text-xs font-semibold text-[var(--error)] hover:bg-red-50"
                >
                  <Trash2 className="h-3 w-3" />
                  刪除
                </button>
              </div>
              <button
                type="button"
                onClick={() => setDetailMemo(null)}
                className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs"
              >
                關閉
              </button>
            </div>
          )
        }
      >
        {detailMemo && (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3.5 max-h-[60vh] overflow-y-auto scrollbar-thin">
            <div className="whitespace-pre-wrap break-words select-text text-xs leading-relaxed text-[var(--foreground)]">
              {detailMemo.content || (
                <span className="italic text-[var(--muted-foreground)]">（無內容）</span>
              )}
            </div>
          </div>
        )}
      </SafeFormModal>

      <NoticeDialog
        open={missingRecipientOpen}
        mode="alert"
        title="貼心提醒"
        message="尚未選擇通聯人"
        confirmText="我知道了"
        onConfirm={() => setMissingRecipientOpen(false)}
        onCancel={() => setMissingRecipientOpen(false)}
      />

      <NoticeDialog
        open={emptyContentConfirmOpen}
        mode="confirm"
        title="貼心提醒"
        message="尚未輸入通聯內容，是否發送？"
        confirmText="仍要發送"
        cancelText="返回填寫"
        onConfirm={() => {
          setEmptyContentConfirmOpen(false);
          const effectiveBroadcast =
            msgIsBroadcast || msgRecipientQuery.trim().toLowerCase() === "@all";
          void executeSendMessage(effectiveBroadcast, true);
        }}
        onCancel={() => setEmptyContentConfirmOpen(false)}
      />

      <NoticeDialog
        open={Boolean(deleteMemoTarget)}
        mode="confirm"
        title="貼心提醒"
        message={`確定要刪除備忘「${deleteMemoTarget?.title || deleteMemoTarget?.content.slice(0, 20)}」嗎？`}
        confirmText="確認刪除"
        cancelText="取消"
        danger
        onConfirm={() => void handleDeleteMemo()}
        onCancel={() => setDeleteMemoTarget(null)}
      />
      {/* 手機端左下角懸浮「發送通聯／新增備忘」按鈕 */}
      <button
        type="button"
        onClick={() => openComposer(subTab)}
        className="md:hidden fixed left-3 mobile-fab-bottom z-30 inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 py-3 text-xs font-bold text-[var(--primary-foreground)] shadow-lg active:scale-95 transition-transform"
      >
        <Plus className="h-4 w-4" />
        {subTab === "messages" ? "發送通聯" : "新增備忘"}
      </button>
    </div>
  );
}
