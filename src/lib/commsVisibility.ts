export interface CommsAddressable {
  sender_name?: string | null;
  recipient_name?: string | null;
  recipient_names?: unknown;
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
