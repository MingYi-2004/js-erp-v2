import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { getSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";
import { fetchAllSupabaseRows, requireStaff } from "@/lib/serverAuth";
import { getAllBomParentSkuSet } from "@/lib/bom";
import {
  buildStocktakeSummaryKey,
  compareSkuAscii,
  makeExcelSheetName,
  normalizeAreaTab,
} from "@/lib/stocktakeNote";
import { getTaiwanDateIso } from "@/lib/taiwanTime";
import {
  DEFAULT_SITES,
  type SiteItem,
  type StocktakeEntryItem,
  type StocktakeGroupItem,
  type StocktakeSessionItem,
} from "@/types/erp";

interface CatalogExportRow {
  sku: string;
  nature: string;
  attribute: string;
  material: string;
  spec_summary: string;
  unit: string;
}

interface CountedAgg {
  key: string;
  isUnlisted: boolean;
  sku: string;
  nature: string;
  attribute: string;
  spec_summary: string;
  manualNote: string;
  manualNoteKey: string;
  unit: string;
  entryCount: number;
  siteQtys: Map<string, number>;
  totalQty: number;
  tabs: string[];
  groups: string[];
  counters: string[];
  rawNotes: string[];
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

/** 彙總排序：正式產編依 0 → 9 → A → Z（同產編無人工備註在前），最後排未建檔臨時新品 */
function sortCountedAggs(list: CountedAgg[]): CountedAgg[] {
  return [...list].sort((a, b) => {
    if (a.isUnlisted !== b.isUnlisted) return a.isUnlisted ? 1 : -1;
    const baseCmp = a.isUnlisted
      ? a.spec_summary.localeCompare(b.spec_summary, "zh-Hant")
      : compareSkuAscii(a.sku, b.sku);
    if (baseCmp !== 0) return baseCmp;
    const aHas = a.manualNoteKey ? 1 : 0;
    const bHas = b.manualNoteKey ? 1 : 0;
    if (aHas !== bHas) return aHas - bHas;
    return a.manualNote.localeCompare(b.manualNote, "zh-Hant");
  });
}

function aggregateEntries(
  targetEntries: StocktakeEntryItem[],
  catalogBySku: Map<string, CatalogExportRow>,
  entryTabResolver: (e: StocktakeEntryItem) => string
): CountedAgg[] {
  const map = new Map<string, CountedAgg>();
  for (const e of targetEntries) {
    const isUnlisted = Boolean(e.is_unlisted || !e.sku);
    const { key, manualNote, manualNoteKey } = buildStocktakeSummaryKey({
      isUnlisted,
      sku: e.sku || "",
      specSummary: e.spec_summary || "",
      rawNote: e.note,
    });
    const cat = !isUnlisted ? catalogBySku.get(e.sku) : undefined;
    let agg = map.get(key);
    if (!agg) {
      agg = {
        key,
        isUnlisted,
        sku: isUnlisted ? "(臨時新品)" : e.sku,
        nature: cat?.nature || e.nature || "",
        attribute: cat?.attribute || e.attribute || "",
        spec_summary: cat?.spec_summary || e.spec_summary || e.sku,
        manualNote,
        manualNoteKey,
        unit: cat?.unit || e.unit || "只",
        entryCount: 0,
        siteQtys: new Map<string, number>(),
        totalQty: 0,
        tabs: [],
        groups: [],
        counters: [],
        rawNotes: [],
      };
      map.set(key, agg);
    }
    const qVal = Number(e.qty ?? 0);
    agg.entryCount += 1;
    agg.siteQtys.set(e.site_code, (agg.siteQtys.get(e.site_code) ?? 0) + qVal);
    agg.totalQty += qVal;
    const tabName = entryTabResolver(e);
    if (tabName && !agg.tabs.includes(tabName)) agg.tabs.push(tabName);
    const grpName = (e.group_name || "未分組").trim();
    if (grpName && !agg.groups.includes(grpName)) agg.groups.push(grpName);
    const counter = (e.counted_by || "").trim();
    if (counter && !agg.counters.includes(counter)) agg.counters.push(counter);
    const rawNote = (e.note || "").trim();
    if (rawNote && !agg.rawNotes.includes(rawNote)) agg.rawNotes.push(rawNote);
  }
  return sortCountedAggs(Array.from(map.values()));
}

function buildSummarySheet(
  aggs: CountedAgg[],
  activeSites: SiteItem[],
  includeTabCol: boolean,
  emptyMsg: string
): XLSX.WorkSheet {
  const rows = aggs.map((agg, idx) => {
    const row: Record<string, string | number> = {
      序號: idx + 1,
      產品編號: agg.sku,
      類別: agg.nature,
      屬性: agg.attribute,
      產品規格: agg.spec_summary,
      品項備註: agg.manualNote,
      單位: agg.unit,
      盤點筆數: agg.entryCount,
    };
    for (const s of activeSites) {
      const colName = `${s.name}(${s.code})`;
      row[colName] = agg.siteQtys.has(s.code) ? agg.siteQtys.get(s.code) ?? 0 : "";
    }
    row["總盤點數量"] = agg.totalQty;
    if (includeTabCol) {
      row["所屬頁籤"] = agg.tabs.join("、");
    }
    row["盤點小組"] = agg.groups.join("、");
    row["盤點人員"] = agg.counters.join("、");
    row["算式與備註明細"] = agg.rawNotes.join("；");
    return row;
  });

  const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ 說明: emptyMsg }]);
  ws["!cols"] = [
    { wch: 7 },
    { wch: 18 },
    { wch: 10 },
    { wch: 10 },
    { wch: 42 },
    { wch: 18 },
    { wch: 6 },
    { wch: 10 },
    ...activeSites.map(() => ({ wch: 12 })),
    { wch: 12 },
    ...(includeTabCol ? [{ wch: 14 }] : []),
    { wch: 16 },
    { wch: 16 },
    { wch: 28 },
  ];
  return ws;
}

