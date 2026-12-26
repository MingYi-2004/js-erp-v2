import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaff, requireStaffPerm } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";
import { getTaiwanDateIso } from "@/lib/taiwanTime";

const BUCKET_NAME = "shipment-photos";
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10MB 防護上限（前端已自動壓縮約 200~400KB）
let bucketVerified = false;

async function ensurePrivateBucket(supabase: SupabaseClient): Promise<void> {
  if (bucketVerified) return;
  const { data } = await supabase.storage.getBucket(BUCKET_NAME);
  if (data) {
    bucketVerified = true;
    return;
  }
  const { error } = await supabase.storage.createBucket(BUCKET_NAME, {
    public: false,
    fileSizeLimit: MAX_UPLOAD_BYTES,
    allowedMimeTypes: ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"],
  });
  if (!error || error.message.toLowerCase().includes("already exists")) {
    bucketVerified = true;
  }
}

function sanitizeAsciiSegment(raw: string, fallback: string): string {
  const cleaned = (raw || "")
    .replace(/[^A-Za-z0-9_-]+/g, "")
    .slice(0, 32);
  return cleaned || fallback;
}

/**
 * 出貨拍照與雲端資料夾歸檔 API（共用元件：外車配送優先啟用，未來外務可直接復用）
 * - GET ?scheduleIds=id1,id2：查詢該出貨單照片並產生 1 小時私有簽章預覽網址
 * - POST (multipart/form-data)：上傳壓縮後照片至 Supabase Storage 並依「年月 / 日期_客戶_單號」歸檔
 * - DELETE：刪除指定照片紀錄（若無其他同車趟單據共用則一併移除雲端檔案）
 */
