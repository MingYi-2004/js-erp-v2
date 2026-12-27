import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { fetchAllSupabaseRows, requireStaff } from "@/lib/serverAuth";
import { getAllBomParentSkuSet } from "@/lib/bom";
import { getTaiwanDateIso } from "@/lib/taiwanTime";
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
  const userName = auth.session.display_name;
  const isAdmin = Boolean(auth.session.is_admin);
  const canApprove = Boolean(isAdmin || auth.session.can_approve_audit);

  try {
    const supabase = getSupabaseServerClient();

    // 權限把關：僅最高管理者、具盤點核准權限者、或指派組長可匯出全批次盤點報表（避免一般組員跨組下載）
    if (!canApprove) {
      let leaderQuery = supabase
        .from("stocktake_groups")
        .select("id")
        .contains("leader_names", [userName])
        .limit(1);
      if (sessionId) {
        leaderQuery = leaderQuery.eq("session_id", sessionId);
      }
      const { data: leaderRows } = await leaderQuery;
      if (!leaderRows || leaderRows.length === 0) {
        return NextResponse.json(
          { error: "僅管理者、具盤點審核權限者或指派組長可匯出全批次盤點報表" },
          { status: 403 }
        );
      }
    }

    const [sitesRes, catalogRes, bomParentSet, sessionRes, entriesRes] = await Promise.all([
      supabase
        .from("sites")
        .select("*")
        .eq("is_active", true)
        .order("sort_order", { ascending: true }),
      fetchAllSupabaseRows<CatalogExportRow>(
        (from, to) =>
          supabase
            .from("product_catalog")
            .select("sku, nature, attribute, material, spec_summary, unit")
            .eq("is_disabled", false)
            .eq("is_stockable", true)
            .order("nature", { ascending: true })
            .order("sku", { ascending: true })
            .range(from, to),
        1000,
        100000
      ),
      getAllBomParentSkuSet(supabase),
      sessionId
        ? supabase.from("stocktake_sessions").select("*").eq("id", sessionId).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      sessionId
        ? fetchAllSupabaseRows<StocktakeEntryItem>(
            (from, to) =>
              supabase
                .from("stocktake_entries")
                .select("*")
                .eq("session_id", sessionId)
                .eq("is_deleted", false)
                .order("created_at", { ascending: true })
                .range(from, to),
            1000,
            100000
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

    // 工作表 1：全品項數量統整（列出所有單體產編，自動排除 A/A- 組合套件以防重複或錯帳，未盤點廠區留空）
    const singleUnitCatalog = catalogRes.data.filter((c) => !bomParentSet.has(c.sku));
    const summaryRows = singleUnitCatalog.map((c, idx) => {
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

    // 工作表 2：已盤點數量彙總（僅含實際有盤點紀錄的品項，同產編多筆自動加總，含臨時新品）
    interface CountedAgg {
      key: string;
      isUnlisted: boolean;
      sku: string;
      nature: string;
      attribute: string;
      spec_summary: string;
      unit: string;
      entryCount: number;
      siteQtys: Map<string, number>;
      totalQty: number;
      groups: string[];
      counters: string[];
      notes: string[];
    }
    const countedAggMap = new Map<string, CountedAgg>();
    const catalogBySku = new Map<string, CatalogExportRow>();
    for (const c of catalogRes.data) {
      catalogBySku.set(c.sku, c);
    }

    for (const e of entries) {
      const isUnlisted = Boolean(e.is_unlisted || !e.sku);
      const key = isUnlisted ? `UNLISTED::${e.spec_summary}` : e.sku;
      const cat = !isUnlisted ? catalogBySku.get(e.sku) : undefined;
      let agg = countedAggMap.get(key);
      if (!agg) {
        agg = {
          key,
          isUnlisted,
          sku: isUnlisted ? "(臨時新品)" : e.sku,
          nature: cat?.nature || e.nature || "",
          attribute: cat?.attribute || e.attribute || "",
          spec_summary: cat?.spec_summary || e.spec_summary || e.sku,
          unit: cat?.unit || e.unit || "只",
          entryCount: 0,
          siteQtys: new Map<string, number>(),
          totalQty: 0,
          groups: [],
          counters: [],
          notes: [],
        };
        countedAggMap.set(key, agg);
      }
      const qVal = Number(e.qty ?? 0);
      agg.entryCount += 1;
      agg.siteQtys.set(e.site_code, (agg.siteQtys.get(e.site_code) ?? 0) + qVal);
      agg.totalQty += qVal;
      const grpName = (e.group_name || "未分組").trim();
      if (grpName && !agg.groups.includes(grpName)) agg.groups.push(grpName);
      const counter = (e.counted_by || "").trim();
      if (counter && !agg.counters.includes(counter)) agg.counters.push(counter);
      const note = (e.note || "").trim();
      if (note && !agg.notes.includes(note)) agg.notes.push(note);
    }

    const countedSummaryRows = Array.from(countedAggMap.values())
      .sort((a, b) => {
        if (a.isUnlisted !== b.isUnlisted) return a.isUnlisted ? 1 : -1;
        return a.sku.localeCompare(b.sku);
      })
      .map((agg, idx) => {
        const row: Record<string, string | number> = {
          序號: idx + 1,
          產品編號: agg.sku,
          類別: agg.nature,
          屬性: agg.attribute,
          產品規格: agg.spec_summary,
          單位: agg.unit,
          盤點筆數: agg.entryCount,
        };
        for (const s of activeSites) {
          const colName = `${s.name}(${s.code})`;
          row[colName] = agg.siteQtys.has(s.code) ? agg.siteQtys.get(s.code) ?? 0 : "";
        }
        row["總盤點數量"] = agg.totalQty;
        row["盤點小組"] = agg.groups.join("、");
        row["盤點人員"] = agg.counters.join("、");
        row["備註彙整"] = agg.notes.join("；");
        return row;
      });

    // 工作表 4：未建檔臨時新品獨立彙總（方便會後單獨清查，併入正式庫存時自動排除）
    const unlistedSummaryRows = Array.from(countedAggMap.values())
      .filter((agg) => agg.isUnlisted)
      .sort((a, b) => a.spec_summary.localeCompare(b.spec_summary, "zh-Hant"))
      .map((agg, idx) => {
        const row: Record<string, string | number> = {
          序號: idx + 1,
          臨時新品品名規格: agg.spec_summary,
          單位: agg.unit,
          盤點筆數: agg.entryCount,
        };
        for (const s of activeSites) {
          const colName = `${s.name}(${s.code})`;
          row[colName] = agg.siteQtys.has(s.code) ? agg.siteQtys.get(s.code) ?? 0 : "";
        }
        row["總盤點數量"] = agg.totalQty;
        row["盤點小組"] = agg.groups.join("、");
        row["盤點人員"] = agg.counters.join("、");
        row["備註彙整"] = agg.notes.join("；");
        return row;
      });

    // 工作表 3：逐筆盤點紀錄明細（含抽查狀態與修正前原數）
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

    const wsCountedSummary = XLSX.utils.json_to_sheet(
      countedSummaryRows.length > 0
        ? countedSummaryRows
        : [{ 說明: "目前本批次尚無任何已盤點紀錄，開始盤點後此分頁將自動彙總同產編總數量。" }]
    );
    wsCountedSummary["!cols"] = [
      { wch: 7 },
      { wch: 18 },
      { wch: 10 },
      { wch: 10 },
      { wch: 42 },
      { wch: 6 },
      { wch: 10 },
      ...activeSites.map(() => ({ wch: 12 })),
      { wch: 12 },
      { wch: 16 },
      { wch: 16 },
      { wch: 26 },
    ];
    XLSX.utils.book_append_sheet(wb, wsCountedSummary, "已盤點數量彙總");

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

    const wsUnlisted = XLSX.utils.json_to_sheet(
      unlistedSummaryRows.length > 0
        ? unlistedSummaryRows
        : [{ 說明: "本批次尚無現場未建檔臨時新品紀錄（此分頁品項僅供備查，併入庫存時系統自動排除）。" }]
    );
    wsUnlisted["!cols"] = [
      { wch: 7 },
      { wch: 42 },
      { wch: 6 },
      { wch: 10 },
      ...activeSites.map(() => ({ wch: 12 })),
      { wch: 12 },
      { wch: 16 },
      { wch: 16 },
      { wch: 26 },
    ];
    XLSX.utils.book_append_sheet(wb, wsUnlisted, "未建檔臨時新品");

    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const rawTitle =
      (sessionRes.data as { title?: string } | null)?.title?.replace(/[\\/:*?"<>|]/g, "_") ||
      "靖聖全品項盤點表";
    const today = getTaiwanDateIso();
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
