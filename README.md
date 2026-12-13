# 靖聖輔助型 ERP V2（Next.js + Supabase PostgreSQL）

專為搭配「上華 ERP」運作而設計的現場營運、生管雙廠週排程（`JS1 / JSH`）與三廠庫存（`JS1 / JSH / 三廠倉庫`）協作系統，採用 **電子紙（E-ink）極簡護眼風格** 與 **電腦三欄可伸縮介面 ＋ 手機／平板 PWA**。

## 快速啟用步驟（第 1 階段）

1. **安裝套件**
   ```bash
   npm install
   ```
2. **於 Supabase 建立資料表與權限**
   - 登入 Supabase Dashboard → 開啟 **SQL Editor** → 貼上並執行 `supabase/migrations/001_initial_schema.sql`。
3. **設定環境變數**
   - 複製 `.env.example` 為 `.env.local`，填入 `NEXT_PUBLIC_SUPABASE_URL`、`NEXT_PUBLIC_SUPABASE_ANON_KEY`、`SUPABASE_SERVICE_ROLE_KEY`。
4. **匯入 56,784 筆乾淨料號**
   - 乾跑驗證（不寫入資料庫）：`npm run catalog:dry-run`
   - 正式批次匯入 Supabase：`npm run catalog:import`
5. **啟動本機開發伺服器**
   ```bash
   npm run dev
   ```
   開啟 `http://localhost:3001`（刻意與舊版 V1 的 3000 埠錯開，兩套可同時開著對照！）。
