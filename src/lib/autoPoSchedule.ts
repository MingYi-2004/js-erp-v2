import { getRestDayInfo } from "@/lib/twHolidays";

export interface EffectiveAutoPoDate {
  ym: string;             // YYYY-MM
  nominalDate: string;    // 原設定日期 YYYY-MM-DD（例：每月 25 號）
  effectiveDate: string;  // 遇週末／國定假日自動提前後之實際下單日 YYYY-MM-DD
  shiftedEarlier: boolean;
  shiftReason: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * 計算指定年月的定期下訂實際觸發日：
 * 預設每月 25 號（1~28 可調），若遇週六、週日或台灣國定假日則自動往前提早至前一個上班日。
 */
export function getEffectiveAutoPoDate(
  year: number,
  monthIndex: number, // 0-11
  dayOfMonth = 25
): EffectiveAutoPoDate {
  const clampedDay = Math.max(1, Math.min(28, Math.floor(dayOfMonth || 25)));
  const ym = `${year}-${pad2(monthIndex + 1)}`;
  const nominalDate = `${ym}-${pad2(clampedDay)}`;

  const nominalRest = getRestDayInfo(nominalDate);
  let curDay = clampedDay;
  let effectiveDate = nominalDate;

  while (curDay > 1 && getRestDayInfo(effectiveDate).isRestDay) {
    curDay -= 1;
    effectiveDate = `${ym}-${pad2(curDay)}`;
  }

  const shiftedEarlier = effectiveDate !== nominalDate;
  const shiftReason = shiftedEarlier
    ? `原 ${nominalDate.slice(5)} 遇${nominalRest.holidayName || "例假日"}，自動提前至 ${effectiveDate.slice(5)}`
    : "";

  return {
    ym,
    nominalDate,
    effectiveDate,
    shiftedEarlier,
    shiftReason,
  };
}

export function addDaysToIso(baseIso: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(baseIso);
  const d = m
    ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    : new Date();
  d.setDate(d.getDate() + Math.max(0, Math.floor(days)));
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
