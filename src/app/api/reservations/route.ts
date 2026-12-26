import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  fetchAllSupabaseRows,
  getActiveSiteSets,
  requireStaff,
  requireStaffPerm,
} from "@/lib/serverAuth";
import { getBomMap } from "@/lib/bom";
import type { ReservationItem, SiteCode } from "@/types/erp";

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [] });
  }

  const { searchParams } = new URL(req.url);
  const includeVoided = searchParams.get("includeVoided") !== "false";
  const activeOnly = searchParams.get("activeOnly") === "true";
  const moNoFilter = (searchParams.get("moNo") || "").trim();

  try {
    const supabase = getSupabaseServerClient();

    // 進行中未出完預扣單完整讀取（避免因歷史已出完／作廢單據過多而被截斷遺漏）
    const { data: activeRows, error: activeErr } = await fetchAllSupabaseRows<ReservationItem>(
      (from, to) => {
        let q = supabase
          .from("reservations")
          .select("*")
          .eq("is_voided", false)
          .gt("remaining_qty", 0)
          .order("due_date", { ascending: true })
          .order("created_at", { ascending: false });
        if (moNoFilter) q = q.eq("mo_no", moNoFilter);
        return q.range(from, to);
      }
    );
    if (activeErr) throw new Error(activeErr.message);

    let historicalRows: ReservationItem[] = [];
    if (!activeOnly) {
      let histQuery = supabase
        .from("reservations")
        .select("*")
        .order("due_date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(300);
      if (!includeVoided) {
        histQuery = histQuery.eq("is_voided", false).lte("remaining_qty", 0);
      } else {
        histQuery = histQuery.or("remaining_qty.lte.0,is_voided.eq.true");
      }
      if (moNoFilter) histQuery = histQuery.eq("mo_no", moNoFilter);
      const { data: histData, error: histErr } = await histQuery;
      if (histErr) throw histErr;
      historicalRows = (histData ?? []) as ReservationItem[];
    }

    const rowMap = new Map<string, ReservationItem>();
    for (const r of [...activeRows, ...historicalRows]) {
      rowMap.set(r.id, r);
    }
    const rows = Array.from(rowMap.values());
    const skus = Array.from(new Set(rows.map((r) => r.sku)));
    const specMap = new Map<string, { spec_summary: string; unit: string }>();
    const onHandBySkuSite = new Map<string, number>();
    const reservedBySkuSite = new Map<string, number>();

    if (skus.length > 0) {
      const [catsRes, balRes, activeResAll] = await Promise.all([
        supabase.from("product_catalog").select("sku, spec_summary, unit").in("sku", skus),
        supabase
          .from("inventory_balances")
          .select("sku, site_code, on_hand_qty")
          .in("sku", skus),
        supabase
          .from("reservations")
          .select("sku, site_code, remaining_qty")
          .in("sku", skus)
          .eq("is_voided", false)
          .gt("remaining_qty", 0),
      ]);

      for (const c of catsRes.data ?? []) {
        specMap.set(c.sku, { spec_summary: c.spec_summary, unit: c.unit });
      }
      for (const b of balRes.data ?? []) {
        const k = `${b.sku}__${b.site_code}`;
        onHandBySkuSite.set(k, (onHandBySkuSite.get(k) ?? 0) + (b.on_hand_qty ?? 0));
      }
      for (const ar of activeResAll.data ?? []) {
        const k = `${ar.sku}__${ar.site_code}`;
        reservedBySkuSite.set(k, (reservedBySkuSite.get(k) ?? 0) + (ar.remaining_qty ?? 0));
      }
    }

    const enriched = rows.map((r) => {
      const k = `${r.sku}__${r.site_code}`;
      const onHand = onHandBySkuSite.get(k) ?? 0;
      const totalRes = reservedBySkuSite.get(k) ?? 0;
      return {
        ...r,
        mo_no: r.mo_no || "",
        sales_order_no: r.sales_order_no || "",
        spec_summary: specMap.get(r.sku)?.spec_summary || "",
        unit: specMap.get(r.sku)?.unit || "支",
        site_on_hand_qty: onHand,
        site_available_qty: onHand - totalRes,
      };
    });

    return NextResponse.json({ items: enriched });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取預扣單失敗", items: [] },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_reserve),
    "您的帳號無新增客戶預扣權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      sku?: string;
      qty?: number;
      items?: Array<{ sku: string; qty: number; site_code?: SiteCode }>;
      site_code?: SiteCode;
      customer_project?: string;
      mo_no?: string;
      sales_order_no?: string;
      due_date?: string;
      note?: string;
      created_by?: string;
      idempotency_key?: string;
    };

    const defaultSite = (body.site_code || "").trim().toUpperCase();
    const customer = (body.customer_project || "").trim();
    const moNo = (body.mo_no || "").trim();
    const salesOrderNo = (body.sales_order_no || "").trim();
    const dueDate = (body.due_date || "").trim();
    const baseNote = (body.note || "").trim();
    const createdBy = auth.session.display_name;
    const baseKey = body.idempotency_key?.trim() || null;

    const supabase = getSupabaseServerClient();
    const { allActive: validSites } = await getActiveSiteSets(supabase);

    const lineItems: Array<{ sku: string; qty: number; site_code: SiteCode }> =
      Array.isArray(body.items) && body.items.length > 0
        ? body.items
            .map((i) => ({
              sku: String(i.sku || "").trim(),
              qty: Number(i.qty),
              site_code: (i.site_code || defaultSite || "").trim().toUpperCase() as SiteCode,
            }))
            .filter(
              (i) => i.sku && Number.isInteger(i.qty) && i.qty > 0 && validSites.has(i.site_code)
            )
        : body.sku &&
          Number.isInteger(Number(body.qty)) &&
          Number(body.qty) > 0 &&
          validSites.has(defaultSite)
        ? [{ sku: body.sku.trim(), qty: Number(body.qty), site_code: defaultSite }]
        : [];

    if (lineItems.length === 0 || !customer || !dueDate) {
      return NextResponse.json({ error: "請填寫客戶名稱、有效廠區、出貨日與至少一項產品" }, { status: 400 });
    }

    // 若預扣項目含線槽組合套件（A/A-），自動展開為槽體(B/B-)＋蓋板(C)單體預扣，確保實體庫存帳務統一
    const bomMap = await getBomMap(
      supabase,
      lineItems.map((l) => l.sku)
    );
    const expandedLines: Array<{ sku: string; qty: number; site_code: SiteCode; note: string }> = [];
    for (const line of lineItems) {
      const comps = bomMap.get(line.sku);
      if (comps && comps.length > 0) {
        const kitTag = `由套件 ${line.sku} 展開`;
        const mergedNote = baseNote ? `${kitTag}｜${baseNote}` : kitTag;
        for (const c of comps) {
          expandedLines.push({
            sku: c.child_sku,
            qty: line.qty * c.qty_per_unit,
            site_code: line.site_code,
            note: mergedNote,
          });
        }
      } else {
        expandedLines.push({
          sku: line.sku,
          qty: line.qty,
          site_code: line.site_code,
          note: baseNote,
        });
      }
    }

    const rowsWithMo = expandedLines.map((line, idx) => ({
      sku: line.sku,
      site_code: line.site_code,
      stock_condition: "成品",
      color_code: "無",
      customer_project: customer,
      mo_no: moNo,
      sales_order_no: salesOrderNo,
      original_qty: line.qty,
      remaining_qty: line.qty,
      due_date: dueDate,
      note: line.note,
      status: "進行中",
      created_by: createdBy,
      idempotency_key: baseKey ? `${baseKey}_${idx}` : null,
    }));

    const firstTry = await supabase.from("reservations").insert(rowsWithMo).select();

    if (firstTry.error) {
      // 若尚未執行 003 migration（尚無 mo_no 欄位），自動改存到備註並順利寫入
      if (
        firstTry.error.message.includes("mo_no") ||
        firstTry.error.message.includes("sales_order_no")
      ) {
        const extraTags = [moNo ? `製單:${moNo}` : "", salesOrderNo ? `銷貨:${salesOrderNo}` : ""]
          .filter(Boolean)
          .join("｜");
        const fallbackNote = extraTags
          ? `${extraTags}${baseNote ? `｜${baseNote}` : ""}`
          : baseNote;
        const rowsFallback = expandedLines.map((line, idx) => ({
          sku: line.sku,
          site_code: line.site_code,
          stock_condition: "成品",
          color_code: "無",
          customer_project: customer,
          original_qty: line.qty,
          remaining_qty: line.qty,
          due_date: dueDate,
          note: extraTags ? `${extraTags}${line.note ? `｜${line.note}` : ""}` : line.note,
          status: "進行中",
          created_by: createdBy,
          idempotency_key: baseKey ? `${baseKey}_${idx}` : null,
        }));
        const fbRes = await supabase.from("reservations").insert(rowsFallback).select();
        if (fbRes.error) {
          return NextResponse.json({ error: fbRes.error.message }, { status: 500 });
        }
        return NextResponse.json({ ok: true, items: fbRes.data ?? [] });
      }
      return NextResponse.json({ error: firstTry.error.message }, { status: 500 });
    }

    return NextResponse.json({ ok: true, items: firstTry.data ?? [] });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "建立預扣單失敗" },
      { status: 500 }
    );
  }
}
