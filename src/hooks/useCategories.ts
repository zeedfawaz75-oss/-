import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { getOfflineData, OFFLINE_PUBLIC_SYNC_EVENT, putOfflineData } from "@/lib/offline-store";
import { HIDDEN_SECTOR_IDS, SECTORS, type Sector } from "@/lib/directory-data";

export interface CategoryRow {
  id: string;
  parent_id: string | null;
  title: string;
  image_url?: string | null;
  icon: string | null;
  description: string | null;
  keywords: string[];
  sort_order: number;
  is_hidden: boolean;
}

/** Compose the DB id of a subsection: `sectorId:subId`. */
export const subRowId = (sectorId: string, subId: string) => `${sectorId}:${subId}`;
export const CATEGORY_ROWS_OFFLINE_KEY = "public:categories";

export function getBundledCategoryRows(): CategoryRow[] {
  return SECTORS.flatMap((sector, sectorIndex) => [
    {
      id: sector.id,
      parent_id: null,
      title: sector.title,
      image_url: sector.image_url ?? null,
      icon: sector.icon,
      description: sector.description ?? null,
      keywords: [...(sector.keywords ?? [])],
      sort_order: sectorIndex,
      is_hidden: HIDDEN_SECTOR_IDS.has(sector.id),
    },
    ...sector.subsections.map((subsection, subsectionIndex) => ({
      id: subRowId(sector.id, subsection.id),
      parent_id: sector.id,
      title: subsection.title,
      image_url: null,
      icon: null,
      description: subsection.description ?? null,
      keywords: [...(subsection.keywords ?? [])],
      sort_order: subsectionIndex,
      is_hidden: false,
    })),
  ]);
}

const BUNDLED_CATEGORY_ROWS = getBundledCategoryRows();
let categoryRevision = 0;

function publishCategoryRows(rows: CategoryRow[]): void {
  categoryRevision += 1;
  window.dispatchEvent(
    new CustomEvent(OFFLINE_PUBLIC_SYNC_EVENT, {
      detail: { categories: rows },
    }),
  );
}

function isCategoryRows(value: unknown): value is CategoryRow[] {
  return (
    Array.isArray(value) &&
    value.every(
      (row) =>
        !!row &&
        typeof row === "object" &&
        typeof row.id === "string" &&
        typeof row.title === "string" &&
        (row.image_url === undefined ||
          row.image_url === null ||
          typeof row.image_url === "string") &&
        (row.parent_id === null || typeof row.parent_id === "string") &&
        (row.icon === null || typeof row.icon === "string") &&
        (row.description === null || typeof row.description === "string") &&
        Array.isArray(row.keywords) &&
        row.keywords.every((keyword: unknown) => typeof keyword === "string") &&
        typeof row.sort_order === "number" &&
        Number.isFinite(row.sort_order) &&
        typeof row.is_hidden === "boolean",
    )
  );
}

export async function readCachedCategoryRows(): Promise<CategoryRow[] | null> {
  const cached = await getOfflineData<unknown>(CATEGORY_ROWS_OFFLINE_KEY);
  return isCategoryRows(cached) ? cached : null;
}

/** Turn flat category rows into the Sector[] shape the app already uses. */
export function buildSectors(rows: CategoryRow[]): Sector[] {
  const parents = rows.filter((r) => !r.parent_id).sort((a, b) => a.sort_order - b.sort_order);
  return parents.map((p) => ({
    id: p.id,
    title: p.title,
    icon: p.icon ?? "📌",
    description: p.description ?? undefined,
    image_url: safeCategoryImageUrl(p.image_url) ?? undefined,
    keywords: p.keywords ?? [],
    subsections: rows
      .filter((r) => r.parent_id === p.id)
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((s) => ({
        id: s.id.includes(":") ? s.id.split(":").slice(1).join(":") : s.id,
        title: s.title,
        description: s.description ?? undefined,
        keywords: s.keywords ?? [],
      })),
  }));
}

function safeCategoryImageUrl(value: string | null | undefined): string | null {
  if (!value || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? value : null;
  } catch {
    return null;
  }
}

function isMissingImageColumn(message: string): boolean {
  return /image_url.*(does not exist|schema cache)|column.*image_url/i.test(message);
}

