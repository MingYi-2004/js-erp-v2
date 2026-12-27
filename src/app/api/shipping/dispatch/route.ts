import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff, requireStaffPerm } from "@/lib/serverAuth";
import { recordAuditLog, recordAuditLogsBatch } from "@/lib/auditLog";
import { getTaiwanDateIso } from "@/lib/taiwanTime";
import type { ProductionScheduleItem } from "@/types/erp";

/**
 * 外務配送查詢與派單 API
 * - GET: 取得已完工之「外務配送」清單（分：未派單 ready_dispatch / 已派單 dispatched / 已送達 shipped）＋ 可派外務名單
 * - PATCH: 行政批次派單(assign)、外務自行認領(claim)、退回未派(unassign)、配送異常(report_issue / clear_issue)
 */
export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;
  const session = auth.session;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [], drivers: [] });
  }

  const { searchParams } = new URL(req.url);
  const monthParam = (searchParams.get("month") || "").trim();
  const monthMatch = /^(\d{4})-(\d{2})$/.exec(monthParam);

  try {
    const supabase = getSupabaseServerClient();
    const canDispatch = Boolean(session.is_admin || session.can_dispatch);

    // 分軌查詢：1) 全部待派／配送中單據（不限天數避免舊待出單消失）＋ 2) 已送達歷史（支援指定年月查詢更早紀錄）
    const activeSchedQuery = supabase
      .from("production_schedules")
      .select("*")
      .eq("is_voided", false)
      .eq("status", "已完成")
      .eq("order_purpose", "customer")
      .in("delivery_method", ["外務配送", "公司送貨"])
      .or("shipping_status.is.null,shipping_status.neq.shipped")
      .order("ship_date", { ascending: true })
      .order("dispatch_order", { ascending: true })
      .limit(500);

    let shippedSchedQuery = supabase
      .from("production_schedules")
      .select("*")
      .eq("is_voided", false)
      .eq("status", "已完成")
      .eq("order_purpose", "customer")
      .in("delivery_method", ["外務配送", "公司送貨"])
      .eq("shipping_status", "shipped");

    if (monthMatch) {
      const y = Number(monthMatch[1]);
      const m = Number(monthMatch[2]);
      const lastDay = new Date(y, m, 0).getDate();
      const startD = `${monthMatch[1]}-${monthMatch[2]}-01`;
      const endD = `${monthMatch[1]}-${monthMatch[2]}-${String(lastDay).padStart(2, "0")}`;
      shippedSchedQuery = shippedSchedQuery
        .or(
          `and(shipped_at.gte.${startD}T00:00:00+08:00,shipped_at.lte.${endD}T23:59:59+08:00),and(shipped_at.is.null,ship_date.gte.${startD},ship_date.lte.${endD})`
        )
        .order("shipped_at", { ascending: false, nullsFirst: false })
        .order("ship_date", { ascending: false })
        .limit(500);
    } else {
      shippedSchedQuery = shippedSchedQuery
        .order("shipped_at", { ascending: false, nullsFirst: false })
        .order("ship_date", { ascending: false })
        .limit(350);
    }

    const [activeRes, shippedRes, staffRes, deptRes] = await Promise.all([
      activeSchedQuery,
      shippedSchedQuery,
      supabase
        .from("staff_members")
        .select("id, display_name, department_id, is_admin, can_driver, is_active, sort_order")
        .eq("is_active", true)
        .order("sort_order", { ascending: true }),
      supabase.from("departments").select("id, name"),
    ]);

    if (activeRes.error) {
      return NextResponse.json({ error: activeRes.error.message, items: [], drivers: [] }, { status: 500 });
    }
    if (shippedRes.error) {
      return NextResponse.json({ error: shippedRes.error.message, items: [], drivers: [] }, { status: 500 });
    }

    const deptMap = new Map<string, string>();
    for (const d of deptRes.data ?? []) {
      deptMap.set(d.id, d.name);
    }

    // 可派單外務名單：嚴格僅列「外務人員」（所屬單位為「外務」或非管理者且開啟「外務配送」權限之同事，排除最高管理者）
    const drivers = (staffRes.data ?? [])
      .filter((m) => {
        const deptName = m.department_id ? deptMap.get(m.department_id) || "" : "";
        if (deptName === "外務") return true;
        if (m.is_admin || String(m.display_name || "").trim() === "陳明義") return false;
        return Boolean(m.can_driver);
      })
      .map((m) => m.display_name as string);

    const rowMap = new Map<string, ProductionScheduleItem>();
    for (const r of [...(activeRes.data ?? []), ...(shippedRes.data ?? [])]) {
      rowMap.set(String(r.id), r as ProductionScheduleItem);
    }
    const rawRows = Array.from(rowMap.values());
    const skus = Array.from(new Set(rawRows.map((r) => String(r.sku || "").trim()).filter(Boolean)));
    const catMap = new Map<string, { spec_summary: string; unit: string; nature: string; attribute: string }>();

    if (skus.length > 0) {
      const { data: cats } = await supabase
        .from("product_catalog")
        .select("sku, spec_summary, unit, nature, attribute")
        .in("sku", skus);
      for (const c of cats ?? []) {
        catMap.set(c.sku, {
          spec_summary: c.spec_summary || c.sku,
          unit: c.unit || "支",
          nature: c.nature || "",
          attribute: c.attribute || "",
        });
      }
    }

    const enriched = rawRows
      .map((r) => {
        const cat = catMap.get(String(r.sku || "").trim());
        const normalizedShipping =
          r.shipping_status === "shipped"
            ? "shipped"
            : r.assigned_driver
            ? "dispatched"
            : "ready_dispatch";
        return {
          ...r,
          delivery_method: "外務配送" as const,
          shipping_status: normalizedShipping as ProductionScheduleItem["shipping_status"],
          spec_summary: cat?.spec_summary || r.spec_note || r.sku,
          unit: cat?.unit || "支",
          nature: cat?.nature || "",
          attribute: cat?.attribute || "",
        };
      })
      .filter((r) => {
        // 非派單人員（純外務司機）：「未派單」全部可見以便認領；「已派單／已送達」僅看自己的單
        if (canDispatch) return true;
        if (r.shipping_status === "ready_dispatch") return true;
        return r.assigned_driver === session.display_name || r.shipped_by === session.display_name;
      });

    return NextResponse.json({
      items: enriched,
      drivers,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取外務配送清單失敗", items: [], drivers: [] },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_dispatch || s.can_driver),
    "您的帳號無外務配送或派單權限"
  );
  if (!auth.ok) return auth.response;
  const session = auth.session;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      action?: "assign" | "claim" | "unassign" | "report_issue" | "clear_issue";
      ids?: string[];
      id?: string;
      driver_name?: string;
      assigned_driver?: string;
      dispatch_note?: string;
      dispatch_order?: number;
      delivery_issue?: string;
    };

    const supabase = getSupabaseServerClient();
    const canDispatch = Boolean(session.is_admin || session.can_dispatch);
    const ids = Array.isArray(body.ids)
      ? body.ids.map((x) => String(x || "").trim()).filter(Boolean)
      : body.id
      ? [String(body.id).trim()]
      : [];

    if (ids.length === 0) {
      return NextResponse.json({ error: "請選擇至少一筆配送單" }, { status: 400 });
    }

    // 1. 行政／生管批次派單
    if (body.action === "assign") {
      if (!canDispatch) {
        return NextResponse.json({ error: "僅具備「派單權限」的同事可指派外務" }, { status: 403 });
      }
      const driverName = (body.driver_name || body.assigned_driver || "").trim();
      if (!driverName) {
        return NextResponse.json({ error: "請選擇要指派的外務同事" }, { status: 400 });
      }
      const note = (body.dispatch_note || "").trim();
      const nowIso = new Date().toISOString();

      const { error } = await supabase
        .from("production_schedules")
        .update({
          shipping_status: "dispatched",
          assigned_driver: driverName,
          assigned_at: nowIso,
          assigned_by: session.display_name,
          ...(note ? { dispatch_note: note } : {}),
          ...(typeof body.dispatch_order === "number" ? { dispatch_order: body.dispatch_order } : {}),
          delivery_issue: "",
        })
        .in("id", ids)
        .or("shipping_status.is.null,shipping_status.neq.shipped");

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await recordAuditLogsBatch(
        supabase,
        ids.map((refId) => ({
          ref_type: "schedule" as const,
          ref_id: refId,
          action_label: "行政派單",
          detail_text: `指派外務：${driverName}${note ? `｜備註：${note}` : ""}`,
          operator_name: session.display_name,
        }))
      );
      return NextResponse.json({ ok: true, count: ids.length });
    }

    // 2. 外務從「未派單」自行認領（原子檢查實際更新列數，防兩位外務同時搶單時慢一步者誤以為認領成功）
    if (body.action === "claim") {
      const nowIso = new Date().toISOString();
      const { data: claimedRows, error } = await supabase
        .from("production_schedules")
        .update({
          shipping_status: "dispatched",
          assigned_driver: session.display_name,
          assigned_at: nowIso,
          assigned_by: session.display_name,
          delivery_issue: "",
        })
        .in("id", ids)
        .eq("is_voided", false)
        .or("shipping_status.is.null,shipping_status.eq.ready_dispatch,shipping_status.eq.")
        .select("id");

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      const claimedIds = (claimedRows ?? []).map((r) => String(r.id));
      if (claimedIds.length === 0) {
        return NextResponse.json(
          { error: "此配送單已被其他外務認領或狀態已變更，系統已重新同步" },
          { status: 409 }
        );
      }

      await recordAuditLogsBatch(
        supabase,
        claimedIds.map((refId) => ({
          ref_type: "schedule" as const,
          ref_id: refId,
          action_label: "外務自行認領",
          detail_text: `由 ${session.display_name} 從未派單認領配送`,
          operator_name: session.display_name,
        }))
      );
      return NextResponse.json({ ok: true, count: claimedIds.length });
    }

    // 3. 退回未派單
    if (body.action === "unassign") {
      let query = supabase
        .from("production_schedules")
        .update({
          shipping_status: "ready_dispatch",
          assigned_driver: "",
          assigned_at: null,
          assigned_by: "",
          dispatch_order: 0,
        })
        .in("id", ids)
        .or("shipping_status.is.null,shipping_status.neq.shipped");

      if (!canDispatch) {
        query = query.eq("assigned_driver", session.display_name);
      }
      const { error } = await query;
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await recordAuditLogsBatch(
        supabase,
        ids.map((refId) => ({
          ref_type: "schedule" as const,
          ref_id: refId,
          action_label: "退回未派單",
          detail_text: "取消派單，恢復待派狀態",
          operator_name: session.display_name,
        }))
      );
      return NextResponse.json({ ok: true });
    }

    // 4. 外務現場回報配送異常（如工地無人收貨／拒收）→ 自動發送通聯通知 @生管端
    if (body.action === "report_issue") {
      const reason = (body.delivery_issue || "").trim();
      if (!reason) {
        return NextResponse.json({ error: "請填寫配送異常原因" }, { status: 400 });
      }
      let issueQuery = supabase
        .from("production_schedules")
        .update({ delivery_issue: reason })
        .in("id", ids)
        .eq("is_voided", false)
        .or("shipping_status.is.null,shipping_status.neq.shipped");
      if (!canDispatch) {
        issueQuery = issueQuery.eq("assigned_driver", session.display_name);
      }
      const { data: affectedRows, error } = await issueQuery.select(
        "id, customer_name, shanghua_mo_no, ship_date, assigned_by"
      );
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      if (!affectedRows || affectedRows.length === 0) {
        return NextResponse.json(
          { error: "找不到可回報異常的配送中單據（可能已送達或非您負責的單據）" },
          { status: 400 }
        );
      }

      await recordAuditLog(supabase, {
        ref_type: "schedule",
        ref_id: ids[0],
        action_label: "配送異常回報",
        detail_text: reason,
        operator_name: session.display_name,
      });

      // 自動查詢 @生管（所屬單位或職位含「生管」之在職同事，如生管課長＋生管助理）並發送通聯提醒
      try {
        const [{ data: depts }, { data: staffRows }] = await Promise.all([
          supabase.from("departments").select("id, name").eq("is_active", true),
          supabase
            .from("staff_members")
            .select("display_name, department_id, job_title")
            .eq("is_active", true),
        ]);
        const deptNameMap = new Map<string, string>();
        for (const d of depts ?? []) {
          deptNameMap.set(d.id, String(d.name || ""));
        }
        const plannerNames = Array.from(
          new Set(
            (staffRows ?? [])
              .filter((s) => {
                const name = String(s.display_name || "").trim();
                if (!name || name === "靖聖金屬") return false;
                const dName = s.department_id ? deptNameMap.get(s.department_id) || "" : "";
                const jTitle = String(s.job_title || "");
                return dName.includes("生管") || jTitle.includes("生管");
              })
              .map((s) => String(s.display_name).trim())
          )
        );
        const firstSched = affectedRows?.[0];
        const fallbackAssigner = String(firstSched?.assigned_by || "").trim();
        const recipients =
          plannerNames.length > 0
            ? plannerNames
            : fallbackAssigner && fallbackAssigner !== "靖聖金屬"
            ? [fallbackAssigner]
            : [];

        if (recipients.length > 0) {
          const twToday = getTaiwanDateIso();
          const cust = firstSched?.customer_name || "未填客戶";
          const mo = firstSched?.shanghua_mo_no || "待補單號";
          const msgContent = `【外務配送異常（@生管）】客戶：${cust}｜單號：${mo}${
            ids.length > 1 ? `（共 ${ids.length} 項）` : ""
          }｜外務：${session.display_name}｜異常原因：${reason}`;

          const msgRow: Record<string, unknown> = {
            sender_name: session.display_name,
            recipient_name: recipients.join("、"),
            recipient_names: recipients,
            content: msgContent,
            ref_type: "SCHEDULE",
            ref_id: ids[0],
            ref_label: `${cust} · ${mo}`,
            due_date: twToday,
            due_period: "不限",
            due_time: "",
            is_read: false,
            is_done: false,
          };
          const ins = await supabase.from("internal_messages").insert(msgRow);
          if (ins.error && ins.error.message.includes("recipient_names")) {
            delete msgRow.recipient_names;
            await supabase.from("internal_messages").insert(msgRow);
          }
        }
      } catch {
        // 通聯發送失敗不阻斷外務異常回報主流程
      }

      return NextResponse.json({ ok: true });
    }

    // 5. 行政解除配送異常
    if (body.action === "clear_issue") {
      if (!canDispatch) {
        return NextResponse.json({ error: "僅具派單權限可解除異常" }, { status: 403 });
      }
      const { error } = await supabase
        .from("production_schedules")
        .update({ delivery_issue: "" })
        .in("id", ids);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await recordAuditLog(supabase, {
        ref_type: "schedule",
        ref_id: ids[0],
        action_label: "解除配送異常",
        detail_text: "已處理完畢",
        operator_name: session.display_name,
      });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "不支援的操作" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "外務配送操作失敗" },
      { status: 500 }
    );
  }
}
