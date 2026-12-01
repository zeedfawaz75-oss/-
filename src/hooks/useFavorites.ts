import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { deleteOfflineData, getOfflineData, putOfflineData } from "@/lib/offline-store";
import type { User } from "@supabase/supabase-js";

type Favorites = Record<string, true>;
type ToggleResult = { ok: true; warning?: string } | { error: string };
type SyncResult = { ids: string[]; warning?: string };

const GUEST_FAVORITES_KEY = "marib:favorites";
const CHANGE_EVENT = "marib:favorites-change";
const USER_FAVORITES_PREFIX = "marib:favorites:user:";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const userSyncs = new Map<string, Promise<SyncResult>>();
const accountCleanupRequests = new Map<string, Promise<void>>();
let verifiedUserRequest: Promise<User | null> | null = null;
type PendingChanges = { add: string[]; remove: string[] };

function clearLocalNotifications() {
  try {
    window.localStorage.removeItem("marib:notifications");
    window.dispatchEvent(new Event("marib:notif-change"));
  } catch {
    // Session cleanup must not block Supabase sign-out.
  }
}

export function clearSignedOutAccountData(userId: string): Promise<void> {
  const existing = accountCleanupRequests.get(userId);
  if (existing) return existing;
  const cleanup = Promise.all([
    removeFavorites(userFavoritesKey(userId)),
    deleteOfflineData(pendingKey(userId)),
  ]).then(clearLocalNotifications);
  accountCleanupRequests.set(userId, cleanup);
  void cleanup.then(
    () => accountCleanupRequests.delete(userId),
    () => accountCleanupRequests.delete(userId),
  );
  return cleanup;
}

function verifyCurrentUser(): Promise<User | null> {
  if (!verifiedUserRequest) {
    verifiedUserRequest = supabase.auth
      .getUser()
      .then(({ data, error }) => {
        if (error) throw error;
        return data.user;
      })
      .finally(() => {
        verifiedUserRequest = null;
      });
  }
  return verifiedUserRequest;
}

function isNetworkFailure(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : error && typeof error === "object" && "message" in error
        ? String(error.message)
        : String(error ?? "");
  return (
    (typeof navigator !== "undefined" && !navigator.onLine) ||
    /failed to fetch|network|offline|timed? ?out|connection|load failed/i.test(message)
  );
}

function userFavoritesKey(userId: string) {
  return `${USER_FAVORITES_PREFIX}${userId}`;
}

function offlineFavoritesKey(key: string): string | null {
  if (key === GUEST_FAVORITES_KEY) return "favorites:guest";
  if (!key.startsWith(USER_FAVORITES_PREFIX)) return null;
  const userId = key.slice(USER_FAVORITES_PREFIX.length);
  return UUID_PATTERN.test(userId) ? `favorites:user:${userId}` : null;
}

function normalizeFavorites(value: unknown): Favorites {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([id, favorite]) => UUID_PATTERN.test(id) && favorite === true),
  );
}

function readLocalFavorites(key: string): Favorites | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? null : normalizeFavorites(JSON.parse(raw));
  } catch {
    return null;
  }
}

async function readFavorites(key: string): Promise<Favorites> {
  const local = readLocalFavorites(key);
  if (local) return local;
  const offlineKey = offlineFavoritesKey(key);
  const cached = offlineKey ? normalizeFavorites(await getOfflineData<unknown>(offlineKey)) : {};
  if (Object.keys(cached).length > 0) {
    try {
      window.localStorage.setItem(key, JSON.stringify(cached));
    } catch {
      // IndexedDB remains the source when localStorage is unavailable.
    }
  }
  return cached;
}

async function writeFavorites(key: string, favorites: Favorites) {
  const safeFavorites = normalizeFavorites(favorites);
  let localStorageError: unknown;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(key, JSON.stringify(safeFavorites));
    } catch (error) {
      localStorageError = error;
    }
  }
  const offlineKey = offlineFavoritesKey(key);
  try {
    if (!offlineKey) throw new Error("مفتاح المفضلة غير صالح.");
    await putOfflineData(offlineKey, safeFavorites);
  } catch (error) {
    if (localStorageError) {
      throw new Error(error instanceof Error ? error.message : "تعذّر حفظ المفضلة على هذا الجهاز.");
    }
    console.warn("[Favorites] IndexedDB cache unavailable; localStorage is active.");
  }
}

async function removeFavorites(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Continue clearing the IndexedDB copy.
  }
  const offlineKey = offlineFavoritesKey(key);
  if (offlineKey) await deleteOfflineData(offlineKey);
}

function pendingKey(userId: string) {
  return `favorites:pending:${userId}`;
}

