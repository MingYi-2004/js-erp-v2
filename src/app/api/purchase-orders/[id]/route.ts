import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireAnySession } from "@/lib/serverAuth";
import { recordAuditLog, recordAuditLogsBatch } from "@/lib/auditLog";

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
      batch_ids?: string[];
      due_date?: string;
      ordered_qty?: number;
      order_type?: "一般庫存下訂" | "急件下訂";
      supplier_note?: string;
      internal_note?: string;
      voided_by?: string;
      void_reason?: string;
    };

    const targetIds = Array.from(
      new Set(
        [id, ...(Array.isArray(body.batch_ids) ? body.batch_ids : [])]
          .map((x) => String(x || "").trim())
          .filter(Boolean)
      )
    );

    const supabase = getSupabaseServerClient();

    // 協力廠帳號僅允許對「自家未作廢訂單」執行 confirm 接單確認（支援同批次多品項整單確認）
    if (session.kind === "supplier") {
      if (body.action !== "confirm") {
        return NextResponse.json({ error: "協力廠僅可執行接單確認" }, { status: 403 });
      }
      const ownName = (session.supplier_name || session.display_name || "").trim();
      const { data: targetPos } = await supabase
        .from("purchase_orders")
        .select("id, supplier_name, is_voided")
        .in("id", targetIds);

      if (!targetPos || targetPos.length === 0 || targetPos.some((p) => p.supplier_name !== ownName)) {
        return NextResponse.json({ error: "無權限操作此訂單" }, { status: 403 });
      }
      const validIds = targetPos.filter((p) => !p.is_voided).map((p) => p.id);
      if (validIds.length === 0) {
        return NextResponse.json({ error: "已作廢訂單無法確認" }, { status: 400 });
      }

      const { data, error } = await supabase
        .from("purchase_orders")
        .update({
          is_confirmed: true,
          confirmed_at: new Date().toISOString(),
        })
        .in("id", validIds)
        .select();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      await recordAuditLogsBatch(
        supabase,
        validIds.map((poId) => ({
          ref_type: "po" as const,
          ref_id: poId,
          action_label: "協力廠接單",
          detail_text: `${ownName} 已確認接單`,
          operator_name: ownName,
        }))
      );
      const safeItems = (data ?? []).map((row) => ({ ...row, internal_note: "" }));
      const primary = safeItems.find((r) => r.id === id) ?? safeItems[0] ?? null;
      return NextResponse.json({ ok: true, item: primary, items: safeItems });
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
      const { data: targetPos, error: fetchPoErr } = await supabase
        .from("purchase_orders")
        .select("id, po_no, ordered_qty, received_qty, is_closed, is_voided")
        .in("id", targetIds);
      if (fetchPoErr) {
        return NextResponse.json({ error: fetchPoErr.message }, { status: 500 });
      }
      const activePos = (targetPos ?? []).filter((p) => !p.is_voided);
      if (activePos.length === 0) {
        return NextResponse.json({ error: "找不到可作廢的協力廠訂單（可能已作廢）" }, { status: 400 });
      }
      const closedOrDone = activePos.find(
        (p) => Boolean(p.is_closed) || Number(p.received_qty ?? 0) >= Number(p.ordered_qty ?? 0)
      );
      if (closedOrDone) {
        return NextResponse.json(
          {
            error: `採購單「${closedOrDone.po_no}」已交貨結案，不可直接作廢（如需更正入庫帳務，請先至廠房庫存沖銷對應進貨流水帳）`,
          },
          { status: 400 }
        );
      }

      const partialPos = activePos.filter((p) => Number(p.received_qty ?? 0) > 0);
      const nowIso = new Date().toISOString();
      const updatedList: Record<string, unknown>[] = [];
      const auditEntries: Array<{
        ref_type: "po";
        ref_id: string;
        action_label: string;
        detail_text: string;
        operator_name: string;
      }> = [];

      for (const po of activePos) {
        const received = Math.max(0, Number(po.received_qty ?? 0));
        const ordered = Math.max(0, Number(po.ordered_qty ?? 0));
        const remaining = Math.max(0, ordered - received);
        const isPartial = received > 0;
        const finalReason = isPartial
          ? `${reason}（已進貨 ${received}，結清取消未交 ${remaining}）`
          : reason;
        const { data: updOne, error: updOneErr } = await supabase
          .from("purchase_orders")
          .update({
            is_voided: true,
            voided_at: nowIso,
            voided_by: session.display_name,
            void_reason: finalReason,
          })
          .eq("id", po.id)
          .select()
          .single();
        if (updOneErr) {
          return NextResponse.json({ error: updOneErr.message }, { status: 500 });
        }
        if (updOne) updatedList.push(updOne as Record<string, unknown>);
        auditEntries.push({
          ref_type: "po",
          ref_id: String(po.id),
          action_label: isPartial ? "部分交貨作廢結清" : "作廢訂單",
          detail_text: finalReason,
          operator_name: session.display_name,
        });
      }

      if (auditEntries.length > 0) {
        await recordAuditLogsBatch(supabase, auditEntries);
      }
      const primary = updatedList.find((r) => String(r.id) === id) ?? updatedList[0] ?? null;
      return NextResponse.json({
        ok: true,
        item: primary,
        items: updatedList,
        partialSettledCount: partialPos.length,
      });
    } else {
      const { data: currentPo, error: curErr } = await supabase
        .from("purchase_orders")
        .select("id, ordered_qty, received_qty, is_voided, is_closed")
        .eq("id", id)
        .maybeSingle();
      if (curErr) {
        return NextResponse.json({ error: curErr.message }, { status: 500 });
      }
      if (!currentPo) {
        return NextResponse.json({ error: "找不到該筆協力廠訂單" }, { status: 404 });
      }
      if (currentPo.is_voided) {
        return NextResponse.json({ error: "已作廢訂單無法修改" }, { status: 400 });
      }

      if (body.due_date) patch.due_date = body.due_date;
      if (body.ordered_qty !== undefined) {
        const nextQty = Number(body.ordered_qty);
        const receivedQty = Math.max(0, Number(currentPo.received_qty ?? 0));
        if (!Number.isInteger(nextQty) || nextQty <= 0) {
          return NextResponse.json({ error: "下訂數量必須為正整數" }, { status: 400 });
        }
        if (nextQty < receivedQty) {
          return NextResponse.json(
            { error: `新下訂量（${nextQty}）不可小於已進貨量（${receivedQty}）` },
            { status: 400 }
          );
        }
        patch.ordered_qty = nextQty;
        if (receivedQty > 0 && nextQty === receivedQty) {
          patch.is_closed = true;
        }
      }
      if (body.order_type) patch.order_type = body.order_type;
      if (body.supplier_note !== undefined) patch.supplier_note = body.supplier_note.trim();
      if (body.internal_note !== undefined) patch.internal_note = body.internal_note.trim();
    }

    const applyIds =
      body.action === "confirm" || body.action === "close"
        ? targetIds
        : [id];

    const { data, error } = await supabase
      .from("purchase_orders")
      .update(patch)
      .in("id", applyIds)
      .select();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    const poActionLabel =
      body.action === "confirm"
        ? "標記已接單"
        : body.action === "close"
        ? "手動結案"
        : "修改訂單";
    const poDetail =
      body.action === "confirm"
        ? "標記協力廠已確認接單"
        : body.action === "close"
        ? "手動結案"
        : [
            body.due_date ? `交期 ${body.due_date}` : "",
            body.ordered_qty ? `數量 ${body.ordered_qty}` : "",
          ]
            .filter(Boolean)
            .join("｜");

    if (applyIds.length > 1) {
      await recordAuditLogsBatch(
        supabase,
        applyIds.map((poId) => ({
          ref_type: "po" as const,
          ref_id: poId,
          action_label: poActionLabel,
          detail_text: poDetail,
          operator_name: session.display_name,
        }))
      );
    } else {
      await recordAuditLog(supabase, {
        ref_type: "po",
        ref_id: id,
        action_label: poActionLabel,
        detail_text: poDetail,
        operator_name: session.display_name,
      });
    }

    const updatedRows = data ?? [];
    const primary = updatedRows.find((r) => r.id === id) ?? updatedRows[0] ?? null;
    return NextResponse.json({ ok: true, item: primary, items: updatedRows });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新協力廠訂單失敗" },
      { status: 500 }
    );
  }
}
