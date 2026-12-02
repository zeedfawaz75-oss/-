import { ModalCloseButton } from "@/components/ModalCloseButton";
import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useServerFn } from "@tanstack/react-start";
import {
  checkExistingIdentity,
  registerWithPhone,
  requestPasswordReset,
} from "@/lib/password-reset.functions";
import { reportUnverifiedLoginFailure, isStrongPassword } from "@/lib/auth-security.functions";
import { toast } from "sonner";
import { SUPPORT_WHATSAPP } from "@/lib/support";
import {
  isValidYemeniPhone,
  legacyPhoneToEmail,
  normalizePhone,
  phoneToEmail,
} from "@/lib/phone-auth";
import { sendWaNotification } from "@/lib/wa-notify";
import { preventOfflineAction } from "@/lib/offline-actions";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [{ title: "تسجيل الدخول — دليل مأرب الشامل" }],
  }),
  component: AuthPage,
});

// رقم واتساب إدارة التطبيق (لطلبات استعادة كلمة المرور)
function isAlreadyRegisteredError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("already registered") ||
    m.includes("already been registered") ||
    m.includes("user with this email already exists") ||
    m.includes("email already") ||
    m.includes("duplicate") ||
    m.includes("already exists")
  );
}

function humanizeAuthError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("invalid login credentials")) return "رقم الجوال أو كلمة المرور غير صحيحة.";
  if (
    m.includes("rate limit") ||
    m.includes("too many requests") ||
    m.includes("over_email_send_rate_limit")
  )
    return "هناك محاولات كثيرة خلال وقت قصير. انتظر قليلاً ثم حاول مرة أخرى.";
  if (isAlreadyRegisteredError(m)) return "هذا الرقم مسجّل مسبقاً. الرجاء تسجيل الدخول.";
  if (m.includes("email not confirmed"))
    return "تعذّر تفعيل الحساب تلقائياً، الرجاء المحاولة مرة أخرى.";
  if (m.includes("password")) return "كلمة المرور يجب أن تكون 6 أحرف على الأقل.";
  if (m.includes("network") || m.includes("fetch") || m.includes("timeout"))
    return "تعذّر الاتصال بخدمة تسجيل الدخول. تحقق من الاتصال وحاول مجددًا.";
  return "حدث خطأ، الرجاء المحاولة مرة أخرى.";
}

