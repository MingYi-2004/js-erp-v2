/**
 * 台灣時區（Asia/Taipei, UTC+8）共用日期時間工具
 * 避免 Vercel 伺服器（UTC）於台灣凌晨 00:00~07:59 產生少一天的單號或紀錄時間
 */

export interface TaiwanDateParts {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
}

export function getTaiwanDateParts(date: Date = new Date()): TaiwanDateParts {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  const rawHour = pick("hour");
  return {
    year: pick("year"),
    month: pick("month"),
    day: pick("day"),
    hour: rawHour === "24" ? "00" : rawHour,
    minute: pick("minute"),
    second: pick("second"),
  };
}

/** YYYY-MM-DD（台灣時區） */
export function getTaiwanDateIso(date: Date = new Date()): string {
  const p = getTaiwanDateParts(date);
  return `${p.year}-${p.month}-${p.day}`;
}

/** YYYYMMDD（台灣時區，供 PO 單號前綴用） */
export function getTaiwanCompactDate(date: Date = new Date()): string {
  const p = getTaiwanDateParts(date);
  return `${p.year}${p.month}${p.day}`;
}

/** MM/DD HH:mm（台灣時區，供異動備註時間戳用） */
export function getTaiwanStamp(date: Date = new Date()): string {
  const p = getTaiwanDateParts(date);
  return `${p.month}/${p.day} ${p.hour}:${p.minute}`;
}

/** 往回推 N 天的 YYYY-MM-DD（台灣時區） */
export function getTaiwanDateOffsetIso(daysOffset: number): string {
  const target = new Date(Date.now() + daysOffset * 24 * 60 * 60 * 1000);
  return getTaiwanDateIso(target);
}
