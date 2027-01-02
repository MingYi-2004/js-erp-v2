export type SiteCode = string;
export type SiteType = "factory" | "warehouse";
export type SiteColorTheme = "blue" | "green" | "stone" | "amber" | "purple" | "teal";

export const ALL_PRODUCTION_LINES = ["線架", "線槽", "燈槽", "配件"] as const;
export type ProductionLineType = (typeof ALL_PRODUCTION_LINES)[number];

export interface SiteItem {
  code: SiteCode;
  name: string;
  site_type: SiteType;
  color_theme: SiteColorTheme;
  sort_order: number;
  is_active: boolean;
  production_lines?: ProductionLineType[];
  is_default_accessory_site?: boolean;
}

export const DEFAULT_SITES: SiteItem[] = [
  {
    code: "JS1",
    name: "JS1",
    site_type: "factory",
    color_theme: "blue",
    sort_order: 10,
    is_active: true,
    production_lines: ["線架", "線槽", "燈槽", "配件"],
  },
  {
    code: "JSH",
    name: "JSH",
    site_type: "factory",
    color_theme: "green",
    sort_order: 20,
    is_active: true,
    production_lines: ["線架", "線槽", "燈槽", "配件"],
  },
  {
    code: "W3",
    name: "倉庫",
    site_type: "warehouse",
    color_theme: "stone",
    sort_order: 30,
    is_active: true,
    production_lines: [],
  },
];

export function getSiteProductionLines(site?: SiteItem | null): ProductionLineType[] {
  if (!site || site.site_type !== "factory") return [];
  if (Array.isArray(site.production_lines)) {
    return site.production_lines.filter((l): l is ProductionLineType =>
      (ALL_PRODUCTION_LINES as readonly string[]).includes(l)
    );
  }
  return [...ALL_PRODUCTION_LINES];
}

export function siteSupportsLine(site: SiteItem | undefined | null, line: ProductionLineType): boolean {
  if (!site || site.site_type !== "factory") return false;
  const lines = getSiteProductionLines(site);
  return lines.length === 0 ? true : lines.includes(line);
}

/**
 * 判斷產品是否屬於「預設由 JS1 出貨／排產」之四項類別：
 * 1. 所有配件（attribute === "配件" 或 nature === "配件"）
 * 2. 線槽 — 黑鐵（nature === "線槽" 且材質為 鐵製／黑鐵製／黑鐵）
 * 3. 線槽 — 鍍鋅鋼板（nature === "線槽" 且材質為 鍍鋅製／鍍鋅鋼板／鍍鋅）
 * 4. 線槽 — 不鏽鋼（nature === "線槽" 且材質為 不鏽鋼製／不鏽鋼）
 */
export function isDefaultJs1Product(item: {
  nature?: string | null;
  attribute?: string | null;
  material?: string | null;
  spec_summary?: string | null;
}): boolean {
  const nature = (item.nature || "").trim();
  const attr = (item.attribute || "").trim();
  const mat = (item.material || "").trim();
  const spec = (item.spec_summary || "").trim();

  // 1. 所有配件一律預設 JS1 出貨
  if (attr === "配件" || nature === "配件") {
    return true;
  }

  // 2~4. 線槽 且材質為 黑鐵（鐵製）／鍍鋅鋼板（鍍鋅製）／不鏽鋼（不鏽鋼製）；排除「擠型線槽（=燈槽）」
  const isTrunking =
    nature === "線槽" || (!nature && spec.includes("線槽") && !spec.includes("擠型線槽"));
  if (isTrunking) {
    if (
      mat === "鐵製" ||
      mat === "黑鐵製" ||
      mat === "黑鐵" ||
      mat === "鍍鋅製" ||
      mat === "鍍鋅鋼板" ||
      mat === "鍍鋅" ||
      mat === "不鏽鋼製" ||
      mat === "不鏽鋼"
    ) {
      return true;
    }
    if (!mat && spec) {
      if (/^(?:黑?鐵製|黑鐵|鍍鋅(?:鋼板)?製?|不鏽鋼製?)/u.test(spec)) {
        return true;
      }
    }
  }

  return false;
}

export function resolveJs1SiteCode(sites?: SiteItem[]): SiteCode | null {
  const list = sites && sites.length > 0 ? sites : DEFAULT_SITES;
  const activeJs1 = list.find((s) => s.is_active && s.code.toUpperCase() === "JS1");
  if (activeJs1) return activeJs1.code;
  const anyJs1 = list.find((s) => s.code.toUpperCase() === "JS1");
  return anyJs1 ? anyJs1.code : null;
}