function AuthPage() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [identityMethod, setIdentityMethod] = useState<"phone" | "email">("phone");
  const [showPw, setShowPw] = useState(false);
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [resetEmail, setResetEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [accountConfirmation, setAccountConfirmation] = useState<{
    identity: string;
    fullName: string;
  } | null>(null);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [resetPhone, setResetPhone] = useState("");
  const [resetName, setResetName] = useState("");

  const [resetLoading, setResetLoading] = useState(false);
  const resetLoadingRef = useRef(false);
  const [resetMsg, setResetMsg] = useState<string | null>(null);
  const [resetErr, setResetErr] = useState<string | null>(null);
  const runResetRequest = useServerFn(requestPasswordReset);
  const runIdentityCheck = useServerFn(checkExistingIdentity);
  const runPhoneRegistration = useServerFn(registerWithPhone);
  const reportLoginFailure = useServerFn(reportUnverifiedLoginFailure);

  const openAccountConfirmation = (identity: string, name: string) => {
    if (preventOfflineAction()) return;
    const identityLabel = identity.includes("@") ? "البريد الإلكتروني" : "رقم الجوال";
    const message =
      `الاسم: ${name}\n${identityLabel}: ${identity}\n` +
      "أرجو تأكيد استلام طلب إنشاء حسابي يدويًا.";
    if (!sendWaNotification(SUPPORT_WHATSAPP, "تأكيد إنشاء حساب جديد", message)) {
      toast.error("تعذّر فتح واتساب الإدارة.");
    }
  };

  const showAccountCreatedToast = (identity: string, name: string) => {
    toast.success("تم إنشاء الحساب وتسجيل الدخول ✅", {
      action: {
        label: "تأكيد عبر واتساب 💬",
        onClick: () => openAccountConfirmation(identity, name),
      },
    });
  };

  const sendResetLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (resetLoadingRef.current || preventOfflineAction()) return;
    setResetMsg(null);
    setResetErr(null);
    if (identityMethod === "email") {
      const email = resetEmail.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setResetErr("الرجاء إدخال بريد إلكتروني صحيح.");
        return;
      }
      setResetLoading(true);
      try {
        const { error } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/reset-password`,
        });
        if (error) throw error;
        setResetMsg("إذا كان البريد مرتبطاً بحساب، فستصلك رسالة تحتوي على رابط إعادة التعيين.");
        setResetEmail("");
      } catch {
        setResetErr("تعذّر إرسال طلب الاستعادة حالياً، حاول لاحقاً.");
      } finally {
        setResetLoading(false);
      }
      return;
    }

    const normalizedPhone = normalizePhone(resetPhone);
    if (!isValidYemeniPhone(normalizedPhone)) {
      setResetErr("الرجاء إدخال رقم الجوال المسجّل.");
      return;
    }
    if (resetName.trim().length < 2) {
      setResetErr("الرجاء إدخال الاسم الكامل المسجّل مع الرقم.");
      return;
    }
    resetLoadingRef.current = true;
    setResetLoading(true);
    try {
      const res = await runResetRequest({
        data: { phone: normalizedPhone, fullName: resetName.trim().slice(0, 100) },
      });
      void res;
      // نفس الرسالة دائماً حتى لا يكشف النظام وجود الحساب من عدمه
      setResetMsg(
        "✅ تم استلام طلبك — الحالة: قيد المراجعة لدى الإدارة.\nإذا تطابقت البيانات، يصل إشعار أمني إلى الإدارة وحسابك داخل التطبيق. التواصل عبر واتساب يدوي؛ استخدم الزر أدناه وسيتحقق المشرف قبل تعيين كلمة مرور جديدة.",
      );
      setResetName("");
    } catch {
      setResetErr("تعذّر إرسال الطلب حالياً، حاول لاحقاً.");
    } finally {
      resetLoadingRef.current = false;
      setResetLoading(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loadingRef.current || preventOfflineAction()) return;
    setError(null);
    setInfo(null);
    setAccountConfirmation(null);
    const identity = phone.trim();
    const isEmail = identityMethod === "email";
    const digits = identity.replace(/\D/g, "");
    if (isEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identity)) {
      setError("الرجاء إدخال بريد إلكتروني صحيح.");
      return;
    }
    if (
      !isEmail &&
      (!/^\+?[0-9()\s-]+$/.test(identity) ||
        digits.length < 8 ||
        !isValidYemeniPhone(normalizePhone(identity)))
    ) {
      setError("الرجاء إدخال رقم جوال صحيح");
      return;
    }
    if (mode === "signup" && fullName.trim().length < 2) {
      setError("الرجاء إدخال الاسم الكامل");
      return;
    }
    if (password.length < 6) {
      setError("كلمة المرور يجب أن تكون 6 أحرف على الأقل.");
      return;
    }
    if (mode === "signup" && !isStrongPassword(password)) {
      setError("كلمة المرور يجب أن تكون 12 حرفًا على الأقل وتشمل حروفًا وأرقامًا ورمزًا.");
      return;
    }
    loadingRef.current = true;
    setLoading(true);
    try {
      if (isEmail) {
        const email = identity.toLowerCase();
        if (mode === "signup") {
          const { data, error: signUpError } = await supabase.auth.signUp({
            email,
            password,
            options: {
              data: { full_name: fullName.trim() },
              emailRedirectTo: window.location.origin,
            },
          });
          if (signUpError) throw signUpError;
          if (!data.session) {
            setInfo("تم إنشاء الحساب. تحقق من بريدك لتأكيده، ثم سجّل الدخول.");
            setAccountConfirmation({ identity: email, fullName: fullName.trim() });
            setMode("signin");
            return;
          }
          showAccountCreatedToast(email, fullName.trim());
          navigate({ to: "/" });
          return;
        }

        const { error: signInError } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (signInError) {
          void reportLoginFailure({ data: {} }).catch(() => undefined);
          throw signInError;
        }
        toast.success("تم تسجيل الدخول ✅");
        navigate({ to: "/" });
        return;
      }

      const normalizedPhone = normalizePhone(phone);
      const identifier = phoneToEmail(normalizedPhone);
      const legacy = legacyPhoneToEmail(normalizedPhone);

      const trySignIn = async () => {
        const currentResult = await supabase.auth.signInWithPassword({
          email: identifier,
          password,
        });
        if (!currentResult.error) return currentResult;
        return supabase.auth.signInWithPassword({ email: legacy, password });
      };

      if (mode === "signup") {
        const existing = await runIdentityCheck({
          data: { phone: normalizedPhone, fullName: fullName.trim() },
        });
        if (existing?.exists) {
          if (!existing.nameMatches) {
            setError("تعذّر إكمال إنشاء الحساب بالبيانات المدخلة. تحقق من بياناتك أو سجّل الدخول.");
            return;
          }
          const signInRes = await trySignIn();
          if (!signInRes.error) {
            toast.success("هذا الحساب موجود، تم تسجيل الدخول ✅");
            navigate({ to: "/" });
            return;
          }
          setError("تعذّر تسجيل الدخول بهذه البيانات. تحقق من كلمة المرور أو اطلب استعادة الحساب.");
          void reportLoginFailure({ data: {} }).catch(() => undefined);
          return;
        }

        const registration = await runPhoneRegistration({
          data: { phone: normalizedPhone, fullName: fullName.trim(), password },
        });
        if (!registration.created) {
          if (!registration.nameMatches) {
            setError("تعذّر إكمال إنشاء الحساب بالبيانات المدخلة. تحقق من بياناتك أو سجّل الدخول.");
            return;
          }
          const signInRes = await trySignIn();
          if (!signInRes.error) {
            toast.success("هذا الحساب موجود، تم تسجيل الدخول ✅");
            navigate({ to: "/" });
            return;
          }
          setError("تعذّر تسجيل الدخول بهذه البيانات. تحقق من كلمة المرور أو اطلب استعادة الحساب.");
          void reportLoginFailure({ data: {} }).catch(() => undefined);
          return;
        }

        const signInRes = await trySignIn();
        if (signInRes.error) {
          void reportLoginFailure({ data: {} }).catch(() => undefined);
          setInfo("تم إنشاء الحساب بنجاح. يمكنك الآن تسجيل الدخول برقم جوالك.");
          setAccountConfirmation({ identity: normalizedPhone, fullName: fullName.trim() });
          setMode("signin");
        } else {
          showAccountCreatedToast(normalizedPhone, fullName.trim());
          navigate({ to: "/" });
        }
      } else {
        const { error: siErr } = await trySignIn();
        if (siErr) {
          void reportLoginFailure({ data: {} }).catch(() => undefined);
          throw siErr;
        }
        toast.success("تم تسجيل الدخول ✅");
        navigate({ to: "/" });
      }
    } catch (err) {
      setError(humanizeAuthError(err instanceof Error ? err.message : ""));
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  };

  const forgotWaLink = `https://wa.me/${SUPPORT_WHATSAPP}?text=${encodeURIComponent(
    `مرحباً إدارة دليل مأرب،\nنسيت كلمة المرور لحسابي. رقم الجوال: ${phone || "(يرجى ذكره)"}\nأرجو المساعدة في إعادة تعيينها.`,
  )}`;

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-card rounded-2xl shadow-elegant overflow-hidden">
        <div className="bg-hero text-primary-foreground p-6 text-center">
          <div className="text-4xl mb-2">🕌</div>
          <h1 className="text-2xl font-black">دليل مأرب الشامل</h1>
          <p className="text-sm opacity-85 mt-1">
            {mode === "signin" ? "تسجيل الدخول" : "إنشاء حساب جديد"}
          </p>
        </div>

        <form onSubmit={submit} className="p-6 space-y-4">
          <div className="grid grid-cols-2 gap-2 rounded-xl bg-secondary/60 p-1">
            <button
              type="button"
              disabled={loading}
              aria-pressed={identityMethod === "phone"}
              onClick={() => setIdentityMethod("phone")}
              className={`rounded-lg py-2 text-sm font-bold transition-smooth ${
                identityMethod === "phone"
                  ? "bg-card text-foreground shadow-sm"
                  : "text-muted-foreground"
              }`}
            >
              رقم الجوال
            </button>
            <button
              type="button"
              disabled={loading}
              aria-pressed={identityMethod === "email"}
              onClick={() => setIdentityMethod("email")}
              className={`rounded-lg py-2 text-sm font-bold transition-smooth ${
                identityMethod === "email"
                  ? "bg-card text-foreground shadow-sm"
                  : "text-muted-foreground"
              }`}
            >
              البريد الإلكتروني
            </button>
          </div>

          {mode === "signup" && (
            <div>
              <label className="block text-xs font-bold text-muted-foreground mb-1">
                الاسم الكامل
              </label>
              <input
                type="text"
                aria-label="الاسم الكامل"
                aria-invalid={!!error && error.includes("الاسم")}
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="مثال: محمد أحمد الشعيبي"
                className="w-full bg-background border border-border rounded-xl p-2.5 text-sm"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-muted-foreground mb-1">
              {identityMethod === "email" ? "البريد الإلكتروني" : "رقم الجوال (يمني)"}
            </label>
            <div className="flex gap-2" dir="ltr">
              {identityMethod === "phone" && (
                <span className="bg-secondary border border-border rounded-xl px-3 grid place-items-center text-sm font-bold text-foreground">
                  +967
                </span>
              )}
              <input
                type={identityMethod === "email" ? "email" : "tel"}
                dir="ltr"
                aria-label={identityMethod === "email" ? "البريد الإلكتروني" : "رقم الجوال"}
                aria-invalid={
                  !!error &&
                  (identityMethod === "email"
                    ? error.includes("البريد")
                    : error.includes("رقم الجوال"))
                }
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder={identityMethod === "email" ? "name@example.com" : "7XXXXXXXX"}
                inputMode={identityMethod === "email" ? "email" : "numeric"}
                autoComplete={identityMethod === "email" ? "email" : "tel"}
                className="flex-1 bg-background border border-border rounded-xl p-2.5 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-muted-foreground mb-1">
              كلمة المرور
            </label>
            <div className="relative">
              <input
                type={showPw ? "text" : "password"}
                aria-label="كلمة المرور"
                aria-invalid={!!error && error.includes("كلمة المرور")}
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                dir="ltr"
                className="w-full bg-background border border-border rounded-xl p-2.5 pl-10 text-sm"
              />
              <button
                type="button"
                onClick={() => setShowPw((v) => !v)}
                aria-label={showPw ? "إخفاء كلمة المرور" : "إظهار كلمة المرور"}
                className="absolute left-2 top-1/2 -translate-y-1/2 w-7 h-7 grid place-items-center text-base"
              >
                {showPw ? "🙈" : "👁️"}
              </button>
            </div>
            {mode === "signin" && (
              <button
                type="button"
                onClick={() => setForgotOpen(true)}
                className="mt-2 text-xs text-primary font-bold hover:underline"
              >
                هل نسيت كلمة المرور؟
              </button>
            )}
          </div>

          {error && (
            <p
              role="alert"
              aria-live="polite"
              className="text-sm text-emergency bg-emergency/10 border border-emergency/30 rounded-xl p-2"
            >
              {error}
            </p>
          )}
          {info && (
            <p
              role="status"
              aria-live="polite"
              className="text-sm text-primary bg-primary/10 border border-primary/30 rounded-xl p-2"
            >
              {info}
            </p>
          )}
          {accountConfirmation && (
            <button
              type="button"
              onClick={() =>
                openAccountConfirmation(accountConfirmation.identity, accountConfirmation.fullName)
              }
              className="w-full rounded-xl border border-[#25D366]/40 bg-[#25D366]/10 px-4 py-2.5 text-sm font-bold text-foreground hover:bg-[#25D366]/15"
            >
              💬 فتح واتساب لتأكيد الحساب يدويًا
            </button>
          )}

          <button
            type="submit"
            disabled={loading}
            aria-busy={loading}
            onClick={(event) => {
              if (preventOfflineAction()) event.preventDefault();
            }}
            className="w-full bg-gold-gradient text-gold-foreground rounded-xl py-3 font-bold shadow-gold disabled:opacity-50"
          >
            {loading ? "جارٍ التحقق..." : mode === "signin" ? "دخول" : "إنشاء حساب"}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => setMode(mode === "signin" ? "signup" : "signin")}
            className="w-full text-sm text-primary font-bold"
          >
            {mode === "signin" ? "ليس لديك حساب؟ إنشاء حساب" : "لديك حساب؟ تسجيل الدخول"}
          </button>

          <button
            type="button"
            onClick={() => navigate({ to: "/" })}
            className="w-full bg-secondary border border-border text-foreground rounded-xl py-2.5 font-bold text-sm hover:bg-accent transition-smooth"
          >
            ⏭️ تخطي وتصفح الدليل
          </button>

          <Link to="/" className="block text-center text-xs text-muted-foreground">
            ← الرجوع للرئيسية
          </Link>
        </form>
      </div>

      {/* استعادة كلمة المرور — نافذة مخصّصة (بدون prompts) */}
      {forgotOpen && (
        <div
          className="fixed inset-0 z-[120] grid place-items-center bg-black/50 backdrop-blur-sm p-4 overflow-y-auto overscroll-contain"
          onClick={() => setForgotOpen(false)}
        >
          <div
            className="w-full max-w-sm bg-card text-foreground rounded-2xl shadow-elegant overflow-hidden animate-fade-in-up max-h-[92dvh] overflow-y-auto overscroll-contain"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-hero text-primary-foreground p-4 text-center relative">
              <div className="absolute top-2 left-2">
                <ModalCloseButton onClose={() => setForgotOpen(false)} />
              </div>
              <div className="text-3xl mb-1">🔑</div>
              <h3 className="font-black">استعادة كلمة المرور</h3>
            </div>
            <div className="p-5 space-y-3 text-sm">
              <form onSubmit={sendResetLink} className="space-y-2">
                {identityMethod === "email" ? (
                  <>
                    <label className="block text-xs font-bold text-muted-foreground">
                      البريد الإلكتروني المسجّل
                    </label>
                    <input
                      type="email"
                      aria-label="البريد الإلكتروني المسجّل"
                      aria-invalid={!!resetErr && resetErr.includes("بريد")}
                      required
                      value={resetEmail}
                      onChange={(e) => setResetEmail(e.target.value)}
                      placeholder="name@example.com"
                      dir="ltr"
                      className="w-full bg-background border border-border rounded-xl p-2.5 text-sm"
                    />
                  </>
                ) : (
                  <>
                    <label className="block text-xs font-bold text-muted-foreground">
                      رقم الجوال المسجّل
                    </label>
                    <div className="flex gap-2" dir="ltr">
                      <span className="bg-secondary border border-border rounded-xl px-3 grid place-items-center text-sm font-bold text-foreground">
                        +967
                      </span>
                      <input
                        type="tel"
                        dir="ltr"
                        aria-label="رقم الجوال المسجّل"
                        aria-invalid={!!resetErr && resetErr.includes("رقم")}
                        inputMode="numeric"
                        value={resetPhone}
                        onChange={(e) => setResetPhone(e.target.value)}
                        placeholder="7XXXXXXXX"
                        className="flex-1 bg-background border border-border rounded-xl p-2.5 text-sm"
                      />
                    </div>
                    <label className="block text-xs font-bold text-muted-foreground">
                      الاسم الكامل المسجّل
                    </label>
                    <input
                      type="text"
                      aria-label="الاسم الكامل المسجّل"
                      aria-invalid={!!resetErr && resetErr.includes("الاسم")}
                      value={resetName}
                      maxLength={100}
                      onChange={(e) => setResetName(e.target.value)}
                      placeholder="اكتب اسمك الكامل كما هو مسجّل"
                      className="w-full bg-background border border-border rounded-xl p-2.5 text-sm"
                    />
                  </>
                )}
                <button
                  type="submit"
                  disabled={resetLoading}
                  aria-busy={resetLoading}
                  onClick={(event) => {
                    if (preventOfflineAction()) event.preventDefault();
                  }}
                  className="w-full bg-gold-gradient text-gold-foreground rounded-xl py-2.5 font-bold shadow-gold disabled:opacity-50"
                >
                  {resetLoading
                    ? "..."
                    : identityMethod === "email"
                      ? "إرسال رابط إعادة التعيين"
                      : "📨 إرسال طلب الاستعادة للإدارة"}
                </button>
              </form>
              {resetMsg && (
                <p className="text-xs text-primary bg-primary/10 border border-primary/30 rounded-xl p-2 leading-relaxed whitespace-pre-line">
                  {resetMsg}
                </p>
              )}
              {resetErr && (
                <p
                  role="alert"
                  aria-live="polite"
                  className="text-xs text-emergency bg-emergency/10 border border-emergency/30 rounded-xl p-2 leading-relaxed"
                >
                  {resetErr}
                </p>
              )}
              <p className="text-xs text-muted-foreground leading-relaxed">
                {identityMethod === "email"
                  ? "إذا كان البريد مرتبطاً بحساب، فستصلك رسالة آمنة لإعادة تعيين كلمة المرور."
                  : "للأمان: لا يمكن تعيين كلمة مرور جديدة مباشرة من هنا. بعد تطابق رقم الجوال مع الاسم الكامل يُرسَل طلبك إلى الإدارة، ويتواصل معك المشرف عبر واتساب للتحقق من هويتك قبل تعيين كلمة المرور الجديدة."}
              </p>
              {identityMethod === "phone" && (
                <a
                  href={forgotWaLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => {
                    if (preventOfflineAction()) event.preventDefault();
                  }}
                  className="block w-full text-center bg-[#25D366] text-white rounded-xl py-2.5 font-bold shadow-soft"
                >
                  💬 فتح واتساب الإدارة
                </a>
              )}
              <button
                type="button"
                onClick={() => setForgotOpen(false)}
                className="block w-full text-center bg-secondary border border-border rounded-xl py-2 font-bold text-xs"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
