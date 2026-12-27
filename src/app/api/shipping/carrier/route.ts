import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff, requireStaffPerm } from "@/lib/serverAuth";
import { recordAuditLogsBatch } from "@/lib/auditLog";
import { cleanupPhotosForSchedules } from "@/lib/shipmentPhotos";
import type { ProductionScheduleItem } from "@/types/erp";

/**
 * 外車配送（回頭車）查詢與併車裝車結單 API（預留第二階段 Gemini API 拍照對單關聯）
 */
export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [] });
  }

  const { searchParams } = new URL(req.url);
  const monthParam = (searchParams.get("month") || "").trim();
  const monthMatch = /^(\d{4})-(\d{2})$/.exec(monthParam);

  try {
    const supabase = getSupabaseServerClient();

    // 分軌查詢：1) 全部待裝車單（不限天數避免舊待出單消失）＋ 2) 已出廠歷史（支援指定年月調閱更早月份）
    const pendingQuery = supabase
      .from("production_schedules")
      .select("*")
      .eq("is_voided", false)
      .eq("status", "已完成")
      .eq("order_purpose", "customer")
      .eq("delivery_method", "外車配送")
      .or("shipping_status.is.null,shipping_status.neq.shipped")
      .order("ship_date", { ascending: true })
      .order("created_at", { ascending: true })
      .limit(500);

    let shippedQuery = supabase
      .from("production_schedules")
      .select("*")
      .eq("is_voided", false)
      .eq("status", "已完成")
      .eq("order_purpose", "customer")
      .eq("delivery_method", "外車配送")
      .eq("shipping_status", "shipped");

    if (monthMatch) {
      const y = Number(monthMatch[1]);
      const m = Number(monthMatch[2]);
      const lastDay = new Date(y, m, 0).getDate();
      const startD = `${monthMatch[1]}-${monthMatch[2]}-01`;
      const endD = `${monthMatch[1]}-${monthMatch[2]}-${String(lastDay).padStart(2, "0")}`;
      shippedQuery = shippedQuery
        .or(
          `and(shipped_at.gte.${startD}T00:00:00+08:00,shipped_at.lte.${endD}T23:59:59+08:00),and(shipped_at.is.null,ship_date.gte.${startD},ship_date.lte.${endD})`
        )
        .order("shipped_at", { ascending: false, nullsFirst: false })
        .order("ship_date", { ascending: false })
        .limit(500);
    } else {
      shippedQuery = shippedQuery
        .order("shipped_at", { ascending: false, nullsFirst: false })
        .order("ship_date", { ascending: false })
        .limit(350);
    }

    const [pendingRes, shippedRes] = await Promise.all([pendingQuery, shippedQuery]);
    if (pendingRes.error) {
      return NextResponse.json({ error: pendingRes.error.message, items: [] }, { status: 500 });
    }
    if (shippedRes.error) {
      return NextResponse.json({ error: shippedRes.error.message, items: [] }, { status: 500 });
    }

    const rowMap = new Map<string, ProductionScheduleItem>();
    for (const r of [...(pendingRes.data ?? []), ...(shippedRes.data ?? [])]) {
      rowMap.set(String(r.id), r as ProductionScheduleItem);
    }
    const rawRows = Array.from(rowMap.values());
    const skus = Array.from(new Set(rawRows.map((r) => String(r.sku || "").trim()).filter(Boolean)));
    const ids = rawRows.map((r) => r.id);

    const catMap = new Map<string, { spec_summary: string; unit: string }>();
    const photoCountMap = new Map<string, number>();

    const [catRes, photoRes] = await Promise.all([
      skus.length > 0
        ? supabase.from("product_catalog").select("sku, spec_summary, unit").in("sku", skus)
        : Promise.resolve({ data: [] }),
      ids.length > 0
        ? supabase.from("shipment_photos").select("id, schedule_id").in("schedule_id", ids)
        : Promise.resolve({ data: [] }),
    ]);

    for (const c of catRes.data ?? []) {
      catMap.set(c.sku, { spec_summary: c.spec_summary || c.sku, unit: c.unit || "支" });
    }
    for (const p of photoRes.data ?? []) {
      if (p.schedule_id) {
        photoCountMap.set(p.schedule_id, (photoCountMap.get(p.schedule_id) ?? 0) + 1);
      }
    }

    const enriched = rawRows.map((r) => {
      const cat = catMap.get(String(r.sku || "").trim());
      return {
        ...r,
        shipping_status:
          r.shipping_status === "shipped"
            ? ("shipped" as const)
            : ("ready_carrier" as const),
        spec_summary: cat?.spec_summary || r.spec_note || r.sku,
        unit: cat?.unit || "支",
        photo_count: photoCountMap.get(r.id) ?? 0,
      };
    });

    return NextResponse.json({ items: enriched });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取外車配送清單失敗", items: [] },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) =>
      Boolean(
        s.can_external_carrier ||
          s.can_ship_kiosk ||
          s.can_dispatch ||
          s.can_schedule ||
          s.can_view_carriers ||
          s.can_manage_carriers
      ),
    "您的帳號無外車配送操作權限"
  );
  if (!auth.ok) return auth.response;
  const session = auth.session;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      action?: "ship_batch" | "switch_method" | "assign_carrier";
      ids?: string[];
      carrier_name?: string;
      carrier_plate?: string;
      dispatch_note?: string;
      target_method?: "外務配送" | "客戶自取";
    };

    const ids = Array.isArray(body.ids)
      ? body.ids.map((x) => String(x || "").trim()).filter(Boolean)
      : [];
    if (ids.length === 0) {
      return NextResponse.json({ error: "請選擇至少一筆外車配送單" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();

    // 0. 生管預先指派配合外車廠商（尚未裝車前先掛車行／車牌，讓現場一眼辨識）
    if (body.action === "assign_carrier") {
      const carrierName = (body.carrier_name || "").trim();
      const carrierPlate = (body.carrier_plate || "").trim();
      const note = (body.dispatch_note || "").trim();

      const { error } = await supabase
        .from("production_schedules")
        .update({
          carrier_name: carrierName,
          carrier_plate: carrierPlate,
          ...(body.dispatch_note !== undefined ? { dispatch_note: note } : {}),
          updated_at: new Date().toISOString(),
        })
        .in("id", ids)
        .or("shipping_status.is.null,shipping_status.neq.shipped");

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      await recordAuditLogsBatch(
        supabase,
        ids.map((refId) => ({
          ref_type: "schedule" as const,
          ref_id: refId,
          action_label: "指派配合外車",
          detail_text: carrierName
            ? `指定外車：${carrierName}${carrierPlate ? `（${carrierPlate}）` : ""}`
            : "清除指定外車",
          operator_name: session.display_name,
        }))
      );

      return NextResponse.json({ ok: true, count: ids.length });
    }

    // 1. 多單併車裝車出貨結單
    if (body.action === "ship_batch") {
      if (!session.is_admin && !session.can_external_carrier && !session.can_ship_kiosk) {
        return NextResponse.json({ error: "您的帳號無外車裝車結單權限" }, { status: 403 });
      }
      const carrierName = (body.carrier_name || "").trim();
      const carrierPlate = (body.carrier_plate || "").trim();
      const note = (body.dispatch_note || "").trim();
      const batchId = `CAR-${Date.now().toString().slice(-6)}`;
      const nowIso = new Date().toISOString();

      const { error } = await supabase
        .from("production_schedules")
        .update({
          shipping_status: "shipped",
          shipped_at: nowIso,
          shipped_by: session.display_name,
          carrier_name: carrierName,
          carrier_plate: carrierPlate,
          carrier_batch_id: batchId,
          ...(note ? { dispatch_note: note } : {}),
        })
        .in("id", ids)
        .or("shipping_status.is.null,shipping_status.neq.shipped");

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      const detail = [
        carrierName ? `車行：${carrierName}` : "",
        carrierPlate ? `車牌/聯絡：${carrierPlate}` : "",
        ids.length > 1 ? `併車 ${ids.length} 單 (${batchId})` : "",
        note ? `備註：${note}` : "",
      ]
        .filter(Boolean)
        .join("｜");

      await recordAuditLogsBatch(
        supabase,
        ids.map((refId) => ({
          ref_type: "schedule" as const,
          ref_id: refId,
          action_label: "外車裝車出貨",
          detail_text: detail || "已裝車結單",
          operator_name: session.display_name,
        }))
      );

      return NextResponse.json({ ok: true, count: ids.length, batch_id: batchId, batchId });
    }

    // 2. 緊急改轉外務配送或客戶自取（臨時叫不到回頭車；同步清除已上傳之外車照片與指定外車）
    if (body.action === "switch_method") {
      if (
        !session.is_admin &&
        !session.can_external_carrier &&
        !session.can_ship_kiosk &&
        !session.can_schedule &&
        !session.can_dispatch
      ) {
        return NextResponse.json(
          { error: "您的帳號無外車轉單操作權限（純觀看外車檔案權限不可改轉配送方式）" },
          { status: 403 }
        );
      }
      const target = body.target_method === "客戶自取" ? "客戶自取" : "外務配送";
      const nextShipping = target === "客戶自取" ? "ready_pickup" : "ready_dispatch";

      const { error } = await supabase
        .from("production_schedules")
        .update({
          delivery_method: target,
          shipping_status: nextShipping,
          carrier_name: "",
          carrier_plate: "",
        })
        .in("id", ids)
        .or("shipping_status.is.null,shipping_status.neq.shipped");

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      const photoCleanup = await cleanupPhotosForSchedules(
        supabase,
        ids,
        session.display_name,
        `外車配送改轉${target}`
      );

      await recordAuditLogsBatch(
        supabase,
        ids.map((refId) => ({
          ref_type: "schedule" as const,
          ref_id: refId,
          action_label: `改轉${target}`,
          detail_text: `外車配送 → ${target}${
            photoCleanup.removedRows > 0
              ? `（同步清除外車照 ${photoCleanup.removedRows} 筆）`
              : ""
          }`,
          operator_name: session.display_name,
        }))
      );
      return NextResponse.json({
        ok: true,
        deletedPhotoCount: photoCleanup.removedRows,
        deletedPhotoFiles: photoCleanup.removedFiles,
      });
    }

    return NextResponse.json({ error: "不支援的操作" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "外車配送操作失敗" },
      { status: 500 }
    );
  }
}
