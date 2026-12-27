import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { getActiveSiteSets, requireStaffPerm } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";
import { getTaiwanDateIso } from "@/lib/taiwanTime";
import {
  DEFAULT_SITES,
  isDefaultJs1Product,
  normalizeDeliveryMethod,
  resolveJs1SiteCode,
  siteSupportsLine,
  type ProductionLineType,
  type SiteItem,
} from "@/types/erp";

interface PendingRow {
  id: string;
  factory_code: string;
  ship_date: string;
  customer_name: string;
  shanghua_mo_no: string;
  sku: string;
  main_qty: number;
  part_qty: number;
  spec_note: string;
  delivery_method: string;
  idempotency_key: string | null;
}

interface PendingOrderGroup {
  group_key: string;
  schedule_ids: string[];
  customer_name: string;
  factory_codes: string[];
  ship_date: string;
  shanghua_mo_no: string;
  delivery_method: string;
  idempotency_prefix: string;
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
  po_no: string;
  color_code: string;
  items: ExcelOrderItem[];
}

export interface ExactMatchedOrder {
  group_key: string;
  schedule_ids: string[];
  customer_name: string;
  factory_code: string;
  ship_date: string;
  mo_no: string;
  po_no: string;
  color_code: string;
  excel_customer: string;
  excel_due_date: string;
  delivery_method: string;
  missing_schedule_count: number;
  missing_accessory_count: number;
}

export interface MissingSchedulePreviewItem {
  key: string;
  mo_no: string;
  customer_name: string;
  ship_date: string;
  delivery_method: string;
  factory_code: string;
  sku: string;
  spec_summary: string;
  attribute: string;
  unit: string;
  qty: number;
  po_no: string;
  color_code: string;
  group_prefix: string;
  is_catalog_matched: boolean;
}

export interface MissingAccessoryPreviewItem {
  key: string;
  mo_no: string;
  customer_name: string;
  due_date: string;
  site_code: string;
  sku: string;
  spec_summary: string;
  unit: string;
  qty: number;
  default_supplier: string;
  default_site_available: number;
  total_company_available: number;
  site_available_map: Record<string, number>;
  light_status: "ok" | "transfer" | "shortage";
  po_no: string;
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

function inferLineType(nature: string, attribute: string, spec: string): ProductionLineType {
  if (attribute === "配件") return "配件";
  const hay = `${nature} ${spec}`;
  if (nature === "線架" || hay.includes("線架") || hay.includes("電纜架")) return "線架";
  if (nature === "燈槽" || hay.includes("燈槽")) return "燈槽";
  return "線槽";
}

function pickFactoryForLine(
  line: ProductionLineType,
  fallbackFactory: string,
  factories: SiteItem[]
): string {
  const fbSite = factories.find((f) => f.code === fallbackFactory);
  if (fbSite && siteSupportsLine(fbSite, line)) return fbSite.code;
  const matched = factories.find((f) => siteSupportsLine(f, line));
  return matched ? matched.code : fallbackFactory || factories[0]?.code || "JS1";
}

function getPendingGroupKey(row: PendingRow): string {
  const idem = (row.idempotency_key || "").trim();
  const m = /^(.+)_\d+$/.exec(idem);
  if (m) return `grp:${m[1]}`;
  const mo = (row.shanghua_mo_no || "").trim();
  if (mo) return `mo:${mo}`;
  return `id:${row.id}`;
}

function getIdempotencyPrefix(row: PendingRow): string {
  const idem = (row.idempotency_key || "").trim();
  const m = /^(.+)_\d+$/.exec(idem);
  if (m) return m[1];
  return `mo_${row.id.slice(0, 8)}`;
}

function groupScheduleRows(rows: PendingRow[]): PendingOrderGroup[] {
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
      if (!existing.shanghua_mo_no && r.shanghua_mo_no) {
        existing.shanghua_mo_no = r.shanghua_mo_no;
      }
      existing.items.push(itemEntry);
    } else {
      map.set(gk, {
        group_key: gk,
        schedule_ids: [r.id],
        customer_name: r.customer_name,
        factory_codes: [r.factory_code],
        ship_date: r.ship_date,
        shanghua_mo_no: r.shanghua_mo_no || "",
        delivery_method: normalizeDeliveryMethod(r.delivery_method),
        idempotency_prefix: getIdempotencyPrefix(r),
        items: [itemEntry],
      });
    }
  }
  return Array.from(map.values());
}

