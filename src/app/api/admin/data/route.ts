import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { fetchAllSupabaseRows, requireAdmin } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";
import { cleanupPhotosForSchedules } from "@/lib/shipmentPhotos";

type CleanupTableKey = "schedules" | "reservations" | "purchase_orders" | "transactions" | "comms";

function extractYear(iso?: string | null): number | null {
  if (!iso) return null;
  const m = /^(\d{4})/.exec(String(iso));
  if (!m) return null;
  const y = Number(m[1]);
  return Number.isFinite(y) && y >= 2000 && y <= 2100 ? y : null;
}

/**
 * GET /api/admin/data
 * - mode=overview : 掃描超過 3 年之已結案歷史資料（按年度分組）＋ 近期系統操作日誌
 * - mode=export   : 依指定日期區間匯出排程／庫存快照／流水帳／預扣／協力廠訂單
 */
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  const { searchParams } = new URL(req.url);
  const mode = (searchParams.get("mode") || "overview").trim();
  const supabase = getSupabaseServerClient();

  try {
    if (mode === "overview") {
      const currentYear = new Date().getFullYear();
      const thresholdYear = currentYear - 3; // 滿 3 年前（例：2026 時偵測 <= 2023）
      const cutoffIso = `${thresholdYear + 1}-01-01`;
      const cutoffTs = `${thresholdYear + 1}-01-01T00:00:00Z`;

      const [schedRes, resvRes, poRes, txRes, commsRes, auditRes] = await Promise.all([
        supabase
          .from("production_schedules")
          .select("ship_date, status, shipping_status, is_voided")
          .lt("ship_date", cutoffIso)
          .or("is_voided.eq.true,and(status.eq.已完成,shipping_status.in.(shipped,closed_restock))")
          .limit(5000),
        supabase
          .from("reservations")
          .select("due_date, status, is_voided, remaining_qty")
          .lt("due_date", cutoffIso)
          .or("status.neq.進行中,is_voided.eq.true,remaining_qty.eq.0")
          .limit(5000),
        supabase
          .from("purchase_orders")
          .select("due_date, is_closed, is_voided")
          .lt("due_date", cutoffIso)
          .or("is_closed.eq.true,is_voided.eq.true")
          .limit(5000),
        supabase
          .from("transactions")
          .select("created_at")
          .lt("created_at", cutoffTs)
          .limit(8000),
        supabase
          .from("internal_messages")
          .select("created_at, is_done")
          .lt("created_at", cutoffTs)
          .eq("is_done", true)
          .limit(5000),
        supabase
          .from("document_audit_logs")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(60),
      ]);

      const byYear = new Map<
        number,
        {
          year: number;
          schedules: number;
          reservations: number;
          purchase_orders: number;
          transactions: number;
          comms: number;
          total: number;
        }
      >();

      const bump = (y: number | null, key: CleanupTableKey) => {
        if (!y || y > thresholdYear) return;
        const cur = byYear.get(y) ?? {
          year: y,
          schedules: 0,
          reservations: 0,
          purchase_orders: 0,
          transactions: 0,
          comms: 0,
          total: 0,
        };
        cur[key] += 1;
        cur.total += 1;
        byYear.set(y, cur);
      };

      for (const r of schedRes.data ?? []) bump(extractYear(r.ship_date), "schedules");
      for (const r of resvRes.data ?? []) bump(extractYear(r.due_date), "reservations");
      for (const r of poRes.data ?? []) bump(extractYear(r.due_date), "purchase_orders");
      for (const r of txRes.data ?? []) bump(extractYear(r.created_at), "transactions");
      for (const r of commsRes.data ?? []) bump(extractYear(r.created_at), "comms");

      const oldYears = Array.from(byYear.values()).sort((a, b) => a.year - b.year);
      const totalOldCount = oldYears.reduce((sum, y) => sum + y.total, 0);

      return NextResponse.json({
        currentYear,
        thresholdYear,
        totalOldCount,
        oldYears,
        auditLogs: auditRes.error ? [] : auditRes.data ?? [],
        auditMigrationRequired: Boolean(auditRes.error),
      });
    }

    if (mode === "full_backup") {
      const [
        invAll,
        schedAll,
        resvAll,
        poAll,
        txRecent,
        deptRes,
        staffRes,
      ] = await Promise.all([
        fetchAllSupabaseRows<Record<string, unknown>>((from, to) =>
          supabase
            .from("inventory_balances")
            .select("*")
            .neq("on_hand_qty", 0)
            .order("sku", { ascending: true })
            .range(from, to)
        ),
        fetchAllSupabaseRows<Record<string, unknown>>((from, to) =>
          supabase
            .from("production_schedules")
            .select("*")
            .eq("is_voided", false)
            .order("ship_date", { ascending: true })
            .range(from, to)
        ),
        fetchAllSupabaseRows<Record<string, unknown>>((from, to) =>
          supabase
            .from("reservations")
            .select("*")
            .eq("is_voided", false)
            .gt("remaining_qty", 0)
            .order("due_date", { ascending: true })
            .range(from, to)
        ),
        fetchAllSupabaseRows<Record<string, unknown>>((from, to) =>
          supabase
            .from("purchase_orders")
            .select("*")
            .eq("is_voided", false)
            .eq("is_closed", false)
            .order("due_date", { ascending: true })
            .range(from, to)
        ),
        supabase
          .from("transactions")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(3000),
        supabase.from("departments").select("id, name"),
        supabase
          .from("staff_members")
          .select("*")
          .order("is_active", { ascending: false })
          .order("display_name", { ascending: true }),
      ]);

      const deptMap = new Map<string, string>();
      for (const d of deptRes.data ?? []) {
        deptMap.set(d.id, String(d.name || ""));
      }

      const activeSchedules = (schedAll.data ?? []).filter((r) => {
        const shipSt = String(r.shipping_status || "");
        if (shipSt === "shipped" || shipSt === "closed_restock") return false;
        return true;
      });

      const safeStaff = (staffRes.data ?? []).map((s) => {
        const { password_hash, ...rest } = s as Record<string, unknown>;
        const deptId = typeof rest.department_id === "string" ? rest.department_id : "";
        return {
          ...rest,
          department_name: deptId ? deptMap.get(deptId) || "未分配" : "未分配",
          has_password: Boolean(password_hash),
        };
      });

      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: "full_disaster_backup",
        action_label: "下載全站即時備份包",
        detail_text: `匯出庫存 ${invAll.data.length} 筆、進行中排程 ${activeSchedules.length} 筆、進行中預扣 ${resvAll.data.length} 筆、未結案協力單 ${poAll.data.length} 筆、人員權限 ${safeStaff.length} 筆`,
        operator_name: auth.session.display_name,
      });

      return NextResponse.json({
        ok: true,
        exportedAt: new Date().toISOString(),
        data: {
          inventory: invAll.data,
          active_schedules: activeSchedules,
          active_reservations: resvAll.data,
          open_purchase_orders: poAll.data,
          recent_transactions: txRecent.data ?? [],
          staff_permissions: safeStaff,
        },
      });
    }

    // mode === "export"
    const fromDate = (searchParams.get("from") || "").trim();
    const toDate = (searchParams.get("to") || "").trim();
    const tablesRaw = (searchParams.get("tables") || "schedules,inventory,transactions,reservations,purchase_orders").trim();
    const selected = new Set(tablesRaw.split(",").map((s) => s.trim()).filter(Boolean));

    const fromTs = fromDate ? `${fromDate}T00:00:00+08:00` : "";
    const toTs = toDate ? `${toDate}T23:59:59+08:00` : "";

    const result: Record<string, unknown[]> = {};

    if (selected.has("schedules")) {
      const { data } = await fetchAllSupabaseRows<Record<string, unknown>>((from, to) => {
        let q = supabase
          .from("production_schedules")
          .select("*")
          .order("ship_date", { ascending: true })
          .range(from, to);
        if (fromDate) q = q.gte("ship_date", fromDate);
        if (toDate) q = q.lte("ship_date", toDate);
        return q;
      });
      result.schedules = data;
    }

    if (selected.has("reservations")) {
      const { data } = await fetchAllSupabaseRows<Record<string, unknown>>((from, to) => {
        let q = supabase
          .from("reservations")
          .select("*")
          .order("due_date", { ascending: true })
          .range(from, to);
        if (fromDate) q = q.gte("due_date", fromDate);
        if (toDate) q = q.lte("due_date", toDate);
        return q;
      });
      result.reservations = data;
    }

    if (selected.has("purchase_orders")) {
      const { data } = await fetchAllSupabaseRows<Record<string, unknown>>((from, to) => {
        let q = supabase
          .from("purchase_orders")
          .select("*")
          .order("due_date", { ascending: true })
          .range(from, to);
        if (fromDate) q = q.gte("due_date", fromDate);
        if (toDate) q = q.lte("due_date", toDate);
        return q;
      });
      result.purchase_orders = data;
    }

    if (selected.has("transactions")) {
      const { data } = await fetchAllSupabaseRows<Record<string, unknown>>((from, to) => {
        let q = supabase
          .from("transactions")
          .select("*")
          .order("created_at", { ascending: false })
          .range(from, to);
        if (fromTs) q = q.gte("created_at", fromTs);
        if (toTs) q = q.lte("created_at", toTs);
        return q;
      });
      result.transactions = data;
    }

    if (selected.has("inventory")) {
      const { data } = await fetchAllSupabaseRows<Record<string, unknown>>((from, to) =>
        supabase
          .from("inventory_balances")
          .select("*")
          .neq("on_hand_qty", 0)
          .order("sku", { ascending: true })
          .range(from, to)
      );
      result.inventory = data;
    }

    if (selected.has("audit_logs")) {
      const { data } = await fetchAllSupabaseRows<Record<string, unknown>>((from, to) => {
        let q = supabase
          .from("document_audit_logs")
          .select("*")
          .order("created_at", { ascending: false })
          .range(from, to);
        if (fromTs) q = q.gte("created_at", fromTs);
        if (toTs) q = q.lte("created_at", toTs);
        return q;
      });
      result.audit_logs = data;
    }

    if (selected.has("stocktake_entries")) {
      const { data } = await fetchAllSupabaseRows<Record<string, unknown>>((from, to) => {
        let q = supabase
          .from("stocktake_entries")
          .select("*")
          .eq("is_deleted", false)
          .order("created_at", { ascending: false })
          .range(from, to);
        if (fromTs) q = q.gte("created_at", fromTs);
        if (toTs) q = q.lte("created_at", toTs);
        return q;
      });
      result.stocktake_entries = data;
    }

    return NextResponse.json({ ok: true, from: fromDate, to: toDate, data: result });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "資料查詢失敗" },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/admin/data
 * 安全清理指定年度（必須滿 3 年以前）之「已結案／已作廢／歷史」資料，絕不碰進行中單據與現有庫存餘額
 */
