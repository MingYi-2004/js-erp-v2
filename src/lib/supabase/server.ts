import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export function isSupabaseConfigured(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  return Boolean(url && key && !url.includes("your-project-ref"));
}

let cachedClient: SupabaseClient | null = null;
let cachedConfigKey = "";

/**
 * 伺服器端專用 Supabase Client（強制僅使用 SUPABASE_SERVICE_ROLE_KEY，絕不降級退回 ANON_KEY）
 * 透過模組級單例重用連線與內部物件，避免每次 API 請求重複 createClient() 造成記憶體與連線池負擔
 */
export function getSupabaseServerClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !key || url.includes("your-project-ref")) {
    throw new Error(
      "尚未設定 Supabase 伺服器端金鑰（請確認環境變數 NEXT_PUBLIC_SUPABASE_URL 與 SUPABASE_SERVICE_ROLE_KEY）"
    );
  }

  const configKey = `${url}::${key}`;
  if (cachedClient && cachedConfigKey === configKey) {
    return cachedClient;
  }

  cachedClient = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  cachedConfigKey = configKey;
  return cachedClient;
}
