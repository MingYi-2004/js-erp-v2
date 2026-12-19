import type { ScheduleStatus } from "@/types/erp";

/**
 * 生產排程狀態對應（零 SQL 異動，底層沿用現有 CHECK 約束欄位值）
 *
 * 生管週排程 3 階段顯示：待接單 → 製作中 → 製作完成
 * 組長看板 2 階段點擊：  接單確認（進製作中）→ 製作完成
 *
 * Stage 0: DB "待排"        -> 顯示「待接單」  -> 組長按鈕「接單確認」
 * Stage 1: DB "已確認接單"  -> 顯示「製作中」  -> 組長按鈕「製作完成」
 * Stage 2: DB "已完成"      -> 顯示「製作完成」-> 已完工（僅詳情可退回上一步）
 *
 * 舊資料相容：
 * - "部分完成" / "裁板完成待沖孔" / "交期確定" -> 視為 Stage 1「製作中」
 * - "日期有更動" -> 有 confirmed_by 視為 Stage 1「製作中」，否則 Stage 0「待接單」
 */
export type ScheduleStageIndex = 0 | 1 | 2;

export const SCHEDULE_STAGE_LABELS: Record<ScheduleStageIndex, string> = {
  0: "待接單",
  1: "製作中",
  2: "製作完成",
};

export const SCHEDULE_STAGE_DB_STATUS: Record<ScheduleStageIndex, ScheduleStatus> = {
  0: "待排",
  1: "已確認接單",
  2: "已完成",
};

export function getScheduleStageIndex(
  status?: string | null,
  confirmedBy?: string | null
): ScheduleStageIndex {
  switch (status) {
    case "已完成":
      return 2;
    case "已確認接單":
    case "部分完成":
    case "裁板完成待沖孔":
    case "交期確定":
      return 1;
    case "日期有更動":
      return confirmedBy ? 1 : 0;
    default:
      return 0;
  }
}

export function isScheduleCompleted(status?: string | null): boolean {
  return status === "已完成";
}

export function getScheduleStatusLabel(
  status?: string | null,
  confirmedBy?: string | null
): string {
  return SCHEDULE_STAGE_LABELS[getScheduleStageIndex(status, confirmedBy)];
}

export function getScheduleStatusTextClass(
  status?: string | null,
  confirmedBy?: string | null
): string {
  const stage = getScheduleStageIndex(status, confirmedBy);
  if (stage === 2) return "text-[var(--success)]";
  if (stage === 1) return "text-[var(--warning)]";
  return "text-[var(--muted-foreground)]";
}

export interface NextScheduleStep {
  nextStage: ScheduleStageIndex;
  label: string;
  dbStatus: ScheduleStatus;
  action: "confirm" | "report";
  buttonClass: string;
}

export function getNextScheduleStep(
  status?: string | null,
  confirmedBy?: string | null
): NextScheduleStep | null {
  const stage = getScheduleStageIndex(status, confirmedBy);
  if (stage === 0) {
    return {
      nextStage: 1,
      label: "接單確認",
      dbStatus: "已確認接單",
      action: "confirm",
      buttonClass:
        "bg-[var(--primary)] text-[var(--primary-foreground)] border border-[var(--primary)] hover:opacity-90",
    };
  }
  if (stage === 1) {
    return {
      nextStage: 2,
      label: "製作完成",
      dbStatus: "已完成",
      action: "report",
      buttonClass:
        "border border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--success)] hover:bg-[var(--success)] hover:text-white",
    };
  }
  return null;
}

export interface PrevScheduleStep {
  prevStage: ScheduleStageIndex;
  label: string;
  dbStatus: ScheduleStatus;
}

export function getPrevScheduleStep(
  status?: string | null,
  confirmedBy?: string | null
): PrevScheduleStep | null {
  const stage = getScheduleStageIndex(status, confirmedBy);
  if (stage === 2) {
    return { prevStage: 1, label: "製作中", dbStatus: "已確認接單" };
  }
  if (stage === 1) {
    return { prevStage: 0, label: "待接單", dbStatus: "待排" };
  }
  return null;
}
