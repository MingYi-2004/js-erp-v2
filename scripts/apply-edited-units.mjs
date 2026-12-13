import fs from "fs";
import path from "path";
import XLSX from "xlsx";
import { createClient } from "@supabase/supabase-js";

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
  console.error("缺少 Supabase 設定");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const INPUT_FILE = path.resolve(process.cwd(), "JS產品單位核對表(已修正).xlsx");
const OUTPUT_FILE = path.resolve(process.cwd(), "JS產品單位核對表(最終驗證版).xlsx");

const REDUCER_OR_N_REGEX = /大小頭|N型|水平N|垂直N/i;

async function main() {
  const wb = XLSX.readFile(INPUT_FILE, { raw: false });
  const ws = wb.Sheets["產品屬性與單位核對"] || wb.Sheets[wb.SheetNames[wb.SheetNames.length - 1]];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: "" });

  const buckets = new Map();
  const summaryMap = new Map();
  let reducerNCount = 0;
  const outRows = [];

  for (const r of rows) {
    const sku = String(r["產品編號"] || "").trim();
    if (!sku) continue;
    let attr = String(r["新屬性"] || r["屬性"] || "").trim();
    let unit = String(r["建議單位"] || r["單位"] || "").trim();
    const combined = `${r["產品類別"] || ""} ${r["產品型式"] || ""} ${r["另件"] || ""}`;

    // 規則 1：內容含 大小頭 或 N型 → 歸為 彎頭 / 只
    if (REDUCER_OR_N_REGEX.test(combined)) {
      if (attr === "直式主體" || attr === "另件") {
        attr = "彎頭";
      }
      unit = "只";
      reducerNCount++;
    } else if (attr === "直式主體") {
      // 規則 2：直式主體（非大小頭/N型）改回 支
      unit = "支";
    } else if (attr === "另件" && unit !== "片") {
      // 規則 3：另件（非片類）改回 支
      unit = "支";
    }
    // 配件 / 彎頭 / 其他：完全保留使用者在 Excel 中已精修的單位！

    const key = `${attr}__${unit}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(sku);
    summaryMap.set(key, (summaryMap.get(key) ?? 0) + 1);

    outRows.push({
      產品編號: sku,
      性質: String(r["性質"] || ""),
      新屬性: attr,
      建議單位: unit,
      材質: String(r["材質"] || ""),
      產品類別: String(r["產品類別"] || ""),
      產品型式: String(r["產品型式"] || ""),
      另件: String(r["另件"] || ""),
    });
  }

  const summaryRows = Array.from(summaryMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([k, count]) => {
      const [a, u] = k.split("__");
      return { 屬性: a, 單位: u, 筆數: count };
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

  console.log(`偵測到含「大小頭／N型」皆設為「只」：共 ${reducerNCount} 筆`);
  console.table(summaryRows);

  // 同步寫入 Supabase
  const jobs = [];
  for (const [key, skus] of buckets.entries()) {
    const [attribute, unit] = key.split("__");
    for (let i = 0; i < skus.length; i += 300) {
      jobs.push({ attribute, unit, chunk: skus.slice(i, i + 300) });
    }
  }

  const started = Date.now();
  let done = 0;
  for (let i = 0; i < jobs.length; i += 5) {
    const batch = jobs.slice(i, i + 5);
    await Promise.all(
      batch.map(async (job) => {
        const { error } = await supabase
          .from("product_catalog")
          .update({ attribute: job.attribute, unit: job.unit })
          .in("sku", job.chunk);
        if (error) throw new Error(error.message);
        done += job.chunk.length;
      })
    );
  }
  console.log(`Supabase 同步完成：${done} 筆（耗時 ${((Date.now() - started) / 1000).toFixed(1)}s）`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
