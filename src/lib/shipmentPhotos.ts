import type { SupabaseClient } from "@supabase/supabase-js";
import { recordAuditLog } from "@/lib/auditLog";

export const SHIPMENT_PHOTO_BUCKET = "shipment-photos";

export interface StoragePhotoObject {
  path: string;
  size: number;
  created_at: string | null;
  updated_at: string | null;
}

/**
 * 清理指定排程單 ID 關聯的所有出貨照片（轉單自取／外務、作廢、或清理舊年度共用）
 * - 自動檢查併車共用保護：同一 storage_path 若仍有其他排程單引用，只解除本單關聯，絕不誤刪他單照片
 * - 若無其他單據引用，同步從 Supabase Storage 刪除圖檔以釋放雲端空間
 */
export async function cleanupPhotosForSchedules(
  supabase: SupabaseClient,
  scheduleIds: string[],
  operatorName: string,
  reasonLabel: string
): Promise<{ removedRows: number; removedFiles: number }> {
  const cleanIds = Array.from(new Set(scheduleIds.map((s) => String(s || "").trim()).filter(Boolean)));
  if (cleanIds.length === 0) return { removedRows: 0, removedFiles: 0 };

  const { data: rows, error } = await supabase
    .from("shipment_photos")
    .select("id, schedule_id, storage_path, folder_label")
    .in("schedule_id", cleanIds);

  if (error || !rows || rows.length === 0) {
    return { removedRows: 0, removedFiles: 0 };
  }

  const candidatePaths = Array.from(
    new Set(rows.map((r) => String(r.storage_path || "").trim()).filter(Boolean))
  );

  // 先刪除這些排程單的照片關聯列
  const { error: delErr } = await supabase
    .from("shipment_photos")
    .delete()
    .in("schedule_id", cleanIds);

  if (delErr) {
    return { removedRows: 0, removedFiles: 0 };
  }

  // 檢查哪些 storage_path 已經沒有任何其他單據引用（保護併車共用照片）
  const unreferencedPaths: string[] = [];
  if (candidatePaths.length > 0) {
    const { data: stillUsed } = await supabase
      .from("shipment_photos")
      .select("storage_path")
      .in("storage_path", candidatePaths);

    const usedSet = new Set(
      (stillUsed ?? []).map((r) => String(r.storage_path || "").trim()).filter(Boolean)
    );
    for (const p of candidatePaths) {
      if (!usedSet.has(p)) {
        unreferencedPaths.push(p);
      }
    }
  }

  let removedFiles = 0;
  if (unreferencedPaths.length > 0) {
    for (let i = 0; i < unreferencedPaths.length; i += 100) {
      const chunk = unreferencedPaths.slice(i, i + 100);
      const { error: rmErr } = await supabase.storage.from(SHIPMENT_PHOTO_BUCKET).remove(chunk);
      if (!rmErr) removedFiles += chunk.length;
    }
  }

  await recordAuditLog(supabase, {
    ref_type: "schedule",
    ref_id: cleanIds[0],
    action_label: "自動清除外車照片",
    detail_text: `${reasonLabel}｜已清除 ${rows.length} 筆紀錄、釋放 ${removedFiles} 個雲端圖檔`,
    operator_name: operatorName,
  });

  return { removedRows: rows.length, removedFiles };
}

/**
 * 遞迴列出 shipment-photos 雲端儲存桶內的所有實體圖檔（支援 YYYY-MM/orderFolder/file 三層結構）
 */
export async function listAllStoragePhotoObjects(
  supabase: SupabaseClient,
  maxDepth = 4
): Promise<StoragePhotoObject[]> {
  const results: StoragePhotoObject[] = [];

  async function walk(prefix: string, depth: number) {
    if (depth > maxDepth) return;
    let offset = 0;
    const limit = 200;

    while (true) {
      const { data, error } = await supabase.storage
        .from(SHIPMENT_PHOTO_BUCKET)
        .list(prefix, { limit, offset, sortBy: { column: "name", order: "asc" } });

      if (error || !data || data.length === 0) break;

      for (const entry of data) {
        const name = String(entry.name || "").trim();
        if (!name || name === ".emptyFolderPlaceholder") continue;
        const fullPath = prefix ? `${prefix}/${name}` : name;
        // Supabase Storage list 中資料夾的 id === null 且 metadata === null
        const isFolder = entry.id === null && !entry.metadata;
        if (isFolder) {
          await walk(fullPath, depth + 1);
        } else {
          const metaSize =
            entry.metadata && typeof entry.metadata.size === "number"
              ? entry.metadata.size
              : 0;
          results.push({
            path: fullPath,
            size: metaSize,
            created_at: entry.created_at ?? null,
            updated_at: entry.updated_at ?? null,
          });
        }
      }

      if (data.length < limit) break;
      offset += limit;
    }
  }

  await walk("", 0);
  return results;
}
