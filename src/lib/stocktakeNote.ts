/**
 * 解析半年度盤點備註：
 * - 箱數計算機自動附記的算式格式為「每箱數×箱數(+散裝)=總數」（例如 4×8+2=34、1200×24+200=29000），
 *   與人工備註之間以「｜」分隔。
 * - 進行「已盤點數量彙總」與 APP「數量統整」時，僅依「人工輸入的區分備註」分列，
 *   純箱數算式視為標準品項（不拆列），算式仍完整保留於明細／最右側算式欄供查核。
 */
const BOX_FORMULA_SEGMENT_RE = /^\d+\s*[×xX*]\s*\d+(?:\s*\+\s*\d+)?\s*=\s*\d+$/;

export interface ParsedStocktakeNote {
  /** 去除箱數算式後的人工區分備註（供顯示於「品項備註」欄） */
  manualNote: string;
  /** 正規化後的分組鍵值（空白折疊＋英數大寫，空字串表示無人工備註） */
  manualNoteKey: string;
  /** 拆出的箱數計算機算式（如 4×8+2=34） */
  formulas: string[];
}

export function parseStocktakeNote(rawNote: string | null | undefined): ParsedStocktakeNote {
  const trimmed = (rawNote ?? "").trim();
  if (!trimmed) {
    return { manualNote: "", manualNoteKey: "", formulas: [] };
  }

  const segments = trimmed
    .split(/[｜|]/)
    .map((s) => s.trim())
    .filter(Boolean);

  const formulas: string[] = [];
  const manualParts: string[] = [];

  for (const seg of segments) {
    if (BOX_FORMULA_SEGMENT_RE.test(seg)) {
      formulas.push(seg);
    } else {
      manualParts.push(seg);
    }
  }

  const manualNote = manualParts.join("｜");
  const manualNoteKey = manualNote.replace(/\s+/g, " ").trim().toUpperCase();

  return {
    manualNote,
    manualNoteKey,
    formulas,
  };
}

/**
 * 產生彙總分組鍵：
 * - 正式產編：`${sku}::${manualNoteKey}`
 * - 未建檔臨時新品：`UNLISTED::${spec_summary.trim()}::${manualNoteKey}`
 */
export function buildStocktakeSummaryKey(params: {
  isUnlisted: boolean;
  sku: string;
  specSummary: string;
  rawNote: string | null | undefined;
}): {
  key: string;
  manualNote: string;
  manualNoteKey: string;
  formulas: string[];
} {
  const parsed = parseStocktakeNote(params.rawNote);
  const baseKey = params.isUnlisted
    ? `UNLISTED::${(params.specSummary || "").trim()}`
    : (params.sku || "").trim();
  return {
    key: `${baseKey}::${parsed.manualNoteKey}`,
    ...parsed,
  };
}

/**
 * 產生客製／特殊品庫存（custom_inventory_items）的唯一去重鍵：
 * - 同產編特殊規格品：`VAR::${baseSku}::${remarkKey}`
 * - 未建檔臨時新品：`UNL::${specSummary.toUpperCase()}::${remarkKey}`
 */
export function buildCustomInventoryDedupKey(params: {
  itemKind: "remark_variant" | "unlisted";
  baseSku?: string;
  specSummary: string;
  remarkLabel?: string;
}): {
  dedupKey: string;
  remarkLabel: string;
  remarkKey: string;
} {
  const remarkLabel = (params.remarkLabel ?? "").trim();
  const remarkKey = remarkLabel.replace(/\s+/g, " ").trim().toUpperCase();
  if (params.itemKind === "remark_variant") {
    const sku = (params.baseSku ?? "").trim();
    return {
      dedupKey: `VAR::${sku}::${remarkKey}`,
      remarkLabel,
      remarkKey,
    };
  }
  const normSpec = (params.specSummary ?? "").replace(/\s+/g, " ").trim().toUpperCase();
  return {
    dedupKey: `UNL::${normSpec}::${remarkKey}`,
    remarkLabel,
    remarkKey,
  };
}

/** 嚴格 0 → 9 → A → Z ASCII 排序（與廠房庫存一致） */
export function compareSkuAscii(a: string | null | undefined, b: string | null | undefined): number {
  const ua = (a || "").trim().toUpperCase();
  const ub = (b || "").trim().toUpperCase();
  if (ua < ub) return -1;
  if (ua > ub) return 1;
  return 0;
}

/** 標準化盤點頁籤／分區名稱（空白預設歸為「配件」） */
export function normalizeAreaTab(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  return trimmed || "配件";
}

/**
 * 依 Excel 工作表名稱規範（最多 31 字元、禁止 \ / ? * [ ] :）產生唯一合法工作表名。
 * 若帶後綴（如 "_彙總"、"_明細"），會優先截斷前綴保留後綴可讀性。
 */
export function makeExcelSheetName(
  prefix: string,
  suffix: string,
  usedNames: Set<string>
): string {
  const cleanPrefix = (prefix || "盤點").replace(/[\\/?*[\]:]/g, "_").trim() || "盤點";
  const cleanSuffix = (suffix || "").replace(/[\\/?*[\]:]/g, "_");
  const maxPrefixLen = Math.max(1, 31 - cleanSuffix.length);
  let candidate = `${cleanPrefix.slice(0, maxPrefixLen)}${cleanSuffix}`;
  if (!usedNames.has(candidate)) {
    usedNames.add(candidate);
    return candidate;
  }
  let seq = 2;
  while (seq < 100) {
    const seqTag = `_${seq}`;
    const cutLen = Math.max(1, 31 - cleanSuffix.length - seqTag.length);
    candidate = `${cleanPrefix.slice(0, cutLen)}${cleanSuffix}${seqTag}`;
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
    seq += 1;
  }
  usedNames.add(candidate);
  return candidate;
}
