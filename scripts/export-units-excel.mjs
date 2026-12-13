import path from "path";
import XLSX from "xlsx";

const INPUT_FILE = path.resolve(process.cwd(), "JS產品編號表(乾淨版).xlsx");
const OUTPUT_FILE = path.resolve(process.cwd(), "JS產品單位核對表.xlsx");

function suggestUnit(row) {
  const attr = String(row["屬性"] || "").trim();
  const form = String(row["產品型式"] || "").trim();
  const category = String(row["產品類別"] || "").trim();
  const attach = String(row["另件"] || "").trim();
  const combined = `${form} ${category} ${attach}`.toUpperCase();

  // 1. 彎頭 / 異形件（L / T / U / D / X / 45°）→ 只
  if (/水平90|垂直90|45°|45L|45U|45D|L型|T型|U型|D型|X型|彎頭|三通|十字/.test(combined)) {
    return "只";
  }
  // 2. 封板 / 連接片 / 蓋板 / 底板 / 隔板 → 片
  if (/封板|連接片|蓋板|底板|隔板|護片|壓片|墊片/.test(combined) && !/直式|每支3米/.test(combined)) {
    return "片";
  }
  // 3. 配件類（吊束 / 保護條 / 螺絲 / 支架等）→ 個
  if (attr === "配件") {
    return "個";
  }
  // 4. 直式 / 3米 / 預設主體 → 支
  return "支";
}

console.log(`讀取來源：${INPUT_FILE}`);
const wb = XLSX.readFile(INPUT_FILE, { raw: false });
const sheet = wb.Sheets[wb.SheetNames[0]];
const rows = XLSX.utils.sheet_to_json(sheet, { defval: "" });

const unitCounts = new Map();
const outRows = rows.map((r) => {
  const unit = suggestUnit(r);
  unitCounts.set(unit, (unitCounts.get(unit) ?? 0) + 1);
  return {
    產品編號: String(r["產品編號"] || ""),
    性質: String(r["性質"] || ""),
    屬性: String(r["屬性"] || ""),
    材質: String(r["材質"] || ""),
    產品類別: String(r["產品類別"] || ""),
    產品型式: String(r["產品型式"] || ""),
    另件: String(r["另件"] || ""),
    建議單位: unit,
  };
});

const summaryRows = Array.from(unitCounts.entries())
  .sort((a, b) => b[1] - a[1])
  .map(([unit, count]) => ({ 單位: unit, 筆數: count }));

const outWb = XLSX.utils.book_new();
const summaryWs = XLSX.utils.json_to_sheet(summaryRows);
summaryWs["!cols"] = [{ wch: 12 }, { wch: 14 }];
XLSX.utils.book_append_sheet(outWb, summaryWs, "單位統計");

const dataWs = XLSX.utils.json_to_sheet(outRows);
dataWs["!cols"] = [
  { wch: 18 },
  { wch: 10 },
  { wch: 10 },
  { wch: 10 },
  { wch: 16 },
  { wch: 24 },
  { wch: 18 },
  { wch: 10 },
];
XLSX.utils.book_append_sheet(outWb, dataWs, "產品單位核對");

XLSX.writeFile(outWb, OUTPUT_FILE);
console.log(`已產出：${OUTPUT_FILE}（共 ${outRows.length} 筆）`);
console.table(summaryRows);