export async function fetchCategoryRowsFromDatabase(): Promise<CategoryRow[]> {
  const columns =
    "id, parent_id, title, image_url, icon, description, keywords, sort_order, is_hidden";
  const result = await supabase.from("categories").select(columns).order("sort_order");
  if (result.error) {
    if (!isMissingImageColumn(result.error.message)) throw new Error(result.error.message);

    const legacy = await supabase
      .from("categories")
      .select("id, parent_id, title, icon, description, keywords, sort_order, is_hidden")
      .order("sort_order");
    if (legacy.error) throw new Error(legacy.error.message);
    return (legacy.data ?? []).map((row) => ({ ...row, image_url: null })) as CategoryRow[];
  }

  return (result.data ?? []) as CategoryRow[];
}

async function fetchCategoryRowsWithCacheFallback(): Promise<CategoryRow[]> {
  try {
    return await fetchCategoryRowsFromDatabase();
  } catch (error) {
    const cached = await readCachedCategoryRows();
    if (cached) return cached;
    throw error;
  }
}

async function cacheCategoryRows(rows: CategoryRow[]): Promise<void> {
  try {
    await putOfflineData(CATEGORY_ROWS_OFFLINE_KEY, rows);
  } catch {
    // The bundled directory remains available if browser storage is unavailable.
  }
}

export async function ensureBundledCategoriesPersisted(): Promise<CategoryRow[]> {
  const existingRows = await fetchCategoryRowsFromDatabase();
  if (existingRows.length > 0) return existingRows;

  const options = {
    onConflict: "id",
    ignoreDuplicates: true,
  };
  let { error } = await supabase.from("categories").upsert(BUNDLED_CATEGORY_ROWS, options);
  if (error && isMissingImageColumn(error.message)) {
    const legacyRows = BUNDLED_CATEGORY_ROWS.map(({ image_url: _imageUrl, ...row }) => row);
    ({ error } = await supabase.from("categories").upsert(legacyRows, options));
  }
  if (error) throw new Error(error.message);

  const rows = await fetchCategoryRowsFromDatabase();
  if (rows.length === 0) throw new Error("تعذّر تجهيز القطاعات الافتراضية للإدارة.");
  await cacheCategoryRows(rows);
  publishCategoryRows(rows);
  return rows;
}

export async function fetchCategoryRows(): Promise<CategoryRow[]> {
  const rows = await fetchCategoryRowsWithCacheFallback();
  await cacheCategoryRows(rows);
  return rows;
}

export async function refreshCategoryRows(): Promise<CategoryRow[] | null> {
  const revision = ++categoryRevision;
  const rows = await fetchCategoryRowsWithCacheFallback();
  if (revision !== categoryRevision) return null;
  await cacheCategoryRows(rows);
  if (revision !== categoryRevision) return null;
  publishCategoryRows(rows);
  return rows;
}

/** Database-managed categories, with the bundled directory as the empty-table fallback. */
export function useCategories() {
  const [rows, setRows] = useState<CategoryRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const reload = useCallback(async (): Promise<CategoryRow[] | null> => {
    setLoading(true);
    setLoadError(false);
    try {
      const nextRows = await refreshCategoryRows();
      if (!nextRows) return null;
      setRows(nextRows);
      return nextRows;
    } catch {
      setRows(null);
      setLoadError(true);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    const onPublicDataSync = (event: Event) => {
      const rows = (event as CustomEvent<{ categories?: unknown }>).detail?.categories;
      if (isCategoryRows(rows)) {
        categoryRevision += 1;
        setRows(rows);
        setLoadError(false);
      }
    };
    window.addEventListener(OFFLINE_PUBLIC_SYNC_EVENT, onPublicDataSync);
    return () => window.removeEventListener(OFFLINE_PUBLIC_SYNC_EVENT, onPublicDataSync);
  }, []);

  const usingBundledRows = !rows || rows.length === 0;
  const displayRows = usingBundledRows ? BUNDLED_CATEGORY_ROWS : rows;
  const sectors = useMemo<Sector[]>(
    () => (usingBundledRows ? SECTORS : buildSectors(displayRows)),
    [displayRows, usingBundledRows],
  );
  const visibleSectors = useMemo(() => {
    if (usingBundledRows) return sectors.filter((sector) => sector.id !== "misc");
    const hidden = new Set(
      displayRows.filter((row) => !row.parent_id && row.is_hidden).map((row) => row.id),
    );
    return sectors.filter((sector) => !hidden.has(sector.id));
  }, [displayRows, sectors, usingBundledRows]);

  return {
    rows: displayRows,
    usingBundledRows,
    loadError,
    sectors,
    visibleSectors,
    loading,
    reload,
  };
}
