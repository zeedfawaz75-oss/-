import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { User } from "@supabase/supabase-js";

type Favorites = Record<string, true>;
type ToggleResult = { ok: true; warning?: string } | { error: string };
type SyncResult = { ids: string[]; warning?: string };

const GUEST_FAVORITES_KEY = "marib:favorites";
const CHANGE_EVENT = "marib:favorites-change";
const USER_FAVORITES_PREFIX = "marib:favorites:user:";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const userSyncs = new Map<string, Promise<SyncResult>>();

function userFavoritesKey(userId: string) {
  return `${USER_FAVORITES_PREFIX}${userId}`;
}

function readFavorites(key: string): Favorites {
  if (typeof window === "undefined") return {};
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
    return Object.fromEntries(
      Object.entries(stored).filter(([id, value]) => UUID_PATTERN.test(id) && value === true),
    );
  } catch (error) {
    console.error(
      "[Favorites] Failed to read local favorites:",
      error instanceof Error ? error.message : "unknown error",
    );
    return {};
  }
}

function writeFavorites(key: string, favorites: Favorites) {
  if (typeof window === "undefined") throw new Error("التخزين المحلي غير متاح.");
  window.localStorage.setItem(key, JSON.stringify(favorites));
}

function mergeFavorites(...sources: Favorites[]): Favorites {
  return Object.assign({}, ...sources);
}

function publishFavoritesChange(userId: string | null, favorites?: Favorites) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: { userId, favorites } }));
  }
}

async function fetchUserFavorites(userId: string): Promise<string[]> {
  const { data, error } = await supabase.from("favorites").select("shop_id").eq("user_id", userId);
  if (error) throw new Error(error.message);
  return (data ?? []).map((favorite) => favorite.shop_id);
}

async function syncUserFavorites(userId: string): Promise<SyncResult> {
  const existingSync = userSyncs.get(userId);
  if (existingSync) return existingSync;

  const sync = (async () => {
    const guestFavorites = readFavorites(GUEST_FAVORITES_KEY);
    const guestIds = Object.keys(guestFavorites);
    let remoteIds = await fetchUserFavorites(userId);
    const remoteSet = new Set(remoteIds);
    const missingIds = guestIds.filter((id) => !remoteSet.has(id));

    if (missingIds.length > 0) {
      const { error } = await supabase
        .from("favorites")
        .insert(missingIds.map((shopId) => ({ user_id: userId, shop_id: shopId })));
      if (error) {
        remoteIds = await fetchUserFavorites(userId);
        const confirmedIds = new Set(remoteIds);
        if (missingIds.some((id) => !confirmedIds.has(id))) {
          throw new Error(error.message);
        }
      } else {
        remoteIds = [...remoteIds, ...missingIds];
      }
    }

    const merged = mergeFavorites(
      Object.fromEntries(remoteIds.map((id) => [id, true])),
      guestFavorites,
    );
    const warnings: string[] = [];
    try {
      writeFavorites(userFavoritesKey(userId), merged);
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : "تعذّر تحديث نسخة المفضلة المحلية.");
    }
    if (guestIds.length > 0) {
      try {
        window.localStorage.removeItem(GUEST_FAVORITES_KEY);
      } catch (error) {
        warnings.push(error instanceof Error ? error.message : "تعذّر تنظيف نسخة الزائر المحلية.");
      }
      publishFavoritesChange(null);
    }
    return {
      ids: Object.keys(merged),
      ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
    };
  })();

  userSyncs.set(userId, sync);
  try {
    return await sync;
  } finally {
    userSyncs.delete(userId);
  }
}

