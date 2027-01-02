import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { fetchAllSupabaseRows, requireStaff, requireStaffPerm } from "@/lib/serverAuth";
import { buildCustomInventoryDedupKey } from "@/lib/stocktakeNote";
import { getBomComponents } from "@/lib/bom";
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
      mode?: "delta" | "set" | "reclassify" | "promote_standard";
      site_code?: string;
      delta_qty?: number;
      site_quantities?: Record<string, number>;
      item_kind?: "remark_variant" | "unlisted";
      base_sku?: string;
      target_sku?: string;
      merge_if_duplicate?: boolean;
      spec_summary?: string;
      remark_label?: string;
      nature?: string;
      attribute?: string;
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

    // 模式 A：轉正併入正式產編庫存（支援臨時新品／錯碼客製品直接寫入 inventory_balances，套件自動依 BOM 拆單體）
    if (body.mode === "promote_standard") {
      const targetSku = (body.target_sku || body.base_sku || "").trim();
      if (!targetSku) {
        return NextResponse.json({ error: "請先搜尋並點選要轉正併入的正式產品編號" }, { status: 400 });
      }

      const { data: targetCat, error: catErr } = await supabase
        .from("product_catalog")
        .select("sku, spec_summary, nature, attribute, unit, is_disabled")
        .eq("sku", targetSku)
        .maybeSingle();
      if (catErr) {
        return NextResponse.json({ error: catErr.message }, { status: 500 });
      }
      if (!targetCat || targetCat.is_disabled) {
        return NextResponse.json(
          { error: `找不到啟用中的正式產編「${targetSku}」，請先確認產編或至產編修正建立` },
          { status: 400 }
        );
      }

      const positiveSites = Object.entries(prev.site_quantities ?? {})
        .map(([sc, qv]) => [sc.trim().toUpperCase(), Math.max(0, Math.round(Number(qv) || 0))] as const)
        .filter(([sc, qv]) => Boolean(sc) && qv > 0);

      if (positiveSites.length === 0) {
        return NextResponse.json(
          { error: "此項目目前各廠區庫存皆為 0，無需轉入正式庫存（直接點「歸零移除」即可）" },
          { status: 400 }
        );
      }

      // 防錯帳：若選到 BOM 附蓋母套件 A，自動依 BOM 拆解至槽體＋蓋板單體
      const bomChildren = await getBomComponents(supabase, targetCat.sku);
      const targetComponents =
        bomChildren.length > 0
          ? bomChildren.map((c) => ({
              sku: c.child_sku,
              qtyPerUnit: Math.max(1, Number(c.qty_per_unit) || 1),
            }))
          : [{ sku: targetCat.sku, qtyPerUnit: 1 }];

      const reasonText = (body.reason || "").trim();
      const sourceLabel = `${prev.base_sku ? `${prev.base_sku} ` : ""}${prev.spec_summary}${
        prev.remark_label ? ` [${prev.remark_label}]` : ""
      }`;
      const moveTasks: Array<{ sku: string; site_code: string; qty: number }> = [];
      for (const [siteCode, qty] of positiveSites) {
        for (const comp of targetComponents) {
          moveTasks.push({
            sku: comp.sku,
            site_code: siteCode,
            qty: qty * comp.qtyPerUnit,
          });
        }
      }

      const movedEntries: Array<{ sku: string; site_code: string; qty: number }> = [];
      for (const task of moveTasks) {
        const rpcRes = await supabase.rpc("exec_stock_movement", {
          p_sku: task.sku,
          p_site_code: task.site_code,
          p_action: "入庫",
          p_delta_qty: task.qty,
          p_operator_name: actor,
          p_stock_condition: "成品",
          p_color_code: "無",
          p_ref_type: "MANUAL",
          p_ref_id: prev.id,
          p_note: `客製／臨時新品轉正併入正式庫存（原：${sourceLabel}${
            reasonText ? `｜${reasonText}` : ""
          }）`,
          p_idempotency_key: `custom_promote_${prev.id}_${task.site_code}_${task.sku}`,
        });
        if (rpcRes.error) {
          return NextResponse.json(
            {
              error: `寫入正式庫存失敗（${task.site_code} ${task.sku}）：${rpcRes.error.message}。原客製項目尚未移除，請稍後重試。`,
            },
            { status: 500 }
          );
        }
        movedEntries.push(task);
      }

      const { error: delErr } = await supabase
        .from("custom_inventory_items")
        .delete()
        .eq("id", prev.id);
      if (delErr) {
        return NextResponse.json(
          { error: `正式庫存已寫入，但移除原客製列失敗：${delErr.message}` },
          { status: 500 }
        );
      }

      const siteSummary = positiveSites.map(([sc, qv]) => `${sc} +${qv}`).join("、");
      const skuSummary =
        bomChildren.length > 0
          ? `${targetCat.sku}（BOM 拆單體：${targetComponents.map((c) => c.sku).join("＋")}）`
          : `${targetCat.sku}（${targetCat.spec_summary}）`;

      await recordAuditLog(supabase, {
        ref_type: "inventory",
        ref_id: prev.id,
        action_label: "客製／臨時新品轉正併入正式庫存",
        detail_text: `原「${sourceLabel}」轉正併入正式產編 ${skuSummary}：${siteSummary} ${
          targetCat.unit || prev.unit
        }${reasonText ? `｜${reasonText}` : ""}`,
        operator_name: actor,
      });

      return NextResponse.json({
        ok: true,
        promoted: true,
        target_sku: targetCat.sku,
        target_spec: targetCat.spec_summary,
        moved_entries: movedEntries,
      });
    }

    // 模式 B：修正品項身分／關聯產編／品名／備註（支援未建檔↔同編特殊規格互轉、更換產編、重複自動合併）
    if (body.mode === "reclassify") {
      const nextKind: "remark_variant" | "unlisted" =
        body.item_kind === "remark_variant" ? "remark_variant" : "unlisted";
      const nextBaseSku = nextKind === "remark_variant" ? (body.base_sku || "").trim() : "";
      let nextSpec = (body.spec_summary ?? "").trim();
      const nextRemarkRaw = (body.remark_label ?? "").trim();
      let nextNature = (body.nature ?? prev.nature ?? "").trim();
      let nextAttr = (body.attribute ?? prev.attribute ?? "").trim();
      let nextUnit = (body.unit ?? prev.unit ?? "只").trim() || "只";
      const nextNote = body.note !== undefined ? body.note.trim() : prev.note;

      if (nextKind === "remark_variant") {
        if (!nextBaseSku) {
          return NextResponse.json(
            { error: "請先搜尋並點選要關聯的正式產品編號" },
            { status: 400 }
          );
        }
        if (!nextRemarkRaw) {
          return NextResponse.json(
            {
              error:
                "同編特殊規格品必須填寫特殊備註（如 3.0t、14勾、毛料）；若要直接併入標準正式庫存，請切換至「轉正併入正式庫存」",
            },
            { status: 400 }
          );
        }
        const { data: cat, error: catErr } = await supabase
          .from("product_catalog")
          .select("sku, spec_summary, nature, attribute, unit, is_disabled")
          .eq("sku", nextBaseSku)
          .maybeSingle();
        if (catErr) {
          return NextResponse.json({ error: catErr.message }, { status: 500 });
        }
        if (!cat || cat.is_disabled) {
          return NextResponse.json(
            { error: `找不到啟用中的正式產編「${nextBaseSku}」，請從搜尋清單點選有效產編` },
            { status: 400 }
          );
        }
        if (!nextSpec) nextSpec = String(cat.spec_summary || cat.sku);
        nextNature = String(cat.nature || nextNature || "");
        nextAttr = String(cat.attribute || nextAttr || "");
        if (!body.unit?.trim() && cat.unit) nextUnit = String(cat.unit);
      } else {
        if (!nextSpec) {
          return NextResponse.json({ error: "請填寫客製／臨時新品品名與規格" }, { status: 400 });
        }
      }

      const { dedupKey, remarkLabel, remarkKey } = buildCustomInventoryDedupKey({
        itemKind: nextKind,
        baseSku: nextBaseSku,
        specSummary: nextSpec,
        remarkLabel: nextRemarkRaw,
      });

      // 檢查是否與另一筆既有的客製／特殊品衝突（不同 id 但同 dedup_key）
      const { data: duplicateRow } = await supabase
        .from("custom_inventory_items")
        .select("*")
        .eq("dedup_key", dedupKey)
        .neq("id", prev.id)
        .maybeSingle();

      const beforeLabel = `${prev.item_kind === "remark_variant" ? `[特殊規格] ${prev.base_sku} ` : "[客製未建檔] "}${
        prev.spec_summary
      }${prev.remark_label ? ` (${prev.remark_label})` : ""}`;
      const afterLabel = `${nextKind === "remark_variant" ? `[特殊規格] ${nextBaseSku} ` : "[客製未建檔] "}${
        nextSpec
      }${remarkLabel ? ` (${remarkLabel})` : ""}`;

      if (duplicateRow) {
        const dup = duplicateRow as CustomInventoryItem;
        if (!body.merge_if_duplicate) {
          return NextResponse.json(
            {
              error: `客製清單中已存在相同品項「${dup.base_sku ? `${dup.base_sku} ` : ""}${dup.spec_summary}${
                dup.remark_label ? ` [${dup.remark_label}]` : ""
              }」（現有總數 ${dup.total_qty} ${dup.unit}），可確認自動合併數量。`,
              duplicate_conflict: true,
              duplicate_item: {
                id: dup.id,
                base_sku: dup.base_sku,
                spec_summary: dup.spec_summary,
                remark_label: dup.remark_label,
                total_qty: dup.total_qty,
                unit: dup.unit,
              },
            },
            { status: 409 }
          );
        }

        // 合併各廠區數量至既有項目，並移除原項目
        const mergedSites: Record<string, number> = { ...(dup.site_quantities ?? {}) };
        for (const [sc, qv] of Object.entries(prev.site_quantities ?? {})) {
          const code = sc.trim().toUpperCase();
          if (!code) continue;
          mergedSites[code] = Math.max(0, (mergedSites[code] ?? 0) + Math.max(0, Number(qv) || 0));
        }
        const mergedSan = sanitizeSiteQuantities(mergedSites);
        const mergedNote = [dup.note, nextNote].filter(Boolean).join("｜");

        const { data: mergedItem, error: mergeErr } = await supabase
          .from("custom_inventory_items")
          .update({
            site_quantities: mergedSan.siteQuantities,
            total_qty: mergedSan.totalQty,
            unit: nextUnit || dup.unit,
            note: mergedNote,
            updated_by: actor,
            updated_at: new Date().toISOString(),
          })
          .eq("id", dup.id)
          .select("*")
          .single();

        if (mergeErr) {
          return NextResponse.json({ error: mergeErr.message }, { status: 500 });
        }

        const { error: delOldErr } = await supabase
          .from("custom_inventory_items")
          .delete()
          .eq("id", prev.id);
        if (delOldErr) {
          return NextResponse.json({ error: delOldErr.message }, { status: 500 });
        }

        await recordAuditLog(supabase, {
          ref_type: "inventory",
          ref_id: dup.id,
          action_label: "客製／特殊品修正產編並合併",
          detail_text: `${beforeLabel}（${prev.total_qty}）→ 合併至 ${afterLabel}（原 ${dup.total_qty} → 合併後 ${mergedSan.totalQty} ${nextUnit}）`,
          operator_name: actor,
        });

        return NextResponse.json({ ok: true, item: mergedItem, merged: true });
      }

      const { data: updated, error: upErr } = await supabase
        .from("custom_inventory_items")
        .update({
          item_kind: nextKind,
          dedup_key: dedupKey,
          base_sku: nextBaseSku,
          spec_summary: nextSpec,
          remark_label: remarkLabel,
          remark_key: remarkKey,
          nature: nextNature,
          attribute: nextAttr,
          unit: nextUnit,
          note: nextNote,
          updated_by: actor,
          updated_at: new Date().toISOString(),
        })
        .eq("id", prev.id)
        .select("*")
        .single();

      if (upErr) {
        return NextResponse.json({ error: upErr.message }, { status: 500 });
      }

      await recordAuditLog(supabase, {
        ref_type: "inventory",
        ref_id: prev.id,
        action_label: "修正客製／特殊品產編與品名",
        detail_text: `${beforeLabel} → ${afterLabel}（總數 ${prev.total_qty} ${nextUnit}）`,
        operator_name: actor,
      });

      return NextResponse.json({ ok: true, item: updated });
    }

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
