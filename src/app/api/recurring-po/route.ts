import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff, requireStaffPerm } from "@/lib/serverAuth";
import { getTaiwanCompactDate, getTaiwanDateIso, getTaiwanDateParts } from "@/lib/taiwanTime";
import { addDaysToIso, getEffectiveAutoPoDate } from "@/lib/autoPoSchedule";
import { recordAuditLog, recordAuditLogsBatch } from "@/lib/auditLog";
import type { RecurringPoRuleItem } from "@/types/erp";

function enrichRule(
  row: Record<string, unknown>,
  catMap: Map<string, { spec_summary: string; unit: string; nature: string; attribute: string }>,
  year: number,
  monthIndex: number,
  todayIso: string
): RecurringPoRuleItem {
  const sku = String(row.sku || "");
  const cat = catMap.get(sku);
  const dayOfMonth = Number(row.day_of_month) || 25;
  const eff = getEffectiveAutoPoDate(year, monthIndex, dayOfMonth);
  const defaultQty = Math.max(1, Number(row.default_qty) || 1);
  const overrideYm = String(row.override_ym || "");
  const monthOverrideQty =
    row.month_override_qty !== null && row.month_override_qty !== undefined
      ? Number(row.month_override_qty)
      : null;
  const effectiveQty =
    overrideYm === eff.ym && monthOverrideQty && monthOverrideQty > 0
      ? monthOverrideQty
      : defaultQty;
  const lastSubmittedYm = String(row.last_submitted_ym || "");
  const skipYm = String(row.skip_ym || "");
  const isActive = Boolean(row.is_active);
  const isSubmittedThisMonth = lastSubmittedYm === eff.ym;
  const isSkippedThisMonth = skipYm === eff.ym;
  const isDue = isActive && !isSubmittedThisMonth && !isSkippedThisMonth && todayIso >= eff.effectiveDate;

  return {
    id: String(row.id),
    sku,
    supplier_name: String(row.supplier_name || ""),
    default_qty: defaultQty,
    month_override_qty: monthOverrideQty,
    override_ym: overrideYm,
    skip_ym: skipYm,
    day_of_month: dayOfMonth,
    lead_days: Math.max(0, Number(row.lead_days) || 7),
    supplier_note: String(row.supplier_note || ""),
    internal_note: String(row.internal_note || ""),
    is_active: isActive,
    last_submitted_ym: lastSubmittedYm,
    created_by: String(row.created_by || ""),
    updated_at: String(row.updated_at || ""),
    spec_summary: cat?.spec_summary || sku,
    unit: cat?.unit || "支",
    nature: cat?.nature || "",
    attribute: cat?.attribute || "",
    effective_ym: eff.ym,
    nominal_date: eff.nominalDate,
    effective_date: eff.effectiveDate,
    shifted_earlier: eff.shiftedEarlier,
    shift_reason: eff.shiftReason,
    effective_qty: effectiveQty,
    is_due: isDue,
    is_submitted_this_month: isSubmittedThisMonth,
    is_skipped_this_month: isSkippedThisMonth,
  };
}

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [], dueCount: 0, migrationRequired: false });
  }

  const { searchParams } = new URL(req.url);
  const skuParam = (searchParams.get("sku") || "").trim();

  const tw = getTaiwanDateParts();
  const year = Number(tw.year);
  const monthIndex = Number(tw.month) - 1;
  const todayIso = getTaiwanDateIso();
  const currentYm = `${tw.year}-${tw.month}`;

  try {
    const supabase = getSupabaseServerClient();

    if (skuParam) {
      const { data, error } = await supabase
        .from("recurring_po_rules")
        .select("*")
        .eq("sku", skuParam)
        .maybeSingle();

      if (error) {
        return NextResponse.json({
          rule: null,
          currentYm,
          todayIso,
          migrationRequired: true,
        });
      }
      if (!data) {
        return NextResponse.json({ rule: null, currentYm, todayIso, migrationRequired: false });
      }
      const { data: cat } = await supabase
        .from("product_catalog")
        .select("sku, spec_summary, unit, nature, attribute")
        .eq("sku", skuParam)
        .maybeSingle();
      const catMap = new Map<
        string,
        { spec_summary: string; unit: string; nature: string; attribute: string }
      >();
      if (cat) {
        catMap.set(cat.sku, {
          spec_summary: cat.spec_summary || "",
          unit: cat.unit || "支",
          nature: cat.nature || "",
          attribute: cat.attribute || "",
        });
      }
      return NextResponse.json({
        rule: enrichRule(data as Record<string, unknown>, catMap, year, monthIndex, todayIso),
        currentYm,
        todayIso,
        migrationRequired: false,
      });
    }

    const { data, error } = await supabase
      .from("recurring_po_rules")
      .select("*")
      .order("day_of_month", { ascending: true })
      .order("supplier_name", { ascending: true })
      .order("sku", { ascending: true });

    if (error) {
      return NextResponse.json({
        items: [],
        dueCount: 0,
        currentYm,
        todayIso,
        migrationRequired: true,
      });
    }

    const rawRows = (data ?? []) as Array<Record<string, unknown>>;
    const skus = Array.from(new Set(rawRows.map((r) => String(r.sku || "")).filter(Boolean)));
    const catMap = new Map<
      string,
      { spec_summary: string; unit: string; nature: string; attribute: string }
    >();
    if (skus.length > 0) {
      const { data: cats } = await supabase
        .from("product_catalog")
        .select("sku, spec_summary, unit, nature, attribute")
        .in("sku", skus);
      for (const c of cats ?? []) {
        catMap.set(c.sku, {
          spec_summary: c.spec_summary || "",
          unit: c.unit || "支",
          nature: c.nature || "",
          attribute: c.attribute || "",
        });
      }
    }

    const items = rawRows.map((row) => enrichRule(row, catMap, year, monthIndex, todayIso));
    const dueCount = items.filter((i) => i.is_due).length;

    return NextResponse.json({
      items,
      dueCount,
      currentYm,
      todayIso,
      migrationRequired: false,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "讀取定期自動下訂失敗",
        items: [],
        dueCount: 0,
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => s.can_order_supplier,
    "您的帳號無協力廠下訂設定權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      sku?: string;
      supplier_name?: string;
      default_qty?: number;
      day_of_month?: number;
      lead_days?: number;
      supplier_note?: string;
      internal_note?: string;
      is_active?: boolean;
    };

    const sku = (body.sku || "").trim();
    const supplierName = (body.supplier_name || "").trim();
    const defaultQty = Math.floor(Number(body.default_qty || 0));
    const dayOfMonth = Math.max(1, Math.min(28, Math.floor(Number(body.day_of_month || 25))));
    const leadDays = Math.max(0, Math.min(90, Math.floor(Number(body.lead_days ?? 7))));

    if (!sku || !supplierName || defaultQty <= 0) {
      return NextResponse.json(
        { error: "請選擇產編、協力廠並填入大於 0 的預設數量" },
        { status: 400 }
      );
    }

    const supabase = getSupabaseServerClient();
    const { data, error } = await supabase
      .from("recurring_po_rules")
      .upsert(
        {
          sku,
          supplier_name: supplierName,
          default_qty: defaultQty,
          day_of_month: dayOfMonth,
          lead_days: leadDays,
          supplier_note: (body.supplier_note || "").trim(),
          internal_note: (body.internal_note || "").trim(),
          is_active: body.is_active !== false,
          created_by: auth.session.display_name,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "sku" }
      )
      .select()
      .single();

    if (error) {
      if (error.message.includes("recurring_po_rules")) {
        return NextResponse.json(
          { error: "請先於 Supabase SQL Editor 執行 012_transfer_perm_and_auto_po.sql" },
          { status: 400 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    await recordAuditLog(supabase, {
      ref_type: "system",
      ref_id: "recurring_po",
      action_label: "設定定期下訂",
      detail_text: `${sku}｜${supplierName}｜每月 ${dayOfMonth} 號（預設 ${defaultQty}）`,
      operator_name: auth.session.display_name,
    });

    return NextResponse.json({ ok: true, rule: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "儲存定期下訂失敗" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => s.can_order_supplier,
    "您的帳號無協力廠下訂操作權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      action?: "update" | "submit_batch";
      id?: string;
      supplier_name?: string;
      default_qty?: number;
      month_override_qty?: number | null;
      skip_this_month?: boolean;
      day_of_month?: number;
      lead_days?: number;
      supplier_note?: string;
      internal_note?: string;
      is_active?: boolean;
      items?: Array<{ id: string; qty?: number }>;
    };

    const supabase = getSupabaseServerClient();
    const tw = getTaiwanDateParts();
    const currentYm = `${tw.year}-${tw.month}`;
    const todayIso = getTaiwanDateIso();

    // 模式 B：一鍵確認送出本月定期正式協力廠訂單
    if (body.action === "submit_batch") {
      const reqItems = Array.isArray(body.items) ? body.items : [];
      if (reqItems.length === 0) {
        return NextResponse.json({ error: "請至少勾選一項定期下訂產品" }, { status: 400 });
      }

      const ids = reqItems.map((i) => i.id).filter(Boolean);
      const qtyOverrideMap = new Map<string, number>();
      for (const it of reqItems) {
        const q = Math.floor(Number(it.qty || 0));
        if (q > 0) qtyOverrideMap.set(it.id, q);
      }

      const [{ data: rules, error: rErr }, { data: supRows }] = await Promise.all([
        supabase.from("recurring_po_rules").select("*").in("id", ids),
        supabase.from("suppliers").select("id, name"),
      ]);
      if (rErr) return NextResponse.json({ error: rErr.message }, { status: 500 });

      const supIdByName = new Map<string, string>();
      for (const s of supRows ?? []) {
        supIdByName.set(String(s.name), String(s.id));
      }

      const compactDate = getTaiwanCompactDate();
      const prefix = `PO${compactDate}-`;
      const [{ data: lastRowsA }, { data: lastRowsB }] = await Promise.all([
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

      let seq = 0;
      const seqRe = new RegExp(`^PO-?${compactDate}-(\\d+)`, "i");
      for (const r of [...(lastRowsA ?? []), ...(lastRowsB ?? [])]) {
        const m = seqRe.exec(String(r.po_no || "").trim());
        if (m) {
          const parsed = Number.parseInt(m[1], 10);
          if (Number.isFinite(parsed) && parsed > seq) seq = parsed;
        }
      }

      const createdPos: Array<Record<string, unknown>> = [];
      const skippedSkus: string[] = [];

      // 先依「同一協力廠 ＋ 同一預計交期」分批，使同批次多品項共用同一主單號（POYYYYMMDD-001-1, -2...）
      interface PendingRuleEntry {
        rule: Record<string, unknown>;
        finalQty: number;
        idemKey: string;
        dueDate: string;
        supName: string;
      }
      const batchBuckets = new Map<string, PendingRuleEntry[]>();

      for (const rule of rules ?? []) {
        if (rule.last_submitted_ym === currentYm) {
          skippedSkus.push(String(rule.sku));
          continue;
        }
        const finalQty =
          qtyOverrideMap.get(String(rule.id)) ??
          (rule.override_ym === currentYm && rule.month_override_qty
            ? Number(rule.month_override_qty)
            : Number(rule.default_qty));
        if (!Number.isFinite(finalQty) || finalQty <= 0) continue;

        const idemKey = `auto_po_${currentYm}_${rule.sku}`;
        const { data: dup } = await supabase
          .from("purchase_orders")
          .select("id")
          .eq("idempotency_key", idemKey)
          .maybeSingle();
        if (dup) {
          skippedSkus.push(String(rule.sku));
          continue;
        }

        const dueDate = addDaysToIso(todayIso, Number(rule.lead_days) || 7);
        const supName = String(rule.supplier_name || "").trim();
        const bucketKey = `${supName}__${dueDate}`;
        const list = batchBuckets.get(bucketKey) ?? [];
        list.push({
          rule: rule as Record<string, unknown>,
          finalQty,
          idemKey,
          dueDate,
          supName,
        });
        batchBuckets.set(bucketKey, list);
      }

      // 先檢驗所有待送出規則對應之協力廠皆存在，避免寫入 supplier_id: null 造成整批失敗
      const missingSuppliers = Array.from(
        new Set(
          Array.from(batchBuckets.values())
            .flat()
            .map((e) => e.supName)
            .filter((name) => !name || !supIdByName.get(name))
        )
      );
      if (missingSuppliers.length > 0) {
        return NextResponse.json(
          {
            error: `協力廠「${missingSuppliers.join("、")}」不存在於協力廠主檔，請先至定期下訂規則更新協力廠名稱後再送出`,
          },
          { status: 400 }
        );
      }

      for (const entries of batchBuckets.values()) {
        let batchInserted = false;
        for (let attempt = 0; attempt < 5; attempt++) {
          seq += 1;
          const batchBaseNo = `${prefix}${String(seq).padStart(3, "0")}`;
          const rows = entries.map((e, idx) => ({
            po_no: entries.length > 1 ? `${batchBaseNo}-${idx + 1}` : batchBaseNo,
            supplier_id: supIdByName.get(e.supName)!,
            supplier_name: e.supName,
            sku: e.rule.sku,
            ordered_qty: e.finalQty,
            received_qty: 0,
            order_type: "一般庫存下訂",
            order_date: todayIso,
            due_date: e.dueDate,
            supplier_note: String(e.rule.supplier_note || "").trim() || `${currentYm} 每月例行備料`,
            internal_note: String(e.rule.internal_note || "").trim() || "由每月定期下訂確認送出",
            created_by: auth.session.display_name,
            idempotency_key: e.idemKey,
          }));

          const { data: poData, error: insErr } = await supabase
            .from("purchase_orders")
            .insert(rows)
            .select();

          if (!insErr && poData) {
            for (const row of poData) {
              createdPos.push(row as Record<string, unknown>);
            }
            for (const e of entries) {
              await supabase
                .from("recurring_po_rules")
                .update({
                  last_submitted_ym: currentYm,
                  month_override_qty: null,
                  override_ym: "",
                  skip_ym: "",
                  updated_at: new Date().toISOString(),
                })
                .eq("id", e.rule.id);
            }
            batchInserted = true;
            break;
          }
          if (insErr && insErr.code !== "23505") {
            return NextResponse.json({ error: insErr.message }, { status: 500 });
          }
        }
        if (!batchInserted) {
          return NextResponse.json({ error: "單號產生衝突，請重試" }, { status: 500 });
        }
      }

      if (createdPos.length > 0) {
        await recordAuditLogsBatch(supabase, [
          ...createdPos.map((po) => ({
            ref_type: "po" as const,
            ref_id: String(po.id),
            action_label: "定期下訂建立",
            detail_text: `${po.supplier_name} · ${po.sku} × ${po.ordered_qty} · 預交 ${po.due_date}`,
            operator_name: auth.session.display_name,
          })),
          {
            ref_type: "system" as const,
            ref_id: "recurring_po",
            action_label: "確認送出定期下訂",
            detail_text: `${currentYm} 共送出 ${createdPos.length} 張正式協力廠訂單`,
            operator_name: auth.session.display_name,
          },
        ]);
      }

      return NextResponse.json({
        ok: true,
        createdCount: createdPos.length,
        skippedCount: skippedSkus.length,
        items: createdPos,
      });
    }

    // 單筆規則更新（含大小月當月臨時數量調整、本月暫停一次）
    if (!body.id) {
      return NextResponse.json({ error: "缺少規則 ID" }, { status: 400 });
    }

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (body.supplier_name !== undefined && body.supplier_name.trim()) {
      patch.supplier_name = body.supplier_name.trim();
    }
    if (typeof body.default_qty === "number" && body.default_qty > 0) {
      patch.default_qty = Math.floor(body.default_qty);
    }
    if (body.month_override_qty !== undefined) {
      if (body.month_override_qty === null || body.month_override_qty <= 0) {
        patch.month_override_qty = null;
        patch.override_ym = "";
      } else {
        patch.month_override_qty = Math.floor(body.month_override_qty);
        patch.override_ym = currentYm;
      }
    }
    if (typeof body.skip_this_month === "boolean") {
      patch.skip_ym = body.skip_this_month ? currentYm : "";
    }
    if (typeof body.day_of_month === "number") {
      patch.day_of_month = Math.max(1, Math.min(28, Math.floor(body.day_of_month)));
    }
    if (typeof body.lead_days === "number") {
      patch.lead_days = Math.max(0, Math.min(90, Math.floor(body.lead_days)));
    }
    if (body.supplier_note !== undefined) patch.supplier_note = body.supplier_note.trim();
    if (body.internal_note !== undefined) patch.internal_note = body.internal_note.trim();
    if (typeof body.is_active === "boolean") patch.is_active = body.is_active;

    const { data, error } = await supabase
      .from("recurring_po_rules")
      .update(patch)
      .eq("id", body.id)
      .select()
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, rule: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新定期下訂失敗" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => s.can_order_supplier,
    "您的帳號無協力廠下訂操作權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as { id?: string };
    if (!body.id) return NextResponse.json({ error: "缺少規則 ID" }, { status: 400 });

    const supabase = getSupabaseServerClient();
    const { error } = await supabase.from("recurring_po_rules").delete().eq("id", body.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "刪除定期規則失敗" },
      { status: 500 }
    );
  }
}