export async function DELETE(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      year?: number;
      tables?: CleanupTableKey[];
    };

    const year = Math.floor(Number(body.year));
    const currentYear = new Date().getFullYear();
    const maxDeletableYear = currentYear - 3;

    if (!Number.isFinite(year) || year < 2000 || year > maxDeletableYear) {
      return NextResponse.json(
        { error: `僅允許清理 ${maxDeletableYear} 年（含）以前之滿 3 年舊資料` },
        { status: 400 }
      );
    }

    const tables = Array.isArray(body.tables) ? body.tables : [];
    if (tables.length === 0) {
      return NextResponse.json({ error: "請至少勾選一項要清理的資料類型" }, { status: 400 });
    }

    const startDate = `${year}-01-01`;
    const endDate = `${year}-12-31`;
    const startTs = `${year}-01-01T00:00:00+08:00`;
    const endTs = `${year}-12-31T23:59:59+08:00`;

    const supabase = getSupabaseServerClient();
    const deletedCounts: Record<string, number> = {};

    if (tables.includes("schedules")) {
      const closedSchedFilter =
        "is_voided.eq.true,and(status.eq.已完成,shipping_status.in.(shipped,closed_restock))";
      const { data: toDeleteScheds } = await supabase
        .from("production_schedules")
        .select("id")
        .gte("ship_date", startDate)
        .lte("ship_date", endDate)
        .or(closedSchedFilter);
      const targetSchedIds = (toDeleteScheds ?? []).map((r) => String(r.id));
      if (targetSchedIds.length > 0) {
        await cleanupPhotosForSchedules(
          supabase,
          targetSchedIds,
          auth.session.display_name,
          `清理 ${year} 年舊排程同步清除關聯雲端照片`
        );
      }
      const { data } = await supabase
        .from("production_schedules")
        .delete()
        .gte("ship_date", startDate)
        .lte("ship_date", endDate)
        .or(closedSchedFilter)
        .select("id");
      deletedCounts.schedules = data?.length ?? 0;
    }

    if (tables.includes("reservations")) {
      const { data } = await supabase
        .from("reservations")
        .delete()
        .gte("due_date", startDate)
        .lte("due_date", endDate)
        .or("status.neq.進行中,is_voided.eq.true,remaining_qty.eq.0")
        .select("id");
      deletedCounts.reservations = data?.length ?? 0;
    }

    if (tables.includes("purchase_orders")) {
      const { data } = await supabase
        .from("purchase_orders")
        .delete()
        .gte("due_date", startDate)
        .lte("due_date", endDate)
        .or("is_closed.eq.true,is_voided.eq.true")
        .select("id");
      deletedCounts.purchase_orders = data?.length ?? 0;
    }

    if (tables.includes("transactions")) {
      const { data } = await supabase
        .from("transactions")
        .delete()
        .gte("created_at", startTs)
        .lte("created_at", endTs)
        .select("id");
      deletedCounts.transactions = data?.length ?? 0;
    }

    if (tables.includes("comms")) {
      const { data } = await supabase
        .from("internal_messages")
        .delete()
        .gte("created_at", startTs)
        .lte("created_at", endTs)
        .eq("is_done", true)
        .select("id");
      deletedCounts.comms = data?.length ?? 0;
    }

    const totalDeleted = Object.values(deletedCounts).reduce((a, b) => a + b, 0);
    await recordAuditLog(supabase, {
      ref_type: "system",
      ref_id: "data_cleanup",
      action_label: `清理 ${year} 年舊資料`,
      detail_text: `共清理 ${totalDeleted} 筆（排程 ${deletedCounts.schedules ?? 0}／預扣 ${deletedCounts.reservations ?? 0}／協力廠 ${deletedCounts.purchase_orders ?? 0}／流水帳 ${deletedCounts.transactions ?? 0}／通聯 ${deletedCounts.comms ?? 0}）`,
      operator_name: auth.session.display_name,
    });

    return NextResponse.json({ ok: true, year, deletedCounts, totalDeleted });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "清理舊資料失敗" },
      { status: 500 }
    );
  }
}