export const SITE_LABELS: Record<string, string> = {
  JS1: "JS1",
  JSH: "JSH",
  W3: "倉庫",
};

export const SITE_THEME_CLASSES: Record<SiteColorTheme, string> = {
  blue: "border-[var(--site-js1-border)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]",
  green: "border-[var(--site-jsh-border)] bg-[var(--site-jsh-bg)] text-[var(--site-jsh-text)]",
  stone: "border-[var(--site-w3-border)] bg-[var(--site-w3-bg)] text-[var(--site-w3-text)]",
  amber: "border-[#D8BE95] bg-[#F5ECD9] text-[#6B4818]",
  purple: "border-[#C5B8D9] bg-[#EFEAF6] text-[#4A3768]",
  teal: "border-[#A5CBC8] bg-[#E3F1F0] text-[#23514E]",
};

export function getSiteLabel(code: string, sites?: SiteItem[]): string {
  const found = sites?.find((s) => s.code === code);
  if (found) return found.name;
  return SITE_LABELS[code] || code;
}

export function getSiteBadgeClass(code: string, sites?: SiteItem[]): string {
  const found = sites?.find((s) => s.code === code);
  if (found && SITE_THEME_CLASSES[found.color_theme]) {
    return SITE_THEME_CLASSES[found.color_theme];
  }
  if (code === "JS1") return SITE_THEME_CLASSES.blue;
  if (code === "JSH") return SITE_THEME_CLASSES.green;
  return SITE_THEME_CLASSES.stone;
}

export type StockCondition = "成品" | "毛料" | "未沖半成品" | "客戶待出";

export const STOCK_CONDITIONS: StockCondition[] = [
  "成品",
  "毛料",
  "未沖半成品",
  "客戶待出",
];

export const COLOR_CODE_PRESETS = ["無", "大立光白", "#36", "5Y7-1", "米白"];

export type ScheduleStatus =
  | "待排"
  | "已確認接單"
  | "裁板完成待沖孔"
  | "部分完成"
  | "交期確定"
  | "日期有更動"
  | "已完成";

export interface BomComponentInfo {
  child_sku: string;
  qty_per_unit: number;
  component_role: "body" | "cover" | "bottom" | "part";
  spec_summary: string;
  unit: string;
  body_structure?: string;
  cover_option?: string;
  site_quantities?: Record<string, number>;
  site_available_quantities?: Record<string, number>;
  total_on_hand?: number;
  reserved_qty?: number;
  available_qty?: number;
}

export interface CatalogItem {
  id: string;
  sku: string;
  nature: string;
  attribute: string;
  material: string;
  product_category: string;
  w1_label: string;
  w1_mm: number | null;
  w2_label: string;
  w2_mm: number | null;
  w3_label: string;
  w3_mm: number | null;
  h_label: string;
  h_mm: number | null;
  form_type: string;
  body_structure?: string;
  cover_option?: string;
  rung_spacing?: string;
  body_thickness: string;
  body_thickness_mm: number | null;
  attachment: string;
  attach_thickness: string;
  attach_thick_mm: number | null;
  surface_treatment: string;
  spec_summary: string;
  is_stockable: boolean;
  is_disabled: boolean;
  default_supplier: string | null;
  unit: string;
}

export interface CatalogSearchResponse {
  configured: boolean;
  items: CatalogItem[];
  total: number;
  page: number;
  pageSize: number;
  elapsedMs: number;
  error?: string;
}

export interface InventoryBalanceRow {
  id: string;
  sku: string;
  site_code: SiteCode;
  stock_condition: StockCondition;
  color_code: string;
  storage_location: string;
  on_hand_qty: number;
  safety_stock: number;
  updated_at: string;
}

export interface ActiveInventoryItem {
  sku: string;
  nature: string;
  attribute: string;
  material: string;
  w1_label: string;
  w1_mm: number | null;
  h_label: string;
  form_type: string;
  body_structure?: string;
  cover_option?: string;
  rung_spacing?: string;
  surface_treatment?: string;
  body_thickness: string;
  spec_summary: string;
  unit: string;
  default_supplier: string | null;
  js1_qty: number;
  jsh_qty: number;
  w3_qty: number;
  site_quantities?: Record<string, number>;
  site_available_quantities?: Record<string, number>;
  site_sched_quantities?: Record<string, number>;
  js1_sched_qty?: number;
  jsh_sched_qty?: number;
  in_transit_qty?: number;
  sched_order_count?: number;
  po_order_count?: number;
  reserved_order_count?: number;
  paired_cover_skus?: string[];
  /** 僅板料拆列時填入標準化尺寸標籤（如 "1250W×3000L"、"600W×1250L"） */
  sheet_size?: string;
  total_on_hand: number;
  safety_stock: number;
  reserved_qty: number;
  available_qty: number;
  alert_level: "red" | "yellow" | "ok";
  balances: InventoryBalanceRow[];
}

