import fs from "fs";
import path from "path";
import XLSX from "xlsx";
import { createClient } from "@supabase/supabase-js";

// 讀取 .env.local
const envPath = path.resolve(process.cwd(), ".env.local");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0) {
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      if (!process.env[k]) process.env[k] = v;
    }
  }
}

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error("缺少 NEXT_PUBLIC_SUPABASE_URL 或 SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const INPUT_FILE = path.resolve(process.cwd(), "JS產品編號表(乾淨版).xlsx");
const OUTPUT_FILE = path.resolve(process.cwd(), "JS產品單位核對表.xlsx");

const ELBOW_REGEX =
  /水平90|垂直90|45°|45L|45U|45D|L型|T型|U型|D型|X型|垂直上T|垂直下T|右側彎通|左側彎通|平行上T|平行下T|彎頭|三通|十字|異徑|收縮|轉接/;
const PLATE_REGEX = /封板|連接片|蓋板|底板|隔板|護片|壓片|墊片|壓板/;
const BAR_ACCESSORY_REGEX = /保護條|吊架/;

function classifyRow(row) {
  const origAttr = String(row["屬性"] || "").trim();
  const nature = String(row["性質"] || "").trim();
  const form = String(row["產品型式"] || "").trim();
  const category = String(row["產品類別"] || "").trim();
  const attach = String(row["另件"] || "").trim();
  const combined = `${form} ${category} ${attach}`.toUpperCase();

  // 1. 配件類：保護條 / 吊架 → 支；封板/連接片/蓋板等 → 片；其餘 → 只
  if (origAttr === "配件") {
    let unit = "只";
    if (BAR_ACCESSORY_REGEX.test(combined)) unit = "支";
    else if (PLATE_REGEX.test(combined)) unit = "片";
    return { attribute: "配件", unit };
  }

  // 2. 彎頭全系列（L/T/D/U/X/45L/45D/45U/垂直上T/垂直下T/右側彎通/左側彎通/平行上T/平行下T 等）→ 彎頭 / 只
  if (ELBOW_REGEX.test(combined)) {
    return { attribute: "彎頭", unit: "只" };
  }

  // 3. 直式線槽 / 線架 / 燈槽主體 → 直式主體 / 支
  if (origAttr === "主體" || /直式|每支3米|密閉式|橫桿/.test(combined)) {
    return { attribute: "直式主體", unit: "支" };
  }

  // 4. 其他（例：原屬性為「其他」或空白）
  let unit = "只";
  if (BAR_ACCESSORY_REGEX.test(combined) || /線槽|線架|燈槽/.test(nature)) unit = "支";
  else if (PLATE_REGEX.test(combined)) unit = "片";
  return { attribute: origAttr || "其他", unit };
}

async function main() {
  console.log(`讀取來源：${INPUT_FILE}`);
  const wb = XLSX.readFile(INPUT_FILE, { raw: false });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: "" });

  const buckets = new Map(); // key: `${attribute}__${unit}` -> string[] skus
  const summaryMap = new Map();
  const outRows = [];

  for (const r of rows) {
    const sku = String(r["產品編號"] || "").trim();
    if (!sku) continue;
    const { attribute, unit } = classifyRow(r);
    const key = `${attribute}__${unit}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(sku);

    summaryMap.set(key, (summaryMap.get(key) ?? 0) + 1);
    outRows.push({
      產品編號: sku,
      性質: String(r["性質"] || ""),
      新屬性: attribute,
      建議單位: unit,
      材質: String(r["材質"] || ""),
      產品類別: String(r["產品類別"] || ""),
      產品型式: String(r["產品型式"] || ""),
      另件: String(r["另件"] || ""),
    });
  }

  // 1. 產出最新版 Excel 核對表
  const summaryRows = Array.from(summaryMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([k, count]) => {
      const [attr, unit] = k.split("__");
      return { 屬性: attr, 單位: unit, 筆數: count };
    });

  const outWb = XLSX.utils.book_new();
  const summaryWs = XLSX.utils.json_to_sheet(summaryRows);
  summaryWs["!cols"] = [{ wch: 14 }, { wch: 10 }, { wch: 12 }];
  XLSX.utils.book_append_sheet(outWb, summaryWs, "屬性與單位統計");

  const dataWs = XLSX.utils.json_to_sheet(outRows);
  dataWs["!cols"] = [
    { wch: 18 },
    { wch: 10 },
    { wch: 12 },
    { wch: 10 },
    { wch: 10 },
    { wch: 16 },
    { wch: 24 },
    { wch: 18 },
  ];
  XLSX.utils.book_append_sheet(outWb, dataWs, "產品屬性與單位核對");
  XLSX.writeFile(outWb, OUTPUT_FILE);
  console.log(`已重產核對表：${OUTPUT_FILE}`);
  console.table(summaryRows);

  // 2. 批次同步更新 Supabase product_catalog（每批 300 筆，4 併發）
  const jobs = [];
  for (const [key, skus] of buckets.entries()) {
    const [attribute, unit] = key.split("__");
    for (let i = 0; i < skus.length; i += 300) {
      jobs.push({ attribute, unit, chunk: skus.slice(i, i + 300) });
    }
  }

  console.log(`開始同步更新 Supabase（共 ${jobs.length} 批，總計 ${outRows.length} 筆）...`);
  const started = Date.now();
  let done = 0;
  const CONCURRENCY = 5;

  for (let i = 0; i < jobs.length; i += CONCURRENCY) {
    const batch = jobs.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (job) => {
        const { error } = await supabase
          .from("product_catalog")
          .update({ attribute: job.attribute, unit: job.unit })
          .in("sku", job.chunk);
        if (error) {
          throw new Error(`批次更新失敗 (${job.attribute}/${job.unit}): ${error.message}`);
        }
        done += job.chunk.length;
      })
    );
  }

  console.log(`全部完成！已更新 ${done} 筆，耗時 ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