export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ photos: [] });
  }

  const { searchParams } = new URL(req.url);
  const rawIds = (searchParams.get("scheduleIds") || "").trim();
  const scheduleIds = rawIds
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (scheduleIds.length === 0) {
    return NextResponse.json({ photos: [] });
  }

  try {
    const supabase = getSupabaseServerClient();
    const { data, error } = await supabase
      .from("shipment_photos")
      .select("*")
      .in("schedule_id", scheduleIds)
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) {
      return NextResponse.json({ error: error.message, photos: [] }, { status: 500 });
    }

    // 同一張併車／多品項共用照片依 storage_path 去重，避免重複顯示多張縮圖
    const dedupMap = new Map<string, Record<string, unknown>>();
    for (const row of data ?? []) {
      const key = String(row.storage_path || row.id);
      if (!dedupMap.has(key)) {
        dedupMap.set(key, row as Record<string, unknown>);
      }
    }
    const uniqueRows = Array.from(dedupMap.values());
    const paths = uniqueRows
      .map((r) => String(r.storage_path || "").trim())
      .filter(Boolean);

    const signedUrlMap = new Map<string, string>();
    if (paths.length > 0) {
      const { data: signedList } = await supabase.storage
        .from(BUCKET_NAME)
        .createSignedUrls(paths, 3600);
      for (const item of signedList ?? []) {
        if (item.path && item.signedUrl) {
          signedUrlMap.set(item.path, item.signedUrl);
        }
      }
    }

    const photos = uniqueRows.map((r) => ({
      ...r,
      signed_url: signedUrlMap.get(String(r.storage_path || "")) || "",
    }));

    return NextResponse.json({ photos });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "讀取照片失敗", photos: [] },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) =>
      Boolean(
        s.can_external_carrier ||
          s.can_driver ||
          s.can_dispatch ||
          s.can_ship_kiosk ||
          s.can_schedule
      ),
    "您的帳號無上傳出貨照片權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const formData = await req.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "請選擇要上傳的照片" }, { status: 400 });
    }
    if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: "照片檔案大小異常（單張上限 10MB）" },
        { status: 400 }
      );
    }

    let scheduleIds: string[] = [];
    const rawScheduleIds = String(formData.get("schedule_ids") || "").trim();
    if (rawScheduleIds) {
      try {
        const parsed = JSON.parse(rawScheduleIds) as unknown;
        if (Array.isArray(parsed)) {
          scheduleIds = parsed.map((x) => String(x || "").trim()).filter(Boolean);
        }
      } catch {
        scheduleIds = rawScheduleIds
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);
      }
    }
    if (scheduleIds.length === 0) {
      return NextResponse.json({ error: "缺少對應的出貨單 ID" }, { status: 400 });
    }

    const customerName = String(formData.get("customer_name") || "").trim() || "客戶";
    const moNo = String(formData.get("mo_no") || "").trim();
    const shipDate = String(formData.get("ship_date") || "").trim() || getTaiwanDateIso();
    const note = String(formData.get("note") || "").trim();
    const yearMonth = /^\d{4}-\d{2}/.test(shipDate) ? shipDate.slice(0, 7) : getTaiwanDateIso().slice(0, 7);

    // 雲端資料夾可讀名稱（中文）與安全 Storage 路徑（純 ASCII 杜絕編碼錯誤）
    const folderLabel = `${yearMonth} / ${shipDate}_${customerName}_${moNo || "無單號"}`;
    const safeMo = sanitizeAsciiSegment(moNo, "NOMO");
    const safeDate = sanitizeAsciiSegment(shipDate, "DATE");
    const safeGroupPrefix = sanitizeAsciiSegment(scheduleIds[0].slice(0, 8), "ORDER");
    const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
    const storagePath = `${yearMonth}/${safeDate}_${safeMo}_${safeGroupPrefix}/${Date.now()}_${Math.random()
      .toString(36)
      .slice(2, 7)}.${ext}`;

    const supabase = getSupabaseServerClient();
    await ensurePrivateBucket(supabase);

    const fileBuf = Buffer.from(await file.arrayBuffer());
    const { error: uploadErr } = await supabase.storage
      .from(BUCKET_NAME)
      .upload(storagePath, fileBuf, {
        contentType: file.type || "image/jpeg",
        upsert: false,
      });

    if (uploadErr) {
      return NextResponse.json({ error: `雲端上傳失敗：${uploadErr.message}` }, { status: 500 });
    }

    const fileSizeKb = Math.max(1, Math.round(file.size / 1024));
    const rowsFull = scheduleIds.map((sid) => ({
      ref_type: "SCHEDULE",
      ref_id: sid,
      schedule_id: sid,
      storage_path: storagePath,
      storage_bucket: BUCKET_NAME,
      mo_no: moNo,
      customer_name: customerName,
      ship_date: shipDate,
      folder_label: folderLabel,
      file_name: file.name || `photo.${ext}`,
      file_size: file.size,
      file_size_kb: fileSizeKb,
      note,
      matched_by: "manual",
      uploaded_by: auth.session.display_name,
    }));

    let { data: inserted, error: dbErr } = await supabase
      .from("shipment_photos")
      .insert(rowsFull)
      .select("*");

    // 相容不同版本 schema（移除新舊可選欄位再重試）
    if (
      dbErr &&
      (dbErr.message.includes("storage_bucket") ||
        dbErr.message.includes("file_name") ||
        dbErr.message.includes("file_size") ||
        dbErr.message.includes("ref_type") ||
        dbErr.message.includes("ref_id") ||
        dbErr.message.includes("note"))
    ) {
      const rowsCompat = scheduleIds.map((sid) => ({
        ...(dbErr?.message.includes("ref_type") ? {} : { ref_type: "SCHEDULE" }),
        ...(dbErr?.message.includes("ref_id") ? {} : { ref_id: sid }),
        schedule_id: sid,
        storage_path: storagePath,
        mo_no: moNo,
        customer_name: customerName,
        ship_date: shipDate,
        folder_label: folderLabel,
        matched_by: "manual",
        uploaded_by: auth.session.display_name,
      }));
      const retry = await supabase.from("shipment_photos").insert(rowsCompat).select("*");
      inserted = retry.data;
      dbErr = retry.error;
    }

    if (dbErr) {
      await supabase.storage.from(BUCKET_NAME).remove([storagePath]);
      return NextResponse.json({ error: dbErr.message }, { status: 500 });
    }

    const { data: signed } = await supabase.storage
      .from(BUCKET_NAME)
      .createSignedUrl(storagePath, 3600);

    await recordAuditLog(supabase, {
      ref_type: "schedule",
      ref_id: scheduleIds[0],
      action_label: "上傳外車裝車照",
      detail_text: `${customerName}${moNo ? `（${moNo}）` : ""}｜歸檔：${folderLabel}${
        note ? `｜${note}` : ""
      }`,
      operator_name: auth.session.display_name,
    });

    const primaryPhoto = inserted?.[0] ?? null;
    return NextResponse.json({
      ok: true,
      photo: primaryPhoto
        ? { ...primaryPhoto, signed_url: signed?.signedUrl || "" }
        : null,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "上傳照片失敗" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) =>
      Boolean(
        s.can_external_carrier ||
          s.can_driver ||
          s.can_dispatch ||
          s.can_ship_kiosk ||
          s.can_schedule
      ),
    "您的帳號無刪除出貨照片權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as { id?: string; storage_path?: string };
    const id = (body.id || "").trim();
    const storagePathInput = (body.storage_path || "").trim();
    if (!id && !storagePathInput) {
      return NextResponse.json({ error: "缺少要刪除的照片 ID" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    let targetPath = storagePathInput;
    let refScheduleId = id;
    let folderLabel = "";
    const linkedScheduleIds = new Set<string>();

    if (id) {
      const { data: row } = await supabase
        .from("shipment_photos")
        .select("id, schedule_id, storage_path, folder_label")
        .eq("id", id)
        .maybeSingle();
      if (row) {
        targetPath = String(row.storage_path || targetPath);
        refScheduleId = String(row.schedule_id || id);
        folderLabel = String(row.folder_label || "");
        if (row.schedule_id) linkedScheduleIds.add(String(row.schedule_id));
      }
    }

    if (targetPath) {
      const { data: siblings } = await supabase
        .from("shipment_photos")
        .select("schedule_id, folder_label")
        .eq("storage_path", targetPath);
      for (const s of siblings ?? []) {
        if (s.schedule_id) linkedScheduleIds.add(String(s.schedule_id));
        if (!folderLabel && s.folder_label) folderLabel = String(s.folder_label);
      }
    }

    // 存證防竄改：已裝車出廠之外車單照片禁止一般員工直接刪除（須先撤銷出廠或由最高管理者處理）
    if (!auth.session.is_admin && linkedScheduleIds.size > 0) {
      const { data: shippedRows } = await supabase
        .from("production_schedules")
        .select("id")
        .in("id", Array.from(linkedScheduleIds))
        .eq("shipping_status", "shipped")
        .limit(1);
      if (shippedRows && shippedRows.length > 0) {
        return NextResponse.json(
          {
            error:
              "此出貨單已裝車出廠，不可直接刪除存證照片（請先撤銷出廠或聯繫管理者處理）",
          },
          { status: 403 }
        );
      }
    }

    if (targetPath) {
      // 同批次共用的照片一併移除關聯紀錄與雲端檔案
      const { error: delErr } = await supabase
        .from("shipment_photos")
        .delete()
        .eq("storage_path", targetPath);
      if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 });
      await supabase.storage.from(BUCKET_NAME).remove([targetPath]);
    } else if (id) {
      const { error: delErr } = await supabase.from("shipment_photos").delete().eq("id", id);
      if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 });
    }

    await recordAuditLog(supabase, {
      ref_type: "schedule",
      ref_id: refScheduleId,
      action_label: "刪除外車裝車照",
      detail_text: folderLabel ? `移除歸檔照片：${folderLabel}` : "移除裝車照片",
      operator_name: auth.session.display_name,
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "刪除照片失敗" },
      { status: 500 }
    );
  }
}
