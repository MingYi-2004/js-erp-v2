"use client";

import React, { useEffect, useState } from "react";
import type { AuditRefType, DocumentAuditLogItem } from "@/lib/auditLog";

function formatShortDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(
    2,
    "0"
  )} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

interface DocumentAuditHistoryCardProps {
  refType: AuditRefType;
  refIds: string[];
  refreshKey?: number | string;
}

/**
 * 單據操作異動歷史卡片（PC/平板顯示於右側詳情欄、手機顯示於詳情浮窗；版型比照客戶預扣「出貨異動歷史」）
 */
export function DocumentAuditHistoryCard({
  refType,
  refIds,
  refreshKey = 0,
}: DocumentAuditHistoryCardProps) {
  const [logs, setLogs] = useState<DocumentAuditLogItem[]>([]);
  const [expanded, setExpanded] = useState(false);
  const idsKey = refIds.filter(Boolean).sort().join(",");

  useEffect(() => {
    if (!idsKey) {
      setLogs([]);
      return;
    }
    let cancelled = false;
    fetch(
      `/api/audit-logs?refType=${encodeURIComponent(refType)}&refIds=${encodeURIComponent(
        idsKey
      )}&limit=30`,
      { cache: "no-store" }
    )
      .then((r) => r.json())
      .then((j: { items?: DocumentAuditLogItem[] }) => {
        if (!cancelled) setLogs(j.items ?? []);
      })
      .catch(() => {
        if (!cancelled) setLogs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [refType, idsKey, refreshKey]);

  const visibleLogs = expanded ? logs : logs.slice(0, 5);

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3.5 space-y-2">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-[var(--foreground)]">操作異動歷史</span>
        <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
          {logs.length} 筆
        </span>
      </div>

      {logs.length === 0 ? (
        <div className="text-[11px] text-[var(--muted-foreground)]">尚無操作異動紀錄</div>
      ) : (
        <div className="space-y-1.5">
          {visibleLogs.map((log) => (
            <div
              key={log.id}
              className="flex items-start justify-between gap-2 border-t border-[var(--border)] pt-1.5 first:border-0 first:pt-0 text-[11px]"
            >
              <div className="min-w-0 flex-1">
                <div className="font-medium text-[var(--foreground)]">
                  {log.action_label}
                </div>
                <div className="text-[10px] text-[var(--muted-foreground)]">
                  {formatShortDateTime(log.created_at)} · {log.operator_name}
                </div>
                {log.detail_text && (
                  <div className="text-[10px] text-[var(--secondary-foreground)] break-words">
                    {log.detail_text}
                  </div>
                )}
              </div>
            </div>
          ))}
          {logs.length > 5 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="w-full pt-1 text-center text-[10.5px] font-medium text-[var(--primary)] hover:underline"
            >
              {expanded ? "收合較早紀錄" : `展開全部 ${logs.length} 筆紀錄`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