function buildUnlistedSheet(
  aggs: CountedAgg[],
  activeSites: SiteItem[],
  includeTabCol: boolean
): XLSX.WorkSheet {
  const unlistedOnly = aggs.filter((a) => a.isUnlisted);
  const rows = unlistedOnly.map((agg, idx) => {
    const row: Record<string, string | number> = {
      序號: idx + 1,
      臨時新品品名規格: agg.spec_summary,
      品項備註: agg.manualNote,
      單位: agg.unit,
      盤點筆數: agg.entryCount,
    };
    for (const s of activeSites) {
      const colName = `${s.name}(${s.code})`;
      row[colName] = agg.siteQtys.has(s.code) ? agg.siteQtys.get(s.code) ?? 0 : "";
    }
    row["總盤點數量"] = agg.totalQty;
    if (includeTabCol) {
      row["所屬頁籤"] = agg.tabs.join("、");
    }
    row["盤點小組"] = agg.groups.join("、");
    row["盤點人員"] = agg.counters.join("、");
    row["算式與備註明細"] = agg.rawNotes.join("；");
    return row;
  });

  const ws = XLSX.utils.json_to_sheet(
    rows.length > 0
      ? rows
      : [{ 說明: "所選範圍內尚無現場未建檔臨時新品紀錄。" }]
  );
  ws["!cols"] = [
    { wch: 7 },
    { wch: 42 },
    { wch: 18 },
    { wch: 6 },
    { wch: 10 },
    ...activeSites.map(() => ({ wch: 12 })),
    { wch: 12 },
    ...(includeTabCol ? [{ wch: 14 }] : []),
    { wch: 16 },
    { wch: 16 },
    { wch: 28 },
  ];
  return ws;
}

/**
 * 明細表排序（依使用者確認規則）：
 * 1. 先依小組別排序（依小組 sort_order → 小組名；未分組排最後）
 * 2. 同小組內，正式產編在前、依產品編號 0 → 9 → A → Z 排序，臨時新品排在該小組最後並依品名排序
 * 3. 同小組同產編時，無人工備註在前，再依備註與盤點時間升冪
 */
