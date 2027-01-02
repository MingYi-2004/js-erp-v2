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
      order_date?: string;
      due_date?: string;
      ordered_qty?: number;
      item_quantities?: Array<{ id: string; ordered_qty: number }>;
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
      const actorDisplay =
        session.display_name && session.display_name !== ownName
          ? `${ownName}（${session.display_name}）`
          : ownName;
      await recordAuditLogsBatch(
        supabase,
        validIds.map((poId) => ({
          ref_type: "po" as const,
          ref_id: poId,
          action_label: "協力廠接單",
          detail_text: `${actorDisplay} 已確認接單`,
          operator_name: actorDisplay,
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
      // 修改協力廠訂單（支援整單同步更新下單日／交期／類型／給協力廠備註／內部備註，以及單項／多項訂購數量；已結案項目鎖定數量不可改）
      const { data: targetPos, error: curErr } = await supabase
        .from("purchase_orders")
        .select(
          "id, po_no, sku, order_date, due_date, order_type, ordered_qty, received_qty, supplier_note, internal_note, is_voided, is_closed"
        )
        .in("id", targetIds);
      if (curErr) {
        return NextResponse.json({ error: curErr.message }, { status: 500 });
      }
      if (!targetPos || targetPos.length === 0) {
        return NextResponse.json({ error: "找不到該筆協力廠訂單" }, { status: 404 });
      }
      const activePos = targetPos.filter((p) => !p.is_voided);
      if (activePos.length === 0) {
        return NextResponse.json({ error: "已作廢訂單無法修改" }, { status: 400 });
      }

      const datePattern = /^\d{4}-\d{2}-\d{2}$/;
      const sharedPatch: Record<string, unknown> = {};
      if (body.order_date !== undefined) {
        const od = String(body.order_date || "").trim();
        if (!datePattern.test(od)) {
          return NextResponse.json({ error: "下單日期格式不正確（需為 YYYY-MM-DD）" }, { status: 400 });
        }
        sharedPatch.order_date = od;
      }
      if (body.due_date !== undefined) {
        const dd = String(body.due_date || "").trim();
        if (!datePattern.test(dd)) {
          return NextResponse.json({ error: "預計交期格式不正確（需為 YYYY-MM-DD）" }, { status: 400 });
        }
        sharedPatch.due_date = dd;
      }
      if (body.order_type) {
        if (body.order_type !== "一般庫存下訂" && body.order_type !== "急件下訂") {
          return NextResponse.json({ error: "訂單類型不正確" }, { status: 400 });
        }
        sharedPatch.order_type = body.order_type;
      }
      if (body.supplier_note !== undefined) {
        sharedPatch.supplier_note = String(body.supplier_note).trim();
      }
      if (body.internal_note !== undefined) {
        sharedPatch.internal_note = String(body.internal_note).trim();
      }

      // 彙整各品項的目標訂購數量（同時相容單品項 ordered_qty 與多品項 item_quantities）
      const qtyById = new Map<string, number>();
      if (Array.isArray(body.item_quantities)) {
        for (const iq of body.item_quantities) {
          const itemId = String(iq.id || "").trim();
          if (itemId) qtyById.set(itemId, Number(iq.ordered_qty));
        }
      } else if (body.ordered_qty !== undefined) {
        qtyById.set(id, Number(body.ordered_qty));
      }

      // 先驗證全部品項數量規則，避免部分寫入
      for (const po of activePos) {
        if (!qtyById.has(po.id)) continue;
        const nextQty = qtyById.get(po.id)!;
        const origQty = Number(po.ordered_qty ?? 0);
        if (nextQty === origQty) continue;
        if (po.is_closed) {
          return NextResponse.json(
            { error: `品項「${po.sku}」已交貨結案，不可修改訂購數量（僅可修改日期與備註）` },
            { status: 400 }
          );
        }
        const receivedQty = Math.max(0, Number(po.received_qty ?? 0));
        if (!Number.isInteger(nextQty) || nextQty <= 0) {
          return NextResponse.json({ error: `品項「${po.sku}」下訂數量必須為正整數` }, { status: 400 });
        }
        if (nextQty < receivedQty) {
          return NextResponse.json(
            { error: `品項「${po.sku}」新下訂量（${nextQty}）不可小於已進貨量（${receivedQty}）` },
            { status: 400 }
          );
        }
      }

      const updatedRows: Record<string, unknown>[] = [];
      const auditEntries: Array<{
        ref_type: "po";
        ref_id: string;
        action_label: string;
        detail_text: string;
        operator_name: string;
      }> = [];

      for (const po of activePos) {
        const itemPatch: Record<string, unknown> = { ...sharedPatch };
        const diffParts: string[] = [];

        if (sharedPatch.order_date && sharedPatch.order_date !== po.order_date) {
          diffParts.push(`下單日 ${po.order_date || "-"}→${String(sharedPatch.order_date)}`);
        }
        if (sharedPatch.due_date && sharedPatch.due_date !== po.due_date) {
          diffParts.push(`交期 ${po.due_date || "-"}→${String(sharedPatch.due_date)}`);
        }
        if (sharedPatch.order_type && sharedPatch.order_type !== po.order_type) {
          diffParts.push(`類型 ${po.order_type}→${String(sharedPatch.order_type)}`);
        }
        if (
          sharedPatch.supplier_note !== undefined &&
          String(sharedPatch.supplier_note) !== String(po.supplier_note || "")
        ) {
          diffParts.push(`給協力廠備註：${String(sharedPatch.supplier_note) || "(清空)"}`);
        }
        if (
          sharedPatch.internal_note !== undefined &&
          String(sharedPatch.internal_note) !== String(po.internal_note || "")
        ) {
          diffParts.push(`內部備註：${String(sharedPatch.internal_note) || "(清空)"}`);
        }

        if (qtyById.has(po.id)) {
          const nextQty = qtyById.get(po.id)!;
          const origQty = Number(po.ordered_qty ?? 0);
          const receivedQty = Math.max(0, Number(po.received_qty ?? 0));
          if (nextQty !== origQty) {
            itemPatch.ordered_qty = nextQty;
            if (receivedQty > 0 && nextQty === receivedQty) {
              itemPatch.is_closed = true;
            }
            diffParts.push(`訂購數 ${origQty}→${nextQty}`);
          }
        }

        if (Object.keys(itemPatch).length === 0) {
          updatedRows.push(po as unknown as Record<string, unknown>);
          continue;
        }

        const { data: updOne, error: updErr } = await supabase
          .from("purchase_orders")
          .update(itemPatch)
          .eq("id", po.id)
          .select()
          .single();
        if (updErr) {
          return NextResponse.json({ error: updErr.message }, { status: 500 });
        }
        if (updOne) updatedRows.push(updOne as Record<string, unknown>);

        if (diffParts.length > 0) {
          auditEntries.push({
            ref_type: "po",
            ref_id: String(po.id),
            action_label: "修改訂單",
            detail_text: diffParts.join("｜"),
            operator_name: session.display_name,
          });
        }
      }

      if (auditEntries.length > 0) {
        await recordAuditLogsBatch(supabase, auditEntries);
      }

      const primary = updatedRows.find((r) => String(r.id) === id) ?? updatedRows[0] ?? null;
      return NextResponse.json({ ok: true, item: primary, items: updatedRows });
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
