import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { fetchAllSupabaseRows, requireStaff, requireStaffPerm } from "@/lib/serverAuth";
import { buildCustomInventoryDedupKey } from "@/lib/stocktakeNote";
import { recordAuditLog } from "@/lib/auditLog";
import type { CustomInventoryItem } from "@/types/erp";

function isMissingTableErr(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const msg = (err.message || "").toLowerCase();
  return (
    err.code === "42P01" ||
    err.code === "PGRST205" ||
    msg.includes("does not exist") ||
    msg.includes("schema cache")
  );
}

function sanitizeSiteQuantities(raw: Record<string, unknown> | null | undefined): {
  siteQuantities: Record<string, number>;
  totalQty: number;
} {
  const siteQuantities: Record<string, number> = {};
  let totalQty = 0;
  for (const [k, v] of Object.entries(raw ?? {})) {
    const code = k.trim().toUpperCase();
    if (!code) continue;
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    const clamped = Math.max(0, Math.round(n));
    siteQuantities[code] = clamped;
    totalQty += clamped;
  }
  return { siteQuantities, totalQty };
}

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [], tableReady: true });
  }

  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") || "").trim().toLowerCase();
  const siteFilter = (searchParams.get("site") || "").trim().toUpperCase();
  const baseSku = (searchParams.get("baseSku") || "").trim();
  const includeZero = searchParams.get("includeZero") === "true";

  try {
    const supabase = getSupabaseServerClient();
    const res = await fetchAllSupabaseRows<CustomInventoryItem>((from, to) => {
      let query = supabase
        .from("custom_inventory_items")
        .select("*")
        .order("item_kind", { ascending: true })
        .order("base_sku", { ascending: true })
        .order("spec_summary", { ascending: true })
        .range(from, to);
      if (baseSku) {
        query = query.eq("base_sku", baseSku);
      }
      if (!includeZero) {
        query = query.gt("total_qty", 0);
      }
      return query;
    });

    if (res.error) {
      if (isMissingTableErr(res.error)) {
        return NextResponse.json({ items: [], tableReady: false });
      }
      return NextResponse.json({ error: res.error.message }, { status: 500 });
    }

    let list = (res.data ?? []) as CustomInventoryItem[];

    if (siteFilter) {
      list = list.filter((it) => Number(it.site_quantities?.[siteFilter] ?? 0) > 0);
    }

    if (q) {
      const tokens = q.split(/\s+/).filter(Boolean);
      list = list.filter((it) => {
        const hay = `${it.base_sku} ${it.spec_summary} ${it.remark_label} ${it.nature} ${it.attribute} ${it.note}`.toLowerCase();
        return tokens.every((t) => hay.includes(t));
      });
    }

    return NextResponse.json({ items: list, tableReady: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取客製／特殊品庫存失敗" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_stock_tx),
    "您無庫存異動權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      item_kind?: "remark_variant" | "unlisted";
      base_sku?: string;
      spec_summary?: string;
      remark_label?: string;
      nature?: string;
      attribute?: string;
      unit?: string;
      site_quantities?: Record<string, number>;
      note?: string;
    };

    const itemKind: "remark_variant" | "unlisted" =
      body.item_kind === "remark_variant" ? "remark_variant" : "unlisted";
    const baseSku = itemKind === "remark_variant" ? (body.base_sku || "").trim() : "";
    let specSummary = (body.spec_summary || "").trim();
    let nature = (body.nature || "").trim();
    let attribute = (body.attribute || "").trim();
    let unit = (body.unit || "只").trim() || "只";

    const supabase = getSupabaseServerClient();

    if (itemKind === "remark_variant") {
      if (!baseSku) {
        return NextResponse.json({ error: "特殊規格品必須關聯原產品編號" }, { status: 400 });
      }
      if (!(body.remark_label || "").trim()) {
        return NextResponse.json({ error: "請填寫特殊規格備註（如 3.0t、3孔）" }, { status: 400 });
      }
      if (!specSummary) {
        const { data: cat } = await supabase
          .from("product_catalog")
          .select("spec_summary, nature, attribute, unit")
          .eq("sku", baseSku)
          .maybeSingle();
        if (cat) {
          specSummary = String(cat.spec_summary || baseSku);
          nature = nature || String(cat.nature || "");
          attribute = attribute || String(cat.attribute || "");
          unit = (body.unit || cat.unit || "只").trim() || "只";
        } else {
          specSummary = baseSku;
        }
      }
    } else if (!specSummary) {
      return NextResponse.json({ error: "請填寫客製／臨時新品品名與規格" }, { status: 400 });
    }

    const { dedupKey, remarkLabel, remarkKey } = buildCustomInventoryDedupKey({
      itemKind,
      baseSku,
      specSummary,
      remarkLabel: body.remark_label,
    });
    const { siteQuantities, totalQty } = sanitizeSiteQuantities(body.site_quantities);
    const note = (body.note || "").trim();
    const actor = auth.session.display_name;

    // 若同 dedup_key 已存在，直接累加廠區數量避免衝突
    const { data: existing, error: existErr } = await supabase
      .from("custom_inventory_items")
      .select("*")
      .eq("dedup_key", dedupKey)
      .maybeSingle();

    if (existErr) {
      if (isMissingTableErr(existErr)) {
        return NextResponse.json(
          { error: "資料庫尚未建立客製／特殊品庫存表，請先執行 021_custom_inventory_items.sql" },
          { status: 503 }
        );
      }
      return NextResponse.json({ error: existErr.message }, { status: 500 });
    }

    if (existing) {
      const prev = existing as CustomInventoryItem;
      const merged: Record<string, number> = { ...(prev.site_quantities ?? {}) };
      for (const [sc, qv] of Object.entries(siteQuantities)) {
        merged[sc] = Math.max(0, (merged[sc] ?? 0) + qv);
      }
      const next = sanitizeSiteQuantities(merged);
      const { data: updated, error: upErr } = await supabase
        .from("custom_inventory_items")
        .update({
          site_quantities: next.siteQuantities,
          total_qty: next.totalQty,
          unit,
          note: note || prev.note,
          updated_by: actor,
          updated_at: new Date().toISOString(),
        })
        .eq("id", prev.id)
        .select("*")
        .single();
      if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

      await recordAuditLog(supabase, {
        ref_type: "inventory",
        ref_id: prev.id,
        action_label: "客製／特殊品補入庫存",
        detail_text: `${specSummary}${remarkLabel ? ` [${remarkLabel}]` : ""}：${prev.total_qty} → ${next.totalQty} ${unit}`,
        operator_name: actor,
      });

      return NextResponse.json({ ok: true, item: updated, merged: true });
    }

    const { data: inserted, error: insErr } = await supabase
      .from("custom_inventory_items")
      .insert({
        item_kind: itemKind,
        dedup_key: dedupKey,
        base_sku: baseSku,
        spec_summary: specSummary,
        remark_label: remarkLabel,
        remark_key: remarkKey,
        nature,
        attribute,
        unit,
        site_quantities: siteQuantities,
        total_qty: totalQty,
        note,
        updated_by: actor,
      })
      .select("*")
      .single();

    if (insErr) return NextResponse.json({ error: insErr.message }, { status: 500 });

    await recordAuditLog(supabase, {
      ref_type: "inventory",
      ref_id: (inserted as CustomInventoryItem).id,
      action_label: "新增客製／特殊品庫存",
      detail_text: `${baseSku ? `${baseSku} ` : ""}${specSummary}${
        remarkLabel ? ` [${remarkLabel}]` : ""
      }，共 ${totalQty} ${unit}`,
      operator_name: actor,
    });

    return NextResponse.json({ ok: true, item: inserted });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "新增客製／特殊品失敗" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_stock_tx),
    "您無庫存異動權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      id?: string;
      mode?: "delta" | "set";
      site_code?: string;
      delta_qty?: number;
      site_quantities?: Record<string, number>;
      spec_summary?: string;
      remark_label?: string;
      unit?: string;
      note?: string;
      reason?: string;
    };

    const id = (body.id || "").trim();
    if (!id) {
      return NextResponse.json({ error: "缺少項目 ID" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const { data: existing, error: fetchErr } = await supabase
      .from("custom_inventory_items")
      .select("*")
      .eq("id", id)
      .single();

    if (fetchErr || !existing) {
      return NextResponse.json({ error: "找不到該客製／特殊品庫存項目" }, { status: 404 });
    }

    const prev = existing as CustomInventoryItem;
    const actor = auth.session.display_name;
    const nextSpec =
      body.spec_summary !== undefined
        ? body.spec_summary.trim() || prev.spec_summary
        : prev.spec_summary;
    const nextRemarkRaw =
      body.remark_label !== undefined ? body.remark_label.trim() : prev.remark_label;
    if (prev.item_kind === "remark_variant" && !nextRemarkRaw) {
      return NextResponse.json({ error: "特殊規格品的備註標籤不可空白" }, { status: 400 });
    }
    const nextUnit =
      body.unit !== undefined ? body.unit.trim() || prev.unit : prev.unit;
    const nextNote = body.note !== undefined ? body.note.trim() : prev.note;

    const { dedupKey, remarkLabel, remarkKey } = buildCustomInventoryDedupKey({
      itemKind: prev.item_kind,
      baseSku: prev.base_sku,
      specSummary: nextSpec,
      remarkLabel: nextRemarkRaw,
    });

    let workingSites: Record<string, number> = { ...(prev.site_quantities ?? {}) };
    let actionLabel = "客製／特殊品庫存調整";

    if (body.mode === "delta") {
      const siteCode = (body.site_code || "").trim().toUpperCase();
      if (!siteCode) {
        return NextResponse.json({ error: "請選擇異動廠區" }, { status: 400 });
      }
      const delta = Math.round(Number(body.delta_qty ?? 0));
      if (!Number.isFinite(delta) || delta === 0) {
        return NextResponse.json({ error: "異動數量不可為 0" }, { status: 400 });
      }
      const beforeSite = Number(workingSites[siteCode] ?? 0);
      const afterSite = beforeSite + delta;
      if (afterSite < 0) {
        return NextResponse.json(
          { error: `${siteCode} 目前僅剩 ${beforeSite} ${nextUnit}，不足領出 ${Math.abs(delta)} ${nextUnit}` },
          { status: 400 }
        );
      }
      workingSites[siteCode] = afterSite;
      actionLabel = delta > 0 ? "客製／特殊品補入" : "客製／特殊品領出";
    } else if (body.site_quantities) {
      workingSites = { ...body.site_quantities };
    }

    const { siteQuantities, totalQty } = sanitizeSiteQuantities(workingSites);

    const { data: updated, error: upErr } = await supabase
      .from("custom_inventory_items")
      .update({
        dedup_key: dedupKey,
        spec_summary: nextSpec,
        remark_label: remarkLabel,
        remark_key: remarkKey,
        unit: nextUnit,
        site_quantities: siteQuantities,
        total_qty: totalQty,
        note: nextNote,
        updated_by: actor,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .select("*")
      .single();

    if (upErr) {
      if (upErr.code === "23505") {
        return NextResponse.json(
          { error: "已有相同品名／備註的客製庫存項目，請改用補入數量合併" },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: upErr.message }, { status: 500 });
    }

    const reasonText = (body.reason || "").trim();
    const siteDetail =
      body.mode === "delta" && body.site_code
        ? `（${body.site_code.toUpperCase()} ${Number(body.delta_qty) > 0 ? "+" : ""}${body.delta_qty}）`
        : "";
    await recordAuditLog(supabase, {
      ref_type: "inventory",
      ref_id: id,
      action_label: actionLabel,
      detail_text: `${prev.base_sku ? `${prev.base_sku} ` : ""}${nextSpec}${
        remarkLabel ? ` [${remarkLabel}]` : ""
      }${siteDetail}：總數 ${prev.total_qty} → ${totalQty} ${nextUnit}${
        reasonText ? `｜${reasonText}` : ""
      }`,
      operator_name: actor,
    });

    return NextResponse.json({ ok: true, item: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新客製／特殊品庫存失敗" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_stock_tx),
    "您無庫存異動權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const id = (searchParams.get("id") || "").trim();
    if (!id) {
      return NextResponse.json({ error: "缺少項目 ID" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const { data: existing } = await supabase
      .from("custom_inventory_items")
      .select("*")
      .eq("id", id)
      .maybeSingle();

    const { error: delErr } = await supabase
      .from("custom_inventory_items")
      .delete()
      .eq("id", id);

    if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 });

    if (existing) {
      const prev = existing as CustomInventoryItem;
      await recordAuditLog(supabase, {
        ref_type: "inventory",
        ref_id: id,
        action_label: "移除客製／特殊品庫存",
        detail_text: `移除 ${prev.base_sku ? `${prev.base_sku} ` : ""}${prev.spec_summary}${
          prev.remark_label ? ` [${prev.remark_label}]` : ""
        }（移除前總數 ${prev.total_qty} ${prev.unit}）`,
        operator_name: auth.session.display_name,
      });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "移除失敗" },
      { status: 500 }
    );
  }
}