export interface ReservationItem {
  id: string;
  sku: string;
  site_code: SiteCode;
  stock_condition: string;
  color_code: string;
  customer_project: string;
  mo_no?: string;
  sales_order_no?: string;
  original_qty: number;
  remaining_qty: number;
  due_date: string;
  note: string;
  status: "進行中" | "已出完" | "已作廢";
  is_voided: boolean;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at?: string;
  idempotency_key?: string | null;
  spec_summary?: string;
  unit?: string;
  site_on_hand_qty?: number;
  site_available_qty?: number;
  bom_kit_sku?: string;
  bom_kit_spec?: string;
  bom_sibling_skus?: string[];
}

export interface PendingAuditItem {
  id: string;
  sku: string;
  site_code: SiteCode;
  stock_condition: StockCondition;
  color_code: string;
  original_qty: number;
  requested_qty: number;
  current_on_hand_qty?: number;
  note: string;
  submitted_by: string;
  status: "待審核" | "已核准" | "已退回";
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  spec_summary?: string;
  unit?: string;
}

export interface TransactionItem {
  id: string;
  sku: string;
  site_code: SiteCode;
  target_site_code: SiteCode | null;
  stock_condition: string;
  color_code: string;
  action: "入庫" | "出貨" | "調撥" | "盤點" | "沖銷";
  delta_qty: number;
  before_qty: number;
  after_qty: number;
  ref_type: string | null;
  ref_id: string | null;
  is_reversed: boolean;
  operator_name: string;
  note: string;
  created_at: string;
  spec_summary?: string;
}

export const SCHEDULE_STATUSES: ScheduleStatus[] = [
  "待排",
  "已確認接單",
  "裁板完成待沖孔",
  "部分完成",
  "交期確定",
  "日期有更動",
  "已完成",
];

export type DeliveryMethod = "外務配送" | "外車配送" | "客戶自取" | "補單製作" | "公司送貨";

export const ACTIVE_DELIVERY_METHODS: Array<Exclude<DeliveryMethod, "公司送貨">> = [
  "客戶自取",
  "外務配送",
  "外車配送",
  "補單製作",
];

export function normalizeDeliveryMethod(
  m?: string | null
): Exclude<DeliveryMethod, "公司送貨"> {
  if (m === "客戶自取") return "客戶自取";
  if (m === "外車配送") return "外車配送";
  if (m === "補單製作") return "補單製作";
  return "外務配送";
}

export type OrderPurpose = "customer" | "restock" | "repay_customer";

export type ShippingStatus =
  | "pending_prod"
  | "ready_pickup"
  | "ready_dispatch"
  | "dispatched"
  | "ready_carrier"
  | "shipped"
  | "closed_restock";

export interface ProductionScheduleItem {
  id: string;
  factory_code: SiteCode;
  ship_date: string;
  original_ship_date: string | null;
  customer_name: string;
  shanghua_mo_no: string;
  main_qty: number;
  part_qty: number;
  spec_note: string;
  status: ScheduleStatus;
  delivery_method: DeliveryMethod;
  order_purpose?: OrderPurpose;
  shipping_status?: ShippingStatus;
  shipped_at?: string | null;
  shipped_by?: string;
  assigned_driver?: string;
  assigned_at?: string | null;
  assigned_by?: string;
  dispatch_order?: number;
  dispatch_note?: string;
  delivery_issue?: string;
  carrier_name?: string;
  carrier_plate?: string;
  carrier_batch_id?: string;
  borrowed_from_schedule_id?: string | null;
  borrowed_qty?: number;
  auto_restock_tx_ids?: string[];
  sku: string;
  confirmed_by: string | null;
  confirmed_at: string | null;
  produced_main_qty: number;
  produced_part_qty: number;
  has_issue: boolean;
  issue_note: string;
  is_voided: boolean;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at?: string;
  idempotency_key?: string | null;
  nature?: string;
  attribute?: string;
  unit?: string;
  spec_summary?: string;
  bom_kit_sku?: string;
  bom_kit_spec?: string;
  bom_sibling_skus?: string[];
}

export interface SupplierContactItem {
  id: string;
  supplier_id: string;
  supplier_name?: string;
  contact_name: string;
  login_id: string;
  phone: string;
  can_confirm_material_pickup: boolean;
  note: string;
  is_active: boolean;
  has_password: boolean;
}