/**
 * 解析上華 ERP「客戶訂購單日報表」(.xlsx)
 * - 完整擷取 B 欄 OO 單號、C 欄預交日、D 欄產編、E 欄品名規格、F 欄數量
 * - 額外擷取 DS4（客戶採購 PO 編號）與 CR（粉體烤漆色號）掛於同張訂單上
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

    if (colD === "台幣合計" || colA.startsWith("總計")) {
      currentOrder = null;
      continue;
    }

    if (colA.startsWith("客戶編號")) {
      const custName = colD || colE || colC;
      if (custName) {
        currentCustomer = custName;
        currentOrder = null;
      }
      continue;
    }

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
          po_no: "",
          color_code: "",
          items: [],
        };
        orderMap.set(moNo, order);
        orders.push(order);
      }
      currentOrder = order;
    }

    if (currentOrder && (colD || colE)) {
      const dueDate = parseRocOrAdDate(rawRow[2]);
      if (!currentOrder.due_date && dueDate) {
        currentOrder.due_date = dueDate;
      }
      const sku = colD.toUpperCase();
      const qty = parseQty(rawRow[5]);

      // 擷取粉體烤漆色號（CR）
      if (sku === "CR") {
        const cleanedColor = colE.replace(/^粉體顏色\s*[:：]?\s*/u, "").trim();
        if (cleanedColor && !currentOrder.color_code) {
          currentOrder.color_code = cleanedColor;
        }
        continue;
      }
      // 擷取客戶採購 PO 編號（DS4）
      if (sku === "DS4") {
        const cleanedPo = colE.replace(/^採購編號\s*[:：]?\s*/u, "").trim();
        if (cleanedPo && !currentOrder.po_no) {
          currentOrder.po_no = cleanedPo;
        }
        continue;
      }

      if (qty > 0 || sku || colE) {
        currentOrder.items.push({
          sku,
          spec: colE,
          qty: Math.max(1, qty),
          due_date: dueDate || currentOrder.due_date,
        });
      }
    }
  }

  // 相容簡易雙欄格式（同列含 OO 單號與客戶名）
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
            po_no: "",
            color_code: "",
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

  const excelSkuTotals = new Map<string, number>();
  for (const ex of order.items) {
    if (ex.sku && ex.sku !== "00") {
      excelSkuTotals.set(ex.sku, (excelSkuTotals.get(ex.sku) ?? 0) + ex.qty);
    }
  }

  // 同群組若有同 SKU 多列，彙總比對總量
  const groupSkuTotals = new Map<string, number>();
  for (const it of group.items) {
    if (it.sku && it.sku !== "00") {
      groupSkuTotals.set(it.sku, (groupSkuTotals.get(it.sku) ?? 0) + it.qty);
    }
  }

  for (const item of group.items) {
    if (item.sku && item.sku !== "00" && excelSkuTotals.has(item.sku)) {
      matchedItemCount++;
      const exQty = excelSkuTotals.get(item.sku) ?? 0;
      const grpQty = groupSkuTotals.get(item.sku) ?? item.qty;
      if (exQty === grpQty || exQty === item.qty) {
        exactQtyCount++;
      } else {
        qtyDiffNotes.push(`${item.sku} 排程${grpQty}≠報表${exQty}`);
      }
      continue;
    }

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

function findMissingExcelItemsForGroup(
  group: PendingOrderGroup,
  order: ParsedExcelOrder
): ExcelOrderItem[] {
  // 計算排程中已存在的項目（支援同 SKU 多列逐筆扣除，避免漏掉 A1N02010 同料號不同細部規格）
  const remainingScheduleBySku = new Map<string, number>();
  const remainingSpecNorms: string[] = [];

  for (const it of group.items) {
    if (it.sku && it.sku !== "00") {
      remainingScheduleBySku.set(it.sku, (remainingScheduleBySku.get(it.sku) ?? 0) + 1);
    } else if (it.spec_text) {
      remainingSpecNorms.push(normalizeSpecTokens(it.spec_text));
    }
  }

  const missing: ExcelOrderItem[] = [];
  for (const ex of order.items) {
    const sku = (ex.sku || "").trim().toUpperCase();
    if (sku && sku !== "00") {
      const cnt = remainingScheduleBySku.get(sku) ?? 0;
      if (cnt > 0) {
        remainingScheduleBySku.set(sku, cnt - 1);
        continue;
      }
      missing.push(ex);
    } else {
      const exNorm = normalizeSpecTokens(ex.spec);
      const hitIdx = remainingSpecNorms.findIndex(
        (sn) => sn && exNorm && (sn.includes(exNorm) || exNorm.includes(sn))
      );
      if (hitIdx >= 0) {
        remainingSpecNorms.splice(hitIdx, 1);
        continue;
      }
      missing.push(ex);
    }
  }
  return missing;
}

export async function POST(req: NextRequest) {
  const auth = await requireStaffPerm(
    req,
    (s) => Boolean(s.can_schedule || s.can_reserve),
    "您的帳號無批次補單號權限"
  );
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  const supabase = getSupabaseServerClient();
  const contentType = req.headers.get("content-type") || "";

  try {
    // 模式 1：上傳上華 .xlsx / .xls 報表解析比對（含補單號 ＋ 補漏排品項 ＋ 配件預扣亮燈）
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
      const excelMoNos = excelOrders.map((o) => o.mo_no).filter(Boolean);
      const allExcelSkus = Array.from(
        new Set(
          excelOrders
            .flatMap((o) => o.items.map((i) => i.sku))
            .filter((s) => s && s !== "00")
        )
      );

      const [sitesRes, pendingRes, numberedRes, catRes, existingAccResvRes] = await Promise.all([
        supabase
          .from("sites")
          .select("*")
          .eq("is_active", true)
          .order("sort_order", { ascending: true }),
        supabase
          .from("production_schedules")
          .select(
            "id, factory_code, ship_date, customer_name, shanghua_mo_no, sku, main_qty, part_qty, spec_note, delivery_method, idempotency_key"
          )
          .eq("is_voided", false)
          .neq("delivery_method", "補單製作")
          .neq("order_purpose", "restock")
          .or("shanghua_mo_no.is.null,shanghua_mo_no.eq.,shanghua_mo_no.eq.待補單號")
          .order("ship_date", { ascending: true }),
        excelMoNos.length > 0
          ? supabase
              .from("production_schedules")
              .select(
                "id, factory_code, ship_date, customer_name, shanghua_mo_no, sku, main_qty, part_qty, spec_note, delivery_method, idempotency_key"
              )
              .eq("is_voided", false)
              .in("shanghua_mo_no", excelMoNos)
          : Promise.resolve({ data: [] }),
        allExcelSkus.length > 0
          ? supabase
              .from("product_catalog")
              .select("sku, nature, attribute, material, unit, spec_summary, default_supplier")
              .in("sku", allExcelSkus)
          : Promise.resolve({ data: [] }),
        excelMoNos.length > 0
          ? supabase
              .from("reservations")
              .select("id, mo_no, sku, remaining_qty")
              .eq("is_voided", false)
              .in("mo_no", excelMoNos)
          : Promise.resolve({ data: [] }),
      ]);

      const activeSites: SiteItem[] =
        Array.isArray(sitesRes.data) && sitesRes.data.length > 0
          ? (sitesRes.data as SiteItem[])
          : DEFAULT_SITES;
      const activeFactories = activeSites.filter((s) => s.site_type === "factory");
      const defaultAccSite =
        activeSites.find((s) => s.is_default_accessory_site)?.code ||
        activeSites.find((s) => s.code === "JS1")?.code ||
        activeSites[0]?.code ||
        "JS1";

      const catMap = new Map<
        string,
        {
          nature: string;
          attribute: string;
          material: string;
          unit: string;
          spec_summary: string;
          default_supplier: string;
        }
      >();
      for (const c of catRes.data ?? []) {
        catMap.set(String(c.sku).toUpperCase(), {
          nature: c.nature || "",
          attribute: c.attribute || "",
          material: c.material || "",
          unit: c.unit || "支",
          spec_summary: c.spec_summary || c.sku,
          default_supplier: (c.default_supplier || "").trim(),
        });
      }

      // 查詢所有涉及配件之各廠即時可用庫存（實物在庫 − 該廠預扣）
      const accessorySkus = allExcelSkus.filter((sku) => {
        const cat = catMap.get(sku);
        return Boolean(cat && cat.attribute === "配件" && cat.default_supplier);
      });

      const onHandBySkuSite = new Map<string, number>();
      const reservedBySkuSite = new Map<string, number>();
      if (accessorySkus.length > 0) {
        const [balRes, resvAllRes] = await Promise.all([
          supabase
            .from("inventory_balances")
            .select("sku, site_code, on_hand_qty")
            .in("sku", accessorySkus),
          supabase
            .from("reservations")
            .select("sku, site_code, remaining_qty")
            .in("sku", accessorySkus)
            .eq("is_voided", false)
            .gt("remaining_qty", 0),
        ]);
        for (const b of balRes.data ?? []) {
          const k = `${String(b.sku).toUpperCase()}__${String(b.site_code).toUpperCase()}`;
          onHandBySkuSite.set(k, (onHandBySkuSite.get(k) ?? 0) + Number(b.on_hand_qty ?? 0));
        }
        for (const r of resvAllRes.data ?? []) {
          const k = `${String(r.sku).toUpperCase()}__${String(r.site_code).toUpperCase()}`;
          reservedBySkuSite.set(k, (reservedBySkuSite.get(k) ?? 0) + Number(r.remaining_qty ?? 0));
        }
      }

      const existingResvMoSku = new Set(
        (existingAccResvRes.data ?? []).map(
          (r) => `${String(r.mo_no || "").toUpperCase()}__${String(r.sku || "").toUpperCase()}`
        )
      );

      const pendingGroups = groupScheduleRows((pendingRes.data ?? []) as PendingRow[]);
      const numberedGroups = groupScheduleRows((numberedRes.data ?? []) as PendingRow[]);
      const usedMoNos = new Set<string>(numberedGroups.map((g) => g.shanghua_mo_no).filter(Boolean));

      const matched: ExactMatchedOrder[] = [];
      const discrepancies: DiscrepancyOrder[] = [];
      const missingSchedules: MissingSchedulePreviewItem[] = [];
      const missingAccessories: MissingAccessoryPreviewItem[] = [];

      const collectMissingForMatchedPair = (
        group: PendingOrderGroup,
        order: ParsedExcelOrder
      ): { schedCount: number; accCount: number } => {
        const missingRaw = findMissingExcelItemsForGroup(group, order);
        let schedCount = 0;
        let accCount = 0;

        // 配件依同單 SKU 加總後產生 1 筆預扣，避免重複細碎列
        const accAgg = new Map<string, { qty: number; due_date: string; spec: string }>();

        missingRaw.forEach((ex, idx) => {
          const sku = (ex.sku || "").trim().toUpperCase();
          const cat = sku && sku !== "00" ? catMap.get(sku) : undefined;
          const isSupplierAccessory = Boolean(
            cat && cat.attribute === "配件" && cat.default_supplier
          );

          if (isSupplierAccessory && sku) {
            if (existingResvMoSku.has(`${order.mo_no}__${sku}`)) return;
            const prev = accAgg.get(sku);
            if (prev) {
              prev.qty += ex.qty;
            } else {
              accAgg.set(sku, {
                qty: ex.qty,
                due_date: ex.due_date || order.due_date || group.ship_date,
                spec: cat?.spec_summary || ex.spec || sku,
              });
            }
            return;
          }

          // 主體／彎頭／特製品 → 補入原製造單排程（若屬配件或黑鐵／鍍鋅鋼板／不鏽鋼線槽，預設歸入 JS1）
          const lineType = inferLineType(
            cat?.nature || "",
            cat?.attribute || "",
            cat?.spec_summary || ex.spec
          );
          const js1Fac = resolveJs1SiteCode(activeFactories);
          const forceJs1 =
            Boolean(js1Fac) &&
            isDefaultJs1Product({
              nature: cat?.nature,
              attribute: cat?.attribute,
              material: cat?.material,
              spec_summary: cat?.spec_summary || ex.spec,
            });
          const recFactory = forceJs1
            ? js1Fac!
            : pickFactoryForLine(
                lineType,
                group.factory_codes[0] || "JS1",
                activeFactories
              );
          missingSchedules.push({
            key: `ms_${order.mo_no}_${idx}_${sku || "00"}`,
            mo_no: order.mo_no,
            customer_name: group.customer_name,
            ship_date: ex.due_date || order.due_date || group.ship_date,
            delivery_method: group.delivery_method,
            factory_code: recFactory,
            sku: sku === "00" ? "" : sku,
            // 優先以產編對應 ERP 產品型錄名稱標示；僅未建檔／特製品（00）時以 Excel 文字為輔
            spec_summary: cat?.spec_summary || ex.spec || sku,
            attribute: cat?.attribute || "",
            unit: cat?.unit || "支",
            qty: ex.qty,
            po_no: order.po_no,
            color_code: order.color_code,
            group_prefix: group.idempotency_prefix,
            is_catalog_matched: Boolean(cat),
          });
          schedCount += 1;
        });

        for (const [sku, agg] of accAgg.entries()) {
          const cat = catMap.get(sku);
          const siteAvailMap: Record<string, number> = {};
          let totalCompanyAvail = 0;
          for (const s of activeSites) {
            const k = `${sku}__${s.code.toUpperCase()}`;
            const av = (onHandBySkuSite.get(k) ?? 0) - (reservedBySkuSite.get(k) ?? 0);
            siteAvailMap[s.code] = av;
            totalCompanyAvail += av;
          }
          const defaultSiteAvail = siteAvailMap[defaultAccSite] ?? 0;
          const lightStatus: "ok" | "transfer" | "shortage" =
            defaultSiteAvail >= agg.qty
              ? "ok"
              : totalCompanyAvail >= agg.qty
              ? "transfer"
              : "shortage";

          missingAccessories.push({
            key: `ma_${order.mo_no}_${sku}`,
            mo_no: order.mo_no,
            customer_name: group.customer_name,
            due_date: agg.due_date,
            site_code: defaultAccSite,
            sku,
            spec_summary: cat?.spec_summary || agg.spec || sku,
            unit: cat?.unit || "只",
            qty: agg.qty,
            default_supplier: cat?.default_supplier || "",
            default_site_available: defaultSiteAvail,
            total_company_available: totalCompanyAvail,
            site_available_map: siteAvailMap,
            light_status: lightStatus,
            po_no: order.po_no,
          });
          accCount += 1;
        }

        return { schedCount, accCount };
      };

      // (A) 先比對尚未填單號的排程群組
      for (const group of pendingGroups) {
        const customerCandidates = excelOrders.filter(
          (ord) => !usedMoNos.has(ord.mo_no) && isCustomerMatch(group.customer_name, ord.customer)
        );
        if (customerCandidates.length === 0) continue;

        const comparisons = customerCandidates
          .map((ord) => compareGroupWithExcelOrder(group, ord))
          .sort((a, b) => b.score - a.score);

        const exactCandidates = comparisons.filter((c) => c.allItemsExactQty && c.dateMatched);

        if (exactCandidates.length === 1) {
          const best = exactCandidates[0];
          usedMoNos.add(best.order.mo_no);
          const { schedCount, accCount } = collectMissingForMatchedPair(group, best.order);
          matched.push({
            group_key: group.group_key,
            schedule_ids: group.schedule_ids,
            customer_name: group.customer_name,
            factory_code: group.factory_codes.join(" / "),
            ship_date: group.ship_date,
            mo_no: best.order.mo_no,
            po_no: best.order.po_no,
            color_code: best.order.color_code,
            excel_customer: best.order.customer,
            excel_due_date: best.order.due_date,
            delivery_method: group.delivery_method,
            missing_schedule_count: schedCount,
            missing_accessory_count: accCount,
          });
          continue;
        }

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

      // (B) 亦比對「已填過該 OO 單號」的排程，抓出當初漏填的品項或尚未預扣的配件
      for (const group of numberedGroups) {
        const order = excelOrders.find((o) => o.mo_no === group.shanghua_mo_no);
        if (!order) continue;
        collectMissingForMatchedPair(group, order);
      }

      return NextResponse.json({
        ok: true,
        parsedCount: excelOrders.length,
        defaultAccessorySite: defaultAccSite,
        activeSites: activeSites.map((s) => ({ code: s.code, name: s.name })),
        matched,
        missingSchedules,
        missingAccessories,
        discrepancies,
        unmatchedCount: Math.max(0, excelOrders.length - matched.length - numberedGroups.length),
      });
    }

    // 模式 2：批次寫入（補 OO 單號 ＋ 補建漏填排程品項 ＋ 建立配件預扣）
    const body = (await req.json()) as {
      mode?: "commit";
      matches?: Array<{
        schedule_id?: string;
        schedule_ids?: string[];
        mo_no: string;
        po_no?: string;
        color_code?: string;
      }>;
      missing_schedules?: Array<{
        mo_no: string;
        customer_name: string;
        ship_date: string;
        delivery_method?: string;
        factory_code: string;
        sku: string;
        spec_summary: string;
        attribute?: string;
        qty: number;
        po_no?: string;
        color_code?: string;
        group_prefix?: string;
      }>;
      missing_accessories?: Array<{
        mo_no: string;
        customer_name: string;
        due_date: string;
        site_code: string;
        sku: string;
        qty: number;
        po_no?: string;
      }>;
    };

    if (body.mode === "commit") {
      const { allActive: validSites, factories: validFactories } = await getActiveSiteSets(supabase);
      const defaultFactory = Array.from(validFactories)[0] || "JS1";
      const operator = auth.session.display_name;

      let updatedCount = 0;
      let createdScheduleCount = 0;
      let createdAccessoryCount = 0;

      // 1. 補齊製單號碼（若含 PO / 粉體色號則自動附記至原單備註）
      if (Array.isArray(body.matches)) {
        for (const m of body.matches) {
          const mo = normalizeMo(m.mo_no || "");
          const ids =
            Array.isArray(m.schedule_ids) && m.schedule_ids.length > 0
              ? m.schedule_ids
              : m.schedule_id
              ? [m.schedule_id]
              : [];
          if (ids.length === 0 || !mo) continue;

          const extraTags = [
            m.po_no ? `PO:${m.po_no}` : "",
            m.color_code ? `粉體:${m.color_code}` : "",
          ].filter(Boolean);

          if (extraTags.length > 0) {
            const { data: existingRows } = await supabase
              .from("production_schedules")
              .select("id, spec_note")
              .in("id", ids)
              .eq("is_voided", false);
            for (const row of existingRows ?? []) {
              const curNote = String(row.spec_note || "");
              const toAppend = extraTags.filter((tag) => !curNote.includes(tag));
              const nextNote = [curNote, ...toAppend].filter(Boolean).join("｜");
              await supabase
                .from("production_schedules")
                .update({ shanghua_mo_no: mo, spec_note: nextNote })
                .eq("id", row.id)
                .eq("is_voided", false);
            }
            updatedCount++;
          } else {
            const { error } = await supabase
              .from("production_schedules")
              .update({ shanghua_mo_no: mo })
              .in("id", ids)
              .eq("is_voided", false);
            if (!error) updatedCount++;
          }
        }
      }

      // 2. 補建同單漏填之自製排程品項
      if (Array.isArray(body.missing_schedules) && body.missing_schedules.length > 0) {
        const batchStamp = Date.now();
        for (let i = 0; i < body.missing_schedules.length; i += 1) {
          const ms = body.missing_schedules[i];
          const qty = Math.max(1, Math.floor(Number(ms.qty || 0)));
          const fac = validFactories.has((ms.factory_code || "").toUpperCase())
            ? ms.factory_code.toUpperCase()
            : defaultFactory;
          const isPart = ms.attribute === "配件";
          const noteParts = [
            ms.spec_summary || ms.sku,
            ms.po_no ? `PO:${ms.po_no}` : "",
            ms.color_code ? `粉體:${ms.color_code}` : "",
            "上華Excel補齊漏項",
          ].filter(Boolean);

          const idemKey = ms.group_prefix
            ? `${ms.group_prefix}_${900 + i}`
            : `sh_imp_${ms.mo_no}_${batchStamp}_${i}`;

          const { data: created, error: insErr } = await supabase
            .from("production_schedules")
            .insert({
              factory_code: fac,
              ship_date: ms.ship_date,
              customer_name: ms.customer_name,
              shanghua_mo_no: normalizeMo(ms.mo_no),
              main_qty: isPart ? 0 : qty,
              part_qty: isPart ? qty : 0,
              spec_note: noteParts.join("｜"),
              delivery_method: normalizeDeliveryMethod(ms.delivery_method),
              order_purpose: "customer",
              shipping_status: "pending_prod",
              sku: (ms.sku || "").trim(),
              status: "待排",
              created_by: operator,
              idempotency_key: idemKey,
            })
            .select("id")
            .single();

          if (!insErr && created?.id) {
            createdScheduleCount++;
            await recordAuditLog(supabase, {
              ref_type: "schedule",
              ref_id: String(created.id),
              action_label: "Excel補齊漏填品項",
              detail_text: `${ms.customer_name}（${ms.mo_no}）· ${ms.sku || ms.spec_summary} ×${qty}`,
              operator_name: operator,
            });
          }
        }
      }

      // 3. 建立同單關聯之配件預扣（方案 A：預設鎖定 JS1 可用庫存，出貨合併結單時正式扣帳；若鎖定後可用為負則自動通聯 @陳明義）
      const createdAccessoriesForAlert: Array<{
        sku: string;
        site_code: string;
        qty: number;
        mo_no: string;
        customer_name: string;
      }> = [];
      if (Array.isArray(body.missing_accessories) && body.missing_accessories.length > 0) {
        const batchStamp = Date.now();
        for (let i = 0; i < body.missing_accessories.length; i += 1) {
          const ma = body.missing_accessories[i];
          const mo = normalizeMo(ma.mo_no || "");
          const sku = (ma.sku || "").trim();
          const qty = Math.max(1, Math.floor(Number(ma.qty || 0)));
          const siteCode = validSites.has((ma.site_code || "").toUpperCase())
            ? ma.site_code.toUpperCase()
            : "JS1";
          if (!sku || !mo) continue;

          // 防重複：相同未作廢 OO 單號 + SKU 已存在預扣則跳過
          const { data: dup } = await supabase
            .from("reservations")
            .select("id")
            .eq("is_voided", false)
            .eq("mo_no", mo)
            .eq("sku", sku)
            .limit(1);
          if (dup && dup.length > 0) continue;

          const noteText = [
            "上華Excel匯入配件預扣",
            ma.po_no ? `PO:${ma.po_no}` : "",
          ]
            .filter(Boolean)
            .join("｜");

          const { data: createdResv, error: resvErr } = await supabase
            .from("reservations")
            .insert({
              sku,
              site_code: siteCode,
              stock_condition: "成品",
              color_code: "無",
              customer_project: ma.customer_name,
              mo_no: mo,
              sales_order_no: "",
              original_qty: qty,
              remaining_qty: qty,
              due_date: ma.due_date,
              note: noteText,
              status: "進行中",
              created_by: operator,
              idempotency_key: `sh_acc_${mo}_${batchStamp}_${i}`,
            })
            .select("id")
            .single();

          if (!resvErr && createdResv?.id) {
            createdAccessoryCount++;
            createdAccessoriesForAlert.push({
              sku,
              site_code: siteCode,
              qty,
              mo_no: mo,
              customer_name: ma.customer_name,
            });
            await recordAuditLog(supabase, {
              ref_type: "reservation",
              ref_id: String(createdResv.id),
              action_label: "Excel匯入配件預扣",
              detail_text: `${ma.customer_name}（${mo}）· ${sku} ×${qty}（鎖定 ${siteCode}）`,
              operator_name: operator,
            });
          }
        }
      }

      // 若本次匯入預扣的配件於該廠區可用庫存不足（< 0），自動發送一則彙整通聯給管理者陳明義提醒排單或調撥
      if (createdAccessoriesForAlert.length > 0) {
        try {
          const checkSkus = Array.from(new Set(createdAccessoriesForAlert.map((a) => a.sku)));
          const [catRes, balRes, resvRes] = await Promise.all([
            supabase
              .from("product_catalog")
              .select("sku, spec_summary, unit")
              .in("sku", checkSkus),
            supabase
              .from("inventory_balances")
              .select("sku, site_code, on_hand_qty")
              .in("sku", checkSkus),
            supabase
              .from("reservations")
              .select("sku, site_code, remaining_qty")
              .in("sku", checkSkus)
              .eq("is_voided", false)
              .gt("remaining_qty", 0),
          ]);
          const specMap = new Map<string, { spec: string; unit: string }>();
          for (const c of catRes.data ?? []) {
            specMap.set(c.sku, { spec: c.spec_summary || c.sku, unit: c.unit || "只" });
          }
          const ohMap = new Map<string, number>();
          for (const b of balRes.data ?? []) {
            const k = `${b.sku}__${String(b.site_code || "").toUpperCase()}`;
            ohMap.set(k, (ohMap.get(k) ?? 0) + Number(b.on_hand_qty ?? 0));
          }
          const rvMap = new Map<string, number>();
          for (const r of resvRes.data ?? []) {
            const k = `${r.sku}__${String(r.site_code || "").toUpperCase()}`;
            rvMap.set(k, (rvMap.get(k) ?? 0) + Number(r.remaining_qty ?? 0));
          }

          const shortageLines: string[] = [];
          for (const acc of createdAccessoriesForAlert) {
            const k = `${acc.sku}__${acc.site_code}`;
            const avail = (ohMap.get(k) ?? 0) - (rvMap.get(k) ?? 0);
            if (avail < 0) {
              const info = specMap.get(acc.sku);
              shortageLines.push(
                `• ${acc.customer_name}（${acc.mo_no}）｜${info?.spec || acc.sku}（${acc.sku}）預扣 ${acc.qty}${info?.unit || "只"}，${acc.site_code} 可用餘額 ${avail}`
              );
            }
          }

          if (shortageLines.length > 0) {
            const msgContent = [
              `【庫存不足提醒（上華Excel匯入）】共 ${shortageLines.length} 項配件庫存不足，請注意排單或調撥：`,
              ...shortageLines.slice(0, 15),
              shortageLines.length > 15 ? `…其餘 ${shortageLines.length - 15} 項請至客戶預扣查閱` : "",
            ]
              .filter(Boolean)
              .join("\n");
            await supabase.from("internal_messages").insert({
              sender_name: operator,
              recipient_name: "陳明義",
              recipient_names: ["陳明義"],
              content: msgContent,
              ref_type: "RESERVATION",
              ref_id: null,
              ref_label: `Excel匯入缺料 (${shortageLines.length} 項)`,
              due_date: getTaiwanDateIso(),
              due_period: "不限",
              due_time: "",
              is_read: false,
              is_done: false,
            });
          }
        } catch {
          // 缺貨提醒發送失敗不阻斷匯入主流程
        }
      }

      return NextResponse.json({
        ok: true,
        updatedCount,
        createdScheduleCount,
        createdAccessoryCount,
      });
    }

    return NextResponse.json({ error: "無效的請求格式" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "單號匯入失敗" },
      { status: 500 }
    );
  }
}
