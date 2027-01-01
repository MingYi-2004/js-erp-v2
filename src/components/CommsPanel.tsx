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
import { FolderTabsBar, type FolderTabItem } from "@/components/FolderTabsBar";
import { detectIsPcBrowser } from "@/lib/deviceCheck";
import { formatShortTime } from "@/lib/taiwanTime";
import {
  COMMS_GENERAL_COOLDOWN_SEC,
  COMMS_GENERAL_MAX_RECIPIENTS,
  getMessageRecipientsList,
  getStringArrayField,
  isBroadcastMessage,
  isMessageDoneForUser,
  isMessageInboxForUser,
  isMessageReadByUser,
} from "@/lib/commsVisibility";
import {
  createDefaultHistoryPeriod,
  HistoryPeriodFilter,
  isDateInHistoryPeriod,
  type HistoryPeriodState,
} from "@/components/HistoryPeriodFilter";
import type {
  InternalMessageItem,
  StaffMemberItem,
  TeamMemoItem,
} from "@/types/erp";

type CommsTab = "messages" | "memos";
type MsgSubTab = "all" | "inbox" | "sent" | "history";
type MemoSubTab = "active" | "history";

const TIME_PERIODS = ["不限", "上午", "下午", "指定時間"] as const;

interface CommsPanelProps {
  operatorName: string;
  canAnnounce?: boolean;
  isAdmin?: boolean;
  initialStaff?: StaffMemberItem[];
  initialSubTab?: CommsTab;
  initialSubTabSignal?: number;
  refreshSignal: number;
  onChanged: () => void;
}

