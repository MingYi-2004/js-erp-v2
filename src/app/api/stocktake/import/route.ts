import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";
import { getBomMap } from "@/lib/bom";
import { buildCustomInventoryDedupKey } from "@/lib/stocktakeNote";
import { isSheetCatalogItem, parseSheetSize } from "@/lib/sheetSize";
import { recordAuditLog } from "@/lib/auditLog";
import type {
  CustomInventoryItem,
  InventoryBalanceRow,
  StocktakeGroupItem,
} from "@/types/erp";

interface ImportRowInput {
  sku: string;
  color_code?: string;
  site_quantities: Record<string, number | null>;
}

function extractSheetSizeFromRemark(raw: string | null | undefined): string {
  const segs = (raw || "")
    .split(/[｜|；;]/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const seg of segs) {
    const parsed = parseSheetSize(seg);
    if (parsed) return parsed.label;
  }
  return "";
}

interface CustomImportRowInput {
  item_kind: "remark_variant" | "unlisted";
  base_sku?: string;
  spec_summary: string;
  remark_label?: string;
  nature?: string;
  attribute?: string;
  unit?: string;
  site_quantities: Record<string, number | null>;
  note?: string;
}

function isMissingCustomTableErr(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const msg = (err.message || "").toLowerCase();
  return (
    err.code === "42P01" ||
    err.code === "PGRST205" ||
    msg.includes("does not exist") ||
    msg.includes("schema cache")
  );
}

