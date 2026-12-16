import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireAnySession } from "@/lib/serverAuth";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAnySession(req);
  if (!auth.ok) return auth.response;
  const session = auth.session;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  const { id } = await context.params;
  try {
    const body = (await req.json()) as {
      action?: "confirm" | "edit" | "close" | "void";
      due_date?: string;
      ordered_qty?: number;
      order_type?: "一般庫存下訂" | "急件下訂";
      supplier_note?: string;
      internal_note?: string;
      voided_by?: string;
      void_reason?: string;
    };

    const supabase = getSupabaseServerClient();

    // 協力廠帳號僅允許對「自家未作廢訂單」執行 confirm 接單確認
    if (session.kind === "supplier") {
      if (body.action !== "confirm") {
        return NextResponse.json({ error: "協力廠僅可執行接單確認" }, { status: 403 });
      }
      const ownName = (session.supplier_name || session.display_name || "").trim();
      const { data: targetPo } = await supabase
        .from("purchase_orders")
        .select("id, supplier_name, is_voided")
        .eq("id", id)
        .maybeSingle();

      if (!targetPo || targetPo.supplier_name !== ownName) {
        return NextResponse.json({ error: "無權限操作此訂單" }, { status: 403 });
      }
      if (targetPo.is_voided) {
        return NextResponse.json({ error: "已作廢訂單無法確認" }, { status: 400 });
      }

      const { data, error } = await supabase
        .from("purchase_orders")
        .update({
          is_confirmed: true,
          confirmed_at: new Date().toISOString(),
        })
        .eq("id", id)
        .select()
        .single();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      return NextResponse.json({ ok: true, item: { ...data, internal_note: "" } });
    }

    // 內部同仁權限把關
    if (body.action === "void") {
      if (!session.is_admin && !session.can_void_docs) {
        return NextResponse.json({ error: "您的帳號無作廢單據權限" }, { status: 403 });
      }
    } else if (!session.is_admin && !session.can_order_supplier) {
      return NextResponse.json({ error: "您的帳號無協力廠下訂操作權限" }, { status: 403 });
    }

    const patch: Record<string, unknown> = {};

    if (body.action === "confirm") {
      patch.is_confirmed = true;
      patch.confirmed_at = new Date().toISOString();
    } else if (body.action === "close") {
      patch.is_closed = true;
    } else if (body.action === "void") {
      const reason = (body.void_reason || "").trim();
      if (!reason) {
        return NextResponse.json({ error: "請填寫作廢原因" }, { status: 400 });
      }
      patch.is_voided = true;
      patch.voided_at = new Date().toISOString();
      patch.voided_by = session.display_name;
      patch.void_reason = reason;
    } else {
      if (body.due_date) patch.due_date = body.due_date;
      if (body.ordered_qty && body.ordered_qty > 0) patch.ordered_qty = body.ordered_qty;
      if (body.order_type) patch.order_type = body.order_type;
      if (body.supplier_note !== undefined) patch.supplier_note = body.supplier_note.trim();
      if (body.internal_note !== undefined) patch.internal_note = body.internal_note.trim();
    }

    const { data, error } = await supabase
      .from("purchase_orders")
      .update(patch)
      .eq("id", id)
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ ok: true, item: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新協力廠訂單失敗" },
      { status: 500 }
    );
  }
}
