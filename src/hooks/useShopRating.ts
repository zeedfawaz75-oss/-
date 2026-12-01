import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

/**
 * Supabase-backed user rating (1..5) for a specific shop.
 * The DB trigger recomputes shops.rating as the AVG of all ratings.
 */
export function useShopRating(shopId: string) {
  const [userRating, setUserRating] = useState<number>(0);
  const [userId, setUserId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const load = async (uid: string | null) => {
      setUserId(uid);
      if (!uid) {
        setUserRating(0);
        setLoading(false);
        return;
      }
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setUserRating(0);
        setLoading(false);
        return;
      }
      try {
        const { data, error } = await supabase
          .from("ratings")
          .select("rating")
          .eq("user_id", uid)
          .eq("shop_id", shopId)
          .maybeSingle();
        if (error) throw error;
        if (!cancelled) setUserRating(data?.rating ?? 0);
      } catch (error) {
        console.warn(
          "[useShopRating] Failed to load rating:",
          error instanceof Error ? error.message : "unknown error",
        );
        if (!cancelled) setUserRating(0);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    const loadCurrentUser = async () => {
      try {
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          const { data } = await supabase.auth.getSession();
          await load(data.session?.user.id ?? null);
          return;
        }
        const { data, error } = await supabase.auth.getUser();
        if (error) throw error;
        await load(data.user?.id ?? null);
      } catch (error) {
        console.warn(
          "[useShopRating] Failed to identify the user:",
          error instanceof Error ? error.message : "unknown error",
        );
        if (!cancelled) {
          setUserId(null);
          setUserRating(0);
          setLoading(false);
        }
      }
    };
    void loadCurrentUser();
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) =>
      load((session?.user ?? null) ? session!.user.id : null),
    );
    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [shopId]);

  const rate = useCallback(
    async (value: number): Promise<{ ok?: true; needsAuth?: true; error?: string }> => {
      if (!userId) return { needsAuth: true };
      const clamped = Math.max(1, Math.min(5, Math.round(value)));
      const prev = userRating;
      setUserRating(clamped);
      try {
        const { error } = await supabase
          .from("ratings")
          .upsert(
            { user_id: userId, shop_id: shopId, rating: clamped },
            { onConflict: "shop_id,user_id" },
          );
        if (error) {
          setUserRating(prev);
          return {
            error:
              typeof navigator !== "undefined" && !navigator.onLine
                ? "أنت لست متصل بالنت"
                : error.message,
          };
        }
        return { ok: true };
      } catch {
        setUserRating(prev);
        return {
          error:
            typeof navigator !== "undefined" && !navigator.onLine
              ? "أنت لست متصل بالنت"
              : "تعذّر حفظ تقييمك، حاول مجدداً.",
        };
      }
    },
    [userId, shopId, userRating],
  );

  return { userRating, rate, loading, needsAuth: !userId };
}
