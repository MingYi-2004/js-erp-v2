import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { fetchAllSupabaseRows, requireAdmin, requireStaffPerm } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";
import { listAllStoragePhotoObjects, SHIPMENT_PHOTO_BUCKET } from "@/lib/shipmentPhotos";

const STORAGE_QUOTA_BYTES = 1024 * 1024 * 1024; // Supabase Free 1 GB
const ORPHAN_GRACE_MS = 10 * 60 * 1000; // 跳過 10 分鐘內剛上傳的檔案，避免誤刪上傳中照片

interface RawPhotoRow {
  id: string;
  schedule_id: string | null;
  storage_path: string;
  mo_no: string | null;
  customer_name: string | null;
  ship_date: string | null;
  folder_label: string | null;
  file_name: string | null;
  file_size: number | null;
  file_size_kb: number | null;
  uploaded_by: string | null;
  created_at: string;
}

function resolvePhotoMonth(row: Pick<RawPhotoRow, "ship_date" | "created_at">): string {
  const s = (row.ship_date || "").trim();
  if (/^\d{4}-\d{2}/.test(s)) return s.slice(0, 7);
  const c = (row.created_at || "").trim();
  if (/^\d{4}-\d{2}/.test(c)) return c.slice(0, 7);
  return "未分類";
}

function resolvePhotoBytes(row: Pick<RawPhotoRow, "file_size" | "file_size_kb">): number {
  if (typeof row.file_size === "number" && row.file_size > 0) return row.file_size;
  if (typeof row.file_size_kb === "number" && row.file_size_kb > 0) return row.file_size_kb * 1024;
  return 280 * 1024; // 估算值（壓縮後約 280KB）
}

