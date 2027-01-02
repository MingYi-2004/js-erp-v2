import {
  normalizeDeliveryMethod,
  type DeliveryMethod,
  type ProductionScheduleItem,
  type PurchaseOrderItem,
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

export function formatOrderCreatedShort(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(
    2,
    "0"
  )} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function getScheduleOrderOriginLabel<T extends ProductionScheduleItem>(
  order: GroupedScheduleOrder<T>
): string {
  const items = order.items;
  if (items.some((x) => x.order_purpose === "repay_customer" || Boolean(x.borrowed_from_schedule_id))) {
    return "借調補還";
  }
  if (
    items.some(
      (x) =>
        (x.idempotency_key || "").includes("_sched_") ||
        (x.spec_note || "").includes("臨時訂單無庫存轉排程") ||
        (x.spec_note || "").includes("臨時訂單轉排程")
    )
  ) {
    return "預扣轉排程";
  }
  if (
    items.some(
      (x) =>
        (x.idempotency_key || "").startsWith("res2ship_") ||
        (x.spec_note || "").includes("臨單轉")
    )
  ) {
    return "臨單轉派送";
  }
  if (
    items.some(
      (x) =>
        (x.idempotency_key || "").startsWith("fulfill_") ||
        (x.spec_note || "").includes("現場追加")
    )
  ) {
    return "現場追加";
  }
  return "排程建單";
}

export function formatScheduleOrderMetaTag<T extends ProductionScheduleItem>(
  order: GroupedScheduleOrder<T>
): string {
  const ts = formatOrderCreatedShort(order.created_at);
  const origin = getScheduleOrderOriginLabel(order);
  return ts ? `${ts} ${origin}` : origin;
}

export function formatReservationOrderMetaTag(order: GroupedReservationOrder): string {
  const ts = formatOrderCreatedShort(order.created_at);
  const isExcel = order.items.some(
    (x) => (x.note || "").includes("Excel") || (x.note || "").includes("上華")
  );
  const origin = isExcel ? "Excel配件預扣" : "預扣建單";
  return ts ? `${ts} ${origin}` : origin;
}

export function parseActualShippedQty(
  dispatchNote?: string | null
): { actualQty: number; orderedQty: number } | null {
  const m = /\[實出:(\d+)\/(\d+)\]/.exec(dispatchNote || "");
  if (!m) return null;
  return { actualQty: Number(m[1]), orderedQty: Number(m[2]) };
}

export function stripActualShippedTag(dispatchNote?: string | null): string {
  return (dispatchNote || "")
    .replace(/\s*\[實出:\d+\/\d+\]\s*/g, " ")
    .replace(/^[｜|\s]+|[｜|\s]+$/g, "")
    .trim();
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
  total_borrowed_qty: number;
  created_at: string;
  items: T[];
}

export function getScheduleOrderGroupKey(item: ProductionScheduleItem): string {
  if (item.borrowed_from_schedule_id || item.order_purpose === "repay_customer") {
    return `repay:${item.id}`;
  }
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
      if (!existing.dispatch_note && stripActualShippedTag(item.dispatch_note)) {
        existing.dispatch_note = stripActualShippedTag(item.dispatch_note);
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
      existing.total_borrowed_qty += Math.max(0, Number(item.borrowed_qty ?? 0));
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
        dispatch_note: stripActualShippedTag(item.dispatch_note),
        delivery_issue: item.delivery_issue || "",
        carrier_name: item.carrier_name || "",
        carrier_plate: item.carrier_plate || "",
        carrier_batch_id: item.carrier_batch_id || "",
        shipped_at: item.shipped_at || null,
        shipped_by: item.shipped_by || "",
        total_borrowed_qty: Math.max(0, Number(item.borrowed_qty ?? 0)),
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

export function extractBasePoNo(poNo?: string | null): string {
  const raw = (poNo || "").trim();
  const m = /^(PO-?\d{8}-\d{3,})-\d+$/i.exec(raw);
  return m ? m[1] : raw;
}

export interface GroupedPurchaseOrder {
  groupKey: string;
  display_po_no: string;
  supplier_name: string;
  order_type: "一般庫存下訂" | "急件下訂";
  is_recurring: boolean;
  order_date: string;
  due_date: string;
  supplier_note: string;
  internal_note: string;
  created_by: string;
  created_at: string;
  is_all_confirmed: boolean;
  is_all_closed: boolean;
  is_all_voided: boolean;
  is_partially_received: boolean;
  delivered_at: string | null;
  items: PurchaseOrderItem[];
}

export function getPurchaseOrderGroupKey(po: PurchaseOrderItem): string {
  const rawNo = (po.po_no || "").trim();
  const batchMatch = /^(PO-?\d{8}-\d{3,})-\d+$/i.exec(rawNo);
  if (batchMatch) {
    return `po:${batchMatch[1].toUpperCase()}__${po.supplier_name}`;
  }
  const idem = (po.idempotency_key || "").trim();
  const autoMatch = /^auto_po_(\d{4}-\d{2})_/.exec(idem);
  if (autoMatch) {
    return `autopo:${autoMatch[1]}__${po.supplier_name}__${po.due_date}`;
  }
  const grpMatch = /^(.+)_\d+$/.exec(idem);
  if (grpMatch) {
    return `grp:${grpMatch[1]}`;
  }
  return `id:${po.id}`;
}

export function groupPurchaseOrders(list: PurchaseOrderItem[]): GroupedPurchaseOrder[] {
  const map = new Map<string, PurchaseOrderItem[]>();
  for (const po of list) {
    const gk = getPurchaseOrderGroupKey(po);
    const arr = map.get(gk);
    if (arr) {
      arr.push(po);
    } else {
      map.set(gk, [po]);
    }
  }

  const groups: GroupedPurchaseOrder[] = [];
  for (const [groupKey, items] of map.entries()) {
    const first = items[0];
    const activeItems = items.filter((x) => !x.is_voided);
    const isAllVoided = items.every((x) => x.is_voided);
    const isAllClosed =
      activeItems.length > 0 &&
      activeItems.every((x) => x.is_closed || x.received_qty >= x.ordered_qty);
    const isAllConfirmed =
      activeItems.length > 0 && activeItems.every((x) => x.is_confirmed || x.is_closed);
    const isPartiallyReceived =
      !isAllVoided &&
      !isAllClosed &&
      activeItems.some((x) => (x.received_qty ?? 0) > 0 || x.is_closed);

    let latestDelivered: string | null = null;
    for (const it of activeItems) {
      const recAt = it.last_received_info?.received_at || null;
      if (recAt && (!latestDelivered || recAt > latestDelivered)) {
        latestDelivered = recAt;
      }
    }

    const baseNos = Array.from(new Set(items.map((x) => extractBasePoNo(x.po_no)).filter(Boolean)));
    const displayPoNo =
      baseNos.length <= 1
        ? baseNos[0] || first.po_no
        : `${baseNos[0]} 等 ${items.length} 項`;

    const hasUrgent = activeItems.some((x) => x.order_type === "急件下訂");
    const isRecurring = items.some(
      (x) =>
        /^auto_po_/i.test((x.idempotency_key || "").trim()) ||
        (x.internal_note || "").includes("每月定期下訂") ||
        (x.supplier_note || "").includes("每月例行備料")
    );

    groups.push({
      groupKey,
      display_po_no: displayPoNo,
      supplier_name: first.supplier_name,
      order_type: hasUrgent ? "急件下訂" : first.order_type,
      is_recurring: isRecurring,
      order_date: first.order_date || first.created_at,
      due_date:
        activeItems.reduce(
          (minDate, x) => (x.due_date && x.due_date < minDate ? x.due_date : minDate),
          first.due_date
        ) || first.due_date,
      supplier_note:
        Array.from(new Set(items.map((x) => (x.supplier_note || "").trim()).filter(Boolean))).join(
          "／"
        ) || "",
      internal_note:
        Array.from(new Set(items.map((x) => (x.internal_note || "").trim()).filter(Boolean))).join(
          "／"
        ) || "",
      created_by: items.map((x) => x.created_by).find(Boolean) || "",
      created_at: first.created_at,
      is_all_confirmed: isAllConfirmed,
      is_all_closed: isAllClosed,
      is_all_voided: isAllVoided,
      is_partially_received: isPartiallyReceived,
      delivered_at: latestDelivered || (isAllClosed ? first.due_date : null),
      items,
    });
  }

  return groups;
}
