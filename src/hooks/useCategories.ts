import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { getOfflineData, OFFLINE_PUBLIC_SYNC_EVENT, putOfflineData } from "@/lib/offline-store";
import { SECTORS, type Sector } from "@/lib/directory-data";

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

export async function fetchCategoryRows(): Promise<CategoryRow[]> {
  const columns =
    "id, parent_id, title, image_url, icon, description, keywords, sort_order, is_hidden";
  const result = await supabase.from("categories").select(columns).order("sort_order");
  let rows: CategoryRow[];
  if (result.error) {
    const missingImageColumn = /image_url.*(does not exist|schema cache)|column.*image_url/i.test(
      result.error.message,
    );
    if (!missingImageColumn) {
      const cached = await readCachedCategoryRows();
      if (cached) return cached;
      throw new Error(result.error.message);
    }

    const legacy = await supabase
      .from("categories")
      .select("id, parent_id, title, icon, description, keywords, sort_order, is_hidden")
      .order("sort_order");
    if (legacy.error) {
      const cached = await readCachedCategoryRows();
      if (cached) return cached;
      throw new Error(legacy.error.message);
    }
    rows = (legacy.data ?? []).map((row) => ({ ...row, image_url: null })) as CategoryRow[];
  } else {
    rows = (result.data ?? []) as CategoryRow[];
  }

  try {
    await putOfflineData(CATEGORY_ROWS_OFFLINE_KEY, rows);
  } catch {
    // The bundled directory remains available if browser storage is unavailable.
  }
  return rows;
}

/**
 * Categories loaded from the database (managed in the admin dashboard),
 * falling back to the bundled static list until the first load resolves.
 */
export function useCategories() {
  const [rows, setRows] = useState<CategoryRow[] | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async (): Promise<CategoryRow[] | null> => {
    setLoading(true);
    try {
      const nextRows = await fetchCategoryRows();
      setRows(nextRows);
      window.dispatchEvent(
        new CustomEvent(OFFLINE_PUBLIC_SYNC_EVENT, {
          detail: { categories: nextRows },
        }),
      );
      return nextRows;
    } catch {
      setRows(null);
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
      if (isCategoryRows(rows)) setRows(rows);
    };
    window.addEventListener(OFFLINE_PUBLIC_SYNC_EVENT, onPublicDataSync);
    return () => window.removeEventListener(OFFLINE_PUBLIC_SYNC_EVENT, onPublicDataSync);
  }, []);

  const sectors: Sector[] = rows && rows.length > 0 ? buildSectors(rows) : SECTORS;
  const hidden = new Set((rows ?? []).filter((r) => !r.parent_id && r.is_hidden).map((r) => r.id));
  const visibleSectors =
    rows && rows.length > 0
      ? sectors.filter((s) => !hidden.has(s.id))
      : sectors.filter((s) => s.id !== "misc");

  return { rows: rows ?? [], sectors, visibleSectors, loading, reload };
}
