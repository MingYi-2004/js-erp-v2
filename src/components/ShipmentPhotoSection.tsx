"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Camera,
  FolderOpen,
  Loader2,
  Trash2,
  Download,
  X,
  ImagePlus,
} from "lucide-react";
import { NoticeDialog } from "@/components/NoticeDialog";
import { useIsPcDevice } from "@/lib/deviceCheck";
import type { ShipmentPhotoItem } from "@/types/erp";

interface ShipmentPhotoSectionProps {
  scheduleIds: string[];
  customerName: string;
  moNo?: string;
  shipDate?: string;
  canUpload: boolean;
  canDelete?: boolean;
  isOnline: boolean;
  onPhotosChanged?: (count: number) => void;
}

/**
 * 手機端自動壓縮圖片（寬度最大 1600px、JPEG 0.82，約 200~400KB）
 * 兼顧文字／貨品清晰度與 4G/5G 現場秒傳體驗，節省雲端儲存空間
 */
async function compressImageFile(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.size <= 350 * 1024) {
    return file;
  }
  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const maxEdge = 1600;
      let { width, height } = img;
      if (width > maxEdge || height > maxEdge) {
        if (width >= height) {
          height = Math.round((height * maxEdge) / width);
          width = maxEdge;
        } else {
          width = Math.round((width * maxEdge) / height);
          height = maxEdge;
        }
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(file);
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (!blob || blob.size >= file.size) {
            resolve(file);
            return;
          }
          const baseName = file.name.replace(/\.[^.]+$/, "") || "shipment";
          resolve(new File([blob], `${baseName}.jpg`, { type: "image/jpeg" }));
        },
        "image/jpeg",
        0.82
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };
    img.src = objectUrl;
  });
}

function formatPhotoTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(
    2,
    "0"
  )} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * 出貨裝車拍照與雲端分類資料夾歸檔共用元件（外車配送啟用，日後外務配送可直接共用）
 */
