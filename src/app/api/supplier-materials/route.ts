import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  canSessionViewTab,
  getActiveSiteSets,
  requireAnySession,
  requireStaffPerm,
} from "@/lib/serverAuth";
import { getTaiwanCompactDate, getTaiwanDateIso } from "@/lib/taiwanTime";
import { recordAuditLog, recordAuditLogsBatch } from "@/lib/auditLog";
import type { MaterialPickupLineItem, SupplierMaterialPickupItem } from "@/types/erp";

type StoredPickupLine = MaterialPickupLineItem & {
  deducted_condition?: string;
  deducted_color?: string;
};

function extractSeqByPrefix(no: string, prefixRe: RegExp): number {
  const m = prefixRe.exec((no || "").trim());
  if (!m) return 0;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) ? n : 0;
}

function isMissingTableError(msg: string): boolean {
  return (
    msg.includes("supplier_material_pickups") &&
    (msg.includes("does not exist") || msg.includes("schema cache"))
  );
}

export async function GET(req: NextRequest) {
  const auth = await requireAnySession(req);
  if (!auth.ok) return auth.response;
  const session = auth.session;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ items: [], migrationRequired: false });
  }

  const isSupplier = session.kind === "supplier";
  if (
    !isSupplier &&
    !session.is_admin &&
    !canSessionViewTab(session, "suppliers") &&
    !session.can_order_supplier &&
    !session.can_prepare_material
  ) {
    return NextResponse.json({ error: "無權限檢視待載原料", items: [] }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const requestedSupplier = (searchParams.get("supplier") || "").trim();
  const includeVoided = searchParams.get("includeVoided") === "true";
  const supplier = isSupplier
    ? (session.supplier_name || session.display_name || "").trim()
    : requestedSupplier;

  try {
    const supabase = getSupabaseServerClient();
    let q = supabase
      .from("supplier_material_pickups")
      .select("*")
      .order("due_date", { ascending: true })
      .order("created_at", { ascending: false })
      .limit(400);

    if (supplier) q = q.eq("supplier_name", supplier);
    if (!includeVoided || isSupplier) q = q.eq("is_voided", false);

    const [pickupRes, sitesRes] = await Promise.all([
      q,
      supabase
        .from("sites")
        .select("code, name, site_type, color_theme, sort_order, is_active, production_lines, is_default_accessory")
        .eq("is_active", true)
        .order("sort_order", { ascending: true }),
    ]);

    const { data, error } = pickupRes;
    if (error) {
      if (isMissingTableError(error.message)) {
        return NextResponse.json({
          items: [],
          sites: sitesRes.data ?? [],
          migrationRequired: true,
        });
      }
      return NextResponse.json({ error: error.message, items: [] }, { status: 500 });
    }

    const items: SupplierMaterialPickupItem[] = (data ?? []).map((row) => ({
      ...(row as SupplierMaterialPickupItem),
      items: Array.isArray(row.items) ? (row.items as MaterialPickupLineItem[]) : [],
      internal_note: isSupplier ? "" : String(row.internal_note || ""),
    }));

    return NextResponse.json({
      items,
      sites: sitesRes.data ?? [],
      migrationRequired: false,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取待載原料失敗", items: [] },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => s.can_order_supplier,
    "您的帳號無協力廠下訂／建立待載原料權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      supplier_name?: string;
      site_code?: string;
      due_date?: string;
      po_due_date?: string;
      po_order_type?: "一般庫存下訂" | "急件下訂";
      note?: string;
      internal_note?: string;
      idempotency_key?: string;
      items?: Array<{
        sku?: string;
        is_sheet?: boolean;
        cut_w?: number | null;
        cut_l?: number | null;
        qty?: number;
        deduct_stock?: boolean;
        target_sku?: string;
        target_qty?: number | null;
      }>;
    };

    const supplierName = (body.supplier_name || "").trim();
    const siteCode = (body.site_code || "").trim().toUpperCase();
    const dueDate = (body.due_date || "").trim();
    const poDueDate = (body.po_due_date || "").trim() || dueDate;
    const poOrderType = body.po_order_type === "急件下訂" ? "急件下訂" : "一般庫存下訂";
    const note = (body.note || "").trim();
    const internalNote = (body.internal_note || "").trim();
    const idempotencyKey = body.idempotency_key?.trim() || null;

    if (!supplierName || !siteCode || !dueDate) {
      return NextResponse.json({ error: "請填寫協力廠、廠區與預計備料日" }, { status: 400 });
    }

    const rawItems = Array.isArray(body.items) ? body.items : [];
    const validRawItems = rawItems
      .map((it) => {
        const sku = String(it.sku || "").trim();
        const isSheet = Boolean(it.is_sheet);
        const qty = Number(it.qty);
        const cutW = isSheet && it.cut_w !== undefined && it.cut_w !== null ? Number(it.cut_w) : null;
        const cutL = isSheet && it.cut_l !== undefined && it.cut_l !== null ? Number(it.cut_l) : null;
        const targetSku = String(it.target_sku || "").trim();
        const targetQty =
          targetSku && it.target_qty !== undefined && it.target_qty !== null
            ? Number(it.target_qty)
            : null;
        return {
          sku,
          is_sheet: isSheet,
          cut_w: cutW,
          cut_l: cutL,
          qty,
          deduct_stock: !isSheet && Boolean(it.deduct_stock),
          target_sku: targetSku,
          target_qty: targetQty,
        };
      })
      .filter((it) => it.sku && Number.isInteger(it.qty) && it.qty > 0);

    if (validRawItems.length === 0) {
      return NextResponse.json({ error: "請至少加入一項待載原料與有效數量" }, { status: 400 });
    }

    for (const it of validRawItems) {
      if (it.is_sheet) {
        if (!it.cut_w || it.cut_w <= 0 || !it.cut_l || it.cut_l <= 0) {
          return NextResponse.json(
            { error: `板料「${it.sku}」請填寫有效的寬度 (W) 與長度 (L)` },
            { status: 400 }
          );
        }
      }
      if (it.target_sku && (!it.target_qty || !Number.isInteger(it.target_qty) || it.target_qty <= 0)) {
        return NextResponse.json(
          { error: `對應成品「${it.target_sku}」請輸入大於 0 的整數數量` },
          { status: 400 }
        );
      }
    }

    const supabase = getSupabaseServerClient();
    const { allActive: validSites } = await getActiveSiteSets(supabase);
    if (!validSites.has(siteCode)) {
      return NextResponse.json({ error: `廠區「${siteCode}」無效或未啟用` }, { status: 400 });
    }

    const { data: sup } = await supabase
      .from("suppliers")
      .select("id, name")
      .eq("name", supplierName)
      .maybeSingle();
    if (!sup) {
      return NextResponse.json({ error: `找不到協力廠「${supplierName}」` }, { status: 400 });
    }

    if (idempotencyKey) {
      const { data: existingDup } = await supabase
        .from("supplier_material_pickups")
        .select("*")
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();
      if (existingDup) {
        return NextResponse.json({ ok: true, deduplicated: true, item: existingDup });
      }
    }

    // 查詢原料與對應成品型錄資訊
    const allSkus = Array.from(
      new Set([
        ...validRawItems.map((i) => i.sku),
        ...validRawItems.map((i) => i.target_sku).filter(Boolean),
      ])
    );
    const catMap = new Map<string, { spec_summary: string; unit: string }>();
    if (allSkus.length > 0) {
      const { data: cats } = await supabase
        .from("product_catalog")
        .select("sku, spec_summary, unit")
        .in("sku", allSkus);
      for (const c of cats ?? []) {
        catMap.set(c.sku, { spec_summary: c.spec_summary || "", unit: c.unit || "支" });
      }
    }

    const compactDate = getTaiwanCompactDate();
    const taiwanToday = getTaiwanDateIso();
    const mpPrefix = `MP${compactDate}`;
    const mpSeqRe = new RegExp(`^MP-?${compactDate}-(\\d+)`, "i");

    // 先取得本次待載原料單號
    const { data: todayMps, error: mpCheckErr } = await supabase
      .from("supplier_material_pickups")
      .select("pickup_no")
      .like("pickup_no", `${mpPrefix}%`)
      .order("pickup_no", { ascending: false })
      .limit(30);

    if (mpCheckErr && isMissingTableError(mpCheckErr.message)) {
      return NextResponse.json(
        { error: "請先至 Supabase SQL Editor 執行 023_supplier_material_pickups.sql" },
        { status: 400 }
      );
    }

    let maxMpSeq = 0;
    for (const r of todayMps ?? []) {
      const s = extractSeqByPrefix(String(r.pickup_no || ""), mpSeqRe);
      if (s > maxMpSeq) maxMpSeq = s;
    }

    // 先嘗試建立待載原料紀錄（若併發衝突重試最多 4 次）
    const enrichedLines: StoredPickupLine[] = validRawItems.map((it) => {
      const matCat = catMap.get(it.sku);
      const tgtCat = it.target_sku ? catMap.get(it.target_sku) : undefined;
      return {
        sku: it.sku,
        spec_summary: matCat?.spec_summary || it.sku,
        unit: matCat?.unit || (it.is_sheet ? "片" : "支"),
        is_sheet: it.is_sheet,
        cut_w: it.cut_w,
        cut_l: it.cut_l,
        qty: it.qty,
        deduct_stock: it.deduct_stock,
        stock_deducted: false,
        ...(it.target_sku && it.target_qty
          ? {
              target_sku: it.target_sku,
              target_spec: tgtCat?.spec_summary || it.target_sku,
              target_unit: tgtCat?.unit || "支",
              target_qty: it.target_qty,
            }
          : {}),
      };
    });

    let createdPickup: SupplierMaterialPickupItem | null = null;
    let lastInsertErr: { message: string; code?: string } | null = null;

    for (let attempt = 0; attempt < 4; attempt++) {
      const pickupNo = `${mpPrefix}-${String(maxMpSeq + 1 + attempt).padStart(3, "0")}`;
      const { data: ins, error: insErr } = await supabase
        .from("supplier_material_pickups")
        .insert({
          pickup_no: pickupNo,
          supplier_id: sup.id,
          supplier_name: supplierName,
          site_code: siteCode,
          due_date: dueDate,
          status: "備料中",
          items: enrichedLines,
          linked_po_no: "",
          note,
          internal_note: internalNote,
          created_by: auth.session.display_name,
          idempotency_key: idempotencyKey,
        })
        .select("*")
        .single();

      if (!insErr && ins) {
        createdPickup = ins as SupplierMaterialPickupItem;
        break;
      }
      lastInsertErr = insErr;
      if (insErr?.code === "23505" && insErr.message.includes("pickup_no")) {
        continue;
      }
      break;
    }

    if (!createdPickup) {
      return NextResponse.json(
        { error: lastInsertErr?.message || "建立待載原料單失敗" },
        { status: 500 }
      );
    }

    // 連動自動建立「進行中訂單」（所有填寫對應產品編號與數量的明細）
    const targetLinesWithIdx = enrichedLines
      .map((line, idx) => ({ line, idx }))
      .filter((x) => Boolean(x.line.target_sku) && (x.line.target_qty ?? 0) > 0);

    let linkedPoBaseNo = "";
    const createdPos: Array<{ id: string; po_no: string; sku: string; ordered_qty: number }> = [];

    if (targetLinesWithIdx.length > 0) {
      const poPrefix = `PO${compactDate}`;
      const poSeqRe = new RegExp(`^PO-?${compactDate}-(\\d+)`, "i");
      const effectivePoKey = `mp_po_${createdPickup.id}`;
      const poSupplierNote = [
        `對應待載原料 ${createdPickup.pickup_no}（${siteCode}）`,
        note,
      ]
        .filter(Boolean)
        .join("｜");

      let insertedPos: Array<Record<string, unknown>> | null = null;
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
        let maxPoSeq = 0;
        for (const r of [...(todayPosA ?? []), ...(todayPosB ?? [])]) {
          const s = extractSeqByPrefix(String(r.po_no || ""), poSeqRe);
          if (s > maxPoSeq) maxPoSeq = s;
        }
        const batchBaseNo = `${poPrefix}-${String(maxPoSeq + 1 + attempt).padStart(3, "0")}`;
        const poRows = targetLinesWithIdx.map(({ line }, poIdx) => ({
          po_no:
            targetLinesWithIdx.length > 1 ? `${batchBaseNo}-${poIdx + 1}` : batchBaseNo,
          supplier_id: sup.id,
          supplier_name: supplierName,
          sku: line.target_sku!,
          order_type: poOrderType,
          ordered_qty: line.target_qty!,
          received_qty: 0,
          order_date: taiwanToday,
          due_date: poDueDate,
          supplier_note: poSupplierNote,
          internal_note: internalNote,
          created_by: auth.session.display_name,
          idempotency_key: `${effectivePoKey}_${poIdx}`,
        }));

        const { data: poIns, error: poErr } = await supabase
          .from("purchase_orders")
          .insert(poRows)
          .select("id, po_no, sku, ordered_qty");

        if (!poErr && poIns) {
          insertedPos = poIns as Array<Record<string, unknown>>;
          linkedPoBaseNo = batchBaseNo;
          break;
        }
        if (poErr?.code === "23505" && poErr.message.includes("po_no")) {
          continue;
        }
        break;
      }

      if (insertedPos && insertedPos.length > 0) {
        const updatedLines = [...enrichedLines];
        targetLinesWithIdx.forEach(({ idx }, poIdx) => {
          const poRow = insertedPos![poIdx];
          if (poRow) {
            updatedLines[idx] = {
              ...updatedLines[idx],
              linked_po_id: String(poRow.id),
              linked_po_no: String(poRow.po_no),
            };
            createdPos.push({
              id: String(poRow.id),
              po_no: String(poRow.po_no),
              sku: String(poRow.sku),
              ordered_qty: Number(poRow.ordered_qty),
            });
          }
        });

        const { data: patchedPickup } = await supabase
          .from("supplier_material_pickups")
          .update({
            items: updatedLines,
            linked_po_no: linkedPoBaseNo,
            updated_at: new Date().toISOString(),
          })
          .eq("id", createdPickup.id)
          .select("*")
          .single();

        if (patchedPickup) {
          createdPickup = patchedPickup as SupplierMaterialPickupItem;
        }

        await recordAuditLogsBatch(
          supabase,
          createdPos.map((po) => ({
            ref_type: "po" as const,
            ref_id: po.id,
            action_label: "待載原料連動下訂",
            detail_text: `${po.po_no}｜${supplierName}｜${po.sku} × ${po.ordered_qty}（交期 ${poDueDate}・由待載原料 ${createdPickup!.pickup_no} 連動建立）`,
            operator_name: auth.session.display_name,
          }))
        );
      }
    }

    await recordAuditLog(supabase, {
      ref_type: "po",
      ref_id: createdPickup.id,
      action_label: "建立待載原料",
      detail_text: `${createdPickup.pickup_no}｜${supplierName}｜${siteCode}（備料日 ${dueDate}・共 ${enrichedLines.length} 項${
        linkedPoBaseNo ? `・連動訂單 ${linkedPoBaseNo}` : ""
      }）`,
      operator_name: auth.session.display_name,
    });

    return NextResponse.json({
      ok: true,
      item: createdPickup,
      linkedPoNo: linkedPoBaseNo,
      createdPoCount: createdPos.length,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "建立待載原料失敗" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAnySession(req);
  if (!auth.ok) return auth.response;
  const session = auth.session;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      id?: string;
      action?:
        | "mark_ready"
        | "revert_to_preparing"
        | "mark_picked_up"
        | "revert_to_ready"
        | "void";
      void_reason?: string;
    };

    const id = (body.id || "").trim();
    const action = body.action;
    if (!id || !action) {
      return NextResponse.json({ error: "缺少待載原料單 ID 或操作動作" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const { data: row, error: fetchErr } = await supabase
      .from("supplier_material_pickups")
      .select("*")
      .eq("id", id)
      .maybeSingle();

    if (fetchErr || !row) {
      return NextResponse.json({ error: "找不到該筆待載原料單" }, { status: 404 });
    }

    const pickup = row as SupplierMaterialPickupItem;
    const isSupplier = session.kind === "supplier";
    const actorName = session.display_name;

    if (isSupplier && pickup.supplier_name !== (session.supplier_name || "")) {
      return NextResponse.json({ error: "無權限操作其他協力廠的待載原料單" }, { status: 403 });
    }

    if (pickup.is_voided) {
      return NextResponse.json({ error: "該待載原料單已作廢，無法變更狀態" }, { status: 400 });
    }

    const canStaffPrepare =
      !isSupplier && (session.is_admin || Boolean(session.can_prepare_material));
    const canConfirmPickup = isSupplier
      ? Boolean(session.can_confirm_material_pickup)
      : session.is_admin || Boolean(session.can_prepare_material) || Boolean(session.can_order_supplier);
    const canVoid = !isSupplier && (session.is_admin || Boolean(session.can_void_docs));

    const nowIso = new Date().toISOString();
    const storedLines: StoredPickupLine[] = Array.isArray(pickup.items)
      ? (pickup.items as StoredPickupLine[])
      : [];

    if (action === "mark_ready") {
      if (!canStaffPrepare) {
        return NextResponse.json({ error: "您的帳號無「待載原料備料完成」操作權限" }, { status: 403 });
      }
      if (pickup.status !== "備料中") {
        return NextResponse.json({ error: `目前狀態為「${pickup.status}」，無法標記備料完成` }, { status: 409 });
      }
      const { data: updated, error: updErr } = await supabase
        .from("supplier_material_pickups")
        .update({
          status: "已備妥待載",
          prepared_at: nowIso,
          prepared_by: actorName,
          updated_at: nowIso,
        })
        .eq("id", id)
        .eq("status", "備料中")
        .eq("is_voided", false)
        .select("*")
        .maybeSingle();
      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });
      if (!updated) {
        return NextResponse.json({ error: "狀態已被其他操作更新，請重新整理" }, { status: 409 });
      }

      await recordAuditLog(supabase, {
        ref_type: "po",
        ref_id: id,
        action_label: "待載原料備料完成",
        detail_text: `${pickup.pickup_no}｜${pickup.supplier_name}（${pickup.site_code}）：狀態由「備料中」更新為「已備妥待載」`,
        operator_name: actorName,
      });
      return NextResponse.json({ ok: true, item: updated });
    }

    if (action === "revert_to_preparing") {
      if (!canStaffPrepare) {
        return NextResponse.json({ error: "您的帳號無「待載原料退回備料中」權限" }, { status: 403 });
      }
      if (pickup.status !== "已備妥待載") {
        return NextResponse.json({ error: `目前狀態為「${pickup.status}」，無法退回備料中` }, { status: 409 });
      }
      const { data: updated, error: updErr } = await supabase
        .from("supplier_material_pickups")
        .update({
          status: "備料中",
          prepared_at: null,
          prepared_by: null,
          updated_at: nowIso,
        })
        .eq("id", id)
        .eq("status", "已備妥待載")
        .eq("is_voided", false)
        .select("*")
        .maybeSingle();
      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });
      if (!updated) {
        return NextResponse.json({ error: "狀態已被其他操作更新，請重新整理" }, { status: 409 });
      }

      await recordAuditLog(supabase, {
        ref_type: "po",
        ref_id: id,
        action_label: "待載原料退回備料中",
        detail_text: `${pickup.pickup_no}｜${pickup.supplier_name}（${pickup.site_code}）：由「已備妥待載」退回「備料中」`,
        operator_name: actorName,
      });
      return NextResponse.json({ ok: true, item: updated });
    }

    if (action === "mark_picked_up") {
      if (!canConfirmPickup) {
        return NextResponse.json({ error: "您的帳號無「確認已載走結案」權限" }, { status: 403 });
      }
      if (pickup.status !== "已備妥待載") {
        return NextResponse.json({ error: `目前狀態為「${pickup.status}」，須先備妥才可載走結案` }, { status: 409 });
      }

      // CAS 原子樂觀鎖：先搶占「已備妥待載 → 已載走結案」狀態，徹底杜絕雙人同時按或連點重複扣庫存
      const { data: claimed, error: claimErr } = await supabase
        .from("supplier_material_pickups")
        .update({
          status: "已載走結案",
          picked_up_at: nowIso,
          picked_up_by: actorName,
          updated_at: nowIso,
        })
        .eq("id", id)
        .eq("status", "已備妥待載")
        .eq("is_voided", false)
        .select("*")
        .maybeSingle();
      if (claimErr) return NextResponse.json({ error: claimErr.message }, { status: 500 });
      if (!claimed) {
        return NextResponse.json(
          { error: "此待載原料單已由他人完成結案或狀態已變更，請重新整理" },
          { status: 409 }
        );
      }

      // 針對勾選扣庫存的非板料原料／另件，執行原子扣除廠房庫存並記錄異動（失敗時自動回補已扣項目並還原狀態）
      const nextLines: StoredPickupLine[] = [];
      const deductedDone: Array<{ sku: string; qty: number; cond: string; color: string; idx: number }> = [];
      const deductedLogs: string[] = [];
      for (let idx = 0; idx < storedLines.length; idx++) {
        const line = { ...storedLines[idx] };
        if (!line.is_sheet && line.deduct_stock && !line.stock_deducted) {
          const { data: balRows } = await supabase
            .from("inventory_balances")
            .select("stock_condition, color_code, on_hand_qty")
            .eq("sku", line.sku)
            .eq("site_code", pickup.site_code)
            .order("on_hand_qty", { ascending: false })
            .limit(5);
          const pickedBal =
            (balRows ?? []).find((b) => Number(b.on_hand_qty || 0) > 0) ?? (balRows ?? [])[0];
          const cond = String(pickedBal?.stock_condition || "成品");
          const color = String(pickedBal?.color_code || "無");

          const rpcRes = await supabase.rpc("exec_stock_movement", {
            p_sku: line.sku,
            p_site_code: pickup.site_code,
            p_action: "出貨",
            p_delta_qty: -Math.abs(line.qty),
            p_operator_name: actorName,
            p_stock_condition: cond,
            p_color_code: color,
            p_ref_type: "MANUAL",
            p_ref_id: pickup.id,
            p_note: `待載原料載走扣帳（${pickup.pickup_no} · ${pickup.supplier_name}）`,
            p_idempotency_key: `mp_deduct_${pickup.id}_${idx}_${nowIso}`,
          });
          if (rpcRes.error) {
            for (const prevDone of deductedDone) {
              await supabase.rpc("exec_stock_movement", {
                p_sku: prevDone.sku,
                p_site_code: pickup.site_code,
                p_action: "入庫",
                p_delta_qty: Math.abs(prevDone.qty),
                p_operator_name: actorName,
                p_stock_condition: prevDone.cond,
                p_color_code: prevDone.color,
                p_ref_type: "MANUAL",
                p_ref_id: pickup.id,
                p_note: `待載原料扣帳失敗自動回補（${pickup.pickup_no}）`,
                p_idempotency_key: `mp_deduct_rb_${pickup.id}_${prevDone.idx}_${nowIso}`,
              });
            }
            await supabase
              .from("supplier_material_pickups")
              .update({
                status: "已備妥待載",
                picked_up_at: null,
                picked_up_by: null,
                updated_at: new Date().toISOString(),
              })
              .eq("id", id);
            return NextResponse.json(
              { error: `扣除「${line.sku}」庫存失敗（已自動回滾）：${rpcRes.error.message}` },
              { status: 500 }
            );
          }
          line.stock_deducted = true;
          line.deducted_condition = cond;
          line.deducted_color = color;
          deductedDone.push({ sku: line.sku, qty: line.qty, cond, color, idx });
          deductedLogs.push(`${line.sku} -${line.qty} ${line.unit}`);
        }
        nextLines.push(line);
      }

      const { data: updated, error: updErr } = await supabase
        .from("supplier_material_pickups")
        .update({
          items: nextLines,
          updated_at: nowIso,
        })
        .eq("id", id)
        .select("*")
        .single();
      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

      await recordAuditLog(supabase, {
        ref_type: deductedLogs.length > 0 ? "inventory" : "po",
        ref_id: id,
        action_label: "待載原料已載走結案",
        detail_text: `${pickup.pickup_no}｜${pickup.supplier_name}（${pickup.site_code}）：確認已載走結案${
          deductedLogs.length > 0 ? `｜自動扣庫存：${deductedLogs.join("、")}` : ""
        }`,
        operator_name: actorName,
      });

      const safeItem = isSupplier ? { ...updated, internal_note: "" } : updated;
      return NextResponse.json({ ok: true, item: safeItem, stockChanged: deductedLogs.length > 0 });
    }

    if (action === "revert_to_ready") {
      if (!canConfirmPickup) {
        return NextResponse.json({ error: "您的帳號無「退回已備妥待載」權限" }, { status: 403 });
      }
      if (pickup.status !== "已載走結案") {
        return NextResponse.json({ error: `目前狀態為「${pickup.status}」，無法退回待載狀態` }, { status: 409 });
      }

      // CAS 原子樂觀鎖：先搶占「已載走結案 → 已備妥待載」，杜絕併發退回重複補庫存
      const { data: claimed, error: claimErr } = await supabase
        .from("supplier_material_pickups")
        .update({
          status: "已備妥待載",
          picked_up_at: null,
          picked_up_by: null,
          updated_at: nowIso,
        })
        .eq("id", id)
        .eq("status", "已載走結案")
        .eq("is_voided", false)
        .select("*")
        .maybeSingle();
      if (claimErr) return NextResponse.json({ error: claimErr.message }, { status: 500 });
      if (!claimed) {
        return NextResponse.json(
          { error: "此單已被他人退回或狀態已變更，請重新整理" },
          { status: 409 }
        );
      }

      // 若原先載走結案時有扣除庫存，退回時自動原量回補（失敗時自動還原已補項目與結案狀態）
      const nextLines: StoredPickupLine[] = [];
      const restoredDone: Array<{ sku: string; qty: number; cond: string; color: string; idx: number }> = [];
      const restoredLogs: string[] = [];
      for (let idx = 0; idx < storedLines.length; idx++) {
        const line = { ...storedLines[idx] };
        if (line.stock_deducted) {
          const cond = line.deducted_condition || "成品";
          const color = line.deducted_color || "無";
          const rpcRes = await supabase.rpc("exec_stock_movement", {
            p_sku: line.sku,
            p_site_code: pickup.site_code,
            p_action: "入庫",
            p_delta_qty: Math.abs(line.qty),
            p_operator_name: actorName,
            p_stock_condition: cond,
            p_color_code: color,
            p_ref_type: "MANUAL",
            p_ref_id: pickup.id,
            p_note: `待載原料退回上一步回補（${pickup.pickup_no} · ${pickup.supplier_name}）`,
            p_idempotency_key: `mp_restore_${pickup.id}_${idx}_${nowIso}`,
          });
          if (rpcRes.error) {
            for (const prevDone of restoredDone) {
              await supabase.rpc("exec_stock_movement", {
                p_sku: prevDone.sku,
                p_site_code: pickup.site_code,
                p_action: "出貨",
                p_delta_qty: -Math.abs(prevDone.qty),
                p_operator_name: actorName,
                p_stock_condition: prevDone.cond,
                p_color_code: prevDone.color,
                p_ref_type: "MANUAL",
                p_ref_id: pickup.id,
                p_note: `待載原料退回失敗自動還原（${pickup.pickup_no}）`,
                p_idempotency_key: `mp_restore_rb_${pickup.id}_${prevDone.idx}_${nowIso}`,
              });
            }
            await supabase
              .from("supplier_material_pickups")
              .update({
                status: "已載走結案",
                picked_up_at: pickup.picked_up_at,
                picked_up_by: pickup.picked_up_by,
                updated_at: new Date().toISOString(),
              })
              .eq("id", id);
            return NextResponse.json(
              { error: `回補「${line.sku}」庫存失敗（已自動還原）：${rpcRes.error.message}` },
              { status: 500 }
            );
          }
          line.stock_deducted = false;
          restoredDone.push({ sku: line.sku, qty: line.qty, cond, color, idx });
          restoredLogs.push(`${line.sku} +${line.qty} ${line.unit}`);
        }
        nextLines.push(line);
      }

      const { data: updated, error: updErr } = await supabase
        .from("supplier_material_pickups")
        .update({
          items: nextLines,
          updated_at: nowIso,
        })
        .eq("id", id)
        .select("*")
        .single();
      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

      await recordAuditLog(supabase, {
        ref_type: restoredLogs.length > 0 ? "inventory" : "po",
        ref_id: id,
        action_label: "待載原料退回待載",
        detail_text: `${pickup.pickup_no}｜${pickup.supplier_name}（${pickup.site_code}）：由「已載走結案」退回「已備妥待載」${
          restoredLogs.length > 0 ? `｜自動回補庫存：${restoredLogs.join("、")}` : ""
        }`,
        operator_name: actorName,
      });

      const safeItem = isSupplier ? { ...updated, internal_note: "" } : updated;
      return NextResponse.json({ ok: true, item: safeItem, stockChanged: restoredLogs.length > 0 });
    }

    if (action === "void") {
      if (!canVoid) {
        return NextResponse.json({ error: "您的帳號無作廢單據權限" }, { status: 403 });
      }
      if (pickup.status === "已載走結案") {
        return NextResponse.json({ error: "已載走結案的單據不可直接作廢，請先退回上一步" }, { status: 400 });
      }
      const reason = (body.void_reason || "").trim() || "管理端作廢";
      const { data: updated, error: updErr } = await supabase
        .from("supplier_material_pickups")
        .update({
          is_voided: true,
          voided_at: nowIso,
          voided_by: actorName,
          void_reason: reason,
          updated_at: nowIso,
        })
        .eq("id", id)
        .select("*")
        .single();
      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

      await recordAuditLog(supabase, {
        ref_type: "po",
        ref_id: id,
        action_label: "作廢待載原料",
        detail_text: `${pickup.pickup_no}｜${pickup.supplier_name}｜作廢原因：${reason}`,
        operator_name: actorName,
      });
      return NextResponse.json({ ok: true, item: updated });
    }

    return NextResponse.json({ error: "不支援的操作動作" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新待載原料狀態失敗" },
      { status: 500 }
    );
  }
}
