import { fetchCategoryRows } from "@/hooks/useCategories";
import { OFFLINE_PUBLIC_SYNC_EVENT } from "@/lib/offline-store";
import { fetchApprovedShops } from "@/lib/shops";

export async function syncPublicOfflineData(): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.onLine) return;
  const [shopsResult, categoriesResult] = await Promise.allSettled([
    fetchApprovedShops(),
    fetchCategoryRows(),
  ]);
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(OFFLINE_PUBLIC_SYNC_EVENT, {
      detail: {
        ...(shopsResult.status === "fulfilled" ? { shops: shopsResult.value } : {}),
        ...(categoriesResult.status === "fulfilled" ? { categories: categoriesResult.value } : {}),
      },
    }),
  );
}