export function useFavorites() {
  const [favs, setFavs] = useState<Favorites>({});
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncWarning, setSyncWarning] = useState<string | null>(null);
  const activeUserId = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let generation = 0;

    const applyUser = async (nextUser: User | null) => {
      const currentGeneration = ++generation;
      setUser(nextUser);
      activeUserId.current = nextUser?.id ?? null;

      if (!nextUser) {
        setSyncError(null);
        setSyncWarning(null);
        setFavs(readFavorites(GUEST_FAVORITES_KEY));
        setLoading(false);
        return;
      }

      setSyncError(null);
      setSyncWarning(null);
      const userCache = readFavorites(userFavoritesKey(nextUser.id));
      const guestCache = readFavorites(GUEST_FAVORITES_KEY);
      setFavs(mergeFavorites(userCache, guestCache));
      setLoading(true);
      try {
        const result = await syncUserFavorites(nextUser.id);
        if (cancelled || currentGeneration !== generation) return;
        const merged = Object.fromEntries(result.ids.map((id) => [id, true])) as Favorites;
        setFavs(merged);
        if (result.warning) setSyncWarning(result.warning);
      } catch (error) {
        if (cancelled || currentGeneration !== generation) return;
        const message = error instanceof Error ? error.message : "تعذّر مزامنة المفضلة مع الحساب.";
        setSyncError(message);
        console.error("[Favorites] Failed to sync favorites with the account:", message);
      } finally {
        if (!cancelled && currentGeneration === generation) setLoading(false);
      }
    };

    void supabase.auth
      .getUser()
      .then(({ data, error }) => {
        if (error) throw error;
        if (!cancelled) void applyUser(data.user);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.error(
          "[Favorites] Failed to identify the current account:",
          error instanceof Error ? error.message : "unknown error",
        );
        setSyncError("تعذّر التحقق من الحساب؛ ستبقى المفضلة محفوظة محليًا مؤقتًا.");
        void applyUser(null).then(() => {
          if (!cancelled)
            setSyncError("تعذّر التحقق من الحساب؛ ستبقى المفضلة محفوظة محليًا مؤقتًا.");
        });
      });

    const { data: subscription } = supabase.auth.onAuthStateChange((_event, session) => {
      void applyUser(session?.user ?? null);
    });

    const syncLocalChanges = (event: Event) => {
      const detail = (event as CustomEvent<{ userId: string | null; favorites?: Favorites }>)
        .detail;
      if (detail.userId !== activeUserId.current) return;
      const key = activeUserId.current
        ? userFavoritesKey(activeUserId.current)
        : GUEST_FAVORITES_KEY;
      setFavs(detail.favorites ?? readFavorites(key));
    };
    const syncStorageChanges = (event: StorageEvent) => {
      const key = activeUserId.current
        ? userFavoritesKey(activeUserId.current)
        : GUEST_FAVORITES_KEY;
      if (event.key === key || event.key === null) setFavs(readFavorites(key));
    };
    window.addEventListener(CHANGE_EVENT, syncLocalChanges);
    window.addEventListener("storage", syncStorageChanges);

    return () => {
      cancelled = true;
      subscription.subscription.unsubscribe();
      window.removeEventListener(CHANGE_EVENT, syncLocalChanges);
      window.removeEventListener("storage", syncStorageChanges);
    };
  }, []);

  const isFav = useCallback((id: string) => !!favs[id], [favs]);

  const toggle = useCallback(
    async (id: string): Promise<ToggleResult> => {
      if (!UUID_PATTERN.test(id)) return { error: "معرّف المحل غير صالح." };

      const wasFavorite = !!favs[id];
      const next = { ...favs };
      if (wasFavorite) delete next[id];
      else next[id] = true;

      if (!user) {
        try {
          writeFavorites(GUEST_FAVORITES_KEY, next);
        } catch (error) {
          return {
            error:
              error instanceof Error
                ? `تعذّر حفظ المفضلة على هذا الجهاز: ${error.message}`
                : "تعذّر حفظ المفضلة على هذا الجهاز.",
          };
        }
        setFavs(next);
        publishFavoritesChange(null, next);
        return { ok: true };
      }

      const key = userFavoritesKey(user.id);
      let cacheWarning: string | undefined;
      try {
        writeFavorites(key, next);
      } catch (error) {
        cacheWarning =
          error instanceof Error
            ? `تعذّر تحديث نسخة المفضلة المحلية: ${error.message}`
            : "تعذّر تحديث نسخة المفضلة المحلية.";
      }
      setFavs(next);
      publishFavoritesChange(user.id, next);

      const result = wasFavorite
        ? await supabase.from("favorites").delete().eq("user_id", user.id).eq("shop_id", id)
        : await supabase.from("favorites").insert({ user_id: user.id, shop_id: id });
      if (result.error) {
        if (!wasFavorite && result.error.code === "23505") {
          const { data, error } = await supabase
            .from("favorites")
            .select("shop_id")
            .eq("user_id", user.id)
            .eq("shop_id", id)
            .maybeSingle();
          if (!error && data) return { ok: true };
        }
        const rollback = { ...readFavorites(key) };
        if (wasFavorite) rollback[id] = true;
        else delete rollback[id];
        try {
          writeFavorites(key, rollback);
        } catch (storageError) {
          console.error(
            "[Favorites] Failed to restore the local cache:",
            storageError instanceof Error ? storageError.message : "unknown error",
          );
        }
        setFavs(rollback);
        publishFavoritesChange(user.id, rollback);
        return { error: result.error.message };
      }

      publishFavoritesChange(user.id, next);
      return {
        ok: true,
        ...(cacheWarning
          ? {
              warning: `حُفظت المفضلة في حسابك، لكن ${cacheWarning}`,
            }
          : {}),
      };
    },
    [favs, user],
  );

  return { favs, isFav, toggle, loading, syncError, syncWarning };
}
