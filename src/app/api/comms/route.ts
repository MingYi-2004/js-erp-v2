import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";
import {
  COMMS_GENERAL_COOLDOWN_SEC,
  COMMS_GENERAL_MAX_RECIPIENTS,
  getMessageRecipientsList,
  getStringArrayField,
  isBroadcastMessage,
  isMessageDoneForUser,
  isMessageInboxForUser,
  isMessageVisibleToUser,
} from "@/lib/commsVisibility";

const SYSTEM_AUTO_MSG_PREFIXES = [
  "【外務配送異常",
  "【外車配送庫存不足】",
  "【庫存不足提醒",
];

function isSystemAutoMessageContent(content?: string | null): boolean {
  const c = String(content || "").trim();
  return SYSTEM_AUTO_MSG_PREFIXES.some((p) => c.startsWith(p));
}

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({
      messages: [],
      memos: [],
      unreadMessages: 0,
      openMemos: 0,
      migrationRequired: false,
    });
  }

  // 個人備忘錄強制限定只讀本人，防止越權偷看他人私密備忘
  const owner = auth.session.display_name;

  try {
    const supabase = getSupabaseServerClient();

    const [openMsgRes, doneMsgRes, openMemoRes, doneMemoRes] = await Promise.all([
      supabase
        .from("internal_messages")
        .select("*")
        .eq("is_done", false)
        .order("created_at", { ascending: false })
        .limit(500),
      supabase
        .from("internal_messages")
        .select("*")
        .eq("is_done", true)
        .order("created_at", { ascending: false })
        .limit(500),
      supabase
        .from("team_memos")
        .select("*")
        .eq("owner_name", owner)
        .eq("is_done", false)
        .order("is_pinned", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(300),
      supabase
        .from("team_memos")
        .select("*")
        .eq("owner_name", owner)
        .eq("is_done", true)
        .order("created_at", { ascending: false })
        .limit(300),
    ]);

    const msgErr = openMsgRes.error || doneMsgRes.error;
    const memoErr = openMemoRes.error || doneMemoRes.error;
    const migrationRequired = Boolean(
      memoErr?.message?.includes("team_memos") ||
        msgErr?.message?.includes("due_date")
    );

    const rawMessages = [...(openMsgRes.data ?? []), ...(doneMsgRes.data ?? [])];
    const allMessages = rawMessages.map((m) => ({
      ...m,
      recipient_names: Array.isArray(m.recipient_names)
        ? m.recipient_names
        : m.recipient_name
        ? String(m.recipient_name).split("、").filter(Boolean)
        : [],
      due_date: m.due_date ?? null,
      due_period: m.due_period ?? "不限",
      due_time: m.due_time ?? "",
      read_by: getStringArrayField(m.read_by),
      dismissed_by: getStringArrayField(m.dismissed_by),
      done_by: typeof m.done_by === "string" ? m.done_by : "",
    }));

    // 僅顯示「發給自己」、「自己發出」以及「@all 全體公告」之通聯
    const messages = allMessages.filter((m) => isMessageVisibleToUser(m, owner));

    const memos = memoErr ? [] : [...(openMemoRes.data ?? []), ...(doneMemoRes.data ?? [])];

    const canAnnounce = Boolean(auth.session.is_admin || auth.session.can_announce);
    let cooldownRemainingSec = 0;
    if (!canAnnounce) {
      const latestManualSent = messages
        .filter((m) => m.sender_name === owner && !isSystemAutoMessageContent(m.content))
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];
      if (latestManualSent?.created_at) {
        const elapsedSec = Math.floor(
          (Date.now() - new Date(latestManualSent.created_at).getTime()) / 1000
        );
        if (elapsedSec >= 0 && elapsedSec < COMMS_GENERAL_COOLDOWN_SEC) {
          cooldownRemainingSec = COMMS_GENERAL_COOLDOWN_SEC - elapsedSec;
        }
      }
    }

    return NextResponse.json({
      messages,
      memos,
      unreadMessages: messages.filter(
        (m) => !isMessageDoneForUser(m, owner) && isMessageInboxForUser(m, owner)
      ).length,
      sentTrackingMessages: messages.filter(
        (m) => !isMessageDoneForUser(m, owner) && !isMessageInboxForUser(m, owner)
      ).length,
      openMemos: memos.filter((n) => !n.is_done).length,
      canAnnounce,
      cooldownRemainingSec,
      migrationRequired,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "讀取通聯與備忘失敗",
        messages: [],
        memos: [],
        unreadMessages: 0,
        openMemos: 0,
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      kind?: "message" | "memo";
      // message fields
      sender_name?: string;
      recipient_names?: string[];
      is_broadcast?: boolean;
      allow_empty_content?: boolean;
      content?: string;
      ref_type?: "SCHEDULE" | "RESERVATION" | "PO" | "SKU" | null;
      ref_id?: string | null;
      ref_label?: string | null;
      due_date?: string | null;
      due_period?: string;
      due_time?: string;
      // memo fields
      owner_name?: string;
      title?: string;
      is_pinned?: boolean;
    };

    const supabase = getSupabaseServerClient();
    const content = (body.content || "").trim();
    if (!content && !(body.kind !== "memo" && body.allow_empty_content)) {
      return NextResponse.json({ error: "請填寫內容" }, { status: 400 });
    }

    if (body.kind === "memo") {
      const { data, error } = await supabase
        .from("team_memos")
        .insert({
          owner_name: auth.session.display_name,
          title: (body.title || "").trim(),
          content,
          due_date: body.due_date || null,
          is_pinned: Boolean(body.is_pinned),
          is_done: false,
        })
        .select()
        .single();

      if (error) {
        if (error.message.includes("team_memos")) {
          return NextResponse.json(
            { error: "請先於 Supabase 執行 004_stage4_tables.sql 以啟用備忘錄資料表" },
            { status: 400 }
          );
        }
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      return NextResponse.json({ ok: true, memo: data });
    }

    // message
    const canAnnounce = Boolean(auth.session.is_admin || auth.session.can_announce);
    const isBroadcast = Boolean(body.is_broadcast);
    const recipients = Array.from(
      new Set(
        (body.recipient_names ?? [])
          .map((s) => s.trim())
          .filter((s) => s && s.toLowerCase() !== "@all")
      )
    );
    if (!isBroadcast && recipients.length === 0) {
      return NextResponse.json({ error: "尚未選擇通聯人" }, { status: 400 });
    }
    if (isBroadcast && !canAnnounce) {
      return NextResponse.json(
        { error: "您的帳號未開放 @all 全體公告權限，請輸入同事姓名指定通聯對象" },
        { status: 403 }
      );
    }
    if (!canAnnounce && recipients.length > COMMS_GENERAL_MAX_RECIPIENTS) {
      return NextResponse.json(
        {
          error: `一般員工單次最多只能同時向 ${COMMS_GENERAL_MAX_RECIPIENTS} 位同事發送通聯`,
        },
        { status: 400 }
      );
    }

    const senderName = auth.session.display_name;

    // 一般員工（未開放公告權限者）發送通聯冷卻 60 秒防濫發（系統自動缺貨／異常提醒不受影響）
    if (!canAnnounce && !isSystemAutoMessageContent(content)) {
      const { data: recentSent } = await supabase
        .from("internal_messages")
        .select("id, content, created_at")
        .eq("sender_name", senderName)
        .order("created_at", { ascending: false })
        .limit(8);
      const latestManual = (recentSent ?? []).find(
        (r) => !isSystemAutoMessageContent(r.content)
      );
      if (latestManual?.created_at) {
        const elapsedSec = Math.floor(
          (Date.now() - new Date(latestManual.created_at).getTime()) / 1000
        );
        if (elapsedSec >= 0 && elapsedSec < COMMS_GENERAL_COOLDOWN_SEC) {
          const retryAfterSec = COMMS_GENERAL_COOLDOWN_SEC - elapsedSec;
          return NextResponse.json(
            {
              error: `為避免重複濫發通聯，請於 ${retryAfterSec} 秒後再發送下一則`,
              retryAfterSec,
            },
            { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
          );
        }
      }
    }

    const recipientName = isBroadcast ? "全體公告" : recipients.join("、");
    const storedRecipientNames = isBroadcast ? ["@all"] : recipients;

    const firstTry = await supabase
      .from("internal_messages")
      .insert({
        sender_name: senderName,
        recipient_name: recipientName,
        recipient_names: storedRecipientNames,
        content,
        ref_type: body.ref_type || null,
        ref_id: body.ref_id || null,
        ref_label: body.ref_label || null,
        due_date: body.due_date || null,
        due_period: body.due_period || "不限",
        due_time: (body.due_time || "").trim(),
        is_read: false,
        is_done: false,
      })
      .select()
      .single();

    if (firstTry.error) {
      // 若尚未執行 004 migration，相容寫入舊欄位
      if (
        firstTry.error.message.includes("due_date") ||
        firstTry.error.message.includes("recipient_names")
      ) {
        const timeTag = [
          body.due_date ? `期限:${body.due_date}` : "",
          body.due_period && body.due_period !== "不限" ? body.due_period : "",
          body.due_time || "",
        ]
          .filter(Boolean)
          .join(" ");
        const fb = await supabase
          .from("internal_messages")
          .insert({
            sender_name: senderName,
            recipient_name: recipientName,
            content: timeTag ? `[${timeTag}] ${content}` : content,
            ref_type: body.ref_type || null,
            ref_id: body.ref_id || null,
            ref_label: body.ref_label || null,
            is_read: false,
            is_done: false,
          })
          .select()
          .single();
        if (fb.error) {
          return NextResponse.json({ error: fb.error.message }, { status: 500 });
        }
        return NextResponse.json({ ok: true, message: fb.data });
      }
      return NextResponse.json({ error: firstTry.error.message }, { status: 500 });
    }

    return NextResponse.json({ ok: true, message: firstTry.data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "送出失敗" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      kind?: "message" | "memo";
      id?: string;
      is_done?: boolean;
      is_read?: boolean;
      mark_read?: boolean;
      is_pinned?: boolean;
      delete?: boolean;
    };

    if (!body.id) {
      return NextResponse.json({ error: "缺少 ID" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();

    if (body.kind === "memo") {
      if (body.delete) {
        const { error } = await supabase
          .from("team_memos")
          .delete()
          .eq("id", body.id)
          .eq("owner_name", auth.session.display_name);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ ok: true });
      }
      const patch: Record<string, unknown> = {};
      if (body.is_done !== undefined) patch.is_done = Boolean(body.is_done);
      if (body.is_pinned !== undefined) patch.is_pinned = Boolean(body.is_pinned);
      const { data, error } = await supabase
        .from("team_memos")
        .update(patch)
        .eq("id", body.id)
        .eq("owner_name", auth.session.display_name)
        .select()
        .single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true, memo: data });
    }

    const userName = auth.session.display_name;
    const { data: existing, error: fetchErr } = await supabase
      .from("internal_messages")
      .select("*")
      .eq("id", body.id)
      .maybeSingle();

    if (fetchErr) return NextResponse.json({ error: fetchErr.message }, { status: 500 });
    if (!existing) return NextResponse.json({ error: "找不到該則通聯紀錄" }, { status: 404 });

    // 資安防護：僅發件人、收件人、全體公告對象或最高管理者可操作該則通聯
    if (!auth.session.is_admin && !isMessageVisibleToUser(existing, userName)) {
      return NextResponse.json({ error: "您無權操作此則通聯紀錄" }, { status: 403 });
    }

    const prevReadBy = getStringArrayField(existing.read_by);
    const prevDismissedBy = getStringArrayField(existing.dismissed_by);
    const isSender = String(existing.sender_name || "").trim() === userName;
    const isExplicitRecipient = getMessageRecipientsList(existing).includes(userName);
    const isBroadcast = isBroadcastMessage(existing);

    // 記錄收件人已點擊開啟（已讀追蹤）：若發件人未在明確收件名單內（如發給他人或 @all），自己檢視不列入已讀名單
    if (body.mark_read) {
      if (isSender && !isExplicitRecipient) {
        return NextResponse.json({
          ok: true,
          message: {
            ...existing,
            read_by: prevReadBy,
            dismissed_by: prevDismissedBy,
            done_by: typeof existing.done_by === "string" ? existing.done_by : "",
          },
        });
      }
      const nextReadBy = prevReadBy.includes(userName)
        ? prevReadBy
        : [...prevReadBy, userName];
      let { data, error } = await supabase
        .from("internal_messages")
        .update({ is_read: true, read_by: nextReadBy })
        .eq("id", body.id)
        .select()
        .single();
      if (error && error.message.includes("read_by")) {
        const fb = await supabase
          .from("internal_messages")
          .update({ is_read: true })
          .eq("id", body.id)
          .select()
          .single();
        data = fb.data;
        error = fb.error;
      }
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({
        ok: true,
        message: {
          ...data,
          read_by: getStringArrayField(data?.read_by),
          dismissed_by: getStringArrayField(data?.dismissed_by),
          done_by: typeof data?.done_by === "string" ? data.done_by : "",
        },
      });
    }

    const patch: Record<string, unknown> = {};
    if (body.is_read !== undefined) patch.is_read = Boolean(body.is_read);
    if ((!isSender || isExplicitRecipient) && (body.is_read || body.is_done)) {
      patch.read_by = prevReadBy.includes(userName) ? prevReadBy : [...prevReadBy, userName];
    }

    if (body.is_done !== undefined) {
      const nextDone = Boolean(body.is_done);
      // @all 全體公告：非發件人／非管理者點完成僅記錄於個人 dismissed_by（本人收合，不影響其他尚未觀看的同事）
      if (isBroadcast && !isSender && !auth.session.is_admin) {
        patch.dismissed_by = nextDone
          ? prevDismissedBy.includes(userName)
            ? prevDismissedBy
            : [...prevDismissedBy, userName]
          : prevDismissedBy.filter((n) => n !== userName);
        patch.is_read = true;
      } else {
        patch.is_done = nextDone;
        patch.done_by = nextDone ? userName : "";
      }
    }

    let { data, error } = await supabase
      .from("internal_messages")
      .update(patch)
      .eq("id", body.id)
      .select()
      .single();

    if (
      error &&
      (error.message.includes("read_by") ||
        error.message.includes("dismissed_by") ||
        error.message.includes("done_by"))
    ) {
      delete patch.read_by;
      delete patch.dismissed_by;
      delete patch.done_by;
      if (Object.keys(patch).length === 0 && body.is_done !== undefined) {
        patch.is_done = Boolean(body.is_done);
      }
      const fb = await supabase
        .from("internal_messages")
        .update(patch)
        .eq("id", body.id)
        .select()
        .single();
      data = fb.data;
      error = fb.error;
    }

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({
      ok: true,
      message: {
        ...data,
        read_by: getStringArrayField(data?.read_by),
        dismissed_by: getStringArrayField(data?.dismissed_by),
        done_by: typeof data?.done_by === "string" ? data.done_by : "",
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新失敗" },
      { status: 500 }
    );
  }
}