export function CommsPanel({
  operatorName,
  canAnnounce = false,
  isAdmin = false,
  initialStaff,
  initialSubTab = "messages",
  initialSubTabSignal = 0,
  refreshSignal,
  onChanged,
}: CommsPanelProps) {
  const [subTab, setSubTab] = useState<CommsTab>(initialSubTab);
  const [messages, setMessages] = useState<InternalMessageItem[]>([]);
  const [memos, setMemos] = useState<TeamMemoItem[]>([]);
  const [staff, setStaff] = useState<StaffMemberItem[]>(initialStaff ?? []);
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [serverCanAnnounce, setServerCanAnnounce] = useState<boolean>(
    Boolean(isAdmin || canAnnounce)
  );
  const [cooldownSec, setCooldownSec] = useState<number>(0);

  const effectiveCanAnnounce = Boolean(isAdmin || canAnnounce || serverCanAnnounce);

  const [loading, setLoading] = useState(true);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [msgHistoryLoaded, setMsgHistoryLoaded] = useState(false);
  const [memoHistoryLoaded, setMemoHistoryLoaded] = useState(false);
  const [q, setQ] = useState("");
  const [msgTab, setMsgTab] = useState<MsgSubTab>("all");
  const [memoTab, setMemoTab] = useState<MemoSubTab>("active");
  const [msgHistoryPeriod, setMsgHistoryPeriod] = useState<HistoryPeriodState>(
    createDefaultHistoryPeriod
  );
  const [memoHistoryPeriod, setMemoHistoryPeriod] = useState<HistoryPeriodState>(
    createDefaultHistoryPeriod
  );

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
  const [expandReadNames, setExpandReadNames] = useState(false);
  const [expandUnreadNames, setExpandUnreadNames] = useState(false);
  const [detailMemo, setDetailMemo] = useState<TeamMemoItem | null>(null);

  useEffect(() => {
    setSubTab(initialSubTab);
    if (initialSubTab === "messages") {
      setMsgTab("all");
    } else {
      setMemoTab("active");
    }
  }, [initialSubTab, initialSubTabSignal]);

  const hasLoadedRef = useRef(false);
  const loadSeqRef = useRef(0);
  const subTabRef = useRef<CommsTab>(subTab);
  subTabRef.current = subTab;
  const msgTabRef = useRef<MsgSubTab>(msgTab);
  msgTabRef.current = msgTab;
  const memoTabRef = useRef<MemoSubTab>(memoTab);
  memoTabRef.current = memoTab;

  const loadData = useCallback(
    async (opts?: {
      includeOrg?: boolean;
      includeMsgHistory?: boolean;
      includeMemoHistory?: boolean;
      showHistorySpinner?: boolean;
    }) => {
      const includeOrg = Boolean(opts?.includeOrg);
      const wantMsgHistory =
        opts?.includeMsgHistory ??
        (subTabRef.current === "messages" && msgTabRef.current === "history");
      const wantMemoHistory =
        opts?.includeMemoHistory ??
        (subTabRef.current === "memos" && memoTabRef.current === "history");

      const seq = ++loadSeqRef.current;
      const isInitial = !hasLoadedRef.current;
      if (isInitial) setLoading(true);
      if (opts?.showHistorySpinner) {
        setLoadingHistory(true);
        setHistoryError("");
      }

      try {
        const params = new URLSearchParams();
        if (wantMsgHistory) params.set("includeMsgHistory", "true");
        if (wantMemoHistory) params.set("includeMemoHistory", "true");
        const qs = params.toString();
        const commsPromise = fetch(qs ? `/api/comms?${qs}` : "/api/comms", {
          cache: "no-store",
        });
        const orgPromise = includeOrg
          ? fetch("/api/admin/org", { cache: "no-store" })
          : null;

        const [commsRes, orgRes] = await Promise.all([commsPromise, orgPromise]);
        if (seq !== loadSeqRef.current) return;
        if (!commsRes.ok) {
          throw new Error("載入失敗");
        }

        const commsJson = (await commsRes.json()) as {
          messages?: InternalMessageItem[];
          memos?: TeamMemoItem[];
          msgHistoryLoaded?: boolean;
          memoHistoryLoaded?: boolean;
          canAnnounce?: boolean;
          cooldownRemainingSec?: number;
          migrationRequired?: boolean;
        };
        if (seq !== loadSeqRef.current) return;

        setMessages(commsJson.messages ?? []);
        setMemos(commsJson.memos ?? []);
        setMsgHistoryLoaded(Boolean(commsJson.msgHistoryLoaded));
        setMemoHistoryLoaded(Boolean(commsJson.memoHistoryLoaded));
        setHistoryError("");
        if (typeof commsJson.canAnnounce === "boolean") {
          setServerCanAnnounce(commsJson.canAnnounce);
        }
        if (typeof commsJson.cooldownRemainingSec === "number") {
          setCooldownSec(Math.max(0, Math.floor(commsJson.cooldownRemainingSec)));
        }

        let orgMigrationRequired = false;
        if (orgRes) {
          const orgJson = (await orgRes.json()) as {
            staff?: StaffMemberItem[];
            migrationRequired?: boolean;
          };
          setStaff((orgJson.staff ?? []).filter((s) => s.is_active));
          orgMigrationRequired = Boolean(orgJson.migrationRequired);
        }
        setMigrationRequired(Boolean(commsJson.migrationRequired || orgMigrationRequired));
        hasLoadedRef.current = true;
      } catch {
        if (seq === loadSeqRef.current && opts?.showHistorySpinner) {
          setHistoryError("載入歷史紀錄失敗，請檢查連線後重試");
        }
      } finally {
        if (seq === loadSeqRef.current) {
          if (isInitial) setLoading(false);
          if (opts?.showHistorySpinner) setLoadingHistory(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (initialStaff && initialStaff.length > 0) {
      setStaff(initialStaff.filter((s) => s.is_active));
    }
  }, [initialStaff]);

  const hasInitialStaffRef = useRef(Boolean(initialStaff && initialStaff.length > 0));
  hasInitialStaffRef.current = Boolean(initialStaff && initialStaff.length > 0);

  useEffect(() => {
    void loadData({ includeOrg: !hasInitialStaffRef.current });
  }, [loadData, refreshSignal]);

  // 切頁時清除前次歷史錯誤訊息
  useEffect(() => {
    setHistoryError("");
  }, [subTab, msgTab, memoTab]);

  // 按需載入歷史紀錄：僅在實際切進「歷史紀錄」頁籤且尚未載入時才向 Supabase 抓取已完成資料
  useEffect(() => {
    if (!hasLoadedRef.current || historyError) return;
    if (subTab === "messages" && msgTab === "history" && !msgHistoryLoaded) {
      void loadData({
        includeMsgHistory: true,
        includeMemoHistory: false,
        showHistorySpinner: true,
      });
    } else if (subTab === "memos" && memoTab === "history" && !memoHistoryLoaded) {
      void loadData({
        includeMsgHistory: false,
        includeMemoHistory: true,
        showHistorySpinner: true,
      });
    }
  }, [subTab, msgTab, memoTab, msgHistoryLoaded, memoHistoryLoaded, historyError, loadData]);

  // 一般員工發送冷卻倒數計時（每秒遞減，僅在冷卻 > 0 時啟動）
  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSec > 0]);

  // 電腦版（PC）於通聯待處理列表每 2 分鐘靜默更新「對方已點擊查看」狀態（僅撈待處理、絕不拉歷史紀錄）；手機與平板不背景輪詢
  useEffect(() => {
    if (!detectIsPcBrowser()) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (subTab !== "messages" || msgTab === "history" || composerOpen) return;
      void loadData({ includeMsgHistory: false, includeMemoHistory: false });
    }, 2 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [loadData, subTab, msgTab, composerOpen]);

  const filteredMessagesAll = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const isHistory = msgTab === "history";
    return messages.filter((m) => {
      const doneForMe = isMessageDoneForUser(m, operatorName);
      if (isHistory ? !doneForMe : doneForMe) return false;
      if (!isHistory) {
        const isInbox = isMessageInboxForUser(m, operatorName);
        if (msgTab === "inbox" && !isInbox) return false;
        if (msgTab === "sent" && isInbox) return false;
      }
      if (!kw) return true;
      const hay = `${m.sender_name} ${m.recipient_name} ${m.content} ${m.ref_label || ""}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [messages, msgTab, operatorName, q]);

  const filteredMessages = useMemo(
    () =>
      filteredMessagesAll.filter(
        (m) => msgTab !== "history" || isDateInHistoryPeriod(m.created_at, msgHistoryPeriod)
      ),
    [filteredMessagesAll, msgHistoryPeriod, msgTab]
  );

  const filteredMemosAll = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const isHistory = memoTab === "history";
    return memos.filter((n) => {
      if (isHistory ? !n.is_done : n.is_done) return false;
      if (!kw) return true;
      const hay = `${n.title} ${n.content}`.toLowerCase();
      return kw.split(/\s+/).every((t) => hay.includes(t));
    });
  }, [memos, memoTab, q]);

  const filteredMemos = useMemo(
    () =>
      filteredMemosAll.filter(
        (n) => memoTab !== "history" || isDateInHistoryPeriod(n.created_at, memoHistoryPeriod)
      ),
    [filteredMemosAll, memoHistoryPeriod, memoTab]
  );

  const inboxOpenCount = useMemo(
    () =>
      messages.filter(
        (m) => !isMessageDoneForUser(m, operatorName) && isMessageInboxForUser(m, operatorName)
      ).length,
    [messages, operatorName]
  );
  const sentOpenCount = useMemo(
    () =>
      messages.filter(
        (m) => !isMessageDoneForUser(m, operatorName) && !isMessageInboxForUser(m, operatorName)
      ).length,
    [messages, operatorName]
  );
  const openCountMemos = useMemo(() => memos.filter((n) => !n.is_done).length, [memos]);
  const doneCountMsgs = useMemo(
    () => messages.filter((m) => isMessageDoneForUser(m, operatorName)).length,
    [messages, operatorName]
  );
  const doneCountMemos = useMemo(() => memos.filter((n) => n.is_done).length, [memos]);

  const outerFolderTabs = useMemo<FolderTabItem<CommsTab>[]>(
    () => [
      {
        id: "messages",
        label: "同事通聯",
        count: inboxOpenCount,
        dotClass: "bg-[var(--primary)]",
      },
      {
        id: "memos",
        label: "個人備忘錄",
        count: openCountMemos,
        dotClass: "bg-[#F59E0B]",
      },
    ],
    [inboxOpenCount, openCountMemos]
  );

  const msgInnerTabs = useMemo<FolderTabItem<MsgSubTab>[]>(
    () => [
      { id: "all", label: "全部" },
      { id: "inbox", label: "接收待辦", count: inboxOpenCount, dotClass: "bg-[var(--error)]" },
      { id: "sent", label: "通聯追蹤", count: sentOpenCount, dotClass: "bg-[#2563EB]" },
      {
        id: "history",
        label: "歷史紀錄",
        count: msgHistoryLoaded ? doneCountMsgs : undefined,
        dotClass: "bg-[#94A3B8]",
      },
    ],
    [inboxOpenCount, sentOpenCount, doneCountMsgs, msgHistoryLoaded]
  );

  const memoInnerTabs = useMemo<FolderTabItem<MemoSubTab>[]>(
    () => [
      { id: "active", label: "備忘錄事件", count: openCountMemos, dotClass: "bg-[#F59E0B]" },
      {
        id: "history",
        label: "歷史紀錄",
        count: memoHistoryLoaded ? doneCountMemos : undefined,
        dotClass: "bg-[#94A3B8]",
      },
    ],
    [openCountMemos, doneCountMemos, memoHistoryLoaded]
  );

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
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        retryAfterSec?: number;
      };
      if (!res.ok || !json.ok) {
        if (res.status === 429 && typeof json.retryAfterSec === "number" && json.retryAfterSec > 0) {
          setCooldownSec(json.retryAfterSec);
        }
        setComposerError(json.error || "送出失敗");
        return;
      }
      if (!effectiveCanAnnounce) {
        setCooldownSec(COMMS_GENERAL_COOLDOWN_SEC);
      }
      setComposerOpen(false);
      setSubTab("messages");
      setMsgTab((prev) => (prev === "history" || prev === "inbox" ? "all" : prev));
      onChanged();
      void loadData({ includeMsgHistory: false, includeMemoHistory: false });
    } catch {
      setComposerError("連線失敗");
    } finally {
      setComposerSubmitting(false);
    }
  };

  const handleSubmitComposer = async () => {
    setComposerError("");
    if (composerMode === "messages") {
      if (!effectiveCanAnnounce && cooldownSec > 0) {
        setComposerError(`為避免重複濫發通聯，請於 ${cooldownSec} 秒後再發送下一則`);
        return;
      }
      const effectiveBroadcast =
        effectiveCanAnnounce &&
        (msgIsBroadcast || msgRecipientQuery.trim().toLowerCase() === "@all");
      if (!effectiveBroadcast && msgRecipients.length === 0) {
        setMissingRecipientOpen(true);
        return;
      }
      if (!effectiveCanAnnounce && msgRecipients.length > COMMS_GENERAL_MAX_RECIPIENTS) {
        setComposerError(`一般員工單次最多只能同時向 ${COMMS_GENERAL_MAX_RECIPIENTS} 位同事發送通聯`);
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
      setMemoTab("active");
      onChanged();
      void loadData({ includeMsgHistory: false, includeMemoHistory: false });
    } catch {
      setComposerError("連線失敗");
    } finally {
      setComposerSubmitting(false);
    }
  };

  const openMessageDetail = (m: InternalMessageItem) => {
    setExpandReadNames(false);
    setExpandUnreadNames(false);
    const me = operatorName.trim();
    const isInbox = isMessageInboxForUser(m, me);
    const alreadyRead = isMessageReadByUser(m, me);

    if (isInbox && !alreadyRead && me) {
      const nextReadBy = Array.from(new Set([...getStringArrayField(m.read_by), me]));
      const updated: InternalMessageItem = { ...m, is_read: true, read_by: nextReadBy };
      setDetailMsg(updated);
      setMessages((prev) => prev.map((x) => (x.id === m.id ? updated : x)));
      void fetch("/api/comms", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "message", id: m.id, mark_read: true }),
      }).catch(() => {
        /* 靜默忽略點擊已讀連線錯誤 */
      });
    } else {
      setDetailMsg(m);
    }
  };

  const toggleMsgDone = async (m: InternalMessageItem) => {
    const me = operatorName.trim();
    const doneForMe = isMessageDoneForUser(m, me);
    const nextDone = !doneForMe;
    const isBroadcast = isBroadcastMessage(m);
    const isSender = (m.sender_name || "").trim() === me;

    const applyOptimistic = (x: InternalMessageItem): InternalMessageItem => {
      if (isBroadcast && !isSender && me) {
        const curDismissed = getStringArrayField(x.dismissed_by);
        const nextDismissed = nextDone
          ? Array.from(new Set([...curDismissed, me]))
          : curDismissed.filter((n) => n !== me);
        const nextReadBy = nextDone
          ? Array.from(new Set([...getStringArrayField(x.read_by), me]))
          : getStringArrayField(x.read_by);
        return { ...x, dismissed_by: nextDismissed, read_by: nextReadBy, is_read: true };
      }
      return {
        ...x,
        is_done: nextDone,
        is_read: true,
        done_by: nextDone ? me : "",
      };
    };

    setMessages((prev) => prev.map((x) => (x.id === m.id ? applyOptimistic(x) : x)));
    setDetailMsg((prev) => (prev && prev.id === m.id ? applyOptimistic(prev) : prev));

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

      {/* 頂部工具列：手機單排搜尋欄（下方懸浮新增鈕）；電腦單排搜尋欄 ＋ 新增鈕 */}
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3 flex items-center gap-1.5 md:gap-2 shadow-sm md:shadow-none">
          <div className="relative flex-1 min-w-0">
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
            className="hidden md:inline-flex shrink-0 h-8 whitespace-nowrap items-center gap-1 rounded-lg bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-foreground)]"
          >
            <Plus className="h-3.5 w-3.5" />
            {subTab === "messages" ? "發送通聯" : "新增備忘"}
          </button>
        </div>
      </div>

      {/* 雙層資料夾頁籤：第一層（同事通聯 / 個人備忘錄）→ 第二層子狀態頁籤 */}
      <FolderTabsBar
        tabs={outerFolderTabs}
        activeTab={subTab}
        onSelect={setSubTab}
      >
        {loading ? (
          <div className="flex items-center justify-center py-14 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            載入中...
          </div>
        ) : subTab === "messages" ? (
          <FolderTabsBar
            tabs={msgInnerTabs}
            activeTab={msgTab}
            onSelect={setMsgTab}
          >
            {msgTab === "history" && msgHistoryLoaded && (
              <HistoryPeriodFilter
                value={msgHistoryPeriod}
                onChange={setMsgHistoryPeriod}
                totalCount={filteredMessagesAll.length}
                visibleCount={filteredMessages.length}
              />
            )}
            {msgTab === "history" && historyError ? (
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-[var(--error)]">
                <span>{historyError}</span>
                <button
                  type="button"
                  onClick={() =>
                    void loadData({
                      includeMsgHistory: true,
                      includeMemoHistory: false,
                      showHistorySpinner: true,
                    })
                  }
                  className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)]"
                >
                  重新載入
                </button>
              </div>
            ) : msgTab === "history" && (loadingHistory || !msgHistoryLoaded) ? (
              <div className="flex items-center justify-center py-12 text-xs text-[var(--muted-foreground)]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                載入歷史紀錄中...
              </div>
            ) : filteredMessages.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-[var(--muted-foreground)]">
                <MessageSquare className="h-7 w-7 opacity-40" />
                <span>
                  {msgTab === "history"
                    ? "此區間尚無通聯歷史紀錄"
                    : msgTab === "inbox"
                    ? "目前無接收待辦通聯"
                    : msgTab === "sent"
                    ? "目前無通聯追蹤項目"
                    : "目前無待處理通聯"}
                </span>
              </div>
            ) : (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden divide-y divide-[var(--border)]">
                {filteredMessages.map((m) => {
                  const isInbox = isMessageInboxForUser(m, operatorName);
                  const msgDoneForMe = isMessageDoneForUser(m, operatorName);
                  const isBroadcast = isBroadcastMessage(m);
                  const readBySet = new Set([
                    ...getStringArrayField(m.read_by),
                    ...getStringArrayField(m.dismissed_by),
                  ]);
                  const myUnread = !msgDoneForMe && isInbox && !isMessageReadByUser(m, operatorName);

                  // 「通聯追蹤」單一精簡已讀狀態（與收件列表共用同一個左方小標籤位置，不額外堆疊標籤）
                  let sentReadBadge: React.ReactNode = null;
                  if (!msgDoneForMe && !isInbox) {
                    if (isBroadcast) {
                      const readersCount = Array.from(readBySet).filter(
                        (n) => n !== (m.sender_name || "").trim()
                      ).length;
                      sentReadBadge =
                        readersCount > 0 ? (
                          <span className="rounded-full bg-[var(--site-jsh-bg)] px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--success)]">
                            已讀 {readersCount} 人
                          </span>
                        ) : (
                          <span className="rounded-full bg-[var(--secondary)] px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--muted-foreground)]">
                            未讀
                          </span>
                        );
                    } else {
                      const targets = getMessageRecipientsList(m).filter((n) => n !== "@all");
                      if (targets.length > 0) {
                        const readCount = targets.filter((n) => readBySet.has(n)).length;
                        if (readCount >= targets.length) {
                          sentReadBadge = (
                            <span className="rounded-full bg-[var(--site-jsh-bg)] px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--success)]">
                              已讀
                            </span>
                          );
                        } else if (readCount > 0) {
                          sentReadBadge = (
                            <span className="rounded-full bg-[var(--site-js1-bg)] px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--site-js1-text)]">
                              已讀 {readCount}/{targets.length}
                            </span>
                          );
                        } else {
                          sentReadBadge = (
                            <span className="rounded-full bg-[var(--secondary)] px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--muted-foreground)]">
                              未讀
                            </span>
                          );
                        }
                      }
                    }
                  }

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
                      onClick={() => openMessageDetail(m)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openMessageDetail(m);
                        }
                      }}
                      className={`cursor-pointer flex items-start gap-3 px-4 py-3 text-xs transition-colors ${
                        msgDoneForMe ? "opacity-60 hover:bg-[var(--secondary)]/30" : "hover:bg-[var(--secondary)]/45 active:bg-[var(--secondary)]/60"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void toggleMsgDone(m);
                        }}
                        aria-label={msgDoneForMe ? "標記未完成" : "標記完成"}
                        className="mt-0.5 shrink-0 text-[var(--primary)]"
                      >
                        {msgDoneForMe ? (
                          <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
                        ) : (
                          <Circle className="h-4 w-4 text-[var(--muted-foreground)] hover:text-[var(--primary)]" />
                        )}
                      </button>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {!msgDoneForMe && isInbox ? (
                              myUnread ? (
                                <span className="rounded-full bg-[var(--error)] px-1.5 py-0.5 text-[9.5px] font-bold text-white">
                                  未讀
                                </span>
                              ) : (
                                <span className="rounded-full bg-[var(--site-jsh-bg)] px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--success)]">
                                  已讀
                                </span>
                              )
                            ) : (
                              sentReadBadge
                            )}
                            <span className="font-bold text-[var(--foreground)]">
                              發件人：{m.sender_name || "系統"}
                            </span>
                            <span className="text-[var(--muted-foreground)]">→</span>
                            {isBroadcast ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--primary)] px-2 py-0.5 text-[10px] font-bold text-[var(--primary-foreground)]">
                                <Megaphone className="h-2.5 w-2.5" />
                                全體公告
                              </span>
                            ) : (
                              <span className="font-semibold text-[var(--primary)]">
                                @{m.recipient_name}
                              </span>
                            )}
                            {m.is_done && m.done_by && (
                              <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)]">
                                由 {m.done_by} 完成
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
                            msgDoneForMe ? "line-through text-[var(--muted-foreground)]" : "text-[var(--foreground)]"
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
            )}
          </FolderTabsBar>
        ) : (
          <FolderTabsBar
            tabs={memoInnerTabs}
            activeTab={memoTab}
            onSelect={setMemoTab}
          >
            {memoTab === "history" && memoHistoryLoaded && (
              <HistoryPeriodFilter
                value={memoHistoryPeriod}
                onChange={setMemoHistoryPeriod}
                totalCount={filteredMemosAll.length}
                visibleCount={filteredMemos.length}
              />
            )}
            {memoTab === "history" && historyError ? (
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-[var(--error)]">
                <span>{historyError}</span>
                <button
                  type="button"
                  onClick={() =>
                    void loadData({
                      includeMsgHistory: false,
                      includeMemoHistory: true,
                      showHistorySpinner: true,
                    })
                  }
                  className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)]"
                >
                  重新載入
                </button>
              </div>
            ) : memoTab === "history" && (loadingHistory || !memoHistoryLoaded) ? (
              <div className="flex items-center justify-center py-12 text-xs text-[var(--muted-foreground)]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                載入歷史紀錄中...
              </div>
            ) : filteredMemos.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-[var(--muted-foreground)]">
                <StickyNote className="h-7 w-7 opacity-40" />
                <span>
                  {memoTab === "history" ? "此區間尚無備忘歷史紀錄" : "目前無備忘錄事件"}
                </span>
              </div>
            ) : (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden divide-y divide-[var(--border)]">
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
          </FolderTabsBar>
        )}
      </FolderTabsBar>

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
                (composerMode === "memos" && !memoContent.trim()) ||
                (composerMode === "messages" && !effectiveCanAnnounce && cooldownSec > 0)
              }
              onClick={() => void handleSubmitComposer()}
              className="whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-4 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {composerSubmitting && <Loader2 className="h-3 w-3 animate-spin" />}
              {composerMode === "messages"
                ? !effectiveCanAnnounce && cooldownSec > 0
                  ? `冷卻中 (${cooldownSec}s)`
                  : effectiveCanAnnounce &&
                    (msgIsBroadcast || msgRecipientQuery.trim().toLowerCase() === "@all")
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
                canAnnounce={effectiveCanAnnounce}
                maxRecipients={effectiveCanAnnounce ? undefined : COMMS_GENERAL_MAX_RECIPIENTS}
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
          detailMsg &&
          (() => {
            const detailDoneForMe = isMessageDoneForUser(detailMsg, operatorName);
            const isPersonalBroadcastDismiss =
              isBroadcastMessage(detailMsg) &&
              (detailMsg.sender_name || "").trim() !== operatorName.trim();
            return (
              <div className="flex w-full items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => void toggleMsgDone(detailMsg)}
                  className={`h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-lg px-3 text-xs font-bold ${
                    detailDoneForMe
                      ? "border border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                      : "bg-[var(--success)] text-white"
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {isPersonalBroadcastDismiss
                    ? detailDoneForMe
                      ? "恢復至待辦"
                      : "我已知悉（收合）"
                    : detailDoneForMe
                    ? "恢復待處理"
                    : "標記已完成"}
                </button>
                <button
                  type="button"
                  onClick={() => setDetailMsg(null)}
                  className="h-8 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs"
                >
                  關閉
                </button>
              </div>
            );
          })()
        }
      >
        {detailMsg &&
          (() => {
            const me = operatorName.trim();
            const detailDoneForMe = isMessageDoneForUser(detailMsg, operatorName);
            const isBroadcast = isBroadcastMessage(detailMsg);
            const isMySentMessage = (detailMsg.sender_name || "").trim() === me;

            const readBySet = new Set([
              ...getStringArrayField(detailMsg.read_by),
              ...getStringArrayField(detailMsg.dismissed_by),
            ]);
            const directOtherTargets = getMessageRecipientsList(detailMsg).filter(
              (n) => n !== "@all" && n !== me
            );
            const showSenderReadStatus =
              isMySentMessage && (isBroadcast || directOtherTargets.length > 0);

            let readNames: string[] = [];
            let unreadNames: string[] = [];
            if (showSenderReadStatus) {
              if (isBroadcast) {
                const activePool = staffOptions
                  .map((s) => s.name.trim())
                  .filter((n) => n && n !== me && n !== "靖聖金屬");
                readNames = Array.from(
                  new Set([
                    ...activePool.filter((n) => readBySet.has(n)),
                    ...Array.from(readBySet).filter(
                      (n) => n && n !== me && n !== "靖聖金屬"
                    ),
                  ])
                );
                unreadNames = activePool.filter((n) => !readBySet.has(n));
              } else {
                readNames = directOtherTargets.filter((n) => readBySet.has(n));
                unreadNames = directOtherTargets.filter((n) => !readBySet.has(n));
              }
            }
            const MAX_COLLAPSED = 8;
            const visibleReadNames = expandReadNames
              ? readNames
              : readNames.slice(0, MAX_COLLAPSED);
            const visibleUnreadNames = expandUnreadNames
              ? unreadNames
              : unreadNames.slice(0, MAX_COLLAPSED);

            return (
              <div className="space-y-3 text-xs">
                <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-[var(--foreground)]">
                        發件人：{detailMsg.sender_name || "系統"}
                      </span>
                      <span className="text-[var(--muted-foreground)]">→</span>
                      {isBroadcast ? (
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
                        detailDoneForMe
                          ? "bg-[var(--site-jsh-bg)] text-[var(--success)]"
                          : "bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                      }`}
                    >
                      {detailDoneForMe
                        ? isBroadcast && !isMySentMessage
                          ? "已知悉（收合）"
                          : "已完成"
                        : "待處理"}
                    </span>
                  </div>

                  {(detailMsg.due_date ||
                    (detailMsg.due_period && detailMsg.due_period !== "不限") ||
                    detailMsg.ref_label ||
                    (detailMsg.is_done && detailMsg.done_by)) && (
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
                      {detailMsg.is_done && detailMsg.done_by && (
                        <span className="rounded bg-[var(--card)] border border-[var(--border)] px-1.5 py-0.5 text-[10.5px] text-[var(--muted-foreground)]">
                          由 {detailMsg.done_by} 標記完成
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

                {/* 僅發件人檢視「發給其他同事／@all 公告」時顯示已讀與未讀名單 */}
                {showSenderReadStatus && (
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-2.5 text-xs">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-[var(--success)]">
                          已讀（{readNames.length} 人）
                        </span>
                        {readNames.length > MAX_COLLAPSED && (
                          <button
                            type="button"
                            onClick={() => setExpandReadNames((v) => !v)}
                            className="text-[11px] font-semibold text-[var(--primary)] hover:underline"
                          >
                            {expandReadNames
                              ? "收合名單"
                              : `展開全部 (+${readNames.length - MAX_COLLAPSED})`}
                          </button>
                        )}
                      </div>
                      {readNames.length === 0 ? (
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          尚無同事點擊查看
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {visibleReadNames.map((name) => (
                            <span
                              key={name}
                              className="rounded-full bg-[var(--site-jsh-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--success)]"
                            >
                              {name}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="border-t border-[var(--border)]/60 pt-2 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-[var(--muted-foreground)]">
                          未讀（{unreadNames.length} 人）
                        </span>
                        {unreadNames.length > MAX_COLLAPSED && (
                          <button
                            type="button"
                            onClick={() => setExpandUnreadNames((v) => !v)}
                            className="text-[11px] font-semibold text-[var(--primary)] hover:underline"
                          >
                            {expandUnreadNames
                              ? "收合名單"
                              : `展開全部 (+${unreadNames.length - MAX_COLLAPSED})`}
                          </button>
                        )}
                      </div>
                      {unreadNames.length === 0 ? (
                        <div className="text-[11px] font-semibold text-[var(--success)]">
                          全員皆已點擊查看
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {visibleUnreadNames.map((name) => (
                            <span
                              key={name}
                              className="rounded-full border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)]"
                            >
                              {name}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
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
            effectiveCanAnnounce &&
            (msgIsBroadcast || msgRecipientQuery.trim().toLowerCase() === "@all");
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
