import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";
import {
  listAllStoragePhotoObjects,
  SHIPMENT_PHOTO_BUCKET,
} from "@/lib/shipmentPhotos";

export type TestResetTarget =
  | "schedules"
  | "reservations"
  | "purchase_orders"
  | "inventory"
  | "rules"
  | "comms"
  | "audit_logs";

const VALID_TARGETS = new Set<TestResetTarget>([
  "schedules",
  "reservations",
  "purchase_orders",
  "inventory",
  "rules",
  "comms",
  "audit_logs",
]);

const CONFIRM_PHRASE = "確認清空測試";
const SYSTEM_CONFIG_OWNER = "__SYSTEM_CONFIG__";
const NIL_UUID = "00000000-0000-0000-0000-000000000000";

function isMissingTable(msg?: string): boolean {
  if (!msg) return false;
  return msg.includes("does not exist") || msg.includes("schema cache");
}

async function safeCount(
  supabase: SupabaseClient,
  table: string,
  excludeSystemMemo = false
): Promise<number> {
  let q = supabase.from(table).select("id", { count: "exact", head: true });
  if (excludeSystemMemo) {
    q = q.neq("owner_name", SYSTEM_CONFIG_OWNER);
  }
  const { count, error } = await q;
  if (error) {
    if (isMissingTable(error.message)) return 0;
    return 0;
  }
  return count ?? 0;
}

async function deleteAllRows(
  supabase: SupabaseClient,
  table: string,
  excludeSystemMemo = false
): Promise<number> {
  const before = await safeCount(supabase, table, excludeSystemMemo);
  if (before === 0) return 0;

  let q = supabase.from(table).delete().neq("id", NIL_UUID);
  if (excludeSystemMemo) {
    q = q.neq("owner_name", SYSTEM_CONFIG_OWNER);
  }
  const { error } = await q;
  if (error && !isMissingTable(error.message)) {
    throw new Error(`清除 ${table} 失敗：${error.message}`);
  }
  return before;
}

function assertMasterAdmin(displayName: string): boolean {
  return displayName.trim() === "陳明義";
}

