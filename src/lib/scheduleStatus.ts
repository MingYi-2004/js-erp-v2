import type { ScheduleStatus } from "@/types/erp";

/**
 * 生產排程三階段狀態對應（方案 A：零 SQL 異動，底層沿用現有 CHECK 約束欄位值）
 *
 * Stage 0: DB "待排"        -> 顯示「待排」      -> 下一步按鈕「接單確認」
 * Stage 1: DB "已確認接單"  -> 顯示「接單確認」  -> 下一步按鈕「安排製作」
 * Stage 2: DB "部分完成"    -> 顯示「安排製作」  -> 下一步按鈕「製作完成」
 * Stage 3: DB "已完成"      -> 顯示「製作完成」  -> 已完工（無推進鈕，僅詳情可退回上一步）
 *
 * 舊資料相容：
 * - "裁板完成待沖孔" / "交期確定" -> 視為 Stage 2「安排製作」
 * - "日期有更動" -> 有 confirmed_by 視為 Stage 1「接單確認」，否則 Stage 0「待排」
 */
export type ScheduleStageIndex = 0 | 1 | 2 | 3;

export const SCHEDULE_STAGE_LABELS: Record<ScheduleStageIndex, string> = {
  0: "待排",
  1: "接單確認",
  2: "安排製作",
  3: "製作完成",
};

export const SCHEDULE_STAGE_DB_STATUS: Record<ScheduleStageIndex, ScheduleStatus> = {
  0: "待排",
  1: "已確認接單",
  2: "部分完成",
  3: "已完成",
};

export function getScheduleStageIndex(
  status?: string | null,
  confirmedBy?: string | null
): ScheduleStageIndex {
  switch (status) {
    case "已完成":
      return 3;
    case "部分完成":
    case "裁板完成待沖孔":
    case "交期確定":
      return 2;
    case "已確認接單":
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
  if (stage === 3) return "text-[var(--success)]";
  if (stage === 2) return "text-[var(--warning)]";
  if (stage === 1) return "text-[var(--primary)]";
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
      label: "安排製作",
      dbStatus: "部分完成",
      action: "report",
      buttonClass:
        "border border-[var(--warning)] bg-amber-50 text-[var(--warning)] hover:bg-amber-100/70",
    };
  }
  if (stage === 2) {
    return {
      nextStage: 3,
      label: "製作完成",
      dbStatus: "已完成",
      action: "report",
      buttonClass:
        "border border-[var(--success)] bg-[var(--site-jsh-bg)] text-[var(--success)] hover:opacity-90",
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
  if (stage <= 0) return null;
  const prevStage = (stage - 1) as ScheduleStageIndex;
  return {
    prevStage,
    label: SCHEDULE_STAGE_LABELS[prevStage],
    dbStatus: SCHEDULE_STAGE_DB_STATUS[prevStage],
  };
}