export async function POST(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  const userName = auth.session.display_name;
  const isAdmin = Boolean(auth.session.is_admin);
  const canApprove = Boolean(isAdmin || auth.session.can_approve_audit);

  try {
    const body = (await req.json()) as {
      mode?: "preview" | "apply";
      session_id?: string | null;
      import_token?: string | null;
      blank_policy?: "skip" | "zero";
      force_override_unconfirmed?: boolean;
      rows?: ImportRowInput[];
      custom_items?: CustomImportRowInput[];
    };

    const mode = body.mode === "apply" ? "apply" : "preview";
    const blankPolicy = body.blank_policy === "zero" ? "zero" : "skip";
    const inputRows = Array.isArray(body.rows) ? body.rows : [];
    const customInputRows = Array.isArray(body.custom_items) ? body.custom_items : [];
    const sessionId = (body.session_id || "").trim() || null;
    const importToken = (body.import_token || "").trim() || null;

    if (inputRows.length === 0 && customInputRows.length === 0) {
      return NextResponse.json({ error: "檔案中沒有可匯入的盤點列" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();

    // 確認批次狀態與組長審核狀態（供 preview 顯示警告與 apply 防呆閘門）
    let unconfirmedGroups: string[] = [];
    let isAssignedLeader = false;
    let sessionAlreadyApplied = false;
    if (sessionId) {
      const [{ data: sessRow }, { data: gData }] = await Promise.all([
        supabase
          .from("stocktake_sessions")
          .select("id, title, status")
          .eq("id", sessionId)
          .maybeSingle(),
        supabase
          .from("stocktake_groups")
          .select("*")
          .eq("session_id", sessionId),
      ]);
      sessionAlreadyApplied = sessRow?.status === "applied";
      const groups = (gData ?? []) as StocktakeGroupItem[];
      isAssignedLeader = groups.some((g) => g.leader_names?.includes(userName));
      unconfirmedGroups = groups
        .filter((g) => !g.is_confirmed)
        .map((g) => g.group_name);
    }

    if (!canApprove && !isAssignedLeader) {
      return NextResponse.json(
        { error: "僅管理者、具盤點審核權限者或指派組長可匯入併入庫存" },
        { status: 403 }
      );
    }

    // 1. 正式標準產編：僅精準查詢本次匯入涉及的產編與展開後 BOM 單體
    const inputSkus = Array.from(
      new Set(inputRows.map((r) => (r.sku || "").trim()).filter(Boolean))
    );
    const customBaseSkus = Array.from(
      new Set(
        customInputRows
          .filter((c) => c.item_kind === "remark_variant" && c.base_sku)
          .map((c) => (c.base_sku || "").trim())
          .filter(Boolean)
      )
    );
    const bomMap = inputSkus.length > 0 ? await getBomMap(supabase, inputSkus) : new Map();
    const neededSkuSet = new Set<string>([...inputSkus, ...customBaseSkus]);
    for (const children of bomMap.values()) {
      for (const c of children) {
        if (c.child_sku) neededSkuSet.add(c.child_sku);
      }
    }
    const neededSkus = Array.from(neededSkuSet);

    const catalogRows: Array<{
      sku: string;
      spec_summary: string;
      nature: string;
      attribute: string;
      unit: string;
    }> = [];
    const balanceRows: InventoryBalanceRow[] = [];
    const CHUNK = 400;
    const chunkTasks: Array<Promise<void>> = [];

    for (let i = 0; i < neededSkus.length; i += CHUNK) {
      const chunk = neededSkus.slice(i, i + CHUNK);
      chunkTasks.push(
        (async () => {
          const [catChunk, balChunk] = await Promise.all([
            supabase
              .from("product_catalog")
              .select("sku, spec_summary, nature, attribute, unit")
              .eq("is_disabled", false)
              .in("sku", chunk),
            supabase
              .from("inventory_balances")
              .select("*")
              .eq("stock_condition", "成品")
              .in("sku", chunk),
          ]);
          if (catChunk.error) throw new Error(catChunk.error.message);
          if (balChunk.error) throw new Error(balChunk.error.message);
          for (const c of catChunk.data ?? []) {
            catalogRows.push(
              c as {
                sku: string;
                spec_summary: string;
                nature: string;
                attribute: string;
                unit: string;
              }
            );
          }
          for (const b of balChunk.data ?? []) {
            balanceRows.push(b as InventoryBalanceRow);
          }
        })()
      );
    }
    await Promise.all(chunkTasks);

    const catalogMap = new Map(catalogRows.map((c) => [c.sku.trim(), c]));
    const currentQtyMap = new Map<string, number>();
    for (const b of balanceRows) {
      const cCode = (b.color_code || "無").trim() || "無";
      const key = `${b.sku}::${b.site_code}::${cCode}`;
      currentQtyMap.set(key, (currentQtyMap.get(key) ?? 0) + (b.on_hand_qty ?? 0));
    }

    const unknownSkus: string[] = [];
    const targetBySkuSite = new Map<
      string,
      { sku: string; site_code: string; color_code: string; qty: number }
    >();
    const matchedSkuSet = new Set<string>();
    let expandedBomKitCount = 0;
    let skippedBlankCount = 0;

    for (const r of inputRows) {
      const sku = (r.sku || "").trim();
      if (!sku) continue;
      const cat = catalogMap.get(sku);
      if (!cat) {
        if (!unknownSkus.includes(sku)) unknownSkus.push(sku);
        continue;
      }
      matchedSkuSet.add(sku);
      const rowColorCode = (r.color_code || "無").trim() || "無";

      const bomChildren = bomMap.get(sku);
      const isBomKit = Boolean(bomChildren && bomChildren.length > 0);
      let kitExpandedThisRow = false;

      for (const [siteCodeRaw, rawVal] of Object.entries(r.site_quantities ?? {})) {
        const siteCode = siteCodeRaw.trim().toUpperCase();
        if (!siteCode) continue;

        let targetQty: number | null = null;
        if (rawVal === null || rawVal === undefined || Number.isNaN(Number(rawVal))) {
          if (blankPolicy === "zero" && !isBomKit) {
            targetQty = 0;
          } else {
            skippedBlankCount += 1;
            continue;
          }
        } else {
          targetQty = Math.max(0, Math.round(Number(rawVal)));
        }

        if (isBomKit && bomChildren) {
          // 嚴格防錯帳：線槽組合套件 A/A- 絕不直接入套件庫存，自動依 BOM 拆解累加至槽體＋蓋板單體
          if (targetQty > 0) {
            kitExpandedThisRow = true;
            for (const c of bomChildren) {
              const childKey = `${c.child_sku}::${siteCode}::無`;
              const prev = targetBySkuSite.get(childKey);
              const addVal = targetQty * c.qty_per_unit;
              targetBySkuSite.set(childKey, {
                sku: c.child_sku,
                site_code: siteCode,
                color_code: "無",
                qty: (prev?.qty ?? 0) + addVal,
              });
            }
          }
          continue;
        }

        const key = `${sku}::${siteCode}::${rowColorCode}`;
        const prev = targetBySkuSite.get(key);
        targetBySkuSite.set(key, {
          sku,
          site_code: siteCode,
          color_code: rowColorCode,
          qty: (prev?.qty ?? 0) + targetQty,
        });
      }

      if (kitExpandedThisRow) {
        expandedBomKitCount += 1;
      }
    }

    // 2. 客製／特殊備註品與未建檔臨時新品：
    //    若為「板料」且備註為合法 W×L 尺寸（如 1250W×3000L、600W×1250L），自動導回正式板料分尺寸庫存（inventory_balances）
    interface AggregatedCustomItem {
      dedup_key: string;
      item_kind: "remark_variant" | "unlisted";
      base_sku: string;
      spec_summary: string;
      remark_label: string;
      remark_key: string;
      nature: string;
      attribute: string;
      unit: string;
      site_quantities: Record<string, number>;
      note: string;
    }

    const customAggMap = new Map<string, AggregatedCustomItem>();
    for (const raw of customInputRows) {
      const itemKind: "remark_variant" | "unlisted" =
        raw.item_kind === "remark_variant" ? "remark_variant" : "unlisted";
      const baseSku = itemKind === "remark_variant" ? (raw.base_sku || "").trim() : "";
      const cat = baseSku ? catalogMap.get(baseSku) : undefined;
      const specSummary = (cat?.spec_summary || raw.spec_summary || baseSku).trim();
      if (!specSummary) continue;
      if (itemKind === "remark_variant" && (!baseSku || !(raw.remark_label || "").trim())) {
        continue;
      }

      if (
        itemKind === "remark_variant" &&
        baseSku &&
        cat &&
        isSheetCatalogItem({
          attribute: cat.attribute,
          nature: cat.nature,
          spec_summary: cat.spec_summary,
        })
      ) {
        const sheetDim = extractSheetSizeFromRemark(raw.remark_label);
        if (sheetDim) {
          matchedSkuSet.add(baseSku);
          for (const [siteRaw, val] of Object.entries(raw.site_quantities ?? {})) {
            const sc = siteRaw.trim().toUpperCase();
            if (!sc || val === null || val === undefined || Number.isNaN(Number(val))) {
              continue;
            }
            const n = Math.max(0, Math.round(Number(val)));
            const key = `${baseSku}::${sc}::${sheetDim}`;
            const prev = targetBySkuSite.get(key);
            targetBySkuSite.set(key, {
              sku: baseSku,
              site_code: sc,
              color_code: sheetDim,
              qty: (prev?.qty ?? 0) + n,
            });
          }
          continue;
        }
      }

      const { dedupKey, remarkLabel, remarkKey } = buildCustomInventoryDedupKey({
        itemKind,
        baseSku,
        specSummary,
        remarkLabel: raw.remark_label,
      });
      let agg = customAggMap.get(dedupKey);
      if (!agg) {
        agg = {
          dedup_key: dedupKey,
          item_kind: itemKind,
          base_sku: baseSku,
          spec_summary: specSummary,
          remark_label: remarkLabel,
          remark_key: remarkKey,
          nature: (cat?.nature || raw.nature || "").trim(),
          attribute: (cat?.attribute || raw.attribute || "").trim(),
          unit: (cat?.unit || raw.unit || "只").trim() || "只",
          site_quantities: {},
          note: (raw.note || "").trim(),
        };
        customAggMap.set(dedupKey, agg);
      }
      for (const [siteRaw, val] of Object.entries(raw.site_quantities ?? {})) {
        const sc = siteRaw.trim().toUpperCase();
        if (!sc) continue;
        if (val === null || val === undefined || Number.isNaN(Number(val))) {
          if (blankPolicy === "zero" && !(sc in agg.site_quantities)) {
            agg.site_quantities[sc] = 0;
          }
          continue;
        }
        const n = Math.max(0, Math.round(Number(val)));
        agg.site_quantities[sc] = (agg.site_quantities[sc] ?? 0) + n;
      }
    }

    const changes: Array<{
      sku: string;
      spec_summary: string;
      site_code: string;
      color_code: string;
      current_qty: number;
      target_qty: number;
      delta_qty: number;
    }> = [];
    let unchangedCellCount = 0;

    for (const [key, entry] of targetBySkuSite.entries()) {
      const currentQty = currentQtyMap.get(key) ?? 0;
      const delta = entry.qty - currentQty;
      if (delta === 0) {
        unchangedCellCount += 1;
        continue;
      }
      const cat = catalogMap.get(entry.sku);
      const baseSpec = cat?.spec_summary || entry.sku;
      changes.push({
        sku: entry.sku,
        spec_summary:
          entry.color_code !== "無" ? `${baseSpec} [${entry.color_code}]` : baseSpec,
        site_code: entry.site_code,
        color_code: entry.color_code,
        current_qty: currentQty,
        target_qty: entry.qty,
        delta_qty: delta,
      });
    }

    const customItemsToProcess = Array.from(customAggMap.values());
    let customTableReady = true;
    const existingCustomByKey = new Map<string, CustomInventoryItem>();

    if (customItemsToProcess.length > 0) {
      const keys = customItemsToProcess.map((c) => c.dedup_key);
      for (let i = 0; i < keys.length; i += 200) {
        const chunk = keys.slice(i, i + 200);
        const { data: existRows, error: existErr } = await supabase
          .from("custom_inventory_items")
          .select("*")
          .in("dedup_key", chunk);
        if (existErr) {
          if (isMissingCustomTableErr(existErr)) {
            customTableReady = false;
            break;
          }
          return NextResponse.json({ error: existErr.message }, { status: 500 });
        }
        for (const r of existRows ?? []) {
          const item = r as CustomInventoryItem;
          existingCustomByKey.set(item.dedup_key, item);
        }
      }
    }

    let customNewCount = 0;
    let customUpdateCount = 0;
    for (const c of customItemsToProcess) {
      if (existingCustomByKey.has(c.dedup_key)) customUpdateCount += 1;
      else customNewCount += 1;
    }

    if (mode === "preview") {
      return NextResponse.json({
        ok: true,
        matchedSkuCount: matchedSkuSet.size,
        expandedBomKitCount,
        unknownSkus: unknownSkus.slice(0, 50),
        unknownSkuCount: unknownSkus.length,
        changeCount: changes.length,
        unchangedCellCount,
        skippedBlankCount,
        customTotalCount: customItemsToProcess.length,
        customNewCount,
        customUpdateCount,
        customTableReady,
        unconfirmedGroups,
        sampleChanges: changes.slice(0, 60),
      });
    }

    // apply mode：禁止對已併入結案之批次重複執行，並檢查組長確認閘門
    if (sessionAlreadyApplied) {
      return NextResponse.json(
        { error: "此盤點批次已正式併入過庫存並結案鎖定，請勿重複套用（如需新盤點請建立新批次）" },
        { status: 400 }
      );
    }
    if (unconfirmedGroups.length > 0 && !(isAdmin && body.force_override_unconfirmed)) {
      return NextResponse.json(
        {
          error: `尚有小組未由組長確認無誤：${unconfirmedGroups.join("、")}。請先完成確認後再併入正式庫存。`,
          unconfirmedGroups,
        },
        { status: 400 }
      );
    }
    if (customItemsToProcess.length > 0 && !customTableReady) {
      return NextResponse.json(
        {
          error:
            "資料庫尚未建立客製／特殊品庫存表，請先在 Supabase SQL Editor 執行 021_custom_inventory_items.sql 後再併入",
        },
        { status: 503 }
      );
    }

    let appliedCount = 0;
    let customAppliedCount = 0;
    const errors: string[] = [];
    const noteText = sessionId
      ? `半年度盤點併入庫存（批次 ${sessionId.slice(0, 8)}）`
      : "半年度盤點 Excel 併入庫存";
    const idemPrefix = importToken
      ? `stk_${importToken}`
      : sessionId
      ? `stk_sess_${sessionId}`
      : null;

    // A. 套用正式標準產編庫存異動（每批 25 筆併發 ACID RPC＋冪等鍵）
    const BATCH_SIZE = 25;
    for (let i = 0; i < changes.length; i += BATCH_SIZE) {
      const batch = changes.slice(i, i + BATCH_SIZE);
      const batchResults = await Promise.all(
        batch.map((ch) =>
          supabase.rpc("exec_stock_movement", {
            p_sku: ch.sku,
            p_site_code: ch.site_code,
            p_action: "盤點",
            p_delta_qty: ch.delta_qty,
            p_operator_name: userName,
            p_stock_condition: "成品",
            p_color_code: ch.color_code,
            p_ref_type: "AUDIT",
            p_ref_id: sessionId,
            p_note: `${noteText}${
              ch.color_code !== "無" ? ` [${ch.color_code}]` : ""
            }：${ch.current_qty} → ${ch.target_qty}`,
            p_idempotency_key: idemPrefix
              ? `${idemPrefix}_${ch.site_code}_${ch.sku}${
                  ch.color_code !== "無" ? `_${ch.color_code}` : ""
                }`
              : null,
          })
        )
      );

      for (let j = 0; j < batchResults.length; j++) {
        const rpcRes = batchResults[j];
        const ch = batch[j];
        if (rpcRes.error) {
          errors.push(`${ch.sku}(${ch.site_code}): ${rpcRes.error.message}`);
        } else {
          appliedCount += 1;
        }
      }
    }

    // B. 套用客製／特殊備註品與未建檔臨時新品（依 dedup_key 覆蓋更新對應廠區數量，不混入標準產編）
    if (customItemsToProcess.length > 0) {
      const nowIso = new Date().toISOString();
      const upsertPayloads = customItemsToProcess.map((c) => {
        const existing = existingCustomByKey.get(c.dedup_key);
        const mergedSites: Record<string, number> =
          existing && blankPolicy !== "zero"
            ? { ...(existing.site_quantities ?? {}) }
            : {};
        for (const [sc, qv] of Object.entries(c.site_quantities)) {
          mergedSites[sc] = Math.max(0, Math.round(qv));
        }
        const totalQty = Object.values(mergedSites).reduce((sum, v) => sum + (v || 0), 0);
        return {
          item_kind: c.item_kind,
          dedup_key: c.dedup_key,
          base_sku: c.base_sku,
          spec_summary: c.spec_summary,
          remark_label: c.remark_label,
          remark_key: c.remark_key,
          nature: c.nature,
          attribute: c.attribute,
          unit: c.unit,
          site_quantities: mergedSites,
          total_qty: totalQty,
          source_session_id: sessionId,
          note: c.note || existing?.note || "",
          updated_by: userName,
          updated_at: nowIso,
        };
      });

      const UPSERT_CHUNK = 100;
      for (let i = 0; i < upsertPayloads.length; i += UPSERT_CHUNK) {
        const chunk = upsertPayloads.slice(i, i + UPSERT_CHUNK);
        const { error: upErr } = await supabase
          .from("custom_inventory_items")
          .upsert(chunk, { onConflict: "dedup_key" });
        if (upErr) {
          errors.push(`客製／特殊品庫存寫入失敗：${upErr.message}`);
        } else {
          customAppliedCount += chunk.length;
        }
      }
    }

    // 僅在全部寫入 0 錯誤時才鎖定結案；若有部分寫入失敗則保持開放以便直接重試（冪等鍵確保已成功項不重複扣加）
    if (sessionId && errors.length === 0) {
      await supabase
        .from("stocktake_sessions")
        .update({
          status: "applied",
          applied_by: userName,
          applied_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", sessionId);
    }

    if (appliedCount > 0 || customAppliedCount > 0 || errors.length > 0) {
      await recordAuditLog(supabase, {
        ref_type: "inventory",
        ref_id: sessionId || "stocktake_import",
        action_label: "半年度盤點併入庫存",
        detail_text: `正式廠區庫存套用 ${appliedCount} 筆、客製／特殊品庫存套用 ${customAppliedCount} 項、無異動 ${unchangedCellCount} 筆、略過空白 ${skippedBlankCount} 格${
          errors.length > 0 ? `｜失敗 ${errors.length} 筆（批次尚未鎖定，可重試）` : "｜已鎖定結案"
        }`,
        operator_name: userName,
      });
    }

    return NextResponse.json({
      ok: true,
      appliedCount,
      customAppliedCount,
      unchangedCellCount,
      skippedBlankCount,
      errorCount: errors.length,
      sessionLocked: Boolean(sessionId && errors.length === 0),
      errors: errors.slice(0, 20),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "匯入盤點資料失敗" },
      { status: 500 }
    );
  }
}
