import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { fetchAllSupabaseRows, requireAdmin, requireStaff } from "@/lib/serverAuth";
import { recordAuditLog } from "@/lib/auditLog";
import {
  ALL_PRODUCTION_LINES,
  DEFAULT_SITES,
  type ProductionLineType,
  type SiteColorTheme,
  type SiteItem,
  type SiteType,
} from "@/types/erp";

const VALID_COLORS: SiteColorTheme[] = ["blue", "green", "stone", "amber", "purple", "teal"];

function sanitizeProductionLines(
  raw: unknown,
  siteType: SiteType
): ProductionLineType[] {
  if (siteType !== "factory") return [];
  if (!Array.isArray(raw)) return [...ALL_PRODUCTION_LINES];
  const validSet = new Set<string>(ALL_PRODUCTION_LINES);
  const cleaned = Array.from(
    new Set(raw.map((x) => String(x || "").trim()).filter((x) => validSet.has(x)))
  ) as ProductionLineType[];
  return cleaned;
}

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({
      sites: DEFAULT_SITES,
      stockCounts: {},
      migrationRequired: false,
    });
  }

  try {
    const supabase = getSupabaseServerClient();
    const [sitesRes, balRes] = await Promise.all([
      supabase
        .from("sites")
        .select("*")
        .order("sort_order", { ascending: true })
        .order("code", { ascending: true }),
      fetchAllSupabaseRows<{ site_code: string | null }>((from, to) =>
        supabase
          .from("inventory_balances")
          .select("site_code")
          .neq("on_hand_qty", 0)
          .order("id", { ascending: true })
          .range(from, to)
      ),
    ]);

    const stockCounts: Record<string, number> = {};
    if (!balRes.error && Array.isArray(balRes.data)) {
      for (const b of balRes.data) {
        const code = String(b.site_code || "");
        if (!code) continue;
        stockCounts[code] = (stockCounts[code] ?? 0) + 1;
      }
    }

    if (sitesRes.error) {
      return NextResponse.json({
        sites: DEFAULT_SITES,
        stockCounts,
        migrationRequired: true,
      });
    }

    const rawList = sitesRes.data ?? [];
    const hasExplicitAccDefault = rawList.some((s) => Boolean(s.is_default_accessory_site));
    const sites: SiteItem[] = rawList.map((s) => {
      const siteType: SiteType = s.site_type === "factory" ? "factory" : "warehouse";
      const hasLinesCol = Array.isArray(s.production_lines);
      const codeStr = String(s.code);
      return {
        code: codeStr,
        name: String(s.name),
        site_type: siteType,
        color_theme: VALID_COLORS.includes(s.color_theme) ? s.color_theme : "stone",
        sort_order: typeof s.sort_order === "number" ? s.sort_order : 10,
        is_active: Boolean(s.is_active),
        production_lines: hasLinesCol
          ? sanitizeProductionLines(s.production_lines, siteType)
          : siteType === "factory"
          ? [...ALL_PRODUCTION_LINES]
          : [],
        is_default_accessory_site: hasExplicitAccDefault
          ? Boolean(s.is_default_accessory_site)
          : codeStr === "JS1",
      };
    });

    return NextResponse.json({
      sites: sites.length > 0 ? sites : DEFAULT_SITES,
      stockCounts,
      migrationRequired: false,
    });
  } catch {
    return NextResponse.json({
      sites: DEFAULT_SITES,
      stockCounts: {},
      migrationRequired: true,
    });
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      code?: string;
      name?: string;
      site_type?: SiteType;
      color_theme?: SiteColorTheme;
      sort_order?: number;
      production_lines?: ProductionLineType[];
      is_default_accessory_site?: boolean;
    };

    const code = (body.code || "").trim().toUpperCase();
    const name = (body.name || "").trim();
    const siteType: SiteType = body.site_type === "factory" ? "factory" : "warehouse";
    const productionLines = sanitizeProductionLines(body.production_lines, siteType);
    const colorTheme: SiteColorTheme = VALID_COLORS.includes(body.color_theme as SiteColorTheme)
      ? (body.color_theme as SiteColorTheme)
      : siteType === "factory"
      ? "teal"
      : "amber";

    if (!code || !/^[A-Z0-9_-]{2,12}$/.test(code)) {
      return NextResponse.json(
        { error: "廠房代號需為 2~12 碼英數（例：JS2、W4）" },
        { status: 400 }
      );
    }
    if (!name) {
      return NextResponse.json({ error: "請填寫廠房顯示名稱" }, { status: 400 });
    }
    if (siteType === "factory" && productionLines.length === 0) {
      return NextResponse.json({ error: "生產廠區請至少勾選一項製作內容" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const setAsDefaultAcc = Boolean(body.is_default_accessory_site);
    if (setAsDefaultAcc) {
      await supabase
        .from("sites")
        .update({ is_default_accessory_site: false })
        .neq("code", code);
    }
    const insertPayload: Record<string, unknown> = {
      code,
      name,
      site_type: siteType,
      color_theme: colorTheme,
      sort_order: Number.isFinite(body.sort_order) ? Number(body.sort_order) : 40,
      is_active: true,
      production_lines: productionLines,
      ...(body.is_default_accessory_site !== undefined
        ? { is_default_accessory_site: setAsDefaultAcc }
        : {}),
    };
    let { data, error } = await supabase
      .from("sites")
      .insert(insertPayload)
      .select()
      .single();

    if (error && error.message.includes("is_default_accessory_site")) {
      delete insertPayload.is_default_accessory_site;
      const retry = await supabase.from("sites").insert(insertPayload).select().single();
      data = retry.data;
      error = retry.error;
    }

    if (error) {
      if (error.code === "23505") {
        return NextResponse.json({ error: `廠房代號「${code}」已存在` }, { status: 409 });
      }
      if (error.message.includes("production_lines")) {
        return NextResponse.json(
          { error: "請先於 Supabase SQL Editor 執行 010_site_production_lines.sql 後再儲存製作內容" },
          { status: 400 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    await recordAuditLog(supabase, {
      ref_type: "system",
      ref_id: "sites",
      action_label: "新增廠房",
      detail_text: `${code}（${name}）｜${siteType === "factory" ? `製作：${productionLines.join("・")}` : "純倉庫"}`,
      operator_name: auth.session.display_name,
    });
    return NextResponse.json({ ok: true, site: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "新增廠房失敗" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  try {
    const body = (await req.json()) as {
      code?: string;
      name?: string;
      site_type?: SiteType;
      color_theme?: SiteColorTheme;
      sort_order?: number;
      is_active?: boolean;
      production_lines?: ProductionLineType[];
      is_default_accessory_site?: boolean;
    };

    const code = (body.code || "").trim().toUpperCase();
    if (!code) {
      return NextResponse.json({ error: "缺少廠房代號" }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    const { data: existingSite } = await supabase
      .from("sites")
      .select("code, site_type, is_default_accessory_site")
      .eq("code", code)
      .maybeSingle();

    // 退租停用防呆：停用前檢查該廠房是否還有非零庫存、進行中預扣、未出貨排程，或正為預設配件出貨廠
    if (body.is_active === false) {
      if (existingSite?.is_default_accessory_site) {
        return NextResponse.json(
          {
            error: `「${code}」目前設為預設配件出貨廠，請先將預設配件出貨廠切換至其他啟用廠區後再停用`,
          },
          { status: 400 }
        );
      }

      const [invCountRes, resvCountRes, schedCountRes] = await Promise.all([
        supabase
          .from("inventory_balances")
          .select("sku", { count: "exact", head: true })
          .eq("site_code", code)
          .neq("on_hand_qty", 0),
        supabase
          .from("reservations")
          .select("id", { count: "exact", head: true })
          .eq("site_code", code)
          .eq("is_voided", false)
          .gt("remaining_qty", 0),
        supabase
          .from("production_schedules")
          .select("id", { count: "exact", head: true })
          .eq("factory_code", code)
          .eq("is_voided", false)
          .or("shipping_status.is.null,and(shipping_status.neq.shipped,shipping_status.neq.closed_restock)"),
      ]);

      if (!invCountRes.error && (invCountRes.count ?? 0) > 0) {
        return NextResponse.json(
          {
            error: `「${code}」尚有 ${invCountRes.count} 筆非零庫存，請先調撥或出貨清空後再停用`,
          },
          { status: 400 }
        );
      }
      if (!resvCountRes.error && (resvCountRes.count ?? 0) > 0) {
        return NextResponse.json(
          {
            error: `「${code}」尚有 ${resvCountRes.count} 筆進行中客戶預扣單，請先完成出貨、轉廠或作廢後再停用`,
          },
          { status: 400 }
        );
      }
      if (!schedCountRes.error && (schedCountRes.count ?? 0) > 0) {
        return NextResponse.json(
          {
            error: `「${code}」尚有 ${schedCountRes.count} 筆未出貨生管排程，請先完成出貨或轉廠後再停用`,
          },
          { status: 400 }
        );
      }
    }

    const patch: Record<string, unknown> = {};
    if (body.name !== undefined) patch.name = body.name.trim();
    if (body.site_type !== undefined) {
      patch.site_type = body.site_type === "factory" ? "factory" : "warehouse";
      if (patch.site_type === "warehouse") {
        patch.production_lines = [];
      }
    }
    if (body.production_lines !== undefined) {
      const effectiveType: SiteType =
        body.site_type !== undefined
          ? body.site_type === "factory"
            ? "factory"
            : "warehouse"
          : existingSite?.site_type === "warehouse"
          ? "warehouse"
          : "factory";
      const cleanedLines = sanitizeProductionLines(body.production_lines, effectiveType);
      if (effectiveType === "factory" && cleanedLines.length === 0) {
        return NextResponse.json({ error: "生產廠區請至少勾選一項製作內容" }, { status: 400 });
      }
      patch.production_lines = cleanedLines;
    }
    if (body.color_theme !== undefined && VALID_COLORS.includes(body.color_theme)) {
      patch.color_theme = body.color_theme;
    }
    if (body.sort_order !== undefined) patch.sort_order = Number(body.sort_order);
    if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active);
    if (body.is_default_accessory_site !== undefined) {
      if (body.is_default_accessory_site) {
        await supabase
          .from("sites")
          .update({ is_default_accessory_site: false })
          .neq("code", code);
      }
      patch.is_default_accessory_site = Boolean(body.is_default_accessory_site);
    }

    let { data, error } = await supabase
      .from("sites")
      .update(patch)
      .eq("code", code)
      .select()
      .single();

    if (error && error.message.includes("is_default_accessory_site")) {
      delete patch.is_default_accessory_site;
      const retry = await supabase
        .from("sites")
        .update(patch)
        .eq("code", code)
        .select()
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error) {
      if (error.message.includes("production_lines")) {
        return NextResponse.json(
          { error: "請先於 Supabase SQL Editor 執行 010_site_production_lines.sql 後再儲存製作內容" },
          { status: 400 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    await recordAuditLog(supabase, {
      ref_type: "system",
      ref_id: "sites",
      action_label: "更新廠房設定",
      detail_text: `${code}${body.name ? `（${body.name.trim()}）` : ""}${
        Array.isArray(patch.production_lines)
          ? `｜製作：${(patch.production_lines as string[]).join("・") || "無"}`
          : ""
      }${body.is_active !== undefined ? (body.is_active ? "｜啟用" : "｜停用") : ""}`,
      operator_name: auth.session.display_name,
    });
    return NextResponse.json({ ok: true, site: data });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新廠房失敗" },
      { status: 500 }
    );
  }
}
