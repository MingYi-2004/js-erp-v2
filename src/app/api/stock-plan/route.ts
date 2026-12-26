import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { getActiveSiteSets, requireStaff, requireStaffPerm } from "@/lib/serverAuth";
import { recordAuditLogsBatch } from "@/lib/auditLog";
import {
  DEFAULT_SITES,
  isDefaultJs1Product,
  resolveJs1SiteCode,
  siteSupportsLine,
  type ProductionLineType,
  type SiteItem,
  type StockReplenishRuleItem,
} from "@/types/erp";

function getTaiwanYm(): { currentYm: string; todayIso: string } {
  const tw = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const y = tw.getUTCFullYear();
  const m = String(tw.getUTCMonth() + 1).padStart(2, "0");
  const d = String(tw.getUTCDate()).padStart(2, "0");
  return { currentYm: `${y}-${m}`, todayIso: `${y}-${m}-${d}` };
}

function inferLineType(nature?: string | null, spec?: string | null): ProductionLineType {
  const hay = `${nature || ""} ${spec || ""}`;
  if (nature === "線架" || hay.includes("線架")) return "線架";
  if (nature === "燈槽" || hay.includes("燈槽")) return "燈槽";
  return "線槽";
}

function pickFactory(
  preferred: string,
  line: ProductionLineType,
  factories: SiteItem[],
  forceJs1Default = false
): string {
  const pref = preferred.trim().toUpperCase();
  if (pref && factories.some((f) => f.code === pref)) return pref;
  if (forceJs1Default) {
    const js1 = resolveJs1SiteCode(factories);
    if (js1) return js1;
  }
  const matched = factories.find((f) => siteSupportsLine(f, line));
  return matched?.code || factories[0]?.code || "JS1";
}

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  const { currentYm, todayIso } = getTaiwanYm();
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [], currentYm, todayIso });
  }

  const { searchParams } = new URL(req.url);
  const skuParam = (searchParams.get("sku") || "").trim();

  try {
    const supabase = getSupabaseServerClient();

    if (skuParam) {
      const { data, error } = await supabase
        .from("stock_replenish_rules")
        .select("*")
        .eq("sku", skuParam)
        .maybeSingle();

      if (error) {
        if (error.message.includes("stock_replenish_rules")) {
          return NextResponse.json({ rule: null, migrationRequired: true });
        }
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      return NextResponse.json({ rule: data ?? null, currentYm, todayIso });
    }

    const [rulesRes, sitesRes] = await Promise.all([
      supabase
        .from("stock_replenish_rules")
        .select("*")
        .order("updated_at", { ascending: false }),
      supabase
        .from("sites")
        .select("*")
        .eq("is_active", true)
        .order("sort_order", { ascending: true }),
    ]);

    if (rulesRes.error) {
      if (rulesRes.error.message.includes("stock_replenish_rules")) {
        return NextResponse.json({
          items: [],
          currentYm,
          todayIso,
          migrationRequired: true,
        });
      }
      return NextResponse.json({ error: rulesRes.error.message }, { status: 500 });
    }

    const activeFactories: SiteItem[] = (
      (sitesRes.data && sitesRes.data.length > 0 ? (sitesRes.data as SiteItem[]) : DEFAULT_SITES)
    ).filter((s) => s.is_active && s.site_type === "factory");

    const rows = (rulesRes.data ?? []) as StockReplenishRuleItem[];
    const skus = Array.from(new Set(rows.map((r) => r.sku).filter(Boolean)));

    const catMap = new Map<
      string,
      { spec_summary: string; nature: string; attribute: string; material: string; unit: string }
    >();
    const siteQtyMap = new Map<string, Record<string, number>>();
    const totalOnHandMap = new Map<string, number>();
    const safetyMap = new Map<string, number>();
    const reservedMap = new Map<string, number>();
    const inProdMap = new Map<string, number>();

    if (skus.length > 0) {
      const [catRes, balRes, resvRes, schedRes] = await Promise.all([
        supabase
          .from("product_catalog")
          .select("sku, spec_summary, nature, attribute, material, unit")
          .in("sku", skus),
        supabase
          .from("inventory_balances")
          .select("sku, site_code, on_hand_qty, safety_stock")
          .in("sku", skus),
        supabase
          .from("reservations")
          .select("sku, site_code, remaining_qty")
          .in("sku", skus)
          .eq("is_voided", false)
          .gt("remaining_qty", 0),
        supabase
          .from("production_schedules")
          .select("sku, main_qty, part_qty")
          .in("sku", skus)
          .eq("is_voided", false)
          .neq("status", "已完成"),
      ]);

      for (const c of catRes.data ?? []) {
        catMap.set(c.sku, {
          spec_summary: c.spec_summary || c.sku,
          nature: c.nature || "",
          attribute: c.attribute || "",
          material: c.material || "",
          unit: c.unit || "支",
        });
      }

      for (const b of balRes.data ?? []) {
        const cur = siteQtyMap.get(b.sku) || {};
        const qty = Number(b.on_hand_qty ?? 0);
        cur[b.site_code] = (cur[b.site_code] ?? 0) + qty;
        siteQtyMap.set(b.sku, cur);
        totalOnHandMap.set(b.sku, (totalOnHandMap.get(b.sku) ?? 0) + qty);
        safetyMap.set(b.sku, Math.max(safetyMap.get(b.sku) ?? 0, Number(b.safety_stock ?? 0)));
      }

      const siteResMap = new Map<string, Record<string, number>>();
      for (const rv of resvRes.data ?? []) {
        const rem = Number(rv.remaining_qty ?? 0);
        reservedMap.set(rv.sku, (reservedMap.get(rv.sku) ?? 0) + rem);
        if (rv.site_code) {
          const cur = siteResMap.get(rv.sku) || {};
          cur[rv.site_code] = (cur[rv.site_code] ?? 0) + rem;
          siteResMap.set(rv.sku, cur);
        }
      }

      for (const sc of schedRes.data ?? []) {
        const q = Number(sc.main_qty ?? 0) + Number(sc.part_qty ?? 0);
        inProdMap.set(sc.sku, (inProdMap.get(sc.sku) ?? 0) + q);
      }

      const enriched: StockReplenishRuleItem[] = rows.map((r) => {
        const cat = catMap.get(r.sku);
        const totalOnHand = totalOnHandMap.get(r.sku) ?? 0;
        const reservedQty = reservedMap.get(r.sku) ?? 0;
        const availableQty = totalOnHand - reservedQty;
        const inProductionQty = inProdMap.get(r.sku) ?? 0;
        const rawSites = siteQtyMap.get(r.sku) || {};
        const rawSiteRes = siteResMap.get(r.sku) || {};
        const siteAvailable: Record<string, number> = {};
        const sKeys = new Set<string>([
          "JS1",
          "JSH",
          "W3",
          ...Object.keys(rawSites),
          ...Object.keys(rawSiteRes),
        ]);
        for (const sc of sKeys) {
          siteAvailable[sc] = (rawSites[sc] ?? 0) - (rawSiteRes[sc] ?? 0);
        }
        const effectiveQty =
          r.override_ym === currentYm && r.month_override_qty && r.month_override_qty > 0
            ? r.month_override_qty
            : r.default_qty;
        const line = inferLineType(cat?.nature, cat?.spec_summary);
        return {
          ...r,
          spec_summary: cat?.spec_summary || r.sku,
          nature: cat?.nature || "",
          attribute: cat?.attribute || "",
          unit: cat?.unit || "支",
          site_quantities: rawSites,
          site_available_quantities: siteAvailable,
          total_on_hand: totalOnHand,
          reserved_qty: reservedQty,
          available_qty: availableQty,
          safety_stock: safetyMap.get(r.sku) ?? 0,
          in_production_qty: inProductionQty,
          effective_qty: effectiveQty,
          suggested_factory: pickFactory(
            r.preferred_factory || "",
            line,
            activeFactories,
            isDefaultJs1Product({
              nature: cat?.nature,
              attribute: cat?.attribute,
              material: cat?.material,
              spec_summary: cat?.spec_summary,
            })
          ),
        };
      });

      return NextResponse.json({
        items: enriched,
        currentYm,
        todayIso,
        migrationRequired: false,
      });
    }

    return NextResponse.json({
      items: [],
      currentYm,
      todayIso,
      migrationRequired: false,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取備庫排程清單失敗", items: [] },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_stock_plan || s.can_schedule),
    "您的帳號無備庫排程權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      sku?: string;
      default_qty?: number;
      preferred_factory?: string;
      note?: string;
      is_active?: boolean;
    };

    const sku = (body.sku || "").trim();
    const defaultQty = Math.floor(Number(body.default_qty || 0));
    if (!sku || defaultQty <= 0) {
      return NextResponse.json({ error: "請選擇料號並輸入大於 0 的基準補產量" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const { data: cat } = await supabase
      .from("product_catalog")
      .select("sku, nature, attribute")
      .eq("sku", sku)
      .maybeSingle();

    if (!cat) {
      return NextResponse.json({ error: `找不到產品編號「${sku}」` }, { status: 404 });
    }
    if (cat.attribute === "配件" || cat.nature === "配件") {
      return NextResponse.json(
        { error: "配件類請於「協力廠下訂 → 定期下訂」設定，備庫排程僅限自製主體與彎頭" },
        { status: 400 }
      );
    }

    const { data, error } = await supabase
      .from("stock_replenish_rules")
      .upsert(
        {
          sku,
          default_qty: defaultQty,
          preferred_factory: (body.preferred_factory || "").trim().toUpperCase(),
          note: (body.note || "").trim(),
          is_active: body.is_active !== false,
          created_by: auth.session.display_name,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "sku" }
      )
      .select()
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, rule: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "儲存備庫項目失敗" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_stock_plan || s.can_schedule),
    "您的帳號無備庫排程權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      action?: "submit_batch" | "update";
      id?: string;
      default_qty?: number;
      month_override_qty?: number | null;
      override_ym?: string;
      preferred_factory?: string;
      note?: string;
      is_active?: boolean;
      ship_date?: string;
      items?: Array<{
        rule_id: string;
        sku: string;
        qty: number;
        factory_code: string;
        note?: string;
      }>;
    };

    const supabase = getSupabaseServerClient();
    const { currentYm, todayIso } = getTaiwanYm();

    // 批次送入生產排程（標記「廠內備庫」＋ 補單製作 restock，組長完工自動入庫結單）
    if (body.action === "submit_batch") {
      const reqItems = Array.isArray(body.items) ? body.items : [];
      const valid = reqItems
        .map((it) => ({
          rule_id: String(it.rule_id || ""),
          sku: String(it.sku || "").trim(),
          qty: Math.floor(Number(it.qty || 0)),
          factory_code: String(it.factory_code || "").trim().toUpperCase(),
          note: String(it.note || "").trim(),
        }))
        .filter((it) => it.sku && it.qty > 0);

      if (valid.length === 0) {
        return NextResponse.json({ error: "請勾選至少一項欲補產的品項" }, { status: 400 });
      }

      const shipDate = (body.ship_date || "").trim() || todayIso;
      const { factories: validFactories } = await getActiveSiteSets(supabase);
      const fallbackFactory = Array.from(validFactories)[0] || "JS1";

      const skus = Array.from(new Set(valid.map((v) => v.sku)));
      const { data: catRows } = await supabase
        .from("product_catalog")
        .select("sku, attribute, spec_summary")
        .in("sku", skus);
      const catMap = new Map<string, { attribute: string; spec_summary: string }>();
      for (const c of catRows ?? []) {
        catMap.set(c.sku, { attribute: c.attribute || "", spec_summary: c.spec_summary || c.sku });
      }

      const batchKey = `stockplan_${Date.now()}`;
      const insertRows = valid.map((it, idx) => {
        const spec = catMap.get(it.sku)?.spec_summary || it.sku;
        const fac = validFactories.has(it.factory_code) ? it.factory_code : fallbackFactory;
        const specNote = it.note ? `${spec}｜備庫排程：${it.note}` : `${spec}｜備庫排程`;
        return {
          factory_code: fac,
          ship_date: shipDate,
          customer_name: "廠內備庫",
          shanghua_mo_no: "",
          main_qty: it.qty,
          part_qty: 0,
          spec_note: specNote,
          delivery_method: "補單製作",
          order_purpose: "restock",
          shipping_status: "pending_prod",
          sku: it.sku,
          status: "待排",
          created_by: auth.session.display_name,
          idempotency_key: `${batchKey}_${idx}`,
        };
      });

      const { data: created, error } = await supabase
        .from("production_schedules")
        .insert(insertRows)
        .select();

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      const ruleIds = valid.map((v) => v.rule_id).filter(Boolean);
      if (ruleIds.length > 0) {
        await supabase
          .from("stock_replenish_rules")
          .update({ last_scheduled_at: new Date().toISOString() })
          .in("id", ruleIds);
      }

      if (Array.isArray(created) && created.length > 0) {
        await recordAuditLogsBatch(
          supabase,
          created.map((row) => ({
            ref_type: "schedule" as const,
            ref_id: String(row.id),
            action_label: "備庫排程下單",
            detail_text: `${row.factory_code} · 預交 ${row.ship_date} · 數量 ${(row.main_qty ?? 0) + (row.part_qty ?? 0)}`,
            operator_name: auth.session.display_name,
          }))
        );
      }

      return NextResponse.json({
        ok: true,
        createdCount: created?.length ?? 0,
        items: created ?? [],
      });
    }

    if (!body.id) {
      return NextResponse.json({ error: "缺少規則 ID" }, { status: 400 });
    }

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (typeof body.default_qty === "number" && body.default_qty > 0) {
      patch.default_qty = Math.floor(body.default_qty);
    }
    if (body.month_override_qty !== undefined) {
      patch.month_override_qty =
        body.month_override_qty && body.month_override_qty > 0
          ? Math.floor(body.month_override_qty)
          : null;
      patch.override_ym = body.override_ym ?? (patch.month_override_qty ? currentYm : "");
    }
    if (body.preferred_factory !== undefined) {
      patch.preferred_factory = String(body.preferred_factory || "").trim().toUpperCase();
    }
    if (body.note !== undefined) {
      patch.note = String(body.note || "").trim();
    }
    if (body.is_active !== undefined) {
      patch.is_active = Boolean(body.is_active);
    }

    const { data, error } = await supabase
      .from("stock_replenish_rules")
      .update(patch)
      .eq("id", body.id)
      .select()
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, rule: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新備庫排程失敗" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_stock_plan || s.can_schedule),
    "您的帳號無備庫排程權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  const { searchParams } = new URL(req.url);
  const id = (searchParams.get("id") || "").trim();
  if (!id) return NextResponse.json({ error: "缺少 ID" }, { status: 400 });

  const supabase = getSupabaseServerClient();
  const { error } = await supabase.from("stock_replenish_rules").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
