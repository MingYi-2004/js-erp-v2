import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";

function formatPoPrefix(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `PO${y}${m}${day}`;
}

export async function GET(req: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [] });
  }

  const { searchParams } = new URL(req.url);
  const pendingOnly = searchParams.get("pendingOnly") !== "false";
  const includeVoided = searchParams.get("includeVoided") === "true";
  const supplier = (searchParams.get("supplier") || "").trim();

  try {
    const supabase = getSupabaseServerClient();
    let query = supabase
      .from("purchase_orders")
      .select("*")
      .order("due_date", { ascending: true })
      .order("created_at", { ascending: false })
      .limit(300);

    if (!includeVoided) {
      query = query.eq("is_voided", false);
    }
    if (pendingOnly) {
      query = query.eq("is_closed", false);
    }
    if (supplier) {
      query = query.eq("supplier_name", supplier);
    }

    const { data, error } = await query;
    if (error) throw error;

    const rows = (data ?? []).filter((r) =>
      pendingOnly ? !r.is_voided && (r.received_qty ?? 0) < (r.ordered_qty ?? 0) : true
    );

    const skus = Array.from(new Set(rows.map((r) => r.sku)));
    const specMap = new Map<string, { spec_summary: string; unit: string }>();

    if (skus.length > 0) {
      const { data: cats } = await supabase
        .from("product_catalog")
        .select("sku, spec_summary, unit")
        .in("sku", skus);
      for (const c of cats ?? []) {
        specMap.set(c.sku, { spec_summary: c.spec_summary, unit: c.unit });
      }
    }

    const enriched = rows.map((r) => ({
      ...r,
      remaining_qty: Math.max(0, (r.ordered_qty ?? 0) - (r.received_qty ?? 0)),
      spec_summary: specMap.get(r.sku)?.spec_summary || "",
      unit: specMap.get(r.sku)?.unit || "支",
    }));

    return NextResponse.json({ items: enriched });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取協力廠訂單失敗", items: [] },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      supplier_id?: string;
      supplier_name?: string;
      order_type?: "一般庫存下訂" | "急件下訂";
      due_date?: string;
      supplier_note?: string;
      internal_note?: string;
      created_by?: string;
      idempotency_key?: string;
      items?: Array<{ sku: string; qty: number }>;
    };

    const supplierName = (body.supplier_name || "").trim();
    const dueDate = (body.due_date || "").trim();
    const orderType = body.order_type === "急件下訂" ? "急件下訂" : "一般庫存下訂";
    const supplierNote = (body.supplier_note || "").trim();
    const internalNote = (body.internal_note || "").trim();
    const createdBy = (body.created_by || "靖聖 / 管理者(我)").trim();
    const baseKey = body.idempotency_key?.trim() || null;

    const validItems = (body.items ?? [])
      .map((i) => ({ sku: String(i.sku || "").trim(), qty: Number(i.qty) }))
      .filter((i) => i.sku && Number.isInteger(i.qty) && i.qty > 0);

    if (!supplierName || !dueDate || validItems.length === 0) {
      return NextResponse.json({ error: "請填寫協力廠、交期與至少一項產品" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();

    // 查找或驗證 supplier_id
    let supplierId = body.supplier_id || "";
    if (!supplierId) {
      const { data: sup } = await supabase
        .from("suppliers")
        .select("id")
        .eq("name", supplierName)
        .maybeSingle();
      if (!sup) {
        return NextResponse.json({ error: `找不到協力廠「${supplierName}」` }, { status: 400 });
      }
      supplierId = sup.id;
    }

    // 冪等防重送：若同一 idempotency_key 已存在則直接回傳
    if (baseKey) {
      const { data: existing } = await supabase
        .from("purchase_orders")
        .select("id, po_no")
        .eq("idempotency_key", `${baseKey}_0`)
        .maybeSingle();
      if (existing) {
        return NextResponse.json({ ok: true, deduplicated: true, items: [existing] });
      }
    }

    const prefix = formatPoPrefix();
    const { data: todayPos } = await supabase
      .from("purchase_orders")
      .select("po_no")
      .like("po_no", `${prefix}%`)
      .order("po_no", { ascending: false })
      .limit(1);

    let seq = 1;
    if (todayPos && todayPos.length > 0) {
      const lastSuffix = todayPos[0].po_no.replace(prefix, "").replace(/^[-_]/, "");
      const parsed = Number.parseInt(lastSuffix, 10);
      if (Number.isFinite(parsed)) seq = parsed + 1;
    }

    const rows = validItems.map((line, idx) => {
      const poNo = `${prefix}-${String(seq + idx).padStart(3, "0")}`;
      return {
        po_no: poNo,
        supplier_id: supplierId,
        supplier_name: supplierName,
        sku: line.sku,
        order_type: orderType,
        ordered_qty: line.qty,
        received_qty: 0,
        due_date: dueDate,
        supplier_note: supplierNote,
        internal_note: internalNote,
        created_by: createdBy,
        idempotency_key: baseKey ? `${baseKey}_${idx}` : null,
      };
    });

    const { data, error } = await supabase.from("purchase_orders").insert(rows).select();
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ ok: true, items: data ?? [] });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "建立協力廠訂單失敗" },
      { status: 500 }
    );
  }
}
