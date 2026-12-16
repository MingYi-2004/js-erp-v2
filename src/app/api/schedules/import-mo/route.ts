import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireStaffPerm } from "@/lib/serverAuth";

interface PendingRow {
  id: string;
  factory_code: string;
  ship_date: string;
  customer_name: string;
  sku: string;
  main_qty: number;
  part_qty: number;
  spec_note: string;
  idempotency_key: string | null;
}

interface PendingOrderGroup {
  group_key: string;
  schedule_ids: string[];
  customer_name: string;
  factory_codes: string[];
  ship_date: string;
  items: Array<{
    id: string;
    sku: string;
    qty: number;
    spec_text: string;
  }>;
}

interface ExcelOrderItem {
  sku: string;
  spec: string;
  qty: number;
  due_date: string;
}

interface ParsedExcelOrder {
  mo_no: string;
  customer: string;
  order_date: string;
  due_date: string;
  items: ExcelOrderItem[];
}

export interface ExactMatchedOrder {
  group_key: string;
  schedule_ids: string[];
  customer_name: string;
  factory_code: string;
  ship_date: string;
  mo_no: string;
  excel_customer: string;
  excel_due_date: string;
}

export interface DiscrepancyOrder {
  group_key: string;
  schedule_ids: string[];
  customer_name: string;
  factory_code: string;
  ship_date: string;
  suggested_mo_no: string;
  candidate_mo_nos: string[];
  reason: string;
  excel_due_date: string;
}

function normalizeMo(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, "");
  if (!cleaned) return "";
  if (cleaned.startsWith("OO")) return cleaned;
  if (/^\d{7,12}$/.test(cleaned)) return `OO${cleaned}`;
  return cleaned;
}

