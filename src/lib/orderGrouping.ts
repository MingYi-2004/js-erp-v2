import {
  normalizeDeliveryMethod,
  type DeliveryMethod,
  type ProductionScheduleItem,
  type ReservationItem,
} from "@/types/erp";

export function parseProjectAndSpecText(
  specNote?: string | null,
  specSummary?: string | null
): { projectName: string; cleanSpec: string } {
  const parts = (specNote || "")
    .split("｜")
    .map((p) => p.trim())
    .filter(Boolean);
  let projectName = "";
  const specParts: string[] = [];
  for (const p of parts) {
    if (p.startsWith("工程:")) {
      projectName = p.slice(3).trim();
    } else {
      specParts.push(p);
    }
  }
  const cleanSpec = (specSummary || "").trim() || specParts[0] || "";
  return { projectName, cleanSpec };
}

export function formatOrderMmDd(iso?: string | null): string {
  if (!iso) return "";
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso);
  if (m) return `${m[1]}/${m[2]}`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(5, 10);
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
}

export interface GroupedScheduleOrder<T extends ProductionScheduleItem = ProductionScheduleItem> {
  groupKey: string;
  customer_name: string;
  project_name: string;
  ship_date: string;
  shanghua_mo_no: string;
  delivery_method: DeliveryMethod;
  factory_codes: string[];
  assigned_driver: string;
  dispatch_note: string;
  delivery_issue: string;
  carrier_name: string;
  carrier_plate: string;
  carrier_batch_id: string;
  shipped_at: string | null;
  shipped_by: string;
  created_at: string;
  items: T[];
}

export function getScheduleOrderGroupKey(item: ProductionScheduleItem): string {
  const idem = (item.idempotency_key || "").trim();
  const m = /^(.+)_\d+$/.exec(idem);
  if (m) return `grp:${m[1]}`;
  const mo = (item.shanghua_mo_no || "").trim();
  if (mo) return `mo:${mo}__${item.customer_name}__${item.ship_date}`;
  return `id:${item.id}`;
}

export function groupScheduleOrders<T extends ProductionScheduleItem>(
  list: T[]
): GroupedScheduleOrder<T>[] {
  const map = new Map<string, GroupedScheduleOrder<T>>();
  for (const item of list) {
    const gk = getScheduleOrderGroupKey(item);
    const { projectName } = parseProjectAndSpecText(item.spec_note, item.spec_summary);
    const existing = map.get(gk);
    if (existing) {
      existing.items.push(item);
      if (!existing.project_name && projectName) existing.project_name = projectName;
      if (!existing.shanghua_mo_no && item.shanghua_mo_no) {
        existing.shanghua_mo_no = item.shanghua_mo_no;
      }
      if (item.factory_code && !existing.factory_codes.includes(item.factory_code)) {
        existing.factory_codes.push(item.factory_code);
      }
      if (!existing.assigned_driver && item.assigned_driver) {
        existing.assigned_driver = item.assigned_driver;
      }
      if (!existing.dispatch_note && item.dispatch_note) {
        existing.dispatch_note = item.dispatch_note;
      }
      if (!existing.delivery_issue && item.delivery_issue) {
        existing.delivery_issue = item.delivery_issue;
      }
      if (!existing.carrier_name && item.carrier_name) existing.carrier_name = item.carrier_name;
      if (!existing.carrier_plate && item.carrier_plate) existing.carrier_plate = item.carrier_plate;
      if (!existing.carrier_batch_id && item.carrier_batch_id) {
        existing.carrier_batch_id = item.carrier_batch_id;
      }
      if (!existing.shipped_at && item.shipped_at) existing.shipped_at = item.shipped_at;
      if (!existing.shipped_by && item.shipped_by) existing.shipped_by = item.shipped_by;
    } else {
      map.set(gk, {
        groupKey: gk,
        customer_name: item.customer_name,
        project_name: projectName,
        ship_date: item.ship_date,
        shanghua_mo_no: item.shanghua_mo_no || "",
        delivery_method: normalizeDeliveryMethod(item.delivery_method),
        factory_codes: item.factory_code ? [item.factory_code] : [],
        assigned_driver: item.assigned_driver || "",
        dispatch_note: item.dispatch_note || "",
        delivery_issue: item.delivery_issue || "",
        carrier_name: item.carrier_name || "",
        carrier_plate: item.carrier_plate || "",
        carrier_batch_id: item.carrier_batch_id || "",
        shipped_at: item.shipped_at || null,
        shipped_by: item.shipped_by || "",
        created_at: item.created_at,
        items: [item],
      });
    }
  }
  return Array.from(map.values());
}

export interface GroupedReservationOrder {
  groupKey: string;
  customer_project: string;
  due_date: string;
  sales_order_no: string;
  mo_no: string;
  site_codes: string[];
  created_at: string;
  items: ReservationItem[];
}

export function getReservationOrderGroupKey(r: ReservationItem): string {
  const so = (r.sales_order_no || "").trim();
  if (so) return `so:${so}__${r.customer_project}`;
  const mo = (r.mo_no || "").trim();
  if (mo) return `mo:${mo}__${r.customer_project}`;
  const idem = (r.idempotency_key || "").trim();
  const m = /^(.+)_\d+$/.exec(idem);
  if (m) return `grp:${m[1]}`;
  return `id:${r.id}`;
}

export function groupReservationOrders(list: ReservationItem[]): GroupedReservationOrder[] {
  const map = new Map<string, GroupedReservationOrder>();
  for (const r of list) {
    const gk = getReservationOrderGroupKey(r);
    const existing = map.get(gk);
    if (existing) {
      existing.items.push(r);
      if (!existing.sales_order_no && r.sales_order_no) existing.sales_order_no = r.sales_order_no;
      if (!existing.mo_no && r.mo_no) existing.mo_no = r.mo_no;
      if (r.site_code && !existing.site_codes.includes(r.site_code)) {
        existing.site_codes.push(r.site_code);
      }
      if (r.due_date && r.due_date < existing.due_date) {
        existing.due_date = r.due_date;
      }
    } else {
      map.set(gk, {
        groupKey: gk,
        customer_project: r.customer_project,
        due_date: r.due_date,
        sales_order_no: r.sales_order_no || "",
        mo_no: r.mo_no || "",
        site_codes: r.site_code ? [r.site_code] : [],
        created_at: r.created_at,
        items: [r],
      });
    }
  }
  return Array.from(map.values());
}
