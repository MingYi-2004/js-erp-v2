import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { getActiveSiteSets, requireStaff } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";
import { cleanupPhotosForSchedules } from "@/lib/shipmentPhotos";
import { getScheduleStatusLabel } from "@/lib/scheduleStatus";
import {
  adjustBorrowedScheduleOnRepay,
  applyAutoRestockForSchedule,
  computeShippingStatusForSchedule,
  isRepayCustomerSchedule,
  isRestockSchedule,
  reverseAutoRestockForSchedule,
  type ScheduleRestockRow,
} from "@/lib/scheduleAutoRestock";
import {
  normalizeDeliveryMethod,
  type DeliveryMethod,
  type OrderPurpose,
  type ScheduleStatus,
} from "@/types/erp";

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
      order_purpose?: OrderPurpose;
      sku?: string;
      produced_main_qty?: number;
      produced_part_qty?: number;
      has_issue?: boolean;
      issue_note?: string;
      expected_updated_at?: string;
    };

    const supabase = getSupabaseServerClient();

    // 1. 軟刪除作廢（槓掉留底，不硬刪；若已完工自動入庫過則同步沖銷入庫）
    if (body.action === "void") {
      if (!session.is_admin && !session.can_void_docs) {
        return NextResponse.json({ error: "您的帳號無作廢單據權限" }, { status: 403 });
      }
      const { data: prevRow } = await supabase
        .from("production_schedules")
        .select("*")
        .eq("id", id)
        .maybeSingle();

      if (prevRow?.shipping_status === "shipped") {
        return NextResponse.json(
          {
            error:
              "此製單已完成出貨／取貨結單並鎖定，禁止直接作廢（如需取消請先至對應出貨頁面執行「撤銷出貨」）",
          },
          { status: 400 }
        );
      }
      if (prevRow?.shipping_status === "dispatched") {
        return NextResponse.json(
          {
            error:
              "此製單已派單外務配送中，請先於「外務配送」退回未派單後再作廢",
          },
          { status: 400 }
        );
      }

      const isConvertedFromResv =
        String(prevRow?.idempotency_key || "").startsWith("res2del_") ||
        String(prevRow?.spec_note || "").includes("｜臨單轉");
      let reversedConvertedCount = 0;

      if (prevRow && prevRow.status === "已完成") {
        if (isRestockSchedule(prevRow)) {
          await reverseAutoRestockForSchedule(
            supabase,
            prevRow as ScheduleRestockRow,
            session.display_name,
            "作廢已完工備庫單自動沖銷"
          );
        } else if (isRepayCustomerSchedule(prevRow)) {
          await adjustBorrowedScheduleOnRepay(supabase, prevRow as ScheduleRestockRow, "reopen");
        } else if (isConvertedFromResv) {
          // 臨單自取改轉外務／外車配送之單據作廢時：自動沖銷當初轉單備貨扣庫，避免庫存憑空消失
          const rev = await reverseAutoRestockForSchedule(
            supabase,
            prevRow as ScheduleRestockRow,
            session.display_name,
            "作廢臨單轉派配送單自動沖銷回補庫存"
          );
          reversedConvertedCount = rev.reversedCount;

          // 相容舊格式（未存 auto_restock_tx_ids 時從 idempotency_key 解析原預扣 ID 補沖）
          const resvMatch = /^res2del_([0-9a-f-]{36})_/i.exec(
            String(prevRow.idempotency_key || "")
          );
          const sourceResvId = resvMatch?.[1] || "";
          if (reversedConvertedCount === 0 && sourceResvId) {
            const { data: legacyTxs } = await supabase
              .from("transactions")
              .select("*")
              .eq("ref_type", "RESERVATION")
              .eq("ref_id", sourceResvId)
              .eq("is_reversed", false)
              .ilike("note", "臨單自取改轉%");
            for (const tx of legacyTxs ?? []) {
              const revDelta = -Number(tx.delta_qty || 0);
              if (revDelta === 0) continue;
              const rRes = await supabase.rpc("exec_stock_movement", {
                p_sku: tx.sku,
                p_site_code: tx.site_code,
                p_action: "沖銷",
                p_delta_qty: revDelta,
                p_operator_name: session.display_name,
                p_stock_condition: tx.stock_condition || "成品",
                p_color_code: tx.color_code || "無",
                p_ref_type: "RESERVATION",
                p_ref_id: sourceResvId,
                p_note: `作廢臨單轉派配送單自動沖銷回補庫存｜原紀錄 (${tx.delta_qty})`,
                p_idempotency_key: `rev_res2del_${tx.id}`,
              });
              if (!rRes.error) {
                const newTxId = Array.isArray(rRes.data)
                  ? rRes.data[0]?.tx_id
                  : rRes.data?.tx_id;
                await supabase
                  .from("transactions")
                  .update({ is_reversed: true, ...(newTxId ? { reversed_by_tx_id: newTxId } : {}) })
                  .eq("id", tx.id);
                reversedConvertedCount += 1;
              }
            }
          }
          if (sourceResvId && reversedConvertedCount > 0) {
            await recordAuditLog(supabase, {
              ref_type: "reservation",
              ref_id: sourceResvId,
              action_label: "轉派配送單作廢回補庫存",
              detail_text: `衍生轉派配送單已作廢，自動沖銷回補備貨庫存 ${reversedConvertedCount} 筆`,
              operator_name: session.display_name,
            });
          }
        }
      }

      const voidPatch: Record<string, unknown> = {
        is_voided: true,
        voided_at: new Date().toISOString(),
        voided_by: session.display_name,
        void_reason: (body.void_reason || "").trim(),
        auto_restock_tx_ids: [],
      };
      let { data, error } = await supabase
        .from("production_schedules")
        .update(voidPatch)
        .eq("id", id)
        .select()
        .single();

      if (error && error.message.includes("auto_restock_tx_ids")) {
        delete voidPatch.auto_restock_tx_ids;
        const retry = await supabase
          .from("production_schedules")
          .update(voidPatch)
          .eq("id", id)
          .select()
          .single();
        data = retry.data;
        error = retry.error;
      }

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      await cleanupPhotosForSchedules(supabase, [id], session.display_name, "作廢排程同步清除外車照片");
      await recordAuditLog(supabase, {
        ref_type: "schedule",
        ref_id: id,
        action_label: "作廢排程",
        detail_text: (body.void_reason || "").trim() || "手動取消",
        operator_name: session.display_name,
      });

      // 若同製單號 (OO...) 已無其他有效主體排程，檢查是否仍有未出貨配件預扣單鎖住庫存，回傳供前端一鍵連動釋放
      let linkedActiveReservations: Array<{
        id: string;
        sku: string;
        spec_summary: string;
        unit: string;
        customer_project: string;
        site_code: string;
        remaining_qty: number;
        original_qty: number;
        mo_no: string;
      }> = [];
      const moNo = String(prevRow?.shanghua_mo_no || "").trim();
      if (moNo && moNo !== "待補單號" && moNo !== "-") {
        const { count: remSchedCount } = await supabase
          .from("production_schedules")
          .select("id", { count: "exact", head: true })
          .eq("shanghua_mo_no", moNo)
          .eq("is_voided", false);

        if ((remSchedCount ?? 0) === 0) {
          const { data: activeResvs } = await supabase
            .from("reservations")
            .select("id, sku, customer_project, site_code, remaining_qty, original_qty, mo_no")
            .eq("mo_no", moNo)
            .eq("is_voided", false)
            .gt("remaining_qty", 0);

          if (activeResvs && activeResvs.length > 0) {
            const skus = Array.from(
              new Set(activeResvs.map((r) => String(r.sku || "").trim()).filter(Boolean))
            );
            const catMap = new Map<string, { spec_summary: string; unit: string }>();
            if (skus.length > 0) {
              const { data: cats } = await supabase
                .from("product_catalog")
                .select("sku, spec_summary, unit")
                .in("sku", skus);
              for (const c of cats ?? []) {
                catMap.set(c.sku, {
                  spec_summary: c.spec_summary || c.sku,
                  unit: c.unit || "只",
                });
              }
            }
            linkedActiveReservations = activeResvs.map((r) => {
              const sku = String(r.sku || "").trim();
              const cat = catMap.get(sku);
              return {
                id: String(r.id),
                sku,
                spec_summary: cat?.spec_summary || sku,
                unit: cat?.unit || "只",
                customer_project: String(r.customer_project || ""),
                site_code: String(r.site_code || "JS1"),
                remaining_qty: Number(r.remaining_qty ?? 0),
                original_qty: Number(r.original_qty ?? 0),
                mo_no: String(r.mo_no || moNo),
              };
            });
          }
        }
      }

      return NextResponse.json({
        ok: true,
        item: data,
        linkedActiveReservations,
      });
    }

    // 2. 現場組長 1 鍵確認接單
    if (body.action === "confirm") {
      if (!session.is_admin && !session.can_confirm_mo) {
        return NextResponse.json({ error: "您的帳號無組長接單權限" }, { status: 403 });
      }
      const { data: curConfirm } = await supabase
        .from("production_schedules")
        .select("id, status, shipping_status, is_voided")
        .eq("id", id)
        .maybeSingle();
      if (!curConfirm || curConfirm.is_voided) {
        return NextResponse.json({ error: "找不到有效排程單" }, { status: 404 });
      }
      if (
        curConfirm.status === "已完成" ||
        curConfirm.shipping_status === "shipped" ||
        curConfirm.shipping_status === "dispatched"
      ) {
        return NextResponse.json(
          { error: "此製單已完工或已出貨鎖定，不可重複接單確認" },
          { status: 400 }
        );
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
        .select("*")
        .eq("id", id)
        .maybeSingle();

      if (!existing) {
        return NextResponse.json({ error: "找不到此筆排程" }, { status: 404 });
      }

      const nextStatus = body.status || (existing.status as ScheduleStatus);
      const wasCompleted = existing.status === "已完成";
      const willBeCompleted = nextStatus === "已完成";

      // 已完成出貨／取貨結單之製單全面鎖定，禁止任何進度、退回或異常異動
      if (existing.shipping_status === "shipped") {
        return NextResponse.json(
          {
            error:
              "此製單已完成出貨／取貨結單並鎖定，不可再變更任何狀態（如需更動請先至對應出貨頁面執行「撤銷出貨」）",
          },
          { status: 400 }
        );
      }

      // 製作完成後禁止再進行異常回報（須先退回上一步驟）
      if (body.has_issue === true && nextStatus === "已完成") {
        return NextResponse.json(
          { error: "製作完成後無法異常回報，請先點進詳情退回上一步驟" },
          { status: 400 }
        );
      }

      // 已派外務配送或已出貨結單之製單，禁止組長直接退回製作狀態，杜絕重複出貨
      if (wasCompleted && !willBeCompleted) {
        if (existing.shipping_status === "shipped") {
          return NextResponse.json(
            { error: "此製單已完成出貨結單，無法直接退回製作狀態（如需更動請先撤銷出貨）" },
            { status: 400 }
          );
        }
        if (existing.shipping_status === "dispatched") {
          return NextResponse.json(
            { error: "此製單已派單給外務配送中，請先於「外務配送」退回未派單後再退回製作狀態" },
            { status: 400 }
          );
        }
      }

      // 補回庫存／備庫排程：完工自動入庫結單；從完工退回時自動沖銷入庫！
      let autoRestockNote = "";
      let nextAutoRestockTxIds: string[] | undefined = undefined;
      if (!wasCompleted && willBeCompleted) {
        if (isRestockSchedule(existing)) {
          const restocked = await applyAutoRestockForSchedule(
            supabase,
            existing as ScheduleRestockRow,
            session.display_name
          );
          nextAutoRestockTxIds = restocked.txIds;
          autoRestockNote = restocked.summaryText;
        } else if (isRepayCustomerSchedule(existing)) {
          await adjustBorrowedScheduleOnRepay(supabase, existing as ScheduleRestockRow, "close");
          autoRestockNote = "補單完工並歸還原客戶訂單（自動結單）";
        }
      } else if (wasCompleted && !willBeCompleted) {
        if (isRestockSchedule(existing)) {
          const rev = await reverseAutoRestockForSchedule(
            supabase,
            existing as ScheduleRestockRow,
            session.display_name
          );
          nextAutoRestockTxIds = [];
          if (rev.reversedCount > 0) {
            autoRestockNote = `退回並自動沖銷 ${rev.reversedCount} 筆入庫`;
          }
        } else if (isRepayCustomerSchedule(existing)) {
          await adjustBorrowedScheduleOnRepay(supabase, existing as ScheduleRestockRow, "reopen");
          autoRestockNote = "退回並恢復原客戶待補還標記";
        }
      }

      const patch: Record<string, unknown> = {};
      if (body.status) {
        patch.status = body.status;
        patch.shipping_status = computeShippingStatusForSchedule({
          status: body.status,
          deliveryMethod: existing.delivery_method,
          orderPurpose: existing.order_purpose,
          borrowedFromScheduleId: existing.borrowed_from_schedule_id,
          existingShippingStatus: existing.shipping_status,
        });
        if (patch.shipping_status === "closed_restock") {
          patch.shipped_at = new Date().toISOString();
          patch.shipped_by = session.display_name;
        } else if (!willBeCompleted) {
          patch.shipped_at = null;
          patch.shipped_by = "";
        }
        if (nextAutoRestockTxIds !== undefined) {
          patch.auto_restock_tx_ids = nextAutoRestockTxIds;
        }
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

      let { data, error } = await supabase
        .from("production_schedules")
        .update(patch)
        .eq("id", id)
        .select()
        .single();

      if (
        error &&
        (error.message.includes("shipping_status") ||
          error.message.includes("auto_restock_tx_ids") ||
          error.message.includes("shipped_at"))
      ) {
        delete patch.shipping_status;
        delete patch.shipped_at;
        delete patch.shipped_by;
        delete patch.auto_restock_tx_ids;
        const retry = await supabase
          .from("production_schedules")
          .update(patch)
          .eq("id", id)
          .select()
          .single();
        data = retry.data;
        error = retry.error;
      }

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      const auditParts: string[] = [];
      let actionLabel = "進度異動";
      if (body.status && body.status !== existing.status) {
        const fromLbl = getScheduleStatusLabel(existing.status, existing.confirmed_by);
        const toLbl = getScheduleStatusLabel(body.status, data?.confirmed_by);
        auditParts.push(`${fromLbl} → ${toLbl}`);
        actionLabel = toLbl;
      }
      if (autoRestockNote) {
        auditParts.push(autoRestockNote);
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
      return NextResponse.json({ ok: true, item: data, autoRestockNote });
    }

    // 4. 一般修改（含改期追蹤、切換公司送貨↔客戶自取、補單號）
    if (!session.is_admin && !session.can_schedule) {
      return NextResponse.json({ error: "您的帳號無修改生管排程權限" }, { status: 403 });
    }

    const { factories: validFactories } = await getActiveSiteSets(supabase);
    const { data: current } = await supabase
      .from("production_schedules")
      .select("*")
      .eq("id", id)
      .single();

    // 已出貨結單／外務已派單之排程禁止修改（僅允許事後補填原本空白的製造單號）
    const isOnlyFillingEmptyMo =
      typeof body.shanghua_mo_no === "string" &&
      !(current?.shanghua_mo_no || "").trim() &&
      body.factory_code === undefined &&
      body.ship_date === undefined &&
      body.customer_name === undefined &&
      body.main_qty === undefined &&
      body.part_qty === undefined &&
      body.qty === undefined &&
      body.spec_note === undefined &&
      body.status === undefined &&
      body.delivery_method === undefined &&
      body.order_purpose === undefined &&
      body.sku === undefined;

    if (current?.shipping_status === "shipped" && !isOnlyFillingEmptyMo) {
      return NextResponse.json(
        {
          error:
            "此製單已完成出貨／取貨結單並鎖定，不可再修改（如需更動請先至對應出貨頁面執行「撤銷出貨」）",
        },
        { status: 400 }
      );
    }
    if (current?.shipping_status === "dispatched" && !isOnlyFillingEmptyMo) {
      return NextResponse.json(
        {
          error:
            "此製單已派單外務配送中，請先於「外務配送」退回未派單後再修改",
        },
        { status: 400 }
      );
    }

    if (body.expected_updated_at && current?.updated_at) {
      const expMs = new Date(body.expected_updated_at).getTime();
      const curMs = new Date(current.updated_at).getTime();
      if (Number.isFinite(expMs) && Number.isFinite(curMs) && Math.abs(curMs - expMs) > 1000) {
        return NextResponse.json(
          {
            error: "此排程單剛剛已被其他同事更新，系統已重新同步最新資料，請確認後再儲存",
            conflict: true,
            latestItem: current,
          },
          { status: 409 }
        );
      }
    }

    const patch: Record<string, unknown> = {};
    if (current && "updated_at" in current) {
      patch.updated_at = new Date().toISOString();
    }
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
    if (body.delivery_method) {
      const nextMethod = normalizeDeliveryMethod(body.delivery_method);
      patch.delivery_method = nextMethod;
      if (nextMethod === "補單製作" && !current?.borrowed_from_schedule_id) {
        patch.order_purpose = body.order_purpose || "restock";
      } else if (body.order_purpose) {
        patch.order_purpose = body.order_purpose;
      } else if (current?.order_purpose === "restock" && nextMethod !== "補單製作") {
        patch.order_purpose = "customer";
      }
      if (current?.status === "已完成" && current?.shipping_status !== "shipped") {
        patch.shipping_status = computeShippingStatusForSchedule({
          status: current.status,
          deliveryMethod: nextMethod,
          orderPurpose: (patch.order_purpose as string) || current.order_purpose,
          borrowedFromScheduleId: current.borrowed_from_schedule_id,
          existingShippingStatus: current.shipping_status,
        });
      }
    } else if (body.order_purpose) {
      patch.order_purpose = body.order_purpose;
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
        firstTry.error.message.includes("order_purpose") ||
        firstTry.error.message.includes("shipping_status") ||
        firstTry.error.message.includes("sku")
      ) {
        delete patch.order_purpose;
        delete patch.shipping_status;
        if (patch.delivery_method && patch.delivery_method !== "客戶自取") {
          patch.delivery_method = "公司送貨";
        }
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

    if (
      current &&
      current.delivery_method === "外車配送" &&
      patch.delivery_method &&
      patch.delivery_method !== "外車配送" &&
      current.shipping_status !== "shipped"
    ) {
      await cleanupPhotosForSchedules(
        supabase,
        [id],
        session.display_name,
        `排程修改配送方式（外車配送→${String(patch.delivery_method)}）`
      );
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
