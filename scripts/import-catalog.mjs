import fs from "node:fs";
import path from "node:path";
import XLSX from "xlsx";
import { createClient } from "@supabase/supabase-js";

const DEFAULT_EXCEL = path.resolve(process.cwd(), "JS產品編號表(乾淨版).xlsx");
const BATCH_SIZE = 1000;

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[key]) process.env[key] = val;
  }
}

function parseLeadingNumber(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  // Match standard formats: 100W, 2.0t, 100H, N=100
  const m = s.match(/^(?:N=)?(\d+(?:\.\d+)?)/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function buildSpecSummary(rec) {
  const dims = [rec.w1_label, rec.w2_label, rec.w3_label]
    .filter(Boolean)
    .join("×");
  const sizePart = [dims, rec.h_label].filter(Boolean).join("×");
  const parts = [
    rec.material,
    rec.product_category || rec.nature,
    sizePart,
    rec.form_type,
    rec.body_thickness,
    rec.attachment,
    rec.attach_thickness,
    rec.surface_treatment && rec.surface_treatment !== "-" ? rec.surface_treatment : "",
  ].filter(Boolean);
  return parts.join(" ");
}

function parseExcelCatalog(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`找不到乾淨版 Excel 檔案：${filePath}`);
  }
  const wb = XLSX.readFile(filePath, { raw: false });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: false });
  const headers = rows[0].map((h) => String(h ?? "").trim());
  const idx = Object.fromEntries(headers.map((h, i) => [h, i]));

  const records = [];
  const seen = new Set();

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const sku = String(r[idx["產品編號"]] ?? "").trim();
    if (!sku || seen.has(sku)) continue;
    seen.add(sku);

    const nature = String(r[idx["性質"]] ?? "").trim() || "其他";
    const attribute = String(r[idx["屬性"]] ?? "").trim();
    const material = String(r[idx["材質"]] ?? "").trim();
    const product_category = String(r[idx["產品類別"]] ?? "").trim();
    const w1_label = String(r[idx["W1"]] ?? "").trim();
    const w2_label = String(r[idx["W2"]] ?? "").trim();
    const w3_label = String(r[idx["W3"]] ?? "").trim();
    const h_label = String(r[idx["尺寸(H)"]] ?? "").trim();
    const form_type = String(r[idx["產品型式"]] ?? "").trim();
    const body_thickness = String(r[idx["主體厚度"]] ?? "").trim();
    const attachment = String(r[idx["另件"]] ?? "").trim();
    const attach_thickness = String(r[idx["另件厚度"]] ?? "").trim();
    const surface_treatment = String(r[idx["表面處理"]] ?? "").trim() || "-";
    const stockableRaw = String(r[idx["納入庫存管理"]] ?? "是").trim();
    const is_stockable = stockableRaw !== "否" && stockableRaw.toLowerCase() !== "false";

    const rec = {
      sku,
      nature,
      attribute,
      material,
      product_category,
      w1_label,
      w1_mm: parseLeadingNumber(w1_label),
      w2_label,
      w2_mm: parseLeadingNumber(w2_label),
      w3_label,
      w3_mm: parseLeadingNumber(w3_label),
      h_label,
      h_mm: parseLeadingNumber(h_label),
      form_type,
      body_thickness,
      body_thickness_mm: parseLeadingNumber(body_thickness),
      attachment,
      attach_thickness,
      attach_thick_mm: parseLeadingNumber(attach_thickness),
      surface_treatment,
      is_stockable,
      is_disabled: false,
      default_supplier: attribute === "配件" ? "昌龍" : null,
      unit: attribute === "配件" ? "個" : "支",
    };
    rec.spec_summary = buildSpecSummary(rec);
    rec.search_text = `${rec.sku} ${rec.spec_summary}`.trim();
    records.push(rec);
  }

  return records;
}

async function main() {
  loadEnvLocal();
  const isDryRun = process.argv.includes("--dry-run");
  const fileArg = process.argv.find((a) => a.startsWith("--file="));
  const filePath = fileArg ? path.resolve(fileArg.slice("--file=".length)) : DEFAULT_EXCEL;

  console.log(`📖 讀取料號表：${filePath}`);
  const start = Date.now();
  const records = parseExcelCatalog(filePath);
  const stockableCount = records.filter((r) => r.is_stockable).length;
  const nonStockableCount = records.length - stockableCount;
  const changlongCount = records.filter((r) => r.default_supplier === "昌龍").length;

  console.log(`✅ 解析完成：共 ${records.length.toLocaleString()} 筆唯一料號（耗時 ${Date.now() - start} ms）`);
  console.log(`   - 納入庫存管理：${stockableCount.toLocaleString()} 筆 | 非庫存虛擬碼：${nonStockableCount} 筆`);
  console.log(`   - 預設配件協力廠「昌龍」：${changlongCount.toLocaleString()} 筆`);
  console.log(`   - 範例第 1 筆：`, JSON.stringify(records[0]));
  console.log(`   - 範例前導零 ：`, JSON.stringify(records.find((r) => r.sku === "00001")));

  if (isDryRun) {
    console.log("🧪 --dry-run 模式驗證通過，未寫入 Supabase。");
    return;
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey || url.includes("your-project-ref")) {
    console.error("❌ 請先於 .env.local 填入正確的 NEXT_PUBLIC_SUPABASE_URL 與 SUPABASE_SERVICE_ROLE_KEY");
    process.exit(1);
  }

  const supabase = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  console.log(`🚀 開始批次寫入 Supabase（每批 ${BATCH_SIZE} 筆）...`);
  let uploaded = 0;
  for (let i = 0; i < records.length; i += BATCH_SIZE) {
    const batch = records.slice(i, i + BATCH_SIZE);
    const { error } = await supabase
      .from("product_catalog")
      .upsert(batch, { onConflict: "sku" });
    if (error) {
      console.error(`❌ 第 ${i + 1}~${i + batch.length} 筆寫入失敗：`, error.message);
      process.exit(1);
    }
    uploaded += batch.length;
    const pct = ((uploaded / records.length) * 100).toFixed(1);
    console.log(`   已寫入 ${uploaded.toLocaleString()} / ${records.length.toLocaleString()} 筆 (${pct}%)`);
  }

  console.log(`🎉 全部 ${uploaded.toLocaleString()} 筆料號已成功匯入 Supabase！`);
}

main().catch((err) => {
  console.error("❌ 執行失敗：", err);
  process.exit(1);
});
