import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/serverAuth";
import { getBomMap } from "@/lib/bom";
import { recordAuditLog } from "@/lib/auditLog";
import type { InventoryBalanceRow, StocktakeGroupItem } from "@/types/erp";

interface ImportRowInput {
  sku: string;
  site_quantities: Record<string, number | null>;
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
    };

    const mode = body.mode === "apply" ? "apply" : "preview";
    const blankPolicy = body.blank_policy === "zero" ? "zero" : "skip";
    const inputRows = Array.isArray(body.rows) ? body.rows : [];
    const sessionId = (body.session_id || "").trim() || null;
    const importToken = (body.import_token || "").trim() || null;

    if (inputRows.length === 0) {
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

    // 僅精準查詢本次匯入涉及的產編與展開後 BOM 單體（杜絕全表 20,000 筆截斷並提升 10 倍速度）
    const inputSkus = Array.from(
      new Set(inputRows.map((r) => (r.sku || "").trim()).filter(Boolean))
    );
    const bomMap = await getBomMap(supabase, inputSkus);
    const neededSkuSet = new Set<string>(inputSkus);
    for (const children of bomMap.values()) {
      for (const c of children) {
        if (c.child_sku) neededSkuSet.add(c.child_sku);
      }
    }
    const neededSkus = Array.from(neededSkuSet);

    const catalogRows: Array<{ sku: string; spec_summary: string; unit: string }> = [];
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
              .select("sku, spec_summary, unit")
              .eq("is_disabled", false)
              .in("sku", chunk),
            supabase
              .from("inventory_balances")
              .select("*")
              .eq("stock_condition", "成品")
              .eq("color_code", "無")
              .in("sku", chunk),
          ]);
          if (catChunk.error) throw new Error(catChunk.error.message);
          if (balChunk.error) throw new Error(balChunk.error.message);
          for (const c of catChunk.data ?? []) {
            catalogRows.push(c as { sku: string; spec_summary: string; unit: string });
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
      const key = `${b.sku}::${b.site_code}`;
      currentQtyMap.set(key, (currentQtyMap.get(key) ?? 0) + (b.on_hand_qty ?? 0));
    }

    const unknownSkus: string[] = [];
    const targetBySkuSite = new Map<string, { sku: string; site_code: string; qty: number }>();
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
              const childKey = `${c.child_sku}::${siteCode}`;
              const prev = targetBySkuSite.get(childKey);
              const addVal = targetQty * c.qty_per_unit;
              targetBySkuSite.set(childKey, {
                sku: c.child_sku,
                site_code: siteCode,
                qty: (prev?.qty ?? 0) + addVal,
              });
            }
          }
          continue;
        }

        const key = `${sku}::${siteCode}`;
        const prev = targetBySkuSite.get(key);
        targetBySkuSite.set(key, {
          sku,
          site_code: siteCode,
          qty: (prev?.qty ?? 0) + targetQty,
        });
      }

      if (kitExpandedThisRow) {
        expandedBomKitCount += 1;
      }
    }

    const changes: Array<{
      sku: string;
      spec_summary: string;
      site_code: string;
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
      changes.push({
        sku: entry.sku,
        spec_summary: cat?.spec_summary || entry.sku,
        site_code: entry.site_code,
        current_qty: currentQty,
        target_qty: entry.qty,
        delta_qty: delta,
      });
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

    let appliedCount = 0;
    const errors: string[] = [];
    const noteText = sessionId
      ? `半年度盤點併入庫存（批次 ${sessionId.slice(0, 8)}）`
      : "半年度盤點 Excel 併入庫存";
    const idemPrefix = importToken
      ? `stk_${importToken}`
      : sessionId
      ? `stk_sess_${sessionId}`
      : null;

    // 每批 25 筆併發呼叫 ACID RPC（附確定性冪等鍵防網路閃斷重送重複扣加帳，千筆數秒內完成不撞 Serverless 逾時）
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
            p_color_code: "無",
            p_ref_type: "AUDIT",
            p_ref_id: sessionId,
            p_note: `${noteText}：${ch.current_qty} → ${ch.target_qty}`,
            p_idempotency_key: idemPrefix
              ? `${idemPrefix}_${ch.site_code}_${ch.sku}`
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

    if (appliedCount > 0 || errors.length > 0) {
      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: sessionId || "stocktake_import",
        action_label: "半年度盤點併入庫存",
        detail_text: `套用 ${appliedCount} 筆廠區庫存、無異動 ${unchangedCellCount} 筆、略過空白 ${skippedBlankCount} 格${
          errors.length > 0 ? `｜失敗 ${errors.length} 筆（批次尚未鎖定，可重試）` : "｜已鎖定結案"
        }`,
        operator_name: userName,
      });
    }

    return NextResponse.json({
      ok: true,
      appliedCount,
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
