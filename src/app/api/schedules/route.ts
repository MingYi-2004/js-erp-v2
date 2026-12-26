import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { getActiveSiteSets, requireStaff, requireStaffPerm } from "@/lib/serverAuth";
import { recordAuditLogsBatch } from "@/lib/auditLog";
import {
  isDefaultJs1Product,
  normalizeDeliveryMethod,
  type DeliveryMethod,
  type OrderPurpose,
  type ProductionScheduleItem,
} from "@/types/erp";

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [] });
  }

  const { searchParams } = new URL(req.url);
  const weekStart = (searchParams.get("weekStart") || "").trim();
  const weekEnd = (searchParams.get("weekEnd") || "").trim();
  const factory = (searchParams.get("factory") || "").trim();
  const includeVoided = searchParams.get("includeVoided") !== "false";
  const pendingMoOnly = searchParams.get("pendingMoOnly") === "true";
  const issuesOnly = searchParams.get("issuesOnly") === "true";

  try {
    const supabase = getSupabaseServerClient();
    let query = supabase
      .from("production_schedules")
      .select("*");

    if (issuesOnly) {
      query = query
        .eq("is_voided", false)
        .eq("has_issue", true)
        .neq("status", "已完成")
        .order("updated_at", { ascending: false });
    } else {
      query = query
        .order("ship_date", { ascending: true })
        .order("created_at", { ascending: true });
      if (!includeVoided) query = query.eq("is_voided", false);
      if (factory && factory !== "ALL") query = query.eq("factory_code", factory);
      if (pendingMoOnly) {
        query = query
          .eq("is_voided", false)
          .or("shanghua_mo_no.is.null,shanghua_mo_no.eq.,shanghua_mo_no.eq.待補單號");
      } else if (weekStart && weekEnd) {
        query = query.gte("ship_date", weekStart).lte("ship_date", weekEnd);
      }
    }

    const { data, error } = await query.limit(issuesOnly ? 80 : 500);
    if (error) throw error;

    const rawRows = data ?? [];
    const skus = Array.from(
      new Set(rawRows.map((r) => String(r.sku || "").trim()).filter(Boolean))
    );
    const catMap = new Map<
      string,
      { nature: string; attribute: string; unit: string; spec_summary: string }
    >();

    if (skus.length > 0) {
      const { data: cats } = await supabase
        .from("product_catalog")
        .select("sku, nature, attribute, unit, spec_summary")
        .in("sku", skus);
      for (const c of cats ?? []) {
        catMap.set(c.sku, {
          nature: c.nature || "",
          attribute: c.attribute || "",
          unit: c.unit || "支",
          spec_summary: c.spec_summary || "",
        });
      }
    }

    const normalized: ProductionScheduleItem[] = rawRows.map((row) => {
      const sku = String(row.sku || "").trim();
      const cat = sku ? catMap.get(sku) : undefined;
      return {
        ...row,
        delivery_method: normalizeDeliveryMethod(row.delivery_method),
        order_purpose: (row.order_purpose as OrderPurpose) || (row.delivery_method === "補單製作" ? "restock" : "customer"),
        shipping_status: row.shipping_status || (row.status === "已完成" ? "ready_dispatch" : "pending_prod"),
        sku,
        nature: cat?.nature || "",
        attribute: cat?.attribute || "",
        unit: cat?.unit || "支",
        spec_summary: cat?.spec_summary || "",
      };
    });

    return NextResponse.json({ items: normalized });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取生管排程失敗", items: [] },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_schedule || s.can_stock_plan || s.can_reserve || s.can_ship_kiosk || s.can_driver),
    "您的帳號無新增生管排程權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      factory_code?: string;
      ship_date?: string;
      customer_name?: string;
      shanghua_mo_no?: string;
      main_qty?: number;
      part_qty?: number;
      spec_note?: string;
      delivery_method?: DeliveryMethod;
      order_purpose?: OrderPurpose;
      borrowed_from_schedule_id?: string | null;
      sku?: string;
      items?: Array<{
        sku: string;
        qty: number;
        factory_code?: string;
        attribute?: string;
        spec_summary?: string;
      }>;
      created_by?: string;
      idempotency_key?: string;
    };

    const factory = (body.factory_code || "").trim().toUpperCase();
    const shipDate = (body.ship_date || "").trim();
    const customerName = (body.customer_name || "").trim();
    const moNo = (body.shanghua_mo_no || "").trim();
    const baseSpecNote = (body.spec_note || "").trim();
    const deliveryMethod = normalizeDeliveryMethod(body.delivery_method);
    const orderPurpose: OrderPurpose =
      body.order_purpose === "repay_customer"
        ? "repay_customer"
        : body.order_purpose === "restock" || deliveryMethod === "補單製作"
        ? "restock"
        : "customer";
    const borrowedFromId = body.borrowed_from_schedule_id || null;
    const createdBy = auth.session.display_name;
    const baseKey = body.idempotency_key?.trim() || null;

    if (!shipDate || !customerName) {
      return NextResponse.json({ error: "請填寫預定出貨日與客戶名稱" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const { factories: validFactories } = await getActiveSiteSets(supabase);
    const defaultFactory = validFactories.has(factory)
      ? factory
      : Array.from(validFactories)[0] || "JS1";

    // 冪等防重送檢查
    if (baseKey) {
      const { data: dupRows } = await supabase
        .from("production_schedules")
        .select("*")
        .or(`idempotency_key.eq.${baseKey},idempotency_key.eq.${baseKey}_0`)
        .limit(1);
      if (dupRows && dupRows.length > 0) {
        return NextResponse.json({ ok: true, deduplicated: true, items: dupRows });
      }
    }

    // 多品項模式：每個品項可各自指定啟用生產廠區，並依產編屬性自動歸類主體／另件
    if (Array.isArray(body.items) && body.items.length > 0) {
      const validItems = body.items
        .map((it) => {
          const rawItemFactory = (it.factory_code || "").trim().toUpperCase();
          return {
            sku: String(it.sku || "").trim(),
            qty: Math.floor(Number(it.qty)),
            explicit_factory: validFactories.has(rawItemFactory) ? rawItemFactory : "",
            attribute: (it.attribute || "").trim(),
            spec_summary: (it.spec_summary || "").trim(),
          };
        })
        .filter((it) => it.sku && it.qty > 0);

      if (validItems.length === 0) {
        return NextResponse.json({ error: "請選擇至少一項產品並填寫數量" }, { status: 400 });
      }

      // 補查型錄屬性、材質與規格
      const skus = Array.from(new Set(validItems.map((v) => v.sku)));
      const { data: catRows } = await supabase
        .from("product_catalog")
        .select("sku, nature, attribute, material, spec_summary")
        .in("sku", skus);
      const catMap = new Map<
        string,
        { nature: string; attribute: string; material: string; spec_summary: string }
      >();
      for (const c of catRows ?? []) {
        catMap.set(c.sku, {
          nature: c.nature || "",
          attribute: c.attribute || "",
          material: c.material || "",
          spec_summary: c.spec_summary || "",
        });
      }

      const rowsFull = validItems.map((it, idx) => {
        const cat = catMap.get(it.sku);
        const attr = it.attribute || cat?.attribute || "";
        const spec = it.spec_summary || cat?.spec_summary || it.sku;
        const isPart = attr === "配件";
        const resolvedFactory =
          it.explicit_factory ||
          (validFactories.has("JS1") &&
          isDefaultJs1Product({
            nature: cat?.nature,
            attribute: attr,
            material: cat?.material,
            spec_summary: spec,
          })
            ? "JS1"
            : defaultFactory);
        const noteText = baseSpecNote ? `${spec}｜${baseSpecNote}` : spec;
        return {
          factory_code: resolvedFactory,
          ship_date: shipDate,
          customer_name: customerName,
          shanghua_mo_no: moNo,
          main_qty: isPart ? 0 : it.qty,
          part_qty: isPart ? it.qty : 0,
          spec_note: noteText,
          delivery_method: deliveryMethod,
          order_purpose: orderPurpose,
          shipping_status: "pending_prod",
          borrowed_from_schedule_id: borrowedFromId,
          sku: it.sku,
          status: "待排",
          created_by: createdBy,
          idempotency_key: baseKey ? `${baseKey}_${idx}` : null,
        };
      });

      const firstTry = await supabase.from("production_schedules").insert(rowsFull).select();
      if (firstTry.error) {
        if (
          firstTry.error.message.includes("delivery_method") ||
          firstTry.error.message.includes("order_purpose") ||
          firstTry.error.message.includes("shipping_status") ||
          firstTry.error.message.includes("borrowed_from_schedule_id") ||
          firstTry.error.message.includes("sku")
        ) {
          // 尚未執行 Migration 013 時的降級相容寫入
          const legacyMethod = deliveryMethod === "客戶自取" ? "客戶自取" : "公司送貨";
          const rowsFb = rowsFull.map((r) => ({
            factory_code: r.factory_code,
            ship_date: r.ship_date,
            customer_name: r.customer_name,
            shanghua_mo_no: r.shanghua_mo_no,
            main_qty: r.main_qty,
            part_qty: r.part_qty,
            spec_note:
              deliveryMethod === "外車配送" || deliveryMethod === "補單製作"
                ? `[${deliveryMethod}] ${r.spec_note}`
                : r.spec_note,
            delivery_method: legacyMethod,
            sku: r.sku,
            status: r.status,
            created_by: r.created_by,
            idempotency_key: r.idempotency_key,
          }));
          const fbRes = await supabase.from("production_schedules").insert(rowsFb).select();
          if (fbRes.error) return NextResponse.json({ error: fbRes.error.message }, { status: 500 });
          return NextResponse.json({ ok: true, items: fbRes.data ?? [] });
        }
        return NextResponse.json({ error: firstTry.error.message }, { status: 500 });
      }
      if (!firstTry.error && Array.isArray(firstTry.data)) {
        await recordAuditLogsBatch(
          supabase,
          firstTry.data.map((row) => ({
            ref_type: "schedule" as const,
            ref_id: String(row.id),
            action_label: "建立排程",
            detail_text: `${row.factory_code} · 預交 ${row.ship_date} · 數量 ${(row.main_qty ?? 0) + (row.part_qty ?? 0)}`,
            operator_name: createdBy,
          }))
        );
      }
      return NextResponse.json({ ok: true, items: firstTry.data ?? [] });
    }

    // 單筆相容模式
    const mainQty = Math.max(0, Math.floor(Number(body.main_qty || 0)));
    const partQty = Math.max(0, Math.floor(Number(body.part_qty || 0)));
    if (mainQty === 0 && partQty === 0) {
      return NextResponse.json({ error: "請填寫數量" }, { status: 400 });
    }

    const singleRow: Record<string, unknown> = {
      factory_code: defaultFactory,
      ship_date: shipDate,
      customer_name: customerName,
      shanghua_mo_no: moNo,
      main_qty: mainQty,
      part_qty: partQty,
      spec_note: baseSpecNote,
      delivery_method: deliveryMethod,
      order_purpose: orderPurpose,
      shipping_status: "pending_prod",
      borrowed_from_schedule_id: borrowedFromId,
      sku: (body.sku || "").trim(),
      status: "待排",
      created_by: createdBy,
      idempotency_key: baseKey,
    };

    let { data, error } = await supabase
      .from("production_schedules")
      .insert(singleRow)
      .select()
      .single();

    if (
      error &&
      (error.message.includes("delivery_method") ||
        error.message.includes("order_purpose") ||
        error.message.includes("shipping_status") ||
        error.message.includes("borrowed_from_schedule_id"))
    ) {
      delete singleRow.order_purpose;
      delete singleRow.shipping_status;
      delete singleRow.borrowed_from_schedule_id;
      singleRow.delivery_method = deliveryMethod === "客戶自取" ? "客戶自取" : "公司送貨";
      const retry = await supabase.from("production_schedules").insert(singleRow).select().single();
      data = retry.data;
      error = retry.error;
    }

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, item: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "建立排程失敗" },
      { status: 500 }
    );
  }
}
