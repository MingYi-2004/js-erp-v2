import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { getActiveSiteSets, requireStaff } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";
import { getTaiwanStamp } from "@/lib/taiwanTime";
import type { SiteCode } from "@/types/erp";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;
  const session = auth.session;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const { id } = await context.params;
    const body = (await req.json()) as {
      action?: "void" | "update";
      voided_by?: string;
      void_reason?: string;
      customer_project?: string;
      mo_no?: string;
      sales_order_no?: string;
      site_code?: SiteCode;
      original_qty?: number;
      remaining_qty?: number;
      due_date?: string;
      note?: string;
      edited_by?: string;
      expected_updated_at?: string;
    };

    const supabase = getSupabaseServerClient();

    // 軟刪除作廢（槓掉留底，不硬刪）：已全數出貨禁作廢；部分出貨僅結清取消剩餘未出量
    if (body.action === "void") {
      if (!session.is_admin && !session.can_void_docs) {
        return NextResponse.json({ error: "您的帳號無作廢單據權限" }, { status: 403 });
      }
      const { data: currentRow, error: curErr } = await supabase
        .from("reservations")
        .select("*")
        .eq("id", id)
        .maybeSingle();

      if (curErr) return NextResponse.json({ error: curErr.message }, { status: 500 });
      if (!currentRow) {
        return NextResponse.json({ error: "找不到該筆預扣單" }, { status: 404 });
      }
      if (currentRow.is_voided) {
        return NextResponse.json({ error: "此預扣單已作廢" }, { status: 400 });
      }

      const originalQty = Math.max(0, Number(currentRow.original_qty ?? 0));
      const remainingQty = Math.max(0, Number(currentRow.remaining_qty ?? 0));
      const shippedQty = Math.max(0, originalQty - remainingQty);

      if (remainingQty <= 0 || currentRow.status === "已出完") {
        return NextResponse.json(
          {
            error:
              "此預扣單已全數出貨完成，不可作廢（如需更正帳務請先至「客戶取貨」撤銷出貨）",
          },
          { status: 400 }
        );
      }

      const rawReason = (body.void_reason || "").trim();
      const isPartialShipped = shippedQty > 0;
      const finalVoidReason = isPartialShipped
        ? rawReason
          ? `${rawReason}（已出 ${shippedQty}，結清取消未出 ${remainingQty}）`
          : `已出 ${shippedQty}，結清取消未出 ${remainingQty}`
        : rawReason || "手動取消";

      const voidPatch: Record<string, unknown> = {
        is_voided: true,
        remaining_qty: 0,
        status: "已作廢",
        voided_at: new Date().toISOString(),
        voided_by: session.display_name,
        void_reason: finalVoidReason,
      };
      if ("updated_at" in currentRow) {
        voidPatch.updated_at = new Date().toISOString();
      }
      if (isPartialShipped) {
        const stamp = getTaiwanStamp();
        const tag = `[${stamp} ${session.display_name}作廢結清: 已出 ${shippedQty}、取消未出 ${remainingQty}]`;
        const prevNote = String(currentRow.note || "").trim();
        voidPatch.note = prevNote ? `${prevNote} ${tag}` : tag;
      }

      const { data, error } = await supabase
        .from("reservations")
        .update(voidPatch)
        .eq("id", id)
        .select()
        .single();

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      await recordAuditLog(supabase, {
        ref_type: "reservation",
        ref_id: id,
        action_label: isPartialShipped ? "部分出貨作廢結清" : "作廢預扣單",
        detail_text: finalVoidReason,
        operator_name: session.display_name,
      });
      return NextResponse.json({ ok: true, item: data });
    }

    if (!session.is_admin && !session.can_reserve) {
      return NextResponse.json({ error: "您的帳號無修改客戶預扣權限" }, { status: 403 });
    }

    const { allActive: validSites } = await getActiveSiteSets(supabase);

    // 讀取原紀錄，計算已出貨量並保護不可低於已出貨量
    const { data: current, error: fetchErr } = await supabase
      .from("reservations")
      .select("*")
      .eq("id", id)
      .single();

    if (fetchErr || !current) {
      return NextResponse.json({ error: "找不到該筆預扣單" }, { status: 404 });
    }
    if (current.is_voided) {
      return NextResponse.json({ error: "已作廢單據無法修改" }, { status: 400 });
    }

    if (body.expected_updated_at && current.updated_at) {
      const expMs = new Date(body.expected_updated_at).getTime();
      const curMs = new Date(current.updated_at).getTime();
      if (Number.isFinite(expMs) && Number.isFinite(curMs) && Math.abs(curMs - expMs) > 1000) {
        return NextResponse.json(
          {
            error: "此預扣單剛剛已被其他同事更新，系統已重新同步最新資料，請確認後再儲存",
            conflict: true,
            latestItem: current,
          },
          { status: 409 }
        );
      }
    }

    const shippedQty = Math.max(0, (current.original_qty ?? 0) - (current.remaining_qty ?? 0));
    const patch: Record<string, unknown> = {};
    if ("updated_at" in current) {
      patch.updated_at = new Date().toISOString();
    }
    const changeLogs: string[] = [];

    if (typeof body.customer_project === "string" && body.customer_project.trim()) {
      patch.customer_project = body.customer_project.trim();
    }
    const nextSite = (body.site_code || "").trim().toUpperCase();
    if (nextSite && validSites.has(nextSite) && nextSite !== current.site_code) {
      patch.site_code = nextSite;
      changeLogs.push(`廠區 ${current.site_code}→${nextSite}`);
    }
    if (typeof body.original_qty === "number" && Number.isInteger(body.original_qty)) {
      if (body.original_qty < shippedQty || body.original_qty <= 0) {
        return NextResponse.json(
          { error: `新訂單量不可小於已出貨量（${shippedQty}）` },
          { status: 400 }
        );
      }
      const nextRem = body.original_qty - shippedQty;
      patch.original_qty = body.original_qty;
      patch.remaining_qty = nextRem;
      patch.status = nextRem === 0 ? "已出完" : "進行中";
      if (body.original_qty !== current.original_qty) {
        changeLogs.push(`訂單量 ${current.original_qty}→${body.original_qty}`);
      }
    } else if (typeof body.remaining_qty === "number" && body.remaining_qty >= 0) {
      patch.remaining_qty = Math.floor(body.remaining_qty);
      patch.status = Math.floor(body.remaining_qty) === 0 ? "已出完" : "進行中";
    }
    if (typeof body.due_date === "string" && body.due_date.trim()) {
      if (body.due_date.trim() !== current.due_date) {
        changeLogs.push(`出貨日 ${current.due_date}→${body.due_date.trim()}`);
      }
      patch.due_date = body.due_date.trim();
    }
    if (typeof body.mo_no === "string") {
      patch.mo_no = body.mo_no.trim();
    }
    if (typeof body.sales_order_no === "string") {
      patch.sales_order_no = body.sales_order_no.trim();
    }

    const editor = session.display_name;
    const baseNote = typeof body.note === "string" ? body.note.trim() : current.note || "";
    if (changeLogs.length > 0) {
      const stamp = getTaiwanStamp();
      const logEntry = `[${stamp} ${editor}改: ${changeLogs.join(", ")}]`;
      patch.note = baseNote ? `${baseNote} ${logEntry}` : logEntry;
    } else if (typeof body.note === "string") {
      patch.note = baseNote;
    }

    const firstTry = await supabase
      .from("reservations")
      .update(patch)
      .eq("id", id)
      .select()
      .single();

    if (firstTry.error) {
      if (
        firstTry.error.message.includes("mo_no") ||
        firstTry.error.message.includes("sales_order_no")
      ) {
        delete patch.mo_no;
        delete patch.sales_order_no;
        const fbRes = await supabase
          .from("reservations")
          .update(patch)
          .eq("id", id)
          .select()
          .single();
        if (fbRes.error) {
          return NextResponse.json({ error: fbRes.error.message }, { status: 500 });
        }
        return NextResponse.json({ ok: true, item: fbRes.data });
      }
      return NextResponse.json({ error: firstTry.error.message }, { status: 500 });
    }

    if (changeLogs.length > 0) {
      await recordAuditLog(supabase, {
        ref_type: "reservation",
        ref_id: id,
        action_label: "修改預扣單",
        detail_text: changeLogs.join("｜"),
        operator_name: editor,
      });
    }
    return NextResponse.json({ ok: true, item: firstTry.data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新預扣單失敗" },
      { status: 500 }
    );
  }
}
