export const COMMS_GENERAL_MAX_RECIPIENTS = 5;
export const COMMS_GENERAL_COOLDOWN_SEC = 60;

export interface CommsAddressable {
  sender_name?: string | null;
  recipient_name?: string | null;
  recipient_names?: unknown;
  is_done?: boolean | null;
  read_by?: unknown;
  dismissed_by?: unknown;
  done_by?: string | null;
}

export function getStringArrayField(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const val = String(item ?? "").trim();
    if (val && !seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  }
  return out;
}

export function getMessageRecipientsList(m: CommsAddressable): string[] {
  if (Array.isArray(m.recipient_names)) {
    return m.recipient_names.map((s) => String(s ?? "").trim()).filter(Boolean);
  }
  if (m.recipient_name) {
    return String(m.recipient_name)
      .split("、")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export function isBroadcastMessage(m: CommsAddressable): boolean {
  const list = getMessageRecipientsList(m);
  return (
    m.recipient_name === "全體公告" ||
    m.recipient_name === "全體同事" ||
    list.includes("@all")
  );
}

/**
 * 判斷此則通聯對指定使用者是否已屬於「已完成／已收合」：
 * - 若整則已被發件人或管理者標記 is_done = true → 全員皆為已完成
 * - 若屬 @all 全體公告且該使用者已點「我已知悉收合」（在 dismissed_by 內）→ 僅對該使用者視為已收合，不影響其他同事
 */
export function isMessageDoneForUser(m: CommsAddressable, userName: string): boolean {
  if (Boolean(m.is_done)) return true;
  const u = (userName || "").trim();
  if (!u) return false;
  if (isBroadcastMessage(m) && getStringArrayField(m.dismissed_by).includes(u)) {
    return true;
  }
  return false;
}

export function isMessageReadByUser(m: CommsAddressable, userName: string): boolean {
  const u = (userName || "").trim();
  if (!u) return false;
  return (
    getStringArrayField(m.read_by).includes(u) ||
    getStringArrayField(m.dismissed_by).includes(u)
  );
}

/**
 * 判斷是否屬於「他人發給本人（或他人發出的 @all 全體公告）」之收件待辦。
 * 自己發給別人的交辦（或自己發出的全體公告）不計入自己的待辦紅點，歸入「我發出的追蹤」。
 * （若發件人同時將自己本人加入指定收件名單，仍計入收件待辦）
 */
export function isMessageInboxForUser(m: CommsAddressable, userName: string): boolean {
  const u = (userName || "").trim();
  if (!u) return false;
  const list = getMessageRecipientsList(m);
  if (list.includes(u)) return true;
  if (isBroadcastMessage(m) && (m.sender_name || "").trim() !== u) return true;
  return false;
}

export function isMessageVisibleToUser(m: CommsAddressable, userName: string): boolean {
  const u = (userName || "").trim();
  if (!u) return false;
  if ((m.sender_name || "").trim() === u) return true;
  if (isBroadcastMessage(m)) return true;
  return getMessageRecipientsList(m).includes(u);
}