function buildDetailSheet(
  targetEntries: StocktakeEntryItem[],
  groupOrderMap: Map<string, { sortOrder: number; groupName: string }>
): XLSX.WorkSheet {
  const sorted = [...targetEntries].sort((a, b) => {
    const ga = a.group_id ? groupOrderMap.get(a.group_id) : undefined;
    const gb = b.group_id ? groupOrderMap.get(b.group_id) : undefined;
    const ordA = ga ? ga.sortOrder : Number.MAX_SAFE_INTEGER;
    const ordB = gb ? gb.sortOrder : Number.MAX_SAFE_INTEGER;
    if (ordA !== ordB) return ordA - ordB;
    const gNameA = ga?.groupName || a.group_name || "未分組";
    const gNameB = gb?.groupName || b.group_name || "未分組";
    const grpCmp = gNameA.localeCompare(gNameB, "zh-Hant");
    if (grpCmp !== 0) return grpCmp;

    const aUnl = Boolean(a.is_unlisted || !a.sku);
    const bUnl = Boolean(b.is_unlisted || !b.sku);
    if (aUnl !== bUnl) return aUnl ? 1 : -1;

    const skuCmp = aUnl
      ? (a.spec_summary || "").localeCompare(b.spec_summary || "", "zh-Hant")
      : compareSkuAscii(a.sku, b.sku);
    if (skuCmp !== 0) return skuCmp;

    const noteCmp = (a.note || "").localeCompare(b.note || "", "zh-Hant");
    if (noteCmp !== 0) return noteCmp;
    return (a.created_at || "").localeCompare(b.created_at || "");
  });

  const rows = sorted.map((e, idx) => ({
    序號: idx + 1,
    小組: e.group_name || "未分組",
    產品編號: e.is_unlisted || !e.sku ? "(臨時新品)" : e.sku,
    類別: e.nature || "",
    屬性: e.attribute || "",
    產品規格: e.spec_summary,
    單位: e.unit || "只",
    初盤數量: e.original_qty,
    目前數量: e.qty,
    廠區: e.site_code,
    盤點人: e.counted_by,
    最後修正人: e.updated_by || e.counted_by,
    抽查狀態: e.is_checked ? `已抽查(${e.checked_by})` : "未抽查",
    盤點時間: formatTwTime(e.created_at),
    備註: e.note || "",
  }));

  const ws = XLSX.utils.json_to_sheet(
    rows.length > 0 ? rows : [{ 說明: "此分區尚無逐筆盤點紀錄。" }]
  );
  ws["!cols"] = [
    { wch: 7 },
    { wch: 12 },
    { wch: 18 },
    { wch: 10 },
    { wch: 10 },
    { wch: 40 },
    { wch: 6 },
    { wch: 10 },
    { wch: 10 },
    { wch: 8 },
    { wch: 10 },
    { wch: 12 },
    { wch: 16 },
    { wch: 18 },
    { wch: 26 },
  ];
  return ws;
}

