export interface PersonNameEntry {
  id: string;
  name: string;
  roleLabel: string;
  kind: "staff" | "supplier_contact";
}

export interface SimilarNameMatch {
  id: string;
  name: string;
  roleLabel: string;
  kind: "staff" | "supplier_contact";
  isExact: boolean;
  /** 命中的連續兩字（完全同名時為完整姓名） */
  matchedText: string;
}

function normalizeNameForCheck(raw: string): string {
  return (raw || "").replace(/[\s　·・._\-/\\()（）]+/g, "").trim();
}

/**
 * 檢查新輸入姓名與既有人員（內部同事＋所有協力廠人員）是否有「完全同名」或「連續兩字相同」
 */
export function findConsecutiveTwoCharMatches(
  targetName: string,
  existingList: PersonNameEntry[],
  excludeId?: string | null
): SimilarNameMatch[] {
  const normTarget = normalizeNameForCheck(targetName);
  const chars = Array.from(normTarget);
  if (chars.length < 2) return [];

  const bigrams: string[] = [];
  for (let i = 0; i <= chars.length - 2; i++) {
    const bg = chars[i] + chars[i + 1];
    if (!bigrams.includes(bg)) bigrams.push(bg);
  }

  const matches: SimilarNameMatch[] = [];
  for (const entry of existingList) {
    if (excludeId && entry.id === excludeId) continue;
    const normOther = normalizeNameForCheck(entry.name);
    if (Array.from(normOther).length < 2) continue;

    if (normOther === normTarget) {
      matches.push({
        id: entry.id,
        name: entry.name,
        roleLabel: entry.roleLabel,
        kind: entry.kind,
        isExact: true,
        matchedText: normTarget,
      });
      continue;
    }

    const hit = bigrams.find((bg) => normOther.includes(bg));
    if (hit) {
      matches.push({
        id: entry.id,
        name: entry.name,
        roleLabel: entry.roleLabel,
        kind: entry.kind,
        isExact: false,
        matchedText: hit,
      });
    }
  }

  matches.sort((a, b) => Number(b.isExact) - Number(a.isExact));
  return matches;
}