function normalizePending(value: unknown): PendingChanges {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { add: [], remove: [] };
  const pending = value as Partial<PendingChanges>;
  const add = Array.isArray(pending.add)
    ? pending.add.filter((id): id is string => typeof id === "string" && UUID_PATTERN.test(id))
    : [];
  const remove = Array.isArray(pending.remove)
    ? pending.remove.filter((id): id is string => typeof id === "string" && UUID_PATTERN.test(id))
    : [];
  const removeSet = new Set(remove);
  return { add: [...new Set(add)].filter((id) => !removeSet.has(id)), remove: [...removeSet] };
}

async function queueFavoriteChange(userId: string, shopId: string, shouldBeFavorite: boolean) {
  const key = pendingKey(userId);
  const pending = normalizePending(await getOfflineData<unknown>(key));
  const additions = new Set(pending.add);
  const removals = new Set(pending.remove);
  if (shouldBeFavorite) {
    additions.add(shopId);
    removals.delete(shopId);
  } else {
    removals.add(shopId);
    additions.delete(shopId);
  }
  await putOfflineData(key, { add: [...additions], remove: [...removals] });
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
    const guestFavorites = await readFavorites(GUEST_FAVORITES_KEY);
    const guestIds = Object.keys(guestFavorites);
    const pending = normalizePending(await getOfflineData<unknown>(pendingKey(userId)));
    let remoteIds = await fetchUserFavorites(userId);
    const removals = new Set(pending.remove);
    const desiredAdds = [...new Set([...guestIds, ...pending.add])].filter(
      (id) => !removals.has(id),
    );
    const missingIds = desiredAdds.filter((id) => !remoteIds.includes(id));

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
      }
    }

    const existingRemovals = pending.remove.filter((id) => remoteIds.includes(id));
    if (existingRemovals.length > 0) {
      const { error } = await supabase
        .from("favorites")
        .delete()
        .eq("user_id", userId)
        .in("shop_id", existingRemovals);
      if (error) throw new Error(error.message);
    }

    if (missingIds.length > 0 || existingRemovals.length > 0) {
      remoteIds = await fetchUserFavorites(userId);
    }
    const remoteSet = new Set(remoteIds);
    if (
      desiredAdds.some((id) => !remoteSet.has(id)) ||
      existingRemovals.some((id) => remoteSet.has(id))
    ) {
      throw new Error("تعذّر تأكيد مزامنة المفضلة مع الحساب.");
    }

    const merged = Object.fromEntries(remoteIds.map((id) => [id, true])) as Favorites;
    const warnings: string[] = [];
    try {
      await writeFavorites(userFavoritesKey(userId), merged);
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : "تعذّر تحديث نسخة المفضلة المحلية.");
    }
    if (guestIds.length > 0) {
      try {
        await removeFavorites(GUEST_FAVORITES_KEY);
      } catch (error) {
        warnings.push(error instanceof Error ? error.message : "تعذّر تنظيف نسخة الزائر المحلية.");
      }
      publishFavoritesChange(null);
    }
    await deleteOfflineData(pendingKey(userId));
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
  const activeUser = useRef<User | null>(null);

  useEffect(() => {
    let cancelled = false;
    let generation = 0;
    let sessionCheckFinished = false;
    let pendingAuthUser: User | null | undefined;

    const applyUser = async (nextUser: User | null, allowSync = true) => {
      const currentGeneration = ++generation;
      setUser(nextUser);
      activeUser.current = nextUser;
      activeUserId.current = nextUser?.id ?? null;

      if (!nextUser) {
        setSyncError(null);
        setSyncWarning(null);
        setLoading(true);
        const guestFavorites = await readFavorites(GUEST_FAVORITES_KEY);
        if (cancelled || currentGeneration !== generation) return;
        setFavs(guestFavorites);
        setLoading(false);
        return;
      }

      setSyncError(null);
      setSyncWarning(null);
      setLoading(true);
      const [userCache, guestCache] = await Promise.all([
        readFavorites(userFavoritesKey(nextUser.id)),
        readFavorites(GUEST_FAVORITES_KEY),
      ]);
      if (cancelled || currentGeneration !== generation) return;
      setFavs(mergeFavorites(userCache, guestCache));
      if (!navigator.onLine || !allowSync) {
        setLoading(false);
        return;
      }
      try {
        const result = await syncUserFavorites(nextUser.id);
        if (cancelled || currentGeneration !== generation) return;
        const merged = Object.fromEntries(result.ids.map((id) => [id, true])) as Favorites;
        setFavs(merged);
        if (result.warning) setSyncWarning(result.warning);
      } catch (error) {
        if (cancelled || currentGeneration !== generation) return;
        if (!isNetworkFailure(error)) {
          const message =
            error instanceof Error ? error.message : "تعذّر مزامنة المفضلة مع الحساب.";
          setSyncError(message);
          console.error("[Favorites] Failed to sync favorites with the account:", message);
        }
      } finally {
        if (!cancelled && currentGeneration === generation) setLoading(false);
      }
    };

    void verifyCurrentUser()
      .then((verifiedUser) => {
        if (cancelled) return;
        sessionCheckFinished = true;
        void applyUser(pendingAuthUser === undefined ? verifiedUser : pendingAuthUser);
      })
      .catch(async (error: unknown) => {
        if (cancelled) return;
        sessionCheckFinished = true;
        if (isNetworkFailure(error)) {
          try {
            const { data } = await supabase.auth.getSession();
            if (cancelled) return;
            void applyUser(data.session?.user ?? null, false);
          } catch {
            void applyUser(null, false);
          }
          return;
        }
        void applyUser(null, false);
      });

    const { data: subscription } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        const signedOutUserId =
          activeUserId.current ?? pendingAuthUser?.id ?? activeUser.current?.id;
        if (signedOutUserId) void clearSignedOutAccountData(signedOutUserId);
        else clearLocalNotifications();
      }
      if (!sessionCheckFinished) {
        if (event !== "INITIAL_SESSION") pendingAuthUser = session?.user ?? null;
        return;
      }
      void applyUser(session?.user ?? null);
    });

    const syncLocalChanges = (event: Event) => {
      const detail = (event as CustomEvent<{ userId: string | null; favorites?: Favorites }>)
        .detail;
      if (detail.userId !== activeUserId.current) return;
      const key = activeUserId.current
        ? userFavoritesKey(activeUserId.current)
        : GUEST_FAVORITES_KEY;
      if (detail.favorites) setFavs(detail.favorites);
      else void readFavorites(key).then(setFavs);
    };
    const syncStorageChanges = (event: StorageEvent) => {
      const key = activeUserId.current
        ? userFavoritesKey(activeUserId.current)
        : GUEST_FAVORITES_KEY;
      if (event.key === key || event.key === null) void readFavorites(key).then(setFavs);
    };
    const syncWhenOnline = async () => {
      if (!activeUser.current) return;
      try {
        void applyUser(await verifyCurrentUser());
      } catch {
        // Keep local favorites until the session can be verified online.
      }
    };
    window.addEventListener(CHANGE_EVENT, syncLocalChanges);
    window.addEventListener("storage", syncStorageChanges);
    window.addEventListener("online", syncWhenOnline);

    return () => {
      cancelled = true;
      subscription.subscription.unsubscribe();
      window.removeEventListener(CHANGE_EVENT, syncLocalChanges);
      window.removeEventListener("storage", syncStorageChanges);
      window.removeEventListener("online", syncWhenOnline);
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
          await writeFavorites(GUEST_FAVORITES_KEY, next);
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
        await writeFavorites(key, next);
      } catch (error) {
        cacheWarning =
          error instanceof Error
            ? `تعذّر تحديث نسخة المفضلة المحلية: ${error.message}`
            : "تعذّر تحديث نسخة المفضلة المحلية.";
      }
      setFavs(next);
      publishFavoritesChange(user.id, next);

      if (!navigator.onLine) {
        try {
          await queueFavoriteChange(user.id, id, !wasFavorite);
          return {
            ok: true,
            ...(cacheWarning ? { warning: `حُفظت المفضلة محليًا، لكن ${cacheWarning}` } : {}),
          };
        } catch (error) {
          const message =
            error instanceof Error ? error.message : "تعذّر حفظ تغيير المفضلة للمزامنة لاحقًا.";
          setFavs(favs);
          publishFavoritesChange(user.id, favs);
          return { error: message };
        }
      }

      const result = wasFavorite
        ? await supabase.from("favorites").delete().eq("user_id", user.id).eq("shop_id", id)
        : await supabase.from("favorites").insert({ user_id: user.id, shop_id: id });
      if (result.error) {
        if (isNetworkFailure(result.error)) {
          try {
            await queueFavoriteChange(user.id, id, !wasFavorite);
            return { ok: true };
          } catch (queueError) {
            const message =
              queueError instanceof Error
                ? queueError.message
                : "تعذّر حفظ تغيير المفضلة للمزامنة لاحقًا.";
            setFavs(favs);
            publishFavoritesChange(user.id, favs);
            return { error: message };
          }
        }
        if (!wasFavorite && result.error.code === "23505") {
          const { data, error } = await supabase
            .from("favorites")
            .select("shop_id")
            .eq("user_id", user.id)
            .eq("shop_id", id)
            .maybeSingle();
          if (!error && data) return { ok: true };
        }
        const rollback = { ...favs };
        try {
          await writeFavorites(key, rollback);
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
