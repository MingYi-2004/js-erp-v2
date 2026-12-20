// 前端已全面改由 Next.js 後端 API 閘門（HttpOnly Session Cookie + RBAC 驗證）存取資料庫，
// 不在瀏覽器端暴露或打包任何 Supabase 金鑰。
export function getSupabaseBrowserClient(): null {
  return null;
}