/** 民國年（如 115/12/08）或西元年自動轉為標準 YYYY-MM-DD */
function parseRocOrAdDate(raw: unknown): string {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 20000) {
    const parsed = XLSX.SSF.parse_date_code(raw);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      const y = parsed.y < 1911 ? parsed.y + 1911 : parsed.y;
      return `${y}-${String(parsed.m).padStart(2, "0")}-${String(parsed.d).padStart(2, "0")}`;
    }
  }
  const s = String(raw ?? "").trim();
  if (!s) return "";
  const m = /^(\d{2,4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/.exec(s);
  if (!m) return "";
  const rawY = Number.parseInt(m[1], 10);
  const mm = Number.parseInt(m[2], 10);
  const dd = Number.parseInt(m[3], 10);
  if (!rawY || mm < 1 || mm > 12 || dd < 1 || dd > 31) return "";
  const adY = rawY < 1911 ? rawY + 1911 : rawY;
  return `${adY}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

function parseQty(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.round(raw);
  const cleaned = String(raw ?? "").replace(/,/g, "").trim();
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function normalizeCompanyName(raw: string): string {
  return (raw || "")
    .replace(/\s+/g, "")
    .replace(/股份有限公司|有限公司|實業|企業|機電|水電|工程|營造|科技|冷凍空調/g, "")
    .toLowerCase();
}

function isCustomerMatch(scheduleCustomer: string, excelCustomer: string): boolean {
  const sRaw = (scheduleCustomer || "").replace(/\s+/g, "").toLowerCase();
  const eRaw = (excelCustomer || "").replace(/\s+/g, "").toLowerCase();
  if (!sRaw || !eRaw) return false;
  if (sRaw === eRaw || eRaw.includes(sRaw) || sRaw.includes(eRaw)) return true;
  const sCore = normalizeCompanyName(scheduleCustomer);
  const eCore = normalizeCompanyName(excelCustomer);
  if (sCore.length >= 2 && eCore.length >= 2) {
    return sCore === eCore || eCore.includes(sCore) || sCore.includes(eCore);
  }
  return false;
}

function normalizeSpecTokens(text: string): string {
  return (text || "")
    .toUpperCase()
    .replace(/[×X*]/g, "X")
    .replace(/\s+/g, "");
}

function getPendingGroupKey(row: PendingRow): string {
  const idem = (row.idempotency_key || "").trim();
  const m = /^(.+)_\d+$/.exec(idem);
  if (m) return `grp:${m[1]}`;
  return `id:${row.id}`;
}

function groupPendingSchedules(rows: PendingRow[]): PendingOrderGroup[] {
  const map = new Map<string, PendingOrderGroup>();
  for (const r of rows) {
    const gk = getPendingGroupKey(r);
    const existing = map.get(gk);
    const itemEntry = {
      id: r.id,
      sku: (r.sku || "").trim().toUpperCase(),
      qty: r.main_qty + r.part_qty,
      spec_text: r.spec_note || "",
    };
    if (existing) {
      existing.schedule_ids.push(r.id);
      if (!existing.factory_codes.includes(r.factory_code)) {
        existing.factory_codes.push(r.factory_code);
      }
      existing.items.push(itemEntry);
    } else {
      map.set(gk, {
        group_key: gk,
        schedule_ids: [r.id],
        customer_name: r.customer_name,
        factory_codes: [r.factory_code],
        ship_date: r.ship_date,
        items: [itemEntry],
      });
    }
  }
  return Array.from(map.values());
}

/**
 * 解析上華 ERP「客戶訂購單日報表」(.xlsx)
 * - 支援換頁重複表頭、跨頁承接客戶名稱與 OO 單據號碼
 * - B 欄：單據號碼（OO開頭）
 * - C 欄：預交貨日（民國年自動轉西元 YYYY-MM-DD）
 * - D 欄：客戶標題列為客戶全名，明細列為產品編號
 * - E 欄：品名規格
 * - F 欄：數量
 */
function parseShanghuaReport(rows: unknown[][]): ParsedExcelOrder[] {
  const orders: ParsedExcelOrder[] = [];
  const orderMap = new Map<string, ParsedExcelOrder>();

  let currentCustomer = "";
  let currentOrder: ParsedExcelOrder | null = null;

  for (const rawRow of rows) {
    if (!Array.isArray(rawRow)) continue;
    const cols = rawRow.map((c) => String(c ?? "").trim());
    const colA = cols[0] || "";
    const colB = cols[1] || "";
    const colC = cols[2] || "";
    const colD = cols[3] || "";
    const colE = cols[4] || "";
    const colF = cols[5] || "";

    if (!colA && !colB && !colC && !colD && !colE && !colF) continue;

    // 1. 略過換頁重複頁首與表頭列
    if (
      colA.includes("靖聖金屬") ||
      colA.includes("客戶訂購單") ||
      colA.startsWith("印表日期") ||
      colA.startsWith("日期區間") ||
      colA === "單據日期" ||
      colB === "單據號碼"
    ) {
      continue;
    }

    // 2. 略過小計／總計列
    if (colD === "台幣合計" || colA.startsWith("總計")) {
      currentOrder = null;
      continue;
    }

    // 3. 客戶標題列：A 欄為「客戶編號：」，D 欄為客戶全名（部分版型可能在 C 或 D）
    if (colA.startsWith("客戶編號")) {
      const custName = colD || colE || colC;
      if (custName) {
        currentCustomer = custName;
        currentOrder = null;
      }
      continue;
    }

    // 4. 若 B 欄出現 OO 開頭單據號碼，開啟新訂單
    if (/^OO\d{6,14}$/i.test(colB.replace(/\s+/g, ""))) {
      const moNo = normalizeMo(colB);
      const orderDate = parseRocOrAdDate(rawRow[0]);
      const dueDate = parseRocOrAdDate(rawRow[2]);
      let order = orderMap.get(moNo);
      if (!order) {
        order = {
          mo_no: moNo,
          customer: currentCustomer,
          order_date: orderDate,
          due_date: dueDate,
          items: [],
        };
        orderMap.set(moNo, order);
        orders.push(order);
      }
      currentOrder = order;
    }

    // 5. 品項明細列（歸屬至目前的 OO 單）
    if (currentOrder && (colD || colE)) {
      const dueDate = parseRocOrAdDate(rawRow[2]);
      if (!currentOrder.due_date && dueDate) {
        currentOrder.due_date = dueDate;
      }
      const sku = colD.toUpperCase();
      const qty = parseQty(rawRow[5]);
      // 忽略純備註代碼（CR 粉體色號、DS4 採購編號）不干擾比對
      if (sku === "CR" || sku === "DS4") continue;
      if (qty > 0 || sku || colE) {
        currentOrder.items.push({
          sku,
          spec: colE,
          qty,
          due_date: dueDate || currentOrder.due_date,
        });
      }
    }
  }

  // 若非標準上華日報表版型（0 筆），保留相容簡易雙欄格式（同列含 OO 單號與客戶名）
  if (orders.length === 0) {
    for (const rawRow of rows) {
      if (!Array.isArray(rawRow)) continue;
      const cells = rawRow.map((c) => String(c ?? "").trim()).filter(Boolean);
      if (cells.length < 2) continue;
      const moCell = cells.find((c) => /^OO\d{7,12}$/i.test(c.replace(/\s+/g, "")));
      if (!moCell) continue;
      const custCell = cells.find(
        (c) =>
          c !== moCell &&
          /[\u4e00-\u9fff]/.test(c) &&
          !["製造單號", "客戶名稱", "客戶", "日期", "廠區", "品名", "單據號碼"].includes(c)
      );
      if (custCell) {
        const moNo = normalizeMo(moCell);
        if (!orderMap.has(moNo)) {
          const fallbackOrder: ParsedExcelOrder = {
            mo_no: moNo,
            customer: custCell,
            order_date: "",
            due_date: "",
            items: [],
          };
          orderMap.set(moNo, fallbackOrder);
          orders.push(fallbackOrder);
        }
      }
    }
  }

  return orders;
}

interface OrderComparison {
  order: ParsedExcelOrder;
  allItemsSkuMatched: boolean;
  allItemsExactQty: boolean;
  matchedItemCount: number;
  qtyDiffNotes: string[];
  dateMatched: boolean;
  score: number;
}

function compareGroupWithExcelOrder(
  group: PendingOrderGroup,
  order: ParsedExcelOrder
): OrderComparison {
  let matchedItemCount = 0;
  let exactQtyCount = 0;
  const qtyDiffNotes: string[] = [];

  // 依 SKU 彙總 Excel 該單數量（避免同料號分兩列）
  const excelSkuTotals = new Map<string, number>();
  for (const ex of order.items) {
    if (ex.sku && ex.sku !== "00") {
      excelSkuTotals.set(ex.sku, (excelSkuTotals.get(ex.sku) ?? 0) + ex.qty);
    }
  }

  for (const item of group.items) {
    if (item.sku && item.sku !== "00" && excelSkuTotals.has(item.sku)) {
      matchedItemCount++;
      const exQty = excelSkuTotals.get(item.sku) ?? 0;
      if (exQty === item.qty) {
        exactQtyCount++;
      } else {
        qtyDiffNotes.push(`${item.sku} 排程${item.qty}≠報表${exQty}`);
      }
      continue;
    }

    // 客製無編碼（00 或空白 SKU）：用規格關鍵字比對
    const schedSpecNorm = normalizeSpecTokens(item.spec_text);
    const specHit = order.items.find((ex) => {
      const exSpecNorm = normalizeSpecTokens(ex.spec);
      if (!exSpecNorm || !schedSpecNorm) return false;
      return exSpecNorm.includes(schedSpecNorm) || schedSpecNorm.includes(exSpecNorm);
    });
    if (specHit) {
      matchedItemCount++;
      if (specHit.qty === item.qty) {
        exactQtyCount++;
      } else {
        qtyDiffNotes.push(`數量 排程${item.qty}≠報表${specHit.qty}`);
      }
    }
  }

  const allItemsSkuMatched = group.items.length > 0 && matchedItemCount === group.items.length;
  const allItemsExactQty = allItemsSkuMatched && exactQtyCount === group.items.length;
  const dateMatched = !order.due_date || order.due_date === group.ship_date;

  const score =
    (allItemsExactQty ? 100 : 0) +
    matchedItemCount * 25 +
    exactQtyCount * 15 +
    (dateMatched ? 20 : 0);

  return {
    order,
    allItemsSkuMatched,
    allItemsExactQty,
    matchedItemCount,
    qtyDiffNotes,
    dateMatched,
    score,
  };
}

function matchOrdersToPending(
  excelOrders: ParsedExcelOrder[],
  pendingRows: PendingRow[]
): {
  matched: ExactMatchedOrder[];
  discrepancies: DiscrepancyOrder[];
  unmatchedCount: number;
} {
  const pendingGroups = groupPendingSchedules(pendingRows);
  const usedMoNos = new Set<string>();
  const matched: ExactMatchedOrder[] = [];
  const discrepancies: DiscrepancyOrder[] = [];

  for (const group of pendingGroups) {
    const customerCandidates = excelOrders.filter(
      (ord) => !usedMoNos.has(ord.mo_no) && isCustomerMatch(group.customer_name, ord.customer)
    );

    if (customerCandidates.length === 0) continue;

    const comparisons = customerCandidates
      .map((ord) => compareGroupWithExcelOrder(group, ord))
      .sort((a, b) => b.score - a.score);

    const exactCandidates = comparisons.filter(
      (c) => c.allItemsExactQty && c.dateMatched
    );

    // 100% 精準唯一命中：客戶＋全部品項＋全部數量＋預交日皆吻合，且無第二張重複候選
    if (exactCandidates.length === 1) {
      const best = exactCandidates[0];
      usedMoNos.add(best.order.mo_no);
      matched.push({
        group_key: group.group_key,
        schedule_ids: group.schedule_ids,
        customer_name: group.customer_name,
        factory_code: group.factory_codes.join(" / "),
        ship_date: group.ship_date,
        mo_no: best.order.mo_no,
        excel_customer: best.order.customer,
        excel_due_date: best.order.due_date,
      });
      continue;
    }

    // 出現任何誤差（數量不符、品項未全數吻合、預交日不同、或同客戶多張候選單）→ 停止自動輸入，改灰色提醒人工確認
    const top = comparisons[0];
    const reasons: string[] = [];
    if (exactCandidates.length > 1) {
      reasons.push(`同客戶有 ${exactCandidates.length} 張相符單據`);
    } else {
      if (!top.allItemsSkuMatched) {
        reasons.push(
          top.matchedItemCount === 0
            ? "品項未完全吻合"
            : `僅 ${top.matchedItemCount}/${group.items.length} 項吻合`
        );
      }
      if (top.qtyDiffNotes.length > 0) {
        reasons.push(`數量誤差（${top.qtyDiffNotes.slice(0, 2).join("、")}）`);
      }
      if (!top.dateMatched && top.order.due_date) {
        reasons.push(`預交日差異（報表 ${top.order.due_date}）`);
      }
      if (reasons.length === 0 && customerCandidates.length > 1) {
        reasons.push(`同客戶共 ${customerCandidates.length} 張單據`);
      }
    }

    discrepancies.push({
      group_key: group.group_key,
      schedule_ids: group.schedule_ids,
      customer_name: group.customer_name,
      factory_code: group.factory_codes.join(" / "),
      ship_date: group.ship_date,
      suggested_mo_no: top.order.mo_no,
      candidate_mo_nos: comparisons.slice(0, 4).map((c) => c.order.mo_no),
      reason: reasons.join("；") || "資料有誤差",
      excel_due_date: top.order.due_date,
    });
  }

  return {
    matched,
    discrepancies,
    unmatchedCount: Math.max(0, excelOrders.length - matched.length),
  };
}

export async function POST(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => s.can_schedule,
    "您的帳號無批次補單號權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  const supabase = getSupabaseServerClient();
  const contentType = req.headers.get("content-type") || "";

  try {
    // 模式 1：上傳上華 .xlsx / .xls 報表解析比對
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        return NextResponse.json({ error: "請選擇 Excel 檔案" }, { status: 400 });
      }

      const buf = Buffer.from(await file.arrayBuffer());
      const wb = XLSX.read(buf, { type: "buffer" });
      const sheetName = wb.SheetNames[0];
      if (!sheetName) {
        return NextResponse.json({ error: "Excel 檔案無工作表" }, { status: 400 });
      }
      const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], {
        header: 1,
        defval: "",
      });

      const excelOrders = parseShanghuaReport(rows);

      const { data: pendingData } = await supabase
        .from("production_schedules")
        .select(
          "id, factory_code, ship_date, customer_name, sku, main_qty, part_qty, spec_note, idempotency_key"
        )
        .eq("is_voided", false)
        .eq("shanghua_mo_no", "")
        .order("ship_date", { ascending: true });

      const result = matchOrdersToPending(excelOrders, (pendingData ?? []) as PendingRow[]);
      return NextResponse.json({
        ok: true,
        parsedCount: excelOrders.length,
        ...result,
      });
    }

    const body = (await req.json()) as {
      mode?: "commit";
      matches?: Array<{ schedule_id?: string; schedule_ids?: string[]; mo_no: string }>;
    };

    // 模式 2：確認批次寫入精準配對好的單號（同張製造單所有品項一次寫入）
    if (body.mode === "commit" && Array.isArray(body.matches)) {
      let updatedCount = 0;
      for (const m of body.matches) {
        const mo = normalizeMo(m.mo_no || "");
        const ids =
          Array.isArray(m.schedule_ids) && m.schedule_ids.length > 0
            ? m.schedule_ids
            : m.schedule_id
            ? [m.schedule_id]
            : [];
        if (ids.length === 0 || !mo) continue;
        const { error } = await supabase
          .from("production_schedules")
          .update({ shanghua_mo_no: mo })
          .in("id", ids);
        if (!error) updatedCount++;
      }
      return NextResponse.json({ ok: true, updatedCount });
    }

    return NextResponse.json({ error: "無效的請求格式" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "單號匯入失敗" },
      { status: 500 }
    );
  }
}