/**
 * GET /api/admin/test-reset
 * 取得各可清空測試模組之目前筆數（僅限最高管理者陳明義）
 * 絕對不含主檔（產編／BOM／同事／廠房／廠商）與半年度盤點資料
 */
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;
  if (!assertMasterAdmin(auth.session.display_name)) {
    return NextResponse.json({ error: "僅限最高管理者陳明義使用測試資料清理" }, { status: 403 });
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const supabase = getSupabaseServerClient();
    const [
      schedules,
      photos,
      reservations,
      purchaseOrders,
      materialPickups,
      balances,
      transactions,
      pendingAudits,
      stockReplenish,
      recurringPo,
      messages,
      memos,
      auditLogs,
    ] = await Promise.all([
      safeCount(supabase, "production_schedules"),
      safeCount(supabase, "shipment_photos"),
      safeCount(supabase, "reservations"),
      safeCount(supabase, "purchase_orders"),
      safeCount(supabase, "supplier_material_pickups"),
      safeCount(supabase, "inventory_balances"),
      safeCount(supabase, "transactions"),
      safeCount(supabase, "pending_audits"),
      safeCount(supabase, "stock_replenish_rules"),
      safeCount(supabase, "recurring_po_rules"),
      safeCount(supabase, "internal_messages"),
      safeCount(supabase, "team_memos", true),
      safeCount(supabase, "document_audit_logs"),
    ]);

    return NextResponse.json({
      counts: {
        schedules: schedules + photos,
        schedules_detail: { schedules, photos },
        reservations,
        purchase_orders: purchaseOrders + materialPickups,
        purchase_orders_detail: { orders: purchaseOrders, material_pickups: materialPickups },
        inventory: balances + transactions + pendingAudits,
        inventory_detail: { balances, transactions, pending_audits: pendingAudits },
        rules: stockReplenish + recurringPo,
        rules_detail: { stock_replenish: stockReplenish, recurring_po: recurringPo },
        comms: messages + memos,
        comms_detail: { messages, memos },
        audit_logs: auditLogs,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取資料筆數失敗" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/test-reset
 * 依勾選項目精準清空測試資料（嚴格白名單：絕不觸碰主檔、權限設定、半年度盤點與客製特殊品）
 */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;
  if (!assertMasterAdmin(auth.session.display_name)) {
    return NextResponse.json({ error: "僅限最高管理者陳明義執行測試資料清理" }, { status: 403 });
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      targets?: string[];
      confirm_text?: string;
    };

    if (String(body.confirm_text || "").trim() !== CONFIRM_PHRASE) {
      return NextResponse.json(
        { error: `安全確認碼錯誤，請完整輸入「${CONFIRM_PHRASE}」` },
        { status: 400 }
      );
    }

    const targets = Array.from(
      new Set(
        (Array.isArray(body.targets) ? body.targets : []).filter((t): t is TestResetTarget =>
          VALID_TARGETS.has(t as TestResetTarget)
        )
      )
    );

    if (targets.length === 0) {
      return NextResponse.json({ error: "請至少勾選一項要清除的測試資料" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const cleared: Record<string, number> = {};
    let removedStorageFiles = 0;

    // 1. 生產排程與外務／外車配送（含雲端出貨照片）
    if (targets.includes("schedules")) {
      const removedPhotoRows = await deleteAllRows(supabase, "shipment_photos");
      // 同步清除雲端儲存桶內所有出貨測試照片，避免殘留幽靈檔案
      try {
        const storageObjs = await listAllStoragePhotoObjects(supabase);
        if (storageObjs.length > 0) {
          const paths = storageObjs.map((o) => o.path);
          for (let i = 0; i < paths.length; i += 100) {
            const chunk = paths.slice(i, i + 100);
            const { error: rmErr } = await supabase.storage
              .from(SHIPMENT_PHOTO_BUCKET)
              .remove(chunk);
            if (!rmErr) removedStorageFiles += chunk.length;
          }
        }
      } catch {
        // Storage 尚未啟用或為空時略過
      }
      // 先清空自關聯外鍵 borrowed_from_schedule_id，避免刪除排程時觸發 FK 衝突
      await supabase
        .from("production_schedules")
        .update({ borrowed_from_schedule_id: null })
        .not("borrowed_from_schedule_id", "is", null);
      const removedScheds = await deleteAllRows(supabase, "production_schedules");
      cleared.schedules = removedScheds + removedPhotoRows;
    }

    // 2. 客戶預扣與客戶取貨單
    if (targets.includes("reservations")) {
      cleared.reservations = await deleteAllRows(supabase, "reservations");
    }

    // 3. 協力廠下訂訂單與待載原料
    if (targets.includes("purchase_orders")) {
      const removedMps = await deleteAllRows(supabase, "supplier_material_pickups");
      const removedPos = await deleteAllRows(supabase, "purchase_orders");
      cleared.purchase_orders = removedPos + removedMps;
    }

    // 4. 廠房庫存餘額、流水帳與待審核盤點（不碰半年度盤點原檔與客製特殊品）
    if (targets.includes("inventory")) {
      // 先清空 transactions 自關聯 reversed_by_tx_id 避免 FK 衝突
      await supabase
        .from("transactions")
        .update({ reversed_by_tx_id: null })
        .not("reversed_by_tx_id", "is", null);
      const removedTx = await deleteAllRows(supabase, "transactions");
      const removedAudits = await deleteAllRows(supabase, "pending_audits");
      const removedBals = await deleteAllRows(supabase, "inventory_balances");
      cleared.inventory = removedBals + removedTx + removedAudits;
    }

    // 5. 備庫排程清單與定期下訂規則
    if (targets.includes("rules")) {
      const removedStockPlan = await deleteAllRows(supabase, "stock_replenish_rules");
      const removedRecurring = await deleteAllRows(supabase, "recurring_po_rules");
      cleared.rules = removedStockPlan + removedRecurring;
    }

    // 6. 同事通聯與個人備忘（嚴格保留 __SYSTEM_CONFIG__ 系統控制列）
    if (targets.includes("comms")) {
      const removedMsgs = await deleteAllRows(supabase, "internal_messages");
      const removedMemos = await deleteAllRows(supabase, "team_memos", true);
      cleared.comms = removedMsgs + removedMemos;
    }

    // 7. 系統稽核紀錄
    if (targets.includes("audit_logs")) {
      cleared.audit_logs = await deleteAllRows(supabase, "document_audit_logs");
    } else {
      const summaryParts = Object.entries(cleared).map(([k, v]) => `${k}:${v}`);
      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: "test_reset",
        action_label: "清空測試資料",
        detail_text: `執行測試資料清理（${summaryParts.join("、")}${
          removedStorageFiles > 0 ? `、釋放雲端照片 ${removedStorageFiles} 張` : ""
        }）`,
        operator_name: auth.session.display_name,
      });
    }

    return NextResponse.json({
      ok: true,
      cleared,
      removedStorageFiles,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "清空測試資料失敗" },
      { status: 500 }
    );
  }
}