/**
 * GET /api/shipping/photos/archive
 * - mode=summary     : 統計雲端照片總張數、容量估算與各月份明細（需管理員或 can_export_carrier_photos）
 * - mode=manifest    : 依指定月份 (month=YYYY-MM) 或日期區間 (from, to) 回傳去重清單與 1 小時簽章網址
 * - mode=scan_ghosts : 雙向掃描 Storage 孤兒圖檔與失效資料庫紀錄（僅限最高管理員）
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const mode = (searchParams.get("mode") || "summary").trim();

  if (mode === "scan_ghosts") {
    const adminAuth = await requireAdmin(req);
    if (!adminAuth.ok) return adminAuth.response;
  } else {
    const auth = await requireStaffPerm(
      req,
      (s) => Boolean(s.is_admin || s.can_export_carrier_photos),
      "您的帳號無下載外車配送照片歸檔權限"
    );
    if (!auth.ok) return auth.response;
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  const supabase = getSupabaseServerClient();

  try {
    if (mode === "summary") {
      const [{ data: allRows }, backupAuditRes] = await Promise.all([
        fetchAllSupabaseRows<RawPhotoRow>((from, to) =>
          supabase
            .from("shipment_photos")
            .select(
              "id, schedule_id, storage_path, mo_no, customer_name, ship_date, folder_label, file_name, file_size, file_size_kb, uploaded_by, created_at"
            )
            .order("created_at", { ascending: false })
            .range(from, to)
        ),
        supabase
          .from("document_audit_logs")
          .select("ref_id, operator_name, created_at")
          .eq("ref_type", "system")
          .eq("action_label", "下載外車照片歸檔")
          .order("created_at", { ascending: false })
          .limit(200),
      ]);

      // 依 storage_path 去重，確保併車共用圖檔不重複計次或重複估算空間
      const uniqueMap = new Map<string, RawPhotoRow>();
      for (const r of allRows) {
        const key = String(r.storage_path || r.id);
        if (!uniqueMap.has(key)) uniqueMap.set(key, r);
      }

      const monthMap = new Map<
        string,
        {
          month: string;
          photo_count: number;
          total_bytes: number;
          folders: Set<string>;
        }
      >();
      let totalBytes = 0;

      for (const row of uniqueMap.values()) {
        const ym = resolvePhotoMonth(row);
        const bytes = resolvePhotoBytes(row);
        totalBytes += bytes;
        const bucket = monthMap.get(ym) ?? {
          month: ym,
          photo_count: 0,
          total_bytes: 0,
          folders: new Set<string>(),
        };
        bucket.photo_count += 1;
        bucket.total_bytes += bytes;
        bucket.folders.add(row.folder_label || `${row.ship_date || ""}_${row.customer_name || ""}`);
        monthMap.set(ym, bucket);
      }

      const backedUpMonths: Record<string, { at: string; by: string }> = {};
      for (const log of backupAuditRes.data ?? []) {
        const ref = String(log.ref_id || "");
        if (/^\d{4}-\d{2}$/.test(ref) && !backedUpMonths[ref]) {
          backedUpMonths[ref] = {
            at: String(log.created_at || ""),
            by: String(log.operator_name || ""),
          };
        }
      }

      const months = Array.from(monthMap.values())
        .map((m) => ({
          month: m.month,
          photo_count: m.photo_count,
          order_count: m.folders.size,
          total_bytes: m.total_bytes,
          last_downloaded_at: backedUpMonths[m.month]?.at || null,
          last_downloaded_by: backedUpMonths[m.month]?.by || null,
        }))
        .sort((a, b) => b.month.localeCompare(a.month));

      return NextResponse.json({
        ok: true,
        total_photos: uniqueMap.size,
        total_bytes: totalBytes,
        quota_bytes: STORAGE_QUOTA_BYTES,
        usage_pct: Math.min(100, Number(((totalBytes / STORAGE_QUOTA_BYTES) * 100).toFixed(1))),
        months,
      });
    }

    if (mode === "manifest") {
      const month = (searchParams.get("month") || "").trim();
      const fromDate = (searchParams.get("from") || "").trim();
      const toDate = (searchParams.get("to") || "").trim();

      let rangeStart = fromDate;
      let rangeEnd = toDate;
      if (/^\d{4}-\d{2}$/.test(month)) {
        const [y, m] = month.split("-").map(Number);
        const lastDay = new Date(y, m, 0).getDate();
        rangeStart = `${month}-01`;
        rangeEnd = `${month}-${String(lastDay).padStart(2, "0")}`;
      }

      const { data: allRows } = await fetchAllSupabaseRows<RawPhotoRow>((from, to) => {
        let q = supabase
          .from("shipment_photos")
          .select(
            "id, schedule_id, storage_path, mo_no, customer_name, ship_date, folder_label, file_name, file_size, file_size_kb, uploaded_by, created_at"
          )
          .order("ship_date", { ascending: true })
          .order("created_at", { ascending: true })
          .range(from, to);
        if (rangeStart) q = q.gte("ship_date", rangeStart);
        if (rangeEnd) q = q.lte("ship_date", rangeEnd);
        return q;
      });

      const uniqueMap = new Map<string, RawPhotoRow>();
      for (const r of allRows) {
        const key = String(r.storage_path || r.id);
        if (!uniqueMap.has(key)) uniqueMap.set(key, r);
      }
      const uniqueRows = Array.from(uniqueMap.values());

      // 補查配合車行與車牌（供清冊 Excel 完整呈現）
      const schedIds = Array.from(
        new Set(uniqueRows.map((r) => String(r.schedule_id || "").trim()).filter(Boolean))
      );
      const schedMap = new Map<
        string,
        { carrier_name: string; carrier_plate: string; shipped_at: string | null }
      >();
      for (let i = 0; i < schedIds.length; i += 200) {
        const chunk = schedIds.slice(i, i + 200);
        const { data: scRows } = await supabase
          .from("production_schedules")
          .select("id, carrier_name, carrier_plate, shipped_at")
          .in("id", chunk);
        for (const s of scRows ?? []) {
          schedMap.set(String(s.id), {
            carrier_name: String(s.carrier_name || ""),
            carrier_plate: String(s.carrier_plate || ""),
            shipped_at: s.shipped_at ? String(s.shipped_at) : null,
          });
        }
      }

      // 批次產生 1 小時簽章網址
      const paths = uniqueRows.map((r) => String(r.storage_path || "").trim()).filter(Boolean);
      const signedMap = new Map<string, string>();
      for (let i = 0; i < paths.length; i += 100) {
        const chunk = paths.slice(i, i + 100);
        const { data: signedList } = await supabase.storage
          .from(SHIPMENT_PHOTO_BUCKET)
          .createSignedUrls(chunk, 3600);
        for (const item of signedList ?? []) {
          if (item.path && item.signedUrl) {
            signedMap.set(item.path, item.signedUrl);
          }
        }
      }

      const items = uniqueRows.map((r) => {
        const sc = r.schedule_id ? schedMap.get(r.schedule_id) : undefined;
        return {
          id: r.id,
          storage_path: r.storage_path,
          month: resolvePhotoMonth(r),
          ship_date: r.ship_date || r.created_at.slice(0, 10),
          customer_name: r.customer_name || "客戶",
          mo_no: r.mo_no || "",
          folder_label: r.folder_label || "",
          file_name: r.file_name || "",
          file_size: resolvePhotoBytes(r),
          uploaded_by: r.uploaded_by || "",
          created_at: r.created_at,
          carrier_name: sc?.carrier_name || "",
          carrier_plate: sc?.carrier_plate || "",
          shipped_at: sc?.shipped_at || null,
          signed_url: signedMap.get(r.storage_path) || "",
        };
      });

      return NextResponse.json({
        ok: true,
        label: month || `${rangeStart || "全部"}_${rangeEnd || "全部"}`,
        count: items.length,
        items,
      });
    }

    if (mode === "scan_ghosts") {
      const scan = await performGhostScan(supabase);
      return NextResponse.json({ ok: true, ...scan });
    }

    return NextResponse.json({ error: "不支援的查詢模式" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "查詢外車照片歸檔失敗" },
      { status: 500 }
    );
  }
}

async function performGhostScan(supabase: ReturnType<typeof getSupabaseServerClient>) {
  const [storageObjects, dbRes] = await Promise.all([
    listAllStoragePhotoObjects(supabase),
    fetchAllSupabaseRows<RawPhotoRow>((from, to) =>
      supabase
        .from("shipment_photos")
        .select(
          "id, schedule_id, storage_path, mo_no, customer_name, ship_date, folder_label, file_name, file_size, file_size_kb, uploaded_by, created_at"
        )
        .range(from, to)
    ),
  ]);

  const dbRows = dbRes.data ?? [];
  const storageMap = new Map(storageObjects.map((o) => [o.path, o]));
  const dbPathSet = new Set(dbRows.map((r) => String(r.storage_path || "").trim()).filter(Boolean));

  const schedIds = Array.from(
    new Set(dbRows.map((r) => String(r.schedule_id || "").trim()).filter(Boolean))
  );
  const schedMap = new Map<
    string,
    {
      id: string;
      is_voided: boolean;
      delivery_method: string;
      shipping_status: string;
      customer_name: string;
    }
  >();

  for (let i = 0; i < schedIds.length; i += 200) {
    const chunk = schedIds.slice(i, i + 200);
    const { data } = await supabase
      .from("production_schedules")
      .select("id, is_voided, delivery_method, shipping_status, customer_name")
      .in("id", chunk);
    for (const s of data ?? []) {
      schedMap.set(String(s.id), {
        id: String(s.id),
        is_voided: Boolean(s.is_voided),
        delivery_method: String(s.delivery_method || ""),
        shipping_status: String(s.shipping_status || ""),
        customer_name: String(s.customer_name || ""),
      });
    }
  }

  const nowMs = Date.now();
  // 1. 雲端孤兒圖檔（Storage 有檔案、資料庫無紀錄、且建立已超過 10 分鐘）
  const orphanStorageFiles = storageObjects.filter((obj) => {
    if (dbPathSet.has(obj.path)) return false;
    const ts = obj.created_at ? new Date(obj.created_at).getTime() : 0;
    if (ts > 0 && nowMs - ts < ORPHAN_GRACE_MS) return false;
    return true;
  });

  // 2. 失效資料庫紀錄（單據已不存在／已作廢／未結單卻改轉非外車／雲端圖檔遺失破圖）
  const staleDbRecords: Array<{
    id: string;
    storage_path: string;
    customer_name: string;
    ship_date: string;
    reason: string;
  }> = [];
  const validPathSet = new Set<string>();

  for (const row of dbRows) {
    const path = String(row.storage_path || "").trim();
    const sc = row.schedule_id ? schedMap.get(row.schedule_id) : undefined;
    let reason = "";
    if (!path || !storageMap.has(path)) {
      reason = "雲端圖檔已遺失（破圖）";
    } else if (!sc) {
      reason = "對應排程單已不存在";
    } else if (sc.is_voided) {
      reason = "對應排程單已作廢";
    } else if (sc.delivery_method !== "外車配送" && sc.shipping_status !== "shipped") {
      reason = `單據已改轉「${sc.delivery_method}」`;
    }

    if (reason) {
      staleDbRecords.push({
        id: row.id,
        storage_path: path,
        customer_name: row.customer_name || sc?.customer_name || "",
        ship_date: row.ship_date || "",
        reason,
      });
    } else if (path) {
      validPathSet.add(path);
    }
  }

  // 計算僅被失效紀錄引用、無任何有效單據共用的 Storage 檔
  const staleStoragePaths = Array.from(
    new Set(
      staleDbRecords
        .map((r) => r.storage_path)
        .filter((p) => Boolean(p) && storageMap.has(p) && !validPathSet.has(p))
    )
  );

  const orphanBytes = orphanStorageFiles.reduce((s, o) => s + (o.size || 0), 0);
  const staleBytes = staleStoragePaths.reduce(
    (s, p) => s + (storageMap.get(p)?.size || 0),
    0
  );

  return {
    scanned_at: new Date().toISOString(),
    total_storage_files: storageObjects.length,
    total_db_rows: dbRows.length,
    orphan_storage_files: orphanStorageFiles,
    stale_db_records: staleDbRecords,
    stale_storage_paths: staleStoragePaths,
    reclaimable_bytes: orphanBytes + staleBytes,
  };
}

/**
 * POST /api/shipping/photos/archive
 * - action="record_download" : 記錄已下載備份月份（供清空前備份狀態提示）
 * - action="cleanup_month"   : 清空指定月份之雲端照片與照片紀錄（僅限最高管理員；不影響出貨單據文字）
 * - action="cleanup_ghosts"  : 一鍵清理掃描出的雲端孤兒檔與失效照片紀錄（僅限最高管理員）
 */
