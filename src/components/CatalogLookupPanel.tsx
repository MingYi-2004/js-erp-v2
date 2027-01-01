"use client";

import React, { useEffect, useState, useCallback, useRef } from "react";
import {
  Search,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  Database,
  Layers,
  SlidersHorizontal,
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  ChevronDown,
  ChevronUp,
  X,
} from "lucide-react";
import type { CatalogItem, CatalogSearchResponse } from "@/types/erp";

const DEFAULT_CORE_NATURES = ["通用", "線槽", "線架", "燈槽"] as const;
const EXTRA_NATURES = ["原料", "地板插座", "其他"];

const NATURE_PREF_KEY = "js_erp_v2_nature_prefs";

interface NaturePrefs {
  order: string[];
  hidden: string[];
}

interface FacetsState {
  dynamic: boolean;
  attributes: string[];
  materials: string[];
  w1List: string[];
  hList: string[];
  thickList: string[];
  formTypes?: string[];
  bodyStructures?: string[];
  coverOptions?: string[];
  surfaces?: string[];
  rungSpacings?: string[];
}

const INITIAL_FACETS: FacetsState = {
  dynamic: false,
  attributes: ["直式主體", "彎頭", "另件", "配件", "其他"],
  materials: ["鋁製", "黑鐵製", "鍍鋅製", "不鏽鋼製", "銅製", "其他"],
  w1List: [],
  hList: [],
  thickList: [],
  formTypes: [],
  bodyStructures: [],
  coverOptions: [],
  surfaces: [],
  rungSpacings: [],
};

interface CatalogLookupPanelProps {
  selectedItem: CatalogItem | null;
  onSelectItem: (item: CatalogItem) => void;
  refreshSignal?: number;
}

