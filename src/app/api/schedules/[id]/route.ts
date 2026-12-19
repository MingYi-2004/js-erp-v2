import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { getActiveSiteSets, requireStaff } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";
import { getScheduleStatusLabel } from "@/lib/scheduleStatus";
import type { DeliveryMethod, ScheduleStatus } from "@/types/erp";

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
      action?: "void" | "confirm" | "report" | "update";
      voided_by?: string;
      void_reason?: string;
      operator_name?: string;
      factory_code?: string;
      ship_date?: string;
      customer_name?: string;
      shanghua_mo_no?: string;
      main_qty?: number;
      part_qty?: number;
      qty?: number;
      attribute?: string;
      spec_note?: string;
      status?: ScheduleStatus;
      delivery_method?: DeliveryMethod;
      sku?: string;
      produced_main_qty?: number;
      produced_part_qty?: number;
      has_issue?: boolean;
      issue_note?: string;
    };

    const supabase = getSupabaseServerClient();

    // 1. 軟刪除作廢（槓掉留底，不硬刪）
    if (body.action === "void") {
      if (!session.is_admin && !session.can_void_docs) {
        return NextResponse.json({ error: "您的帳號無作廢單據權限" }, { status: 403 });
      }
      const { data, error } = await supabase
        .from("production_schedules")
        .update({
          is_voided: true,
          voided_at: new Date().toISOString(),
          voided_by: session.display_name,
          void_reason: (body.void_reason || "").trim(),
        })
        .eq("id", id)
        .select()
        .single();

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      await recordAuditLog(supabase, {
        ref_type: "schedule",
        ref_id: id,
        action_label: "作廢排程",
        detail_text: (body.void_reason || "").trim() || "手動取消",
        operator_name: session.display_name,
      });
      return NextResponse.json({ ok: true, item: data });
    }

    // 2. 現場組長 1 鍵確認接單
    if (body.action === "confirm") {
      if (!session.is_admin && !session.can_confirm_mo) {
        return NextResponse.json({ error: "您的帳號無組長接單權限" }, { status: 403 });
      }
      const { data, error } = await supabase
        .from("production_schedules")
        .update({
          status: "已確認接單",
          confirmed_by: session.display_name,
          confirmed_at: new Date().toISOString(),
        })
        .eq("id", id)
        .select()
        .single();

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      await recordAuditLog(supabase, {
        ref_type: "schedule",
        ref_id: id,
        action_label: "接單確認",
        detail_text: "待排 → 接單確認",
        operator_name: session.display_name,
      });
      return NextResponse.json({ ok: true, item: data });
    }

    // 3. 現場組長進度／完工／退回／異常回報
    if (body.action === "report") {
      if (!session.is_admin && !session.can_confirm_mo && !session.can_schedule) {
        return NextResponse.json({ error: "您的帳號無排程進度回報權限" }, { status: 403 });
      }
      const { data: existing } = await supabase
        .from("production_schedules")
        .select("status, main_qty, part_qty, confirmed_by, confirmed_at")
        .eq("id", id)
        .maybeSingle();

      if (!existing) {
        return NextResponse.json({ error: "找不到此筆排程" }, { status: 404 });
      }

      const nextStatus = body.status || (existing.status as ScheduleStatus);
      // 製作完成後禁止再進行異常回報（須先退回上一步驟）
      if (body.has_issue === true && nextStatus === "已完成") {
        return NextResponse.json(
          { error: "製作完成後無法異常回報，請先點進詳情退回上一步驟" },
          { status: 400 }
        );
      }

      const patch: Record<string, unknown> = {};
      if (body.status) {
        patch.status = body.status;
        if (body.status === "待排") {
          patch.confirmed_by = null;
          patch.confirmed_at = null;
          patch.produced_main_qty = 0;
          patch.produced_part_qty = 0;
        } else if (body.status === "已確認接單" || body.status === "部分完成") {
          if (!existing.confirmed_by) {
            patch.confirmed_by = session.display_name;
            patch.confirmed_at = new Date().toISOString();
          }
          patch.produced_main_qty = 0;
          patch.produced_part_qty = 0;
        } else if (body.status === "已完成") {
          if (!existing.confirmed_by) {
            patch.confirmed_by = session.display_name;
            patch.confirmed_at = new Date().toISOString();
          }
          patch.produced_main_qty =
            typeof body.produced_main_qty === "number"
              ? Math.max(0, Math.floor(body.produced_main_qty))
              : existing.main_qty ?? 0;
          patch.produced_part_qty =
            typeof body.produced_part_qty === "number"
              ? Math.max(0, Math.floor(body.produced_part_qty))
              : existing.part_qty ?? 0;
        }
      }
      if (typeof body.produced_main_qty === "number" && !body.status) {
        patch.produced_main_qty = Math.max(0, Math.floor(body.produced_main_qty));
      }
      if (typeof body.produced_part_qty === "number" && !body.status) {
        patch.produced_part_qty = Math.max(0, Math.floor(body.produced_part_qty));
      }
      if (typeof body.has_issue === "boolean") {
        patch.has_issue = body.has_issue;
      }
      if (typeof body.issue_note === "string") {
        patch.issue_note = body.issue_note.trim();
      }

      const { data, error } = await supabase
        .from("production_schedules")
        .update(patch)
        .eq("id", id)
        .select()
        .single();

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      const auditParts: string[] = [];
      let actionLabel = "進度異動";
      if (body.status && body.status !== existing.status) {
        const fromLbl = getScheduleStatusLabel(existing.status, existing.confirmed_by);
        const toLbl = getScheduleStatusLabel(body.status, data?.confirmed_by);
        auditParts.push(`${fromLbl} → ${toLbl}`);
        actionLabel = toLbl;
      }
      if (body.has_issue === true) {
        actionLabel = "異常回報";
        auditParts.push((body.issue_note || "").trim() || "回報生產異常");
      } else if (body.has_issue === false) {
        actionLabel = "解除異常";
        auditParts.push("已解除異常標記");
      }
      if (auditParts.length > 0) {
        await recordAuditLog(supabase, {
          ref_type: "schedule",
          ref_id: id,
          action_label: actionLabel,
          detail_text: auditParts.join("｜"),
          operator_name: session.display_name,
        });
      }
      return NextResponse.json({ ok: true, item: data });
    }

    // 4. 一般修改（含改期追蹤、切換公司送貨↔客戶自取、補單號）
    if (!session.is_admin && !session.can_schedule) {
      return NextResponse.json({ error: "您的帳號無修改生管排程權限" }, { status: 403 });
    }

    const { factories: validFactories } = await getActiveSiteSets(supabase);
    const { data: current } = await supabase
      .from("production_schedules")
      .select("ship_date, original_ship_date, factory_code, delivery_method, shanghua_mo_no, main_qty, part_qty")
      .eq("id", id)
      .single();

    const patch: Record<string, unknown> = {};
    const nextFactory = (body.factory_code || "").trim().toUpperCase();
    if (nextFactory && validFactories.has(nextFactory)) {
      patch.factory_code = nextFactory;
    }
    if (typeof body.customer_name === "string" && body.customer_name.trim()) {
      patch.customer_name = body.customer_name.trim();
    }
    if (typeof body.shanghua_mo_no === "string") {
      patch.shanghua_mo_no = body.shanghua_mo_no.trim();
    }
    if (typeof body.qty === "number" && body.qty > 0) {
      let attr = (body.attribute || "").trim();
      if (!attr && body.sku) {
        const { data: cat } = await supabase
          .from("product_catalog")
          .select("attribute")
          .eq("sku", body.sku.trim())
          .maybeSingle();
        attr = cat?.attribute || "";
      }
      const isPart = attr === "配件";
      patch.main_qty = isPart ? 0 : Math.floor(body.qty);
      patch.part_qty = isPart ? Math.floor(body.qty) : 0;
    } else {
      if (typeof body.main_qty === "number" && body.main_qty >= 0) {
        patch.main_qty = Math.floor(body.main_qty);
      }
      if (typeof body.part_qty === "number" && body.part_qty >= 0) {
        patch.part_qty = Math.floor(body.part_qty);
      }
    }
    if (typeof body.spec_note === "string") {
      patch.spec_note = body.spec_note.trim();
    }
    if (body.status) {
      patch.status = body.status;
    }
    if (body.delivery_method === "公司送貨" || body.delivery_method === "客戶自取") {
      patch.delivery_method = body.delivery_method;
    }
    if (typeof body.sku === "string") {
      patch.sku = body.sku.trim();
    }

    // 改期自動記錄原日期，保留既有製作階段不被覆蓋
    if (typeof body.ship_date === "string" && body.ship_date.trim()) {
      const nextDate = body.ship_date.trim();
      patch.ship_date = nextDate;
      if (current && current.ship_date && current.ship_date !== nextDate) {
        if (!current.original_ship_date) {
          patch.original_ship_date = current.ship_date;
        }
      }
    }

    const firstTry = await supabase
      .from("production_schedules")
      .update(patch)
      .eq("id", id)
      .select()
      .single();

    if (firstTry.error) {
      if (
        firstTry.error.message.includes("delivery_method") ||
        firstTry.error.message.includes("sku")
      ) {
        delete patch.delivery_method;
        delete patch.sku;
        const fbRes = await supabase
          .from("production_schedules")
          .update(patch)
          .eq("id", id)
          .select()
          .single();
        if (fbRes.error) return NextResponse.json({ error: fbRes.error.message }, { status: 500 });
        return NextResponse.json({ ok: true, item: fbRes.data });
      }
      return NextResponse.json({ error: firstTry.error.message }, { status: 500 });
    }

    const changes: string[] = [];
    if (current) {
      if (patch.ship_date && patch.ship_date !== current.ship_date) {
        changes.push(`預交日 ${current.ship_date}→${patch.ship_date}`);
      }
      if (patch.factory_code && patch.factory_code !== current.factory_code) {
        changes.push(`廠區 ${current.factory_code}→${patch.factory_code}`);
      }
      if (patch.delivery_method && patch.delivery_method !== current.delivery_method) {
        changes.push(`配送 ${current.delivery_method}→${patch.delivery_method}`);
      }
      if (
        typeof patch.shanghua_mo_no === "string" &&
        patch.shanghua_mo_no !== (current.shanghua_mo_no || "")
      ) {
        changes.push(`製單號 ${current.shanghua_mo_no || "待補"}→${patch.shanghua_mo_no || "待補"}`);
      }
      const oldQty = (current.main_qty ?? 0) + (current.part_qty ?? 0);
      const newQty =
        (typeof patch.main_qty === "number" ? patch.main_qty : current.main_qty ?? 0) +
        (typeof patch.part_qty === "number" ? patch.part_qty : current.part_qty ?? 0);
      if (newQty !== oldQty) changes.push(`數量 ${oldQty}→${newQty}`);
    }
    if (changes.length > 0) {
      await recordAuditLog(supabase, {
        ref_type: "schedule",
        ref_id: id,
        action_label: "修改排程",
        detail_text: changes.join("｜"),
        operator_name: session.display_name,
      });
    }
    return NextResponse.json({ ok: true, item: firstTry.data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新排程失敗" },
      { status: 500 }
    );
  }
}
