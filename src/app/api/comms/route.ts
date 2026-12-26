import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";
import { isMessageInboxForUser, isMessageVisibleToUser } from "@/lib/commsVisibility";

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
    }));

    // 僅顯示「發給自己」、「自己發出」以及「@all 全體公告」之通聯
    const messages = allMessages.filter((m) => isMessageVisibleToUser(m, owner));

    const memos = memoErr ? [] : [...(openMemoRes.data ?? []), ...(doneMemoRes.data ?? [])];

    return NextResponse.json({
      messages,
      memos,
      unreadMessages: messages.filter((m) => !m.is_done && isMessageInboxForUser(m, owner)).length,
      sentTrackingMessages: messages.filter(
        (m) => !m.is_done && !isMessageInboxForUser(m, owner)
      ).length,
      openMemos: memos.filter((n) => !n.is_done).length,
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
    const isBroadcast = Boolean(body.is_broadcast);
    const recipients = (body.recipient_names ?? [])
      .map((s) => s.trim())
      .filter((s) => s && s.toLowerCase() !== "@all");
    if (!isBroadcast && recipients.length === 0) {
      return NextResponse.json({ error: "尚未選擇通聯人" }, { status: 400 });
    }
    const recipientName = isBroadcast ? "全體公告" : recipients.join("、");
    const storedRecipientNames = isBroadcast ? ["@all"] : recipients;
    const senderName = auth.session.display_name;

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

    const patch: Record<string, unknown> = {};
    if (body.is_done !== undefined) patch.is_done = Boolean(body.is_done);
    if (body.is_read !== undefined) patch.is_read = Boolean(body.is_read);
    const { data, error } = await supabase
      .from("internal_messages")
      .update(patch)
      .eq("id", body.id)
      .select()
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, message: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新失敗" },
      { status: 500 }
    );
  }
}