export function CatalogLookupPanel({
  selectedItem,
  onSelectItem,
  refreshSignal = 0,
}: CatalogLookupPanelProps) {
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [nature, setNature] = useState("");
  const [attribute, setAttribute] = useState("");
  const [material, setMaterial] = useState("");
  const [w1, setW1] = useState("");
  const [h, setH] = useState("");
  const [bodyThickness, setBodyThickness] = useState("");
  const [formType, setFormType] = useState("");
  const [bodyStructure, setBodyStructure] = useState("");
  const [coverOption, setCoverOption] = useState("");
  const [surface, setSurface] = useState("");
  const [rungSpacing, setRungSpacing] = useState("");
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [stockableOnly, setStockableOnly] = useState(true);
  const [page, setPage] = useState(1);

  const [naturePrefs, setNaturePrefs] = useState<NaturePrefs>({
    order: [...DEFAULT_CORE_NATURES],
    hidden: [],
  });
  const [showNatureConfig, setShowNatureConfig] = useState(false);

  const [facets, setFacets] = useState<FacetsState>(INITIAL_FACETS);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<CatalogSearchResponse | null>(null);
  const lastQuerySigRef = useRef("");
  const lastFacetRefreshSignalRef = useRef(refreshSignal);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(NATURE_PREF_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as NaturePrefs;
        if (Array.isArray(parsed.order) && parsed.order.length === 4) {
          setNaturePrefs({
            order: parsed.order,
            hidden: Array.isArray(parsed.hidden) ? parsed.hidden : [],
          });
        }
      }
    } catch {
      // ignore
    }
  }, []);

  const saveNaturePrefs = (next: NaturePrefs) => {
    setNaturePrefs(next);
    if (nature && next.hidden.includes(nature)) {
      setNature("");
    }
    setPage(1);
    try {
      window.localStorage.setItem(NATURE_PREF_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const moveNature = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= naturePrefs.order.length) return;
    const nextOrder = [...naturePrefs.order];
    [nextOrder[idx], nextOrder[target]] = [nextOrder[target], nextOrder[idx]];
    saveNaturePrefs({ ...naturePrefs, order: nextOrder });
  };

  const toggleHideNature = (name: string) => {
    const isHidden = naturePrefs.hidden.includes(name);
    const nextHidden = isHidden
      ? naturePrefs.hidden.filter((n) => n !== name)
      : [...naturePrefs.hidden, name];
    saveNaturePrefs({ ...naturePrefs, hidden: nextHidden });
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQ(q.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  // 動態向伺服器取得目前條件下實際存在的下拉選項（不存在的直接隱藏）
  useEffect(() => {
    const params = new URLSearchParams({
      stockableOnly: String(stockableOnly),
    });
    const shouldForceRefresh = refreshSignal !== lastFacetRefreshSignalRef.current;
    if (shouldForceRefresh) {
      lastFacetRefreshSignalRef.current = refreshSignal;
      params.set("refresh", "true");
    }
    if (nature) params.set("nature", nature);
    if (!nature && naturePrefs.hidden.length > 0) {
      params.set("hiddenNatures", naturePrefs.hidden.join(","));
    }
    if (attribute) params.set("attribute", attribute);
    if (material) params.set("material", material);
    if (w1) params.set("w1", w1);
    if (h) params.set("h", h);
    if (bodyThickness) params.set("bodyThickness", bodyThickness);
    if (formType) params.set("formType", formType);
    if (bodyStructure) params.set("bodyStructure", bodyStructure);
    if (coverOption) params.set("coverOption", coverOption);
    if (surface) params.set("surface", surface);
    if (rungSpacing) params.set("rungSpacing", rungSpacing);

    let cancelled = false;
    fetch(`/api/catalog/facets?${params.toString()}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((data: FacetsState) => {
        if (cancelled || !data || !Array.isArray(data.materials)) return;
        setFacets(data);
        // 若已選的值在新條件下已不存在，自動清空避免查無資料
        if (attribute && !data.attributes.includes(attribute)) setAttribute("");
        if (material && !data.materials.includes(material)) setMaterial("");
        if (w1 && !data.w1List.includes(w1)) setW1("");
        if (h && !data.hList.includes(h)) setH("");
        if (bodyThickness && !data.thickList.includes(bodyThickness)) setBodyThickness("");
        if (formType && !(data.formTypes ?? []).includes(formType)) setFormType("");
        if (bodyStructure && !(data.bodyStructures ?? []).includes(bodyStructure)) setBodyStructure("");
        if (coverOption && !(data.coverOptions ?? []).includes(coverOption)) setCoverOption("");
        if (surface && !(data.surfaces ?? []).includes(surface)) setSurface("");
        if (rungSpacing && !(data.rungSpacings ?? []).includes(rungSpacing)) setRungSpacing("");
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [
    nature,
    naturePrefs.hidden,
    attribute,
    material,
    w1,
    h,
    bodyThickness,
    formType,
    bodyStructure,
    coverOption,
    surface,
    rungSpacing,
    stockableOnly,
    refreshSignal,
  ]);

  const fetchCatalog = useCallback(async () => {
    const params = new URLSearchParams({
      page: String(page),
      pageSize: "50",
      stockableOnly: String(stockableOnly),
      natureOrder: naturePrefs.order.join(","),
    });
    if (debouncedQ) params.set("q", debouncedQ);
    if (nature) params.set("nature", nature);
    if (!nature && naturePrefs.hidden.length > 0) {
      params.set("hiddenNatures", naturePrefs.hidden.join(","));
    }
    if (attribute) params.set("attribute", attribute);
    if (material) params.set("material", material);
    if (w1) params.set("w1", w1);
    if (h) params.set("h", h);
    if (bodyThickness) params.set("bodyThickness", bodyThickness);
    if (formType) params.set("formType", formType);
    if (bodyStructure) params.set("bodyStructure", bodyStructure);
    if (coverOption) params.set("coverOption", coverOption);
    if (surface) params.set("surface", surface);
    if (rungSpacing) params.set("rungSpacing", rungSpacing);

    const querySig = params.toString();
    const isSilent = lastQuerySigRef.current === querySig;
    lastQuerySigRef.current = querySig;
    if (!isSilent) setLoading(true);
    try {
      const res = await fetch(`/api/catalog?${querySig}`, { cache: "no-store" });
      const json = (await res.json()) as CatalogSearchResponse;
      setResult(json);
    } catch {
      if (!isSilent) {
        setResult({
          configured: true,
          items: [],
          total: 0,
          page,
          pageSize: 50,
          elapsedMs: 0,
          error: "無法連線，請檢查網路",
        });
      }
    } finally {
      if (!isSilent) setLoading(false);
    }
  }, [
    page,
    stockableOnly,
    naturePrefs.order,
    naturePrefs.hidden,
    debouncedQ,
    nature,
    attribute,
    material,
    w1,
    h,
    bodyThickness,
    formType,
    bodyStructure,
    coverOption,
    surface,
    rungSpacing,
    refreshSignal,
  ]);

  useEffect(() => {
    void fetchCatalog();
  }, [fetchCatalog]);

  const clearFilters = () => {
    setQ("");
    setDebouncedQ("");
    setNature("");
    setAttribute("");
    setMaterial("");
    setW1("");
    setH("");
    setBodyThickness("");
    setFormType("");
    setBodyStructure("");
    setCoverOption("");
    setSurface("");
    setRungSpacing("");
    setPage(1);
  };

  const handleSelectNature = (nextNature: string) => {
    setNature(nextNature);
    // 保留下方已選的屬性、材質、寬高與厚度；若新性質中不存在某單一選項，facets 檢查會自動清除該不相容欄
    setPage(1);
  };

  const visibleCoreNatures = naturePrefs.order.filter(
    (n) => !naturePrefs.hidden.includes(n)
  );
  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1;

  // 滑動快速跳頁：第 1 頁為 1~10；切到第 3 頁為 3~13，並保留首頁與最後一頁快速點選
  const windowStart = page;
  const windowEnd = page === 1 ? Math.min(totalPages, 10) : Math.min(totalPages, page + 10);
  const windowPages: number[] = [];
  for (let p = windowStart; p <= windowEnd; p++) {
    windowPages.push(p);
  }

  const activeFilterChips: Array<{ key: string; label: string; onRemove: () => void }> = [];
  if (nature) activeFilterChips.push({ key: "nature", label: nature, onRemove: () => { setNature(""); setPage(1); } });
  if (attribute) activeFilterChips.push({ key: "attribute", label: attribute, onRemove: () => { setAttribute(""); setPage(1); } });
  if (material) activeFilterChips.push({ key: "material", label: material, onRemove: () => { setMaterial(""); setPage(1); } });
  if (w1) activeFilterChips.push({ key: "w1", label: w1, onRemove: () => { setW1(""); setPage(1); } });
  if (h) activeFilterChips.push({ key: "h", label: h, onRemove: () => { setH(""); setPage(1); } });
  if (bodyThickness) activeFilterChips.push({ key: "thick", label: bodyThickness, onRemove: () => { setBodyThickness(""); setPage(1); } });
  if (formType) activeFilterChips.push({ key: "formType", label: formType, onRemove: () => { setFormType(""); setPage(1); } });
  if (bodyStructure) activeFilterChips.push({ key: "bodyStruct", label: bodyStructure, onRemove: () => { setBodyStructure(""); setPage(1); } });
  if (coverOption) activeFilterChips.push({ key: "coverOpt", label: coverOption, onRemove: () => { setCoverOption(""); setPage(1); } });
  if (surface) activeFilterChips.push({ key: "surface", label: surface === "-" ? "無表面處理" : surface, onRemove: () => { setSurface(""); setPage(1); } });
  if (rungSpacing) activeFilterChips.push({ key: "spacing", label: `間距${rungSpacing}`, onRemove: () => { setRungSpacing(""); setPage(1); } });
  if (!stockableOnly) activeFilterChips.push({ key: "allSku", label: "含非庫存料號", onRemove: () => { setStockableOnly(true); setPage(1); } });

  return (
    <div className="space-y-2.5 md:space-y-3">
      <div className="sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-1.5 bg-[var(--background)] md:static md:mx-0 md:p-0 md:bg-transparent">
      <section className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 md:p-3.5 space-y-2 shadow-sm md:shadow-none">
        {/* 第一排：搜尋框 + 手機篩選展開鈕 + 清除 */}
        <div className="flex items-center gap-1.5 md:gap-2">
          <div className="relative flex-1 min-w-0">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜尋編號或規格"
              className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => setMobileFiltersOpen((v) => !v)}
            className={`md:hidden h-8 inline-flex items-center justify-center gap-1 rounded-lg border px-2.5 text-xs font-medium whitespace-nowrap transition-colors ${
              mobileFiltersOpen || activeFilterChips.length > 0
                ? "border-[var(--primary)] bg-[var(--site-js1-bg)] text-[var(--site-js1-text)]"
                : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)]"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>篩選{activeFilterChips.length > 0 ? `(${activeFilterChips.length})` : ""}</span>
            {mobileFiltersOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
          <button
            type="button"
            onClick={clearFilters}
            className="h-8 inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--secondary)] px-2.5 md:px-3 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--sidebar)] whitespace-nowrap"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">清除</span>
          </button>
        </div>

        {/* 手機收合狀態：僅在有套用條件時顯示已選標籤（取消冗餘總筆數） */}
        {!mobileFiltersOpen && activeFilterChips.length > 0 && (
          <div className="md:hidden flex flex-wrap items-center gap-1 text-[11px]">
            {activeFilterChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                onClick={chip.onRemove}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--primary)]/40 bg-[var(--site-js1-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--site-js1-text)]"
              >
                <span>{chip.label}</span>
                <X className="h-2.5 w-2.5" />
              </button>
            ))}
          </div>
        )}

        {/* 第二～四排：桌面永遠展開，手機點擊「篩選」縮放展開 */}
        <div className={`${mobileFiltersOpen ? "block" : "hidden"} md:block space-y-2.5`}>
        {/* 第二排：四大性質快捷切換 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleSelectNature("")}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                nature === ""
                  ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
              }`}
            >
              全部
            </button>
            {visibleCoreNatures.map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => handleSelectNature(nature === n ? "" : n)}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  nature === n
                    ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                }`}
              >
                {n}
              </button>
            ))}
            {EXTRA_NATURES.map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => handleSelectNature(nature === n ? "" : n)}
                className={`hidden sm:inline-block rounded-md border px-2 py-1 text-xs transition-colors ${
                  nature === n
                    ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:bg-[var(--secondary)]"
                }`}
              >
                {n}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowNatureConfig((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--secondary)] px-2 py-1 text-[11px] text-[var(--foreground)] hover:bg-[var(--sidebar)]"
          >
            <SlidersHorizontal className="h-3 w-3" />
            排序 / 隱藏
          </button>
        </div>

        {/* 個人性質順序與隱藏設定 */}
        {showNatureConfig && (
          <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 flex flex-wrap gap-2">
            {naturePrefs.order.map((name, idx) => {
              const hidden = naturePrefs.hidden.includes(name);
              return (
                <div
                  key={name}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs ${
                    hidden
                      ? "border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)] opacity-60"
                      : "border-[var(--border)] bg-[var(--card)] text-[var(--foreground)]"
                  }`}
                >
                  <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                    {idx + 1}
                  </span>
                  <span className="font-medium">{name}</span>
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveNature(idx, -1)}
                    aria-label="往前移"
                    className="p-0.5 disabled:opacity-30 hover:text-[var(--primary)]"
                  >
                    <ArrowLeft className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === naturePrefs.order.length - 1}
                    onClick={() => moveNature(idx, 1)}
                    aria-label="往後移"
                    className="p-0.5 disabled:opacity-30 hover:text-[var(--primary)]"
                  >
                    <ArrowRight className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleHideNature(name)}
                    aria-label={hidden ? "顯示" : "隱藏"}
                    className="p-0.5 hover:text-[var(--primary)]"
                  >
                    {hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* 第三排：動態級聯規格下拉（只顯示實際建檔存在的規格） */}
        <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
          <select
            value={attribute}
            onChange={(e) => {
              setAttribute(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-xs text-[var(--foreground)]"
          >
            <option value="">屬性</option>
            {facets.attributes.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>

          <select
            value={material}
            onChange={(e) => {
              setMaterial(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-xs text-[var(--foreground)]"
          >
            <option value="">材質</option>
            {facets.materials.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>

          <select
            value={w1}
            onChange={(e) => {
              setW1(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-xs text-[var(--foreground)]"
          >
            <option value="">W1 寬度</option>
            {facets.w1List.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>

          <select
            value={h}
            onChange={(e) => {
              setH(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-xs text-[var(--foreground)]"
          >
            <option value="">H 高度</option>
            {facets.hList.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>

          <select
            value={bodyThickness}
            onChange={(e) => {
              setBodyThickness(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-xs text-[var(--foreground)]"
          >
            <option value="">厚度</option>
            {facets.thickList.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>

          <select
            value={formType}
            onChange={(e) => {
              setFormType(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-xs text-[var(--foreground)]"
          >
            <option value="">主體型式</option>
            {(facets.formTypes ?? []).map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>

          <select
            value={bodyStructure}
            onChange={(e) => {
              setBodyStructure(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-xs text-[var(--foreground)]"
          >
            <option value="">槽體 / 底板</option>
            {(facets.bodyStructures ?? []).map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>

          <select
            value={coverOption}
            onChange={(e) => {
              setCoverOption(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-xs text-[var(--foreground)]"
          >
            <option value="">蓋板配置</option>
            {(facets.coverOptions ?? []).map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>

          <select
            value={surface}
            onChange={(e) => {
              setSurface(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-xs text-[var(--foreground)]"
          >
            <option value="">表面處理</option>
            {(facets.surfaces ?? []).map((v) => (
              <option key={v} value={v}>
                {v === "-" ? "無／本色" : v}
              </option>
            ))}
          </select>

          {(facets.rungSpacings ?? []).length > 0 && (
            <select
              value={rungSpacing}
              onChange={(e) => {
                setRungSpacing(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-xs text-[var(--foreground)]"
            >
              <option value="">橫桿間距</option>
              {(facets.rungSpacings ?? []).map((v) => (
                <option key={v} value={v}>
                  間距 {v}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* 狀態列 */}
        <div className="flex items-center justify-between gap-2 text-xs text-[var(--muted-foreground)]">
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={stockableOnly}
              onChange={(e) => {
                setStockableOnly(e.target.checked);
                setPage(1);
              }}
              className="rounded border-[var(--border)] accent-[var(--primary)]"
            />
            僅看庫存料號
          </label>
        </div>
        </div>
      </section>
      </div>

      {result && !result.configured && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 text-xs text-[var(--secondary-foreground)] flex items-center gap-2">
          <Database className="h-4 w-4 text-[var(--primary)] shrink-0" />
          尚未設定 Supabase 連線。
        </section>
      )}

      {result?.error && (
        <div className="rounded-xl border border-[var(--error)] bg-[var(--card)] px-4 py-3 text-xs text-[var(--error)]">
          {result.error}
        </div>
      )}

      {result?.configured && !result.error && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
          {/* 手機端極簡卡片 */}
          <div className="md:hidden divide-y divide-[var(--border)]/60">
            {loading && (
              <div className="px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
                查詢中...
              </div>
            )}
            {!loading && result.items.length === 0 && (
              <div className="px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
                查無符合料號
              </div>
            )}
            {!loading &&
              result.items.map((item) => {
                const isSelected = selectedItem?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectItem(item)}
                    className={`w-full text-left px-3.5 py-3 transition-colors ${
                      isSelected ? "bg-[var(--site-js1-bg)]" : "active:bg-[var(--secondary)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-sm font-bold text-[var(--foreground)]">
                        {item.sku}
                      </span>
                      <div className="flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                        <span className="rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[var(--foreground)]">
                          {item.nature}
                        </span>
                        <span>{item.unit}</span>
                      </div>
                    </div>
                    <p className="mt-1 text-xs text-[var(--secondary-foreground)] leading-snug">
                      {item.spec_summary}
                    </p>
                  </button>
                );
              })}
          </div>

          {/* 電腦端乾淨表格 */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border)] bg-[var(--sidebar)] text-[var(--secondary-foreground)]">
                <tr>
                  <th className="px-3.5 py-2.5 font-semibold">產品編號</th>
                  <th className="px-3.5 py-2.5 font-semibold">性質 / 屬性</th>
                  <th className="px-3.5 py-2.5 font-semibold">規格組合</th>
                  <th className="px-3.5 py-2.5 font-semibold">表面處理</th>
                  <th className="px-3.5 py-2.5 font-semibold text-right">單位</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]/60">
                {loading && (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-[var(--muted-foreground)]">
                      查詢中...
                    </td>
                  </tr>
                )}
                {!loading && result.items.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-[var(--muted-foreground)]">
                      <Layers className="mx-auto mb-1.5 h-4 w-4 opacity-50" />
                      查無符合料號
                    </td>
                  </tr>
                )}
                {!loading &&
                  result.items.map((item) => {
                    const isSelected = selectedItem?.id === item.id;
                    return (
                      <tr
                        key={item.id}
                        onClick={() => onSelectItem(item)}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? "bg-[var(--site-js1-bg)]"
                            : "hover:bg-[var(--secondary)]"
                        }`}
                      >
                        <td className="px-3.5 py-2.5 font-mono font-semibold text-[var(--foreground)] whitespace-nowrap">
                          {item.sku}
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          <span className="rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[11px]">
                            {item.nature}
                          </span>
                          {item.attribute && (
                            <span className="ml-1 text-[11px] text-[var(--muted-foreground)]">
                              {item.attribute}
                            </span>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5 text-[var(--foreground)]">
                          {item.spec_summary}
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap text-[var(--muted-foreground)]">
                          {item.surface_treatment}
                        </td>
                        <td className="px-3.5 py-2.5 text-right whitespace-nowrap text-[var(--muted-foreground)]">
                          {item.unit}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>

          {/* 快速跳頁列（1 2 3 ... 10 ... 1136 上一頁 下一頁） */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--secondary)] px-3.5 py-2.5 text-xs text-[var(--muted-foreground)]">
            <div className="flex flex-wrap items-center gap-1">
              {windowStart > 1 && (
                <>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => setPage(1)}
                    className="min-w-[28px] rounded border border-[var(--border)] bg-[var(--card)] px-1.5 py-1 text-center font-mono text-[var(--foreground)] hover:bg-[var(--sidebar)]"
                  >
                    1
                  </button>
                  {windowStart > 2 && <span className="px-1">...</span>}
                </>
              )}

              {windowPages.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={loading}
                  onClick={() => setPage(p)}
                  className={`min-w-[28px] rounded border px-1.5 py-1 text-center font-mono transition-colors ${
                    p === page
                      ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)] font-bold"
                      : "border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--sidebar)]"
                  }`}
                >
                  {p}
                </button>
              ))}

              {windowEnd < totalPages && (
                <>
                  {windowEnd < totalPages - 1 && <span className="px-1">...</span>}
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => setPage(totalPages)}
                    className="min-w-[32px] rounded border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-center font-mono text-[var(--foreground)] hover:bg-[var(--sidebar)]"
                  >
                    {totalPages}
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[var(--foreground)] disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                上一頁
              </button>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[var(--foreground)] disabled:opacity-40"
              >
                下一頁
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
