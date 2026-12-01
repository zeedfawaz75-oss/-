import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { toastFail } from "@/lib/toast-ar";
import { preventOfflineAction } from "@/lib/offline-actions";
import { Skeleton } from "@/components/ui/skeleton";

type Review = {
  id: string;
  rating: number;
  comment: string | null;
  author_name: string | null;
  created_at: string;
};

function timeAgo(iso: string) {
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "الآن";
  const m = Math.floor(s / 60);
  if (m < 60) return `قبل ${m} د`;
  const h = Math.floor(m / 60);
  if (h < 24) return `قبل ${h} س`;
  const d = Math.floor(h / 24);
  return d < 30 ? `قبل ${d} يوم` : `قبل ${Math.floor(d / 30)} شهر`;
}

const Stars = ({ value }: { value: number }) => (
  <span className="text-gold text-sm leading-none" aria-label={`تقييم ${value} من 5`}>
    {"★".repeat(value)}
    <span className="text-muted-foreground/40">{"★".repeat(Math.max(0, 5 - value))}</span>
  </span>
);

export function ShopReviews({
  shopId,
  shopName,
  averageRating,
}: {
  shopId: string;
  shopName: string;
  averageRating: number;
}) {
  const [reviews, setReviews] = useState<Review[]>([]);
  const [ratingCount, setRatingCount] = useState(0);
  const [commentCount, setCommentCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [myReview, setMyReview] = useState<Review | null>(null);
  const [userReviewLoading, setUserReviewLoading] = useState(true);
  const [userReviewError, setUserReviewError] = useState<string | null>(null);
  const [editingReview, setEditingReview] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [stars, setStars] = useState(0);
  const [hover, setHover] = useState(0);
  const [comment, setComment] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setLoadError("تحتاج التقييمات والتعليقات إلى اتصال بالإنترنت.");
      setLoading(false);
      return;
    }
    try {
      const [reviewResult, ratingCountResult, commentCountResult] = await Promise.all([
        supabase
          .from("public_ratings")
          .select("id,rating,comment,author_name,created_at")
          .eq("shop_id", shopId)
          .order("created_at", { ascending: false })
          .limit(50),
        supabase
          .from("public_ratings")
          .select("id", { count: "exact", head: true })
          .eq("shop_id", shopId),
        supabase
          .from("public_ratings")
          .select("id", { count: "exact", head: true })
          .eq("shop_id", shopId)
          .not("comment", "is", null)
          .neq("comment", ""),
      ]);
      const error = reviewResult.error ?? ratingCountResult.error ?? commentCountResult.error;
      if (error) {
        console.error("[ShopReviews] Failed to load public ratings:", error.code);
        setLoadError("تعذّر تحميل التقييمات الآن. تحقق من اتصالك وحاول مجدداً.");
        return;
      }
      setLoadError(null);
      setReviews((reviewResult.data ?? []) as unknown as Review[]);
      setRatingCount(ratingCountResult.count ?? 0);
      setCommentCount(commentCountResult.count ?? 0);
    } catch (error) {
      console.error(
        "[ShopReviews] Failed to load public ratings:",
        error instanceof Error ? error.message : "unknown error",
      );
      setLoadError("تعذّر تحميل التقييمات الآن. تحقق من اتصالك وحاول مجدداً.");
    } finally {
      setLoading(false);
    }
  }, [shopId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    const apply = async (uid: string | null, meta?: Record<string, unknown>) => {
      if (cancelled) return;
      setUserId(uid);
      const name = (meta?.full_name as string) || (meta?.name as string) || "";
      setDisplayName(name);
      setMyReview(null);
      setUserReviewError(null);
      setEditingReview(false);
      setUserReviewLoading(true);
      if (!uid) {
        setStars(0);
        setComment("");
        setUserReviewLoading(false);
        return;
      }
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setStars(0);
        setComment("");
        setUserReviewLoading(false);
        return;
      }
      let review: Review | null;
      try {
        const { data, error } = await supabase
          .from("ratings")
          .select("id,rating,comment,author_name,created_at")
          .eq("shop_id", shopId)
          .eq("user_id", uid)
          .maybeSingle();
        if (error) throw error;
        review = data as Review | null;
      } catch (error) {
        if (cancelled) return;
        console.error(
          "[ShopReviews] Failed to load the user's review:",
          error instanceof Error ? error.message : "unknown error",
        );
        setUserReviewError("تعذّر التحقق من تقييمك السابق. أعد تحميل الصفحة وحاول مجدداً.");
        setUserReviewLoading(false);
        return;
      }
      if (cancelled) return;
      setMyReview(review);
      setStars(review?.rating ?? 0);
      setComment(review?.comment ?? "");
      if (review?.author_name) setDisplayName(review.author_name);
      setUserReviewLoading(false);
    };
    const loadCurrentUser = async () => {
      try {
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          const { data } = await supabase.auth.getSession();
          await apply(
            data.session?.user.id ?? null,
            data.session?.user.user_metadata as Record<string, unknown> | undefined,
          );
          return;
        }
        const { data, error } = await supabase.auth.getUser();
        if (error) throw error;
        await apply(
          data.user?.id ?? null,
          data.user?.user_metadata as Record<string, unknown> | undefined,
        );
      } catch (error) {
        if (cancelled) return;
        console.error(
          "[ShopReviews] Failed to identify the reviewer:",
          error instanceof Error ? error.message : "unknown error",
        );
        setUserReviewError("تعذّر التحقق من الحساب. أعد تحميل الصفحة وحاول مجدداً.");
        setUserReviewLoading(false);
      }
    };
    void loadCurrentUser();
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => {
      void apply(
        session?.user?.id ?? null,
        session?.user?.user_metadata as Record<string, unknown> | undefined,
      );
    });
    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [shopId]);

  const submit = async () => {
    if (preventOfflineAction()) return;
    if (!userId) return toast.error("سجّل الدخول لكتابة تعليق");
    if (stars < 1) return toast.error("اختر تقييماً بالنجوم أولاً");
    const text = comment.trim();
    if (text.length > 600) return toast.error("التعليق طويل جداً (600 حرف كحد أقصى)");
    setSaving(true);
    try {
      const { data, error } = await supabase
        .from("ratings")
        .upsert(
          {
            shop_id: shopId,
            user_id: userId,
            rating: stars,
            comment: text || null,
            author_name: displayName.trim() ? displayName.trim().slice(0, 60) : null,
          },
          { onConflict: "shop_id,user_id" },
        )
        .select("id,rating,comment,author_name,created_at")
        .single();
      if (error) {
        if (preventOfflineAction()) return;
        return toastFail(error);
      }
      setMyReview(data as Review);
      setEditingReview(false);
      toast.success(myReview ? "تم تحديث تقييمك" : "شكراً لك! تم نشر تقييمك");
      void load();
    } catch (error) {
      if (preventOfflineAction()) return;
      toastFail(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="mt-5 bg-card rounded-2xl border border-border shadow-soft p-5" id="reviews">
      <div className="flex items-center justify-between gap-3 mb-4">
        <h2 className="text-lg font-black text-foreground">💬 التعليقات والتقييمات</h2>
        <div
          className="flex flex-wrap justify-end gap-2 text-xs font-bold text-muted-foreground"
          aria-live="polite"
        >
          {!loadError && (
            <>
              {ratingCount > 0 && <span>{averageRating.toFixed(1)} ★</span>}
              <span>{ratingCount} تقييم</span>
              <span>{commentCount} تعليق</span>
            </>
          )}
        </div>
      </div>

      {userReviewLoading ? (
        <div
          className="space-y-3 rounded-xl border border-border bg-secondary/40 p-4"
          aria-busy="true"
        >
          <Skeleton className="h-4 w-2/5" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : userReviewError ? (
        <p
          className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
          role="alert"
        >
          {userReviewError}
        </p>
      ) : myReview && !editingReview ? (
        <div className="rounded-xl border border-border bg-secondary/40 p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-black text-foreground">تقييمك لهذا المحل</p>
            <Stars value={myReview.rating} />
          </div>
          {myReview.comment && (
            <p className="mt-2 text-sm text-foreground leading-relaxed whitespace-pre-line break-words">
              {myReview.comment}
            </p>
          )}
          <button
            type="button"
            onClick={() => setEditingReview(true)}
            className="mt-3 rounded-xl border border-border bg-card px-4 py-2 text-xs font-bold text-foreground hover:bg-accent"
          >
            تعديل تقييمك
          </button>
        </div>
      ) : (
        <div className="rounded-xl border border-border bg-secondary/40 p-4">
          <p className="text-sm font-black text-foreground mb-2">
            {myReview ? `تعديل تقييمك مع «${shopName}»` : `شاركنا تجربتك مع «${shopName}»`}
          </p>
          <div className="flex items-center gap-1 mb-3" onMouseLeave={() => setHover(0)}>
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                onMouseEnter={() => setHover(n)}
                onClick={() => setStars(n)}
                aria-label={`تقييم ${n} من 5`}
                className={`text-2xl leading-none transition-transform hover:scale-110 ${
                  n <= (hover || stars) ? "text-gold" : "text-muted-foreground/40"
                }`}
              >
                ★
              </button>
            ))}
            {stars > 0 && (
              <span className="text-xs font-bold text-muted-foreground ms-2">{stars}/5</span>
            )}
          </div>
          <input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            maxLength={60}
            placeholder="اسمك (اختياري)"
            className="w-full mb-2 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-gold/50"
          />
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            maxLength={600}
            rows={3}
            placeholder="اكتب تعليقك عن الخدمة والجودة والأسعار..."
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-gold/50 resize-y"
          />
          <div className="flex items-center justify-between mt-2">
            <span className="text-[11px] text-muted-foreground">{comment.length}/600</span>
            <button
              type="button"
              onClick={submit}
              disabled={saving}
              className="rounded-xl px-5 py-2.5 font-black text-sm bg-gold-gradient text-gold-foreground shadow-gold hover:opacity-95 disabled:opacity-60 transition-smooth"
            >
              {saving ? "جارٍ الحفظ..." : myReview ? "حفظ التعديلات" : "إرسال التقييم"}
            </button>
          </div>
          {myReview && (
            <button
              type="button"
              onClick={() => {
                setStars(myReview.rating);
                setComment(myReview.comment ?? "");
                setDisplayName(myReview.author_name ?? "");
                setEditingReview(false);
              }}
              className="mt-2 text-xs font-bold text-muted-foreground hover:text-foreground"
            >
              إلغاء التعديل
            </button>
          )}
          {!userId && (
            <p className="text-[11px] text-muted-foreground mt-2">
              🔒 سجّل الدخول أولاً لتتمكن من نشر تعليقك.
            </p>
          )}
        </div>
      )}

      {/* List */}
      <div className="mt-4">
        {loading ? (
          <ul className="space-y-3 py-4" aria-busy="true">
            {[0, 1, 2].map((item) => (
              <li key={item} className="flex items-start gap-3">
                <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-1/3" />
                  <Skeleton className="h-3 w-full" />
                </div>
              </li>
            ))}
          </ul>
        ) : loadError ? (
          <div className="space-y-3 py-4 text-center" role="alert">
            <p className="text-sm text-destructive">{loadError}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="rounded-lg bg-secondary px-4 py-2 text-xs font-bold text-foreground hover:bg-secondary/80"
            >
              إعادة المحاولة
            </button>
          </div>
        ) : reviews.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-4">
            لا توجد تعليقات بعد — كن أول من يشارك تجربته ✨
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {reviews.map((r) => (
              <li key={r.id} className="py-3 flex gap-3 items-start">
                <div className="w-9 h-9 shrink-0 rounded-full bg-gold/20 border border-gold/40 grid place-items-center text-sm font-black text-foreground">
                  {r.author_name?.trim()?.[0] ?? "م"}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-black text-foreground">
                      {r.author_name?.trim() || "مستخدم"}
                    </span>
                    <Stars value={r.rating} />
                    <span className="text-[11px] text-muted-foreground">
                      {timeAgo(r.created_at)}
                    </span>
                  </div>
                  {r.comment && (
                    <p className="text-sm text-foreground leading-relaxed mt-1 whitespace-pre-line break-words">
                      {r.comment}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