export async function GET(req: NextRequest) {
  const auth = await requireStaff(req);
  if (!auth.ok) return auth.response;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "尚未設定 Supabase" }, { status: 503 });
  }

  const { searchParams } = new URL(req.url);
  const sessionId = (searchParams.get("sessionId") || "").trim();
  const exportMode =
    (searchParams.get("mode") || "slim").trim().toLowerCase() === "full" ? "full" : "slim";
  const rawTabsParam = (searchParams.get("tabs") || "").trim();
  const requestedTabs = rawTabsParam
    ? Array.from(new Set(rawTabsParam.split(",").map((t) => t.trim()).filter(Boolean)))
    : [];

  const isAdmin = Boolean(auth.session.is_admin);
  const canExportStocktake = Boolean(isAdmin || auth.session.can_export_stocktake);

  // 獨立「匯出盤點報表」權限把關：最高管理者或於權限管理開通此權限者，可下載全批次任意頁籤
  if (!canExportStocktake) {
    return NextResponse.json(
      { error: "您無「匯出盤點報表」權限，請聯繫管理者於權限管理開通" },
      { status: 403 }
    );
  }

  try {
    const supabase = getSupabaseServerClient();

    const [sitesRes, sessionRes, groupsRes, entriesRes] = await Promise.all([
      supabase
        .from("sites")
        .select("*")
        .eq("is_active", true)
        .order("sort_order", { ascending: true }),
      sessionId
        ? supabase.from("stocktake_sessions").select("*").eq("id", sessionId).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      sessionId
        ? supabase
            .from("stocktake_groups")
            .select("*")
            .eq("session_id", sessionId)
            .order("sort_order", { ascending: true })
            .order("created_at", { ascending: true })
        : Promise.resolve({ data: [] as StocktakeGroupItem[], error: null }),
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

    const activeSites: SiteItem[] =
      Array.isArray(sitesRes.data) && sitesRes.data.length > 0
        ? (sitesRes.data as SiteItem[])
        : DEFAULT_SITES;

    const sessionRow = (sessionRes.data as StocktakeSessionItem | null) ?? null;
    const allGroups = ((groupsRes.data ?? []) as StocktakeGroupItem[]).map((g, idx) => ({
      ...g,
      area_tab: normalizeAreaTab(g.area_tab),
      _orderIdx: idx,
    }));
    const allEntries = (entriesRes.data ?? []) as StocktakeEntryItem[];

    const groupMetaMap = new Map<
      string,
      { areaTab: string; sortOrder: number; groupName: string }
    >();
    for (const g of allGroups) {
      groupMetaMap.set(g.id, {
        areaTab: g.area_tab,
        sortOrder: Number.isFinite(g.sort_order) ? g.sort_order * 1000 + g._orderIdx : g._orderIdx,
        groupName: g.group_name,
      });
    }

    const resolveEntryTab = (e: StocktakeEntryItem): string => {
      if (e.group_id && groupMetaMap.has(e.group_id)) {
        return groupMetaMap.get(e.group_id)!.areaTab;
      }
      return "配件";
    };

    // 整理此批次所有可用頁籤（依 session.area_tabs 順序，其餘依小組出現順序補齊）
    const sessionOrderedTabs = Array.isArray(sessionRow?.area_tabs)
      ? sessionRow.area_tabs.map((t) => t.trim()).filter(Boolean)
      : [];
    const discoveredTabs: string[] = [];
    for (const t of sessionOrderedTabs) {
      if (allGroups.some((g) => g.area_tab === t) && !discoveredTabs.includes(t)) {
        discoveredTabs.push(t);
      }
    }
    for (const g of allGroups) {
      if (!discoveredTabs.includes(g.area_tab)) discoveredTabs.push(g.area_tab);
    }
    for (const e of allEntries) {
      const t = resolveEntryTab(e);
      if (!discoveredTabs.includes(t)) discoveredTabs.push(t);
    }
    if (discoveredTabs.length === 0) {
      discoveredTabs.push("配件");
    }

    const activeTabs =
      requestedTabs.length > 0
        ? discoveredTabs.filter((t) => requestedTabs.includes(t))
        : discoveredTabs;
    const selectedTabs = activeTabs.length > 0 ? activeTabs : discoveredTabs;
    const selectedTabSet = new Set(selectedTabs);

    const scopedEntries = allEntries.filter((e) => selectedTabSet.has(resolveEntryTab(e)));

    // 查詢型錄資訊（精簡模式僅查有盤點到的 SKU；全品項範本模式查全表）
    let catalogRows: CatalogExportRow[] = [];
    let bomParentSet = new Set<string>();

    if (exportMode === "full") {
      const [catalogRes, bomSet] = await Promise.all([
        fetchAllSupabaseRows<CatalogExportRow>(
          (from, to) =>
            supabase
              .from("product_catalog")
              .select("sku, nature, attribute, material, spec_summary, unit")
              .eq("is_disabled", false)
              .eq("is_stockable", true)
              .order("sku", { ascending: true })
              .range(from, to),
          1000,
          100000
        ),
        getAllBomParentSkuSet(supabase),
      ]);
      if (catalogRes.error) {
        return NextResponse.json({ error: catalogRes.error.message }, { status: 500 });
      }
      catalogRows = catalogRes.data;
      bomParentSet = bomSet;
    } else {
      const countedSkus = Array.from(
        new Set(scopedEntries.filter((e) => !e.is_unlisted && e.sku).map((e) => e.sku.trim()))
      );
      const CHUNK = 400;
      const chunks: Array<Promise<void>> = [];
      for (let i = 0; i < countedSkus.length; i += CHUNK) {
        const part = countedSkus.slice(i, i + CHUNK);
        chunks.push(
          (async () => {
            const { data, error } = await supabase
              .from("product_catalog")
              .select("sku, nature, attribute, material, spec_summary, unit")
              .in("sku", part);
            if (error) throw new Error(error.message);
            for (const row of data ?? []) {
              catalogRows.push(row as CatalogExportRow);
            }
          })()
        );
      }
      await Promise.all(chunks);
    }

    const catalogBySku = new Map<string, CatalogExportRow>();
    for (const c of catalogRows) {
      catalogBySku.set(c.sku, c);
    }

    const wb = XLSX.utils.book_new();
    const usedSheetNames = new Set<string>();

    // 若為全品項範本模式（mode=full），第一張工作表保留全公司 5.8 萬筆單體產編「數量統整」
    if (exportMode === "full") {
      const sumBySkuSite = new Map<string, Map<string, number>>();
      const noteBySku = new Map<string, string[]>();
      for (const e of scopedEntries) {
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

      const singleUnitCatalog = catalogRows
        .filter((c) => !bomParentSet.has(c.sku))
        .sort((a, b) => compareSkuAscii(a.sku, b.sku));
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

      const wsFull = XLSX.utils.json_to_sheet(summaryRows);
      wsFull["!cols"] = [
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
      XLSX.utils.book_append_sheet(
        wb,
        wsFull,
        makeExcelSheetName("數量統整", "", usedSheetNames)
      );
    }

    const isMultiTab = selectedTabs.length > 1;
    const allAggs = aggregateEntries(scopedEntries, catalogBySku, resolveEntryTab);

    if (isMultiTab) {
      // 複選 2 個以上頁籤：最前方放「全部總彙總」與「全部臨時新品」，後方再依各勾選頁籤放「{頁籤}_彙總」與「{頁籤}_明細」
      const wsAllSum = buildSummarySheet(
        allAggs,
        activeSites,
        true,
        "所選頁籤目前尚無任何已盤點紀錄。"
      );
      XLSX.utils.book_append_sheet(
        wb,
        wsAllSum,
        makeExcelSheetName("全部總彙總", "", usedSheetNames)
      );

      const wsAllUnlisted = buildUnlistedSheet(allAggs, activeSites, true);
      XLSX.utils.book_append_sheet(
        wb,
        wsAllUnlisted,
        makeExcelSheetName("全部臨時新品", "", usedSheetNames)
      );

      for (const tabName of selectedTabs) {
        const tabEntries = scopedEntries.filter((e) => resolveEntryTab(e) === tabName);
        const tabAggs = aggregateEntries(tabEntries, catalogBySku, resolveEntryTab);

        const wsTabSum = buildSummarySheet(
          tabAggs,
          activeSites,
          false,
          `「${tabName}」目前尚無盤點紀錄。`
        );
        XLSX.utils.book_append_sheet(
          wb,
          wsTabSum,
          makeExcelSheetName(tabName, "_彙總", usedSheetNames)
        );

        const wsTabDetail = buildDetailSheet(tabEntries, groupMetaMap);
        XLSX.utils.book_append_sheet(
          wb,
          wsTabDetail,
          makeExcelSheetName(tabName, "_明細", usedSheetNames)
        );
      }
    } else {
      // 單選 1 個頁籤：直接輸出「{頁籤}_彙總」、「{頁籤}_明細」、「{頁籤}_臨時新品」
      const onlyTab = selectedTabs[0];
      const wsTabSum = buildSummarySheet(
        allAggs,
        activeSites,
        false,
        `「${onlyTab}」目前尚無盤點紀錄。`
      );
      XLSX.utils.book_append_sheet(
        wb,
        wsTabSum,
        makeExcelSheetName(onlyTab, "_彙總", usedSheetNames)
      );

      const wsTabDetail = buildDetailSheet(scopedEntries, groupMetaMap);
      XLSX.utils.book_append_sheet(
        wb,
        wsTabDetail,
        makeExcelSheetName(onlyTab, "_明細", usedSheetNames)
      );

      const wsTabUnlisted = buildUnlistedSheet(allAggs, activeSites, false);
      XLSX.utils.book_append_sheet(
        wb,
        wsTabUnlisted,
        makeExcelSheetName(onlyTab, "_臨時新品", usedSheetNames)
      );
    }

    const buf = XLSX.write(wb, {
      type: "buffer",
      bookType: "xlsx",
      compression: true,
    }) as Buffer;

    const rawTitle =
      sessionRow?.title?.replace(/[\\/:*?"<>|]/g, "_") || "靖聖盤點報表";
    const today = getTaiwanDateIso();
    const isFullSelection = selectedTabs.length === discoveredTabs.length;
    const tabTag = isFullSelection
      ? ""
      : `_${selectedTabs
          .map((t) => t.replace(/[\\/:*?"<>|]/g, "_"))
          .join("-")
          .slice(0, 28)}`;
    const modeTag = exportMode === "full" ? "_全品項範本" : "";
    const filename = encodeURIComponent(`${rawTitle}${tabTag}${modeTag}_${today}.xlsx`);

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