export interface SupplierItem {
  id: string;
  name: string;
  supplier_type: string;
  contact_name?: string;
  login_id?: string;
  can_confirm_material_pickup?: boolean;
  phone?: string;
  note?: string;
  is_active: boolean;
  has_password?: boolean;
  contacts?: SupplierContactItem[];
}

export type MaterialPickupStatus = "備料中" | "已備妥待載" | "已載走結案";

export interface MaterialPickupLineItem {
  sku: string;
  spec_summary: string;
  unit: string;
  is_sheet: boolean;
  cut_w?: number | null;
  cut_l?: number | null;
  qty: number;
  deduct_stock: boolean;
  stock_deducted?: boolean;
  target_sku?: string;
  target_spec?: string;
  target_unit?: string;
  target_qty?: number | null;
  linked_po_id?: string | null;
  linked_po_no?: string | null;
}

export interface SupplierMaterialPickupItem {
  id: string;
  pickup_no: string;
  supplier_id: string | null;
  supplier_name: string;
  site_code: SiteCode;
  due_date: string;
  status: MaterialPickupStatus;
  items: MaterialPickupLineItem[];
  linked_po_no: string;
  note: string;
  internal_note: string;
  prepared_at: string | null;
  prepared_by: string | null;
  picked_up_at: string | null;
  picked_up_by: string | null;
  is_voided: boolean;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at?: string;
}

export interface PurchaseOrderItem {
  id: string;
  po_no: string;
  supplier_id: string;
  supplier_name: string;
  sku: string;
  order_type: "一般庫存下訂" | "急件下訂";
  ordered_qty: number;
  received_qty: number;
  remaining_qty: number;
  order_date: string;
  due_date: string;
  is_confirmed: boolean;
  confirmed_at: string | null;
  is_closed: boolean;
  supplier_note: string;
  internal_note: string;
  is_voided: boolean;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at?: string;
  idempotency_key?: string | null;
  last_received_info?: {
    qty?: number;
    site_code?: string;
    operator_name?: string;
    received_at?: string;
  } | null;
  spec_summary?: string;
  unit?: string;
}

export interface DepartmentItem {
  id: string;
  name: string;
  sort_order: number;
  is_active: boolean;
}

export interface JobTitleItem {
  id: string;
  name: string;
  sort_order: number;
  is_active: boolean;
}

export interface StaffMemberItem {
  id: string;
  display_name: string;
  department_id: string | null;
  department_name?: string;
  job_title: string;
  factory_scope: string;
  line_scope: "ALL" | "線槽" | "線架" | "燈槽" | "配件";
  supplier_name: string | null;
  sort_order?: number;
  can_schedule: boolean;
  can_confirm_mo: boolean;
  can_order_supplier: boolean;
  can_prepare_material?: boolean;
  can_approve_audit: boolean;
  can_reverse_tx: boolean;
  can_void_docs: boolean;
  can_manage_catalog: boolean;
  can_stock_tx?: boolean;
  can_transfer?: boolean;
  can_stock_plan?: boolean;
  can_dispatch?: boolean;
  can_driver?: boolean;
  can_external_carrier?: boolean;
  can_view_carriers?: boolean;
  can_manage_carriers?: boolean;
  can_export_carrier_photos?: boolean;
  can_export_stocktake?: boolean;
  can_reserve?: boolean;
  can_ship_kiosk?: boolean;
  can_unship?: boolean;
  can_announce?: boolean;
  has_password?: boolean;
  is_admin?: boolean;
  visible_tabs?: string[] | null;
  is_active: boolean;
}

export interface CarrierVendorItem {
  id: string;
  name: string;
  contact_name: string;
  phone: string;
  default_plate: string;
  note: string;
  is_active: boolean;
  created_by: string;
  created_at: string;
  updated_at?: string;
}

export interface ShipmentPhotoItem {
  id: string;
  schedule_id: string | null;
  storage_path: string;
  storage_bucket?: string;
  mo_no: string;
  customer_name: string;
  ship_date: string | null;
  folder_label: string;
  file_name?: string;
  file_size?: number;
  note?: string;
  matched_by?: string;
  uploaded_by: string;
  created_at: string;
  signed_url?: string;
}

export interface StockReplenishRuleItem {
  id: string;
  sku: string;
  default_qty: number;
  month_override_qty: number | null;
  override_ym: string;
  preferred_factory: string;
  note: string;
  is_active: boolean;
  last_scheduled_at: string | null;
  created_by: string;
  updated_at?: string;
  // 即時關聯庫存與排程對照
  spec_summary?: string;
  nature?: string;
  attribute?: string;
  unit?: string;
  site_quantities?: Record<string, number>;
  site_available_quantities?: Record<string, number>;
  total_on_hand?: number;
  reserved_qty?: number;
  available_qty?: number;
  safety_stock?: number;
  in_production_qty?: number;
  effective_qty?: number;
  suggested_factory?: string;
}

