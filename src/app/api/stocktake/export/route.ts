import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { fetchAllSupabaseRows, requireStaff } from "@/lib/serverAuth";
import { DEFAULT_SITES, type SiteItem, type StocktakeEntryItem } from "@/types/erp";

interface CatalogExportRow {
  sku: string;
  nature: string;
  attribute: string;
  material: string;
  spec_summary: string;
  unit: string;
}

function formatTwTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const tw = new Date(d.getTime() + 8 * 60 * 60 * 1000);
  const y = tw.getUTCFullYear();
  const m = String(tw.getUTCMonth() + 1).padStart(2, "0");
  const day = String(tw.getUTCDate()).padStart(2, "0");
  const hh = String(tw.getUTCHours()).padStart(2, "0");
  const mm = String(tw.getUTCMinutes()).padStart(2, "0");
  return `${y}/${m}/${day} ${hh}:${mm}`;
}

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  const { searchParams } = new URL(req.url);
  const sessionId = (searchParams.get("sessionId") || "").trim();

  try {
    const supabase = getSupabaseServerClient();

    const [sitesRes, catalogRes, sessionRes, entriesRes] = await Promise.all([
      supabase
        .from("sites")
        .select("*")
        .eq("is_active", true)
        .order("sort_order", { ascending: true }),
      fetchAllSupabaseRows<CatalogExportRow>((from, to) =>
        supabase
          .from("product_catalog")
          .select("sku, nature, attribute, material, spec_summary, unit")
          .eq("is_disabled", false)
          .eq("is_stockable", true)
          .order("nature", { ascending: true })
          .order("sku", { ascending: true })
          .range(from, to)
      ),
      sessionId
        ? supabase.from("stocktake_sessions").select("*").eq("id", sessionId).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      sessionId
        ? fetchAllSupabaseRows<StocktakeEntryItem>((from, to) =>
            supabase
              .from("stocktake_entries")
              .select("*")
              .eq("session_id", sessionId)
              .eq("is_deleted", false)
              .order("created_at", { ascending: true })
              .range(from, to)
          )
        : Promise.resolve({ data: [] as StocktakeEntryItem[], error: null }),
    ]);

    if (catalogRes.error) {
      return NextResponse.json({ error: catalogRes.error.message }, { status: 500 });
    }

    const activeSites: SiteItem[] =
      Array.isArray(sitesRes.data) && sitesRes.data.length > 0
        ? (sitesRes.data as SiteItem[])
        : DEFAULT_SITES;

    const entries = (entriesRes.data ?? []) as StocktakeEntryItem[];

    // 依 (sku, site_code) 彙總盤點數量與備註
    const sumBySkuSite = new Map<string, Map<string, number>>();
    const noteBySku = new Map<string, string[]>();
    for (const e of entries) {
      if (!e.sku) continue;
      let siteMap = sumBySkuSite.get(e.sku);
      if (!siteMap) {
        siteMap = new Map<string, number>();
        sumBySkuSite.set(e.sku, siteMap);
      }
      siteMap.set(e.site_code, (siteMap.get(e.site_code) ?? 0) + (e.qty ?? 0));
      if (e.note) {
        const list = noteBySku.get(e.sku) ?? [];
        if (!list.includes(e.note)) list.push(e.note);
        noteBySku.set(e.sku, list);
      }
    }

    // 工作表 1：全品項數量統整（列出所有已建置產編，未盤點廠區留空以利後續填寫與安全回匯）
    const summaryRows = catalogRes.data.map((c, idx) => {
      const siteMap = sumBySkuSite.get(c.sku);
      const row: Record<string, string | number> = {
        序號: idx + 1,
        產品編號: c.sku,
        類別: c.nature || "",
        屬性: c.attribute || "",
        材質: c.material || "",
        產品規格: c.spec_summary || "",
        單位: c.unit || "支",
      };
      let total = 0;
      let hasAny = false;
      for (const s of activeSites) {
        const colName = `${s.name}(${s.code})`;
        if (siteMap && siteMap.has(s.code)) {
          const val = siteMap.get(s.code) ?? 0;
          row[colName] = val;
          total += val;
          hasAny = true;
        } else {
          row[colName] = "";
        }
      }
      row["合計"] = hasAny ? total : "";
      row["盤點備註"] = (noteBySku.get(c.sku) ?? []).join("；");
      return row;
    });

    // 工作表 2：逐筆盤點紀錄明細（含抽查狀態與修正前原數）
    const detailRows = entries.map((e, idx) => ({
      序號: idx + 1,
      盤點時間: formatTwTime(e.created_at),
      小組: e.group_name || "未分組",
      盤點人: e.counted_by,
      廠區: e.site_code,
      產品編號: e.is_unlisted ? "(臨時新品)" : e.sku,
      類別: e.nature || "",
      屬性: e.attribute || "",
      產品規格: e.spec_summary,
      單位: e.unit || "只",
      初盤數量: e.original_qty,
      目前數量: e.qty,
      最後修正人: e.updated_by || e.counted_by,
      抽查狀態: e.is_checked ? `已抽查(${e.checked_by})` : "未抽查",
      備註: e.note || "",
    }));

    const wb = XLSX.utils.book_new();
    const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
    wsSummary["!cols"] = [
      { wch: 7 },
      { wch: 18 },
      { wch: 10 },
      { wch: 10 },
      { wch: 10 },
      { wch: 42 },
      { wch: 6 },
      ...activeSites.map(() => ({ wch: 12 })),
      { wch: 10 },
      { wch: 24 },
    ];
    XLSX.utils.book_append_sheet(wb, wsSummary, "數量統整");

    const wsDetail = XLSX.utils.json_to_sheet(
      detailRows.length > 0
        ? detailRows
        : [{ 說明: "目前尚無逐筆盤點紀錄，可直接使用「數量統整」工作表填寫各廠區盤點量後回匯。" }]
    );
    wsDetail["!cols"] = [
      { wch: 7 },
      { wch: 18 },
      { wch: 10 },
      { wch: 10 },
      { wch: 8 },
      { wch: 18 },
      { wch: 10 },
      { wch: 10 },
      { wch: 38 },
      { wch: 6 },
      { wch: 10 },
      { wch: 10 },
      { wch: 12 },
      { wch: 16 },
      { wch: 24 },
    ];
    XLSX.utils.book_append_sheet(wb, wsDetail, "盤點紀錄明細");

    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const rawTitle =
      (sessionRes.data as { title?: string } | null)?.title?.replace(/[\\/:*?"<>|]/g, "_") ||
      "靖聖全品項盤點表";
    const today = new Date().toISOString().slice(0, 10);
    const filename = encodeURIComponent(`${rawTitle}_${today}.xlsx`);

    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "匯出盤點 Excel 失敗" },
      { status: 500 }
    );
  }
}
