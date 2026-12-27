import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  canSessionViewTab,
  fetchAllSupabaseRows,
  requireAnySession,
  requireStaffPerm,
} from "@/lib/serverAuth";
import { getTaiwanCompactDate, getTaiwanDateIso } from "@/lib/taiwanTime";
import { recordAuditLogsBatch } from "@/lib/auditLog";

function formatPoPrefix(): string {
  return `PO${getTaiwanCompactDate()}`;
}

function extractTodayPoSeq(poNo: string, compactDate: string): number {
  const m = new RegExp(`^PO-?${compactDate}-(\\d+)`, "i").exec((poNo || "").trim());
  if (!m) return 0;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) ? n : 0;
}

export async function GET(req: NextRequest) {
  const auth = await requireAnySession(req);
  if (!auth.ok) return auth.response;
  const session = auth.session;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [] });
  }

  const isSupplier = session.kind === "supplier";
  if (
    !isSupplier &&
    !canSessionViewTab(session, "suppliers") &&
    !session.can_order_supplier
  ) {
    return NextResponse.json({ error: "無權限檢視協力廠訂單", items: [] }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const pendingOnly = searchParams.get("pendingOnly") !== "false";
  const includeVoided = searchParams.get("includeVoided") === "true";
  const monthParam = (searchParams.get("month") || "").trim();
  const monthMatch = /^(\d{4})-(\d{2})$/.exec(monthParam);
  const requestedSupplier = (searchParams.get("supplier") || "").trim();
  const supplier = isSupplier
    ? (session.supplier_name || session.display_name || "").trim()
    : requestedSupplier;

  try {
    const supabase = getSupabaseServerClient();

    // 進行中未結案單據完整讀取（不因歷史已結案筆數累積而被截斷）
    const { data: activeRows, error: activeErr } = await fetchAllSupabaseRows<
      Record<string, unknown>
    >((from, to) => {
      let q = supabase
        .from("purchase_orders")
        .select("*")
        .eq("is_voided", false)
        .eq("is_closed", false)
        .order("due_date", { ascending: true })
        .order("created_at", { ascending: false });
      if (supplier) q = q.eq("supplier_name", supplier);
      return q.range(from, to);
    });
    if (activeErr) throw new Error(activeErr.message);

    let historicalRows: Array<Record<string, unknown>> = [];
    if (!pendingOnly) {
      let histQuery = supabase
        .from("purchase_orders")
        .select("*")
        .order("due_date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(monthMatch ? 500 : 300);
      if (!includeVoided) {
        histQuery = histQuery.eq("is_voided", false).eq("is_closed", true);
      } else {
        histQuery = histQuery.or("is_closed.eq.true,is_voided.eq.true");
      }
      if (supplier) histQuery = histQuery.eq("supplier_name", supplier);
      if (monthMatch) {
        const y = Number(monthMatch[1]);
        const m = Number(monthMatch[2]);
        const lastDay = new Date(y, m, 0).getDate();
        const startD = `${monthMatch[1]}-${monthMatch[2]}-01`;
        const endD = `${monthMatch[1]}-${monthMatch[2]}-${String(lastDay).padStart(2, "0")}`;
        histQuery = histQuery.gte("due_date", startD).lte("due_date", endD);
      }
      const { data: histData, error: histErr } = await histQuery;
      if (histErr) throw histErr;
      historicalRows = (histData ?? []) as Array<Record<string, unknown>>;
    }

    const mergedMap = new Map<string, Record<string, unknown>>();
    for (const r of [...activeRows, ...historicalRows]) {
      mergedMap.set(String(r.id), r);
    }
    const mergedRows = Array.from(mergedMap.values());

    const rows = mergedRows.filter((r) =>
      pendingOnly
        ? !Boolean(r.is_voided) && Number(r.received_qty ?? 0) < Number(r.ordered_qty ?? 0)
        : true
    );

    const skus = Array.from(new Set(rows.map((r) => String(r.sku || "")).filter(Boolean)));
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

    const enriched = rows.map((r) => {
      const sku = String(r.sku || "");
      const ordered = Number(r.ordered_qty ?? 0);
      const received = Number(r.received_qty ?? 0);
      return {
        ...r,
        // 協力廠帳號存取時，後端直接清空內部備註，避免透過 API JSON 外洩
        internal_note: isSupplier ? "" : String(r.internal_note ?? ""),
        remaining_qty: Math.max(0, ordered - received),
        spec_summary: specMap.get(sku)?.spec_summary || "",
        unit: specMap.get(sku)?.unit || "支",
      };
    });

    return NextResponse.json({ items: enriched });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取協力廠訂單失敗", items: [] },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => s.can_order_supplier,
    "您的帳號無協力廠下訂權限"
  );
  if (!auth.ok) return auth.response;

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
    const createdBy = auth.session.display_name;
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

    const compactDate = getTaiwanCompactDate();
    const prefix = formatPoPrefix();
    const taiwanToday = getTaiwanDateIso();
    const effectiveBatchKey =
      baseKey || `pobatch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    // 併發下單單號衝突時自動重試（最多 4 次）；同批次多品項共用同一主單號（POYYYYMMDD-001-1, -2...）
    let insertedRows: Array<Record<string, unknown>> | null = null;
    let lastInsertErr: { message: string; code?: string } | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      const [{ data: todayPosA }, { data: todayPosB }] = await Promise.all([
        supabase
          .from("purchase_orders")
          .select("po_no")
          .like("po_no", `PO${compactDate}%`)
          .order("po_no", { ascending: false })
          .limit(30),
        supabase
          .from("purchase_orders")
          .select("po_no")
          .like("po_no", `PO-${compactDate}%`)
          .order("po_no", { ascending: false })
          .limit(30),
      ]);

      let maxSeq = 0;
      for (const r of [...(todayPosA ?? []), ...(todayPosB ?? [])]) {
        const s = extractTodayPoSeq(String(r.po_no || ""), compactDate);
        if (s > maxSeq) maxSeq = s;
      }
      const seq = maxSeq + 1 + attempt;
      const batchBaseNo = `${prefix}-${String(seq).padStart(3, "0")}`;

      const rows = validItems.map((line, idx) => {
        const poNo =
          validItems.length > 1 ? `${batchBaseNo}-${idx + 1}` : batchBaseNo;
        return {
          po_no: poNo,
          supplier_id: supplierId,
          supplier_name: supplierName,
          sku: line.sku,
          order_type: orderType,
          ordered_qty: line.qty,
          received_qty: 0,
          order_date: taiwanToday,
          due_date: dueDate,
          supplier_note: supplierNote,
          internal_note: internalNote,
          created_by: createdBy,
          idempotency_key: `${effectiveBatchKey}_${idx}`,
        };
      });

      const { data, error } = await supabase.from("purchase_orders").insert(rows).select();
      if (!error) {
        insertedRows = (data as Array<Record<string, unknown>>) ?? [];
        lastInsertErr = null;
        break;
      }
      lastInsertErr = error;
      if (error.code !== "23505" || !error.message.includes("po_no")) {
        break;
      }
    }

    if (lastInsertErr) {
      return NextResponse.json({ error: lastInsertErr.message }, { status: 500 });
    }

    if (insertedRows && insertedRows.length > 0) {
      await recordAuditLogsBatch(
        supabase,
        insertedRows.map((row) => ({
          ref_type: "po" as const,
          ref_id: String(row.id),
          action_label: "建立協力廠訂單",
          detail_text: `${supplierName} · ${row.sku} × ${row.ordered_qty} · 預交 ${dueDate}`,
          operator_name: createdBy,
        }))
      );
    }

    return NextResponse.json({ ok: true, items: insertedRows ?? [] });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "建立協力廠訂單失敗" },
      { status: 500 }
    );
  }
}