export interface NegativeStockAlertItem {
  sku: string;
  spec_summary: string;
  unit?: string;
  nature?: string;
  attribute?: string;
  material?: string;
  site_code?: SiteCode;
  current_qty: number;
  shortage_qty: number;
  customer_name?: string;
  mo_no?: string;
}

export interface RecurringPoRuleItem {
  id: string;
  sku: string;
  supplier_name: string;
  default_qty: number;
  month_override_qty: number | null;
  override_ym: string;
  skip_ym: string;
  day_of_month: number;
  lead_days: number;
  supplier_note: string;
  internal_note: string;
  is_active: boolean;
  last_submitted_ym: string;
  created_by: string;
  updated_at?: string;
  // 關聯與當月即時計算欄位
  spec_summary?: string;
  unit?: string;
  nature?: string;
  attribute?: string;
  effective_ym?: string;
  nominal_date?: string;
  effective_date?: string;
  shifted_earlier?: boolean;
  shift_reason?: string;
  effective_qty?: number;
  is_due?: boolean;
  is_submitted_this_month?: boolean;
  is_skipped_this_month?: boolean;
}

export type DispatchLineType = "線槽" | "線架" | "燈槽" | "配件";

export interface DispatchAssignmentItem {
  factory_code: SiteCode;
  line_type: DispatchLineType;
  staff_names: string[];
}

export interface InternalMessageItem {
  id: string;
  sender_name: string;
  recipient_name: string;
  recipient_names: string[];
  content: string;
  ref_type: "SCHEDULE" | "RESERVATION" | "PO" | "SKU" | null;
  ref_id: string | null;
  ref_label: string | null;
  due_date: string | null;
  due_period: string;
  due_time: string;
  is_read: boolean;
  is_done: boolean;
  read_by?: string[];
  dismissed_by?: string[];
  done_by?: string;
  created_at: string;
}

export interface TeamMemoItem {
  id: string;
  owner_name: string;
  title: string;
  content: string;
  due_date: string | null;
  is_pinned: boolean;
  is_done: boolean;
  created_at: string;
  updated_at: string;
}

export interface StocktakeSessionItem {
  id: string;
  title: string;
  status: "open" | "confirmed" | "applied" | "archived";
  scope_mode: "accessories_light" | "all";
  area_tabs?: string[];
  created_by: string;
  confirmed_by: string;
  confirmed_at: string | null;
  applied_by: string;
  applied_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface StocktakeGroupItem {
  id: string;
  session_id: string;
  group_name: string;
  area_tab?: string;
  default_site_code: SiteCode;
  member_names: string[];
  leader_names: string[];
  is_confirmed: boolean;
  confirmed_by: string;
  confirmed_at: string | null;
  sort_order: number;
  created_at: string;
}

export interface StocktakeEntryItem {
  id: string;
  session_id: string;
  group_id: string | null;
  group_name: string;
  site_code: SiteCode;
  sku: string;
  spec_summary: string;
  nature: string;
  attribute: string;
  unit: string;
  is_unlisted: boolean;
  qty: number;
  original_qty: number;
  note: string;
  counted_by: string;
  updated_by: string;
  is_checked: boolean;
  checked_by: string;
  checked_at: string | null;
  is_deleted: boolean;
  created_at: string;
  updated_at: string;
}

export interface StocktakeEntryLogItem {
  id: string;
  session_id: string;
  entry_id: string;
  action: "新增" | "修正數量" | "更換品項" | "更換品項並修正" | "抽查確認" | "取消抽查" | "刪除";
  actor_name: string;
  prev_qty: number | null;
  next_qty: number | null;
  note: string;
  created_at: string;
}

export interface CustomInventoryItem {
  id: string;
  item_kind: "remark_variant" | "unlisted";
  dedup_key: string;
  base_sku: string;
  spec_summary: string;
  remark_label: string;
  remark_key: string;
  nature: string;
  attribute: string;
  unit: string;
  site_quantities: Record<string, number>;
  total_qty: number;
  source_session_id: string | null;
  note: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export type NavTabId =
  | "catalog"
  | "inventory"
  | "stocktake"
  | "schedules"
  | "stock_plan"
  | "calendar"
  | "reservations"
  | "kiosk"
  | "driver_delivery"
  | "carrier_delivery"
  | "suppliers"
  | "comms"
  | "audit_logs"
  | "admin";