export function ShipmentPhotoSection({
  scheduleIds,
  customerName,
  moNo = "",
  shipDate = "",
  canUpload,
  canDelete,
  isOnline,
  onPhotosChanged,
}: ShipmentPhotoSectionProps) {
  const effectiveCanDelete = canDelete ?? canUpload;
  const isPcDevice = useIsPcDevice();
  const [photos, setPhotos] = useState<ShipmentPhotoItem[]>([]);
  const [pendingPreviews, setPendingPreviews] = useState<
    Array<{ id: string; url: string; name: string }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [okMsg, setOkMsg] = useState("");
  const [lightboxPhoto, setLightboxPhoto] = useState<ShipmentPhotoItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ShipmentPhotoItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const albumInputRef = useRef<HTMLInputElement | null>(null);
  const onPhotosChangedRef = useRef(onPhotosChanged);
  onPhotosChangedRef.current = onPhotosChanged;
  const loadedKeyRef = useRef<string>("");
  const idsKey = scheduleIds.join(",");

  const fetchPhotos = useCallback(async (targetKey: string) => {
    if (!targetKey) {
      setPhotos([]);
      setLoading(false);
      return;
    }
    const isSwitchingOrder = loadedKeyRef.current !== targetKey;
    if (isSwitchingOrder) setLoading(true);
    try {
      const res = await fetch(`/api/shipping/photos?scheduleIds=${encodeURIComponent(targetKey)}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json()) as { photos?: ShipmentPhotoItem[] };
      const list = json.photos ?? [];
      loadedKeyRef.current = targetKey;
      setPhotos(list);
      onPhotosChangedRef.current?.(list.length);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setErrorMsg("");
    setOkMsg("");
    void fetchPhotos(idsKey);
  }, [idsKey, fetchPhotos]);

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || scheduleIds.length === 0) return;
    if (!isOnline) {
      setErrorMsg("目前離線，無法上傳照片");
      return;
    }
    const files = Array.from(fileList);
    // 拍照／選圖後立即顯示本地預覽縮圖，避免現場感覺沒反應
    const localItems = files.map((f, idx) => ({
      id: `pending_${Date.now()}_${idx}`,
      url: URL.createObjectURL(f),
      name: f.name || "裝車照片",
    }));
    setPendingPreviews((prev) => [...localItems, ...prev]);
    setUploading(true);
    setErrorMsg("");
    setOkMsg("");
    const added: ShipmentPhotoItem[] = [];
    const errors: string[] = [];

    try {
      for (let i = 0; i < files.length; i++) {
        const rawFile = files[i];
        const previewItem = localItems[i];
        const compressed = await compressImageFile(rawFile);
        const fd = new FormData();
        fd.append("file", compressed);
        fd.append("schedule_ids", JSON.stringify(scheduleIds));
        fd.append("customer_name", customerName);
        fd.append("mo_no", moNo);
        fd.append("ship_date", shipDate);

        const res = await fetch("/api/shipping/photos", {
          method: "POST",
          body: fd,
        });
        const json = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          photo?: ShipmentPhotoItem;
          error?: string;
        };
        if (res.ok && json.ok && json.photo) {
          added.push({
            ...json.photo,
            signed_url: json.photo.signed_url || previewItem.url,
          });
        } else {
          errors.push(json.error || "上傳失敗");
        }
        setPendingPreviews((prev) => prev.filter((p) => p.id !== previewItem.id));
        if (json.photo?.signed_url) {
          URL.revokeObjectURL(previewItem.url);
        }
      }

      if (added.length > 0) {
        setPhotos((prev) => {
          const next = [...added, ...prev];
          onPhotosChangedRef.current?.(next.length);
          return next;
        });
        setOkMsg(`已成功上傳 ${added.length} 張照片並歸檔至雲端資料夾`);
      }
      if (errors.length > 0) {
        setErrorMsg(errors[0]);
      }
    } finally {
      setUploading(false);
      setPendingPreviews((prev) => {
        for (const p of prev) {
          if (localItems.some((l) => l.id === p.id)) {
            URL.revokeObjectURL(p.url);
          }
        }
        return prev.filter((p) => !localItems.some((l) => l.id === p.id));
      });
      if (cameraInputRef.current) cameraInputRef.current.value = "";
      if (albumInputRef.current) albumInputRef.current.value = "";
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setDeleting(true);
    setErrorMsg("");
    setOkMsg("");
    try {
      const res = await fetch("/api/shipping/photos", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: target.id, storage_path: target.storage_path }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        setErrorMsg(json.error || "刪除失敗");
        return;
      }
      if (lightboxPhoto?.id === target.id) setLightboxPhoto(null);
      setPhotos((prev) => {
        const next = prev.filter((p) => p.storage_path !== target.storage_path);
        onPhotosChangedRef.current?.(next.length);
        return next;
      });
    } finally {
      setDeleting(false);
    }
  };

  const latestFolder = photos[0]?.folder_label || "";

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 space-y-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-bold text-[var(--foreground)]">
          <Camera className="h-3.5 w-3.5 text-[var(--primary)]" />
          <span>裝車出貨照片 ({photos.length})</span>
        </div>

        {canUpload && (
          <div className="flex items-center gap-1.5">
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={(e) => void handleFilesSelected(e.target.files)}
              className="hidden"
            />
            <input
              ref={albumInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={(e) => void handleFilesSelected(e.target.files)}
              className="hidden"
            />
            <button
              type="button"
              disabled={!isOnline || uploading}
              onClick={() => cameraInputRef.current?.click()}
              className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 text-[11px] font-bold text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {uploading ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Camera className="h-3 w-3" />
              )}
              拍照
            </button>
            <button
              type="button"
              disabled={!isOnline || uploading}
              onClick={() => albumInputRef.current?.click()}
              className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--secondary)] disabled:opacity-40"
            >
              <ImagePlus className="h-3 w-3 text-[var(--primary)]" />
              相簿選取
            </button>
          </div>
        )}
      </div>

      {latestFolder && (
        <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border)]/70 bg-[var(--card)] px-2 py-1 text-[10.5px] text-[var(--muted-foreground)]">
          <FolderOpen className="h-3 w-3 shrink-0 text-[var(--primary)]" />
          <span className="truncate font-mono">雲端資料夾：{latestFolder}</span>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-lg border border-[var(--error)] bg-red-50 px-2.5 py-1.5 text-[11px] text-[var(--error)]">
          {errorMsg}
        </div>
      )}

      {okMsg && !errorMsg && (
        <div className="rounded-lg border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--success)]">
          {okMsg}
        </div>
      )}

      {loading && photos.length === 0 && pendingPreviews.length === 0 ? (
        <div className="flex min-h-[48px] items-center justify-center py-3 text-[11px] text-[var(--muted-foreground)]">
          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          載入照片中...
        </div>
      ) : photos.length === 0 && pendingPreviews.length === 0 ? (
        <div className="flex min-h-[48px] items-center justify-center py-3 text-center text-[11px] text-[var(--muted-foreground)]">
          尚未上傳裝車出貨照片（上傳時自動壓縮並歸檔至雲端分類資料夾）
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          {pendingPreviews.map((pv) => (
            <div
              key={pv.id}
              className="relative overflow-hidden rounded-lg border border-[var(--primary)] bg-[var(--card)]"
            >
              <div className="relative aspect-square w-full overflow-hidden bg-[var(--secondary)]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={pv.url}
                  alt={pv.name}
                  className="h-full w-full object-cover opacity-70"
                />
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/35 text-[10px] font-bold text-white">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  上傳中...
                </div>
              </div>
              <div className="px-1.5 py-1 text-[9.5px] text-[var(--primary)] font-semibold truncate">
                正在歸檔雲端
              </div>
            </div>
          ))}
          {photos.map((p) => (
            <div
              key={p.id}
              className="group relative overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--card)]"
            >
              <button
                type="button"
                onClick={() => setLightboxPhoto(p)}
                className="block w-full aspect-square overflow-hidden bg-[var(--secondary)]"
              >
                {p.signed_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={p.signed_url}
                    alt={p.file_name || "裝車照片"}
                    className="h-full w-full object-cover transition-transform group-hover:scale-105"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-[10px] text-[var(--muted-foreground)]">
                    無法預覽
                  </div>
                )}
              </button>
              <div className="px-1.5 py-1 text-[9.5px] text-[var(--muted-foreground)] flex items-center justify-between gap-1">
                <span className="truncate">{p.uploaded_by}</span>
                <span className="shrink-0 font-mono">{formatPhotoTime(p.created_at).slice(0, 5)}</span>
              </div>
              {effectiveCanDelete && (
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => setDeleteTarget(p)}
                  aria-label="刪除照片"
                  className="absolute right-1 top-1 rounded-full bg-black/55 p-1 text-white hover:bg-[var(--error)] transition-colors"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* 全螢幕預覽燈箱 */}
      {lightboxPhoto && (
        <div
          className="fixed inset-0 z-[70] flex flex-col items-center justify-center bg-black/85 p-4"
          onClick={() => setLightboxPhoto(null)}
        >
          <div
            className="w-full max-w-2xl space-y-2"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 text-xs text-white">
              <div className="min-w-0">
                <div className="font-bold truncate">
                  {lightboxPhoto.folder_label || lightboxPhoto.customer_name}
                </div>
                <div className="text-[11px] text-white/75">
                  上傳：{lightboxPhoto.uploaded_by} · {formatPhotoTime(lightboxPhoto.created_at)}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {isPcDevice && lightboxPhoto.signed_url && (
                  <a
                    href={lightboxPhoto.signed_url}
                    target="_blank"
                    rel="noreferrer"
                    download={lightboxPhoto.file_name || "shipment-photo.jpg"}
                    className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-white/25"
                  >
                    <Download className="h-3.5 w-3.5" />
                    原圖下載
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setLightboxPhoto(null)}
                  className="rounded-lg bg-white/15 p-1.5 text-white hover:bg-white/25"
                  aria-label="關閉預覽"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="max-h-[75vh] overflow-hidden rounded-xl bg-black flex items-center justify-center">
              {lightboxPhoto.signed_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={lightboxPhoto.signed_url}
                  alt={lightboxPhoto.file_name || "裝車照片"}
                  className="max-h-[75vh] max-w-full object-contain"
                />
              ) : (
                <div className="py-20 text-xs text-white/70">照片連結已過期，請重新開啟</div>
              )}
            </div>
          </div>
        </div>
      )}

      <NoticeDialog
        open={Boolean(deleteTarget)}
        mode="confirm"
        title="貼心提醒"
        danger
        message="確定要刪除這張裝車出貨照片嗎？（雲端歸檔檔案將一併移除）"
        confirmText="確認刪除"
        cancelText="取消"
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
