export const STANDARD_SHEET_PRESETS: ReadonlyArray<{
  w: number;
  l: number;
  label: string;
}> = [
  { w: 1250, l: 3000, label: "1250×3000" },
  { w: 1525, l: 3000, label: "1525×3000" },
];

/** 判斷是否為板料產編（屬性為板料，或性質為原料且規格含板料） */
export function isSheetCatalogItem(item: {
  attribute?: string | null;
  nature?: string | null;
  spec_summary?: string | null;
}): boolean {
  const attr = (item.attribute || "").trim();
  if (attr === "板料") return true;
  const spec = (item.spec_summary || "").trim();
  if ((item.nature || "").trim() === "原料" && spec.includes("板料")) return true;
  return false;
}

/** 依使用者填入的 W 與 L（純整數 mm，保留原填方向不對調）格式化為統一尺寸標籤：如 1250W×3000L */
export function formatSheetSize(w: number | string, l: number | string): string {
  const wn =
    typeof w === "number" ? Math.round(w) : Number.parseInt(String(w || "").trim(), 10);
  const ln =
    typeof l === "number" ? Math.round(l) : Number.parseInt(String(l || "").trim(), 10);
  if (!Number.isFinite(wn) || !Number.isFinite(ln) || wn <= 0 || ln <= 0) return "";
  return `${wn}W×${ln}L`;
}

const STANDARD_SHEET_KEY_SET = new Set(
  STANDARD_SHEET_PRESETS.map((p) => formatSheetSize(p.w, p.l))
);

/** 解析板料尺寸字串（如 "1250W×3000L"、"1250*3000"、"1250x3000"） */
export function parseSheetSize(
  raw: string | null | undefined
): { w: number; l: number; label: string } | null {
  const s = (raw || "").trim();
  if (!s || s === "無") return null;
  const m = /^(\d{2,5})\s*[wW]?\s*[×xX*＊]\s*(\d{2,5})\s*[lL]?$/.exec(s);
  if (!m) return null;
  const w = Number.parseInt(m[1], 10);
  const l = Number.parseInt(m[2], 10);
  if (!Number.isFinite(w) || !Number.isFinite(l) || w <= 0 || l <= 0) return null;
  return { w, l, label: formatSheetSize(w, l) };
}

/** 是否為廠商標準整板尺寸（1250W×3000L 或 1525W×3000L） */
export function isStandardSheetSize(raw: string | null | undefined): boolean {
  const parsed = parseSheetSize(raw);
  if (!parsed) return false;
  return STANDARD_SHEET_KEY_SET.has(parsed.label);
}

/** 板料尺寸排序：標準整板（1250×3000 → 1525×3000）排最前，其餘加工餘料依面積由大到小，未標註排最後 */
export function compareSheetSizeLabel(a: string, b: string): number {
  const pa = parseSheetSize(a);
  const pb = parseSheetSize(b);
  const stdIdxA = pa
    ? STANDARD_SHEET_PRESETS.findIndex((p) => p.w === pa.w && p.l === pa.l)
    : -1;
  const stdIdxB = pb
    ? STANDARD_SHEET_PRESETS.findIndex((p) => p.w === pb.w && p.l === pb.l)
    : -1;
  if (stdIdxA !== -1 || stdIdxB !== -1) {
    if (stdIdxA !== -1 && stdIdxB !== -1) return stdIdxA - stdIdxB;
    return stdIdxA !== -1 ? -1 : 1;
  }
  if (pa && pb) {
    const areaDiff = pb.w * pb.l - pa.w * pa.l;
    if (areaDiff !== 0) return areaDiff;
    if (pb.w !== pa.w) return pb.w - pa.w;
    return pb.l - pa.l;
  }
  if (pa) return -1;
  if (pb) return 1;
  return a.localeCompare(b, "en");
}