export async function POST(req: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      action?: "record_download" | "cleanup_month" | "cleanup_ghosts";
      month?: string;
      label?: string;
      count?: number;
    };

    const supabase = getSupabaseServerClient();

    if (body.action === "record_download") {
      const auth = await requireStaffPerm(
        req,
        (s) => Boolean(s.is_admin || s.can_export_carrier_photos),
        "您的帳號無下載外車照片歸檔權限"
      );
      if (!auth.ok) return auth.response;

      const monthOrLabel = (body.month || body.label || "custom").trim();
      const count = Math.max(0, Math.floor(Number(body.count ?? 0)));
      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: monthOrLabel,
        action_label: "下載外車照片歸檔",
        detail_text: `打包下載外車出貨照片分類歸檔（區間：${monthOrLabel}，共 ${count} 張）`,
        operator_name: auth.session.display_name,
      });
      return NextResponse.json({ ok: true });
    }

    // 以下刪除與清理操作嚴格限定最高管理者
    const adminAuth = await requireAdmin(req);
    if (!adminAuth.ok) return adminAuth.response;

    if (body.action === "cleanup_month") {
      const month = (body.month || "").trim();
      if (!/^\d{4}-\d{2}$/.test(month)) {
        return NextResponse.json({ error: "請提供正確的月份格式（YYYY-MM）" }, { status: 400 });
      }
      const [y, m] = month.split("-").map(Number);
      const lastDay = new Date(y, m, 0).getDate();
      const startDate = `${month}-01`;
      const endDate = `${month}-${String(lastDay).padStart(2, "0")}`;

      const { data: rows } = await fetchAllSupabaseRows<
        Pick<
          RawPhotoRow,
          "id" | "schedule_id" | "storage_path" | "ship_date" | "created_at" | "file_size" | "file_size_kb"
        >
      >((from, to) =>
        supabase
          .from("shipment_photos")
          .select("id, schedule_id, storage_path, ship_date, created_at, file_size, file_size_kb")
          .gte("ship_date", startDate)
          .lte("ship_date", endDate)
          .range(from, to)
      );

      if (rows.length === 0) {
        return NextResponse.json({ ok: true, removedRows: 0, removedFiles: 0 });
      }

      const rowIds = rows.map((r) => r.id);
      const candidatePaths = Array.from(
        new Set(rows.map((r) => String(r.storage_path || "").trim()).filter(Boolean))
      );

      for (let i = 0; i < rowIds.length; i += 200) {
        const chunk = rowIds.slice(i, i + 200);
        const { error: delErr } = await supabase
          .from("shipment_photos")
          .delete()
          .in("id", chunk);
        if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 });
      }

      // 確認沒有其他月份仍引用同一 storage_path 後刪除實體圖檔
      const stillUsed = new Set<string>();
      for (let i = 0; i < candidatePaths.length; i += 200) {
        const chunk = candidatePaths.slice(i, i + 200);
        const { data: usedRows } = await supabase
          .from("shipment_photos")
          .select("storage_path")
          .in("storage_path", chunk);
        for (const u of usedRows ?? []) {
          if (u.storage_path) stillUsed.add(String(u.storage_path));
        }
      }

      const pathsToRemove = candidatePaths.filter((p) => !stillUsed.has(p));
      let removedFiles = 0;
      for (let i = 0; i < pathsToRemove.length; i += 100) {
        const chunk = pathsToRemove.slice(i, i + 100);
        const { error: rmErr } = await supabase.storage.from(SHIPMENT_PHOTO_BUCKET).remove(chunk);
        if (!rmErr) removedFiles += chunk.length;
      }

      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: `photo_cleanup_${month}`,
        action_label: "清空外車照片雲端",
        detail_text: `已清空 ${month} 雲端外車照片（刪除 ${rows.length} 筆紀錄、釋放 ${removedFiles} 張雲端圖檔，出貨單據文字完整保留）`,
        operator_name: adminAuth.session.display_name,
      });

      return NextResponse.json({
        ok: true,
        month,
        removedRows: rows.length,
        removedFiles,
      });
    }

    if (body.action === "cleanup_ghosts") {
      const scan = await performGhostScan(supabase);
      const staleIds = scan.stale_db_records.map((r) => r.id);
      const allPathsToDelete = Array.from(
        new Set([
          ...scan.orphan_storage_files.map((o) => o.path),
          ...scan.stale_storage_paths,
        ])
      );

      for (let i = 0; i < staleIds.length; i += 200) {
        const chunk = staleIds.slice(i, i + 200);
        await supabase.from("shipment_photos").delete().in("id", chunk);
      }

      let removedFiles = 0;
      for (let i = 0; i < allPathsToDelete.length; i += 100) {
        const chunk = allPathsToDelete.slice(i, i + 100);
        const { error: rmErr } = await supabase.storage.from(SHIPMENT_PHOTO_BUCKET).remove(chunk);
        if (!rmErr) removedFiles += chunk.length;
      }

      await recordAuditLog(supabase, {
        ref_type: "system",
        ref_id: "photo_ghost_cleanup",
        action_label: "清理外車幽靈照片",
        detail_text: `已清理 ${removedFiles} 個雲端幽靈圖檔、${staleIds.length} 筆失效紀錄（回收約 ${(
          scan.reclaimable_bytes /
          (1024 * 1024)
        ).toFixed(2)} MB）`,
        operator_name: adminAuth.session.display_name,
      });

      return NextResponse.json({
        ok: true,
        removedStorageFiles: removedFiles,
        removedDbRows: staleIds.length,
        reclaimedBytes: scan.reclaimable_bytes,
      });
    }

    return NextResponse.json({ error: "不支援的操作" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "外車照片歸檔操作失敗" },
      { status: 500 }
    );
  }
}
