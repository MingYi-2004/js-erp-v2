/**
 * 靖聖 ERP V2 個人密碼強度規則（前後端共用，不依賴 Node crypto）
 * - 長度：6～20 碼
 * - 內容：必須同時包含英文字母（A-Z / a-z）與數字（0-9），且不可包含空白字元
 */
export const PASSWORD_MIN_LENGTH = 6;
export const PASSWORD_MAX_LENGTH = 20;
export const PASSWORD_POLICY_HINT = "6～20 碼英數混合（須同時包含英文字母與數字）";

export function validateStrongPassword(raw: string): string | null {
  const pwd = String(raw ?? "");
  if (!pwd) return "請輸入密碼";
  if (/\s/.test(pwd)) {
    return "密碼不可包含空白字元";
  }
  if (pwd.length < PASSWORD_MIN_LENGTH || pwd.length > PASSWORD_MAX_LENGTH) {
    return `密碼長度須為 ${PASSWORD_MIN_LENGTH}～${PASSWORD_MAX_LENGTH} 碼`;
  }
  if (!/[A-Za-z]/.test(pwd) || !/[0-9]/.test(pwd)) {
    return "密碼須同時包含英文字母與數字（6～20 碼）";
  }
  return null;
}
