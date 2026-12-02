import { ModalCloseButton } from "@/components/ModalCloseButton";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { toastFail } from "@/lib/toast-ar";
import { supabase } from "@/integrations/supabase/client";
import {
  ensureBundledCategoriesPersisted,
  useCategories,
  subRowId,
  type CategoryRow,
} from "@/hooks/useCategories";
import { Skeleton } from "@/components/ui/skeleton";
import { preventOfflineAction } from "@/lib/offline-actions";

interface DraftSubsection {
  key: string;
  title: string;
  description: string;
}

interface FormState {
  id: string;
  parent_id: string | null;
  title: string;
  description: string;
  sort_order: number;
  is_hidden: boolean;
  isNew: boolean;
  image_url: string | null;
  newSubsections: DraftSubsection[];
}

const emptyForm = (parent: string | null): FormState => ({
  id: "",
  parent_id: parent,
  title: "",
  description: "",
  sort_order: 0,
  is_hidden: false,
  isNew: true,
  image_url: null,
  newSubsections: parent ? [] : [{ key: crypto.randomUUID(), title: "", description: "" }],
});

const MAX_SOURCE_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_COMPRESSED_IMAGE_BYTES = 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function safePreviewUrl(value: string | null | undefined): string | null {
  if (!value || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" || url.protocol === "blob:"
      ? value
      : null;
  } catch {
    return null;
  }
}

const slugify = (v: string) =>
  v
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u0621-\u064A]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);

function subsectionId(row: CategoryRow): string {
  return row.parent_id && row.id.startsWith(`${row.parent_id}:`)
    ? row.id.slice(row.parent_id.length + 1)
    : row.id;
}

function uniqueId(base: string, rows: CategoryRow[]): string {
  if (!rows.some((row) => row.id === base)) return base;
  return `${base}-${crypto.randomUUID().slice(0, 8)}`;
}

async function compressCategoryImage(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width * bitmap.height > 40_000_000) {
      throw new Error("أبعاد الصورة كبيرة جدًا.");
    }
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("تعذّر تجهيز الصورة للضغط.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", 0.78),
    );
    if (!blob) throw new Error("تعذّر ضغط الصورة.");
    if (blob.size > MAX_COMPRESSED_IMAGE_BYTES) {
      throw new Error("حجم الصورة بعد الضغط يتجاوز الحد المسموح (1 ميغابايت).");
    }
    return new File([blob], "sector.webp", { type: "image/webp", lastModified: Date.now() });
  } finally {
    bitmap.close();
  }
}

export function CategoriesManager() {
  const { rows, loading, reload, usingBundledRows, loadError } = useCategories();
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CategoryRow | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewObjectUrlRef = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (previewObjectUrlRef.current) URL.revokeObjectURL(previewObjectUrlRef.current);
    },
    [],
  );

  const parents = rows.filter((r) => !r.parent_id);
  const childrenOf = (id: string) => rows.filter((r) => r.parent_id === id);

  const releasePreviewObjectUrl = () => {
    if (previewObjectUrlRef.current) URL.revokeObjectURL(previewObjectUrlRef.current);
    previewObjectUrlRef.current = null;
  };

  const openForm = (nextForm: FormState) => {
    releasePreviewObjectUrl();
    setForm(nextForm);
    setPreviewUrl(nextForm.image_url);
  };

  const closeForm = () => {
    releasePreviewObjectUrl();
    setPreviewUrl(null);
    setForm(null);
  };

  const updateForm = (patch: Partial<FormState>) =>
    setForm((current) => (current ? { ...current, ...patch } : current));

  const addDraftSubsection = () =>
    setForm((current) =>
      current
        ? {
            ...current,
            newSubsections: [
              ...current.newSubsections,
              { key: crypto.randomUUID(), title: "", description: "" },
            ],
          }
        : current,
    );

  const updateDraftSubsection = (key: string, patch: Partial<DraftSubsection>) =>
    setForm((current) =>
      current
        ? {
            ...current,
            newSubsections: current.newSubsections.map((subsection) =>
              subsection.key === key ? { ...subsection, ...patch } : subsection,
            ),
          }
        : current,
    );

  const removeDraftSubsection = (key: string) =>
    setForm((current) =>
      current
        ? {
            ...current,
            newSubsections: current.newSubsections.filter((subsection) => subsection.key !== key),
          }
        : current,
    );

  const startEdit = (row: CategoryRow) => {
    openForm({
      id: row.id,
      parent_id: row.parent_id,
      title: row.title,
      description: row.description ?? "",
      sort_order: row.sort_order,
      is_hidden: row.is_hidden,
      isNew: false,
      image_url: row.image_url ?? null,
      newSubsections: [],
    });
  };

  const uploadImage = async (file: File) => {
    if (preventOfflineAction()) return;
    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      toast.error("اختر صورة بصيغة JPG أو PNG أو WebP فقط.");
      return;
    }
    if (file.size === 0 || file.size > MAX_SOURCE_IMAGE_BYTES) {
      toast.error("يجب ألا يتجاوز حجم الصورة الأصلية 8 ميغابايت.");
      return;
    }

    setUploading(true);
    try {
      const compressed = await compressCategoryImage(file);
      releasePreviewObjectUrl();
      const objectUrl = URL.createObjectURL(compressed);
      previewObjectUrlRef.current = objectUrl;
      setPreviewUrl(objectUrl);
      const path = `sectors/${crypto.randomUUID()}.webp`;
      const { error } = await supabase.storage.from("category-images").upload(path, compressed, {
        cacheControl: "31536000",
        contentType: "image/webp",
        upsert: false,
      });
      if (error) throw new Error(error.message);
      const { data } = supabase.storage.from("category-images").getPublicUrl(path);
      updateForm({ image_url: data.publicUrl });
      toast.success("تم ضغط ورفع صورة القطاع ✓");
    } catch (error) {
      releasePreviewObjectUrl();
      setPreviewUrl(form?.image_url ?? null);
      toastFail(error, "تعذّر تجهيز صورة القطاع");
    } finally {
      setUploading(false);
    }
  };

  const save = async () => {
    if (!form || saving || uploading || preventOfflineAction()) return;
    if (form.title.trim().length < 2) {
      toast.error(form.parent_id ? "عنوان القسم قصير جدًا." : "عنوان القطاع قصير جدًا.");
      return;
    }
    const newSubsections = form.newSubsections.map((subsection) => ({
      ...subsection,
      title: subsection.title.trim(),
      description: subsection.description.trim(),
    }));
    if (!form.parent_id && form.isNew && (!form.image_url || !safePreviewUrl(form.image_url))) {
      toast.error("صورة القطاع إلزامية. اختر صورة صالحة وارفعها قبل الحفظ.");
      return;
    }
    if (
      !form.parent_id &&
      form.isNew &&
      (newSubsections.length === 0 ||
        newSubsections.some((subsection) => subsection.title.length < 2))
    ) {
      toast.error("أدخل عنوانًا صالحًا لكل قسم، مع إضافة قسم واحد على الأقل.");
      return;
    }
    if (form.isNew) {
      const normalizeTitle = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
      const duplicateSector =
        !form.parent_id &&
        parents.some((parent) => normalizeTitle(parent.title) === normalizeTitle(form.title));
      const duplicateSubsection =
        !!form.parent_id &&
        childrenOf(form.parent_id).some(
          (child) => normalizeTitle(child.title) === normalizeTitle(form.title),
        );
      const draftTitles = newSubsections.map((subsection) => normalizeTitle(subsection.title));
      const duplicateDraftSubsections = new Set(draftTitles).size !== draftTitles.length;
      if (duplicateSector || duplicateSubsection || duplicateDraftSubsections) {
        toast.error("يوجد قطاع أو قسم بالعنوان نفسه. اختر عنوانًا مختلفًا.");
        return;
      }
    }

    setSaving(true);
    try {
      const persistedRows = await ensureBundledCategoriesPersisted();
      if (form.isNew) {
        const baseSlug = slugify(form.title) || `sector-${Date.now()}`;
        const id = form.parent_id
          ? uniqueId(subRowId(form.parent_id, baseSlug), persistedRows)
          : uniqueId(baseSlug, persistedRows);
        const newRows: CategoryRow[] = [];

        if (form.parent_id) {
          newRows.push({
            id,
            parent_id: form.parent_id,
            title: form.title.trim(),
            icon: null,
            description: form.description.trim() || null,
            keywords: [],
            sort_order: persistedRows.filter((row) => row.parent_id === form.parent_id).length,
            is_hidden: false,
          });
        } else {
          newRows.push({
            id,
            parent_id: null,
            title: form.title.trim(),
            image_url: form.image_url,
            icon: null,
            description: form.description.trim() || null,
            keywords: [],
            sort_order: Number(form.sort_order) || 0,
            is_hidden: form.is_hidden,
          });

          for (const [index, subsection] of newSubsections.entries()) {
            const subsectionSlug = slugify(subsection.title) || `sub-${Date.now()}-${index}`;
            const subsectionId = uniqueId(subRowId(id, subsectionSlug), [
              ...persistedRows,
              ...newRows,
            ]);
            newRows.push({
              id: subsectionId,
              parent_id: id,
              title: subsection.title,
              icon: null,
              description: subsection.description || null,
              keywords: [],
              sort_order: index,
              is_hidden: false,
            });
          }
        }

        const { error } = await supabase.from("categories").insert(newRows);
        if (error) throw new Error(error.message);
        toast.success(form.parent_id ? "تمت إضافة القسم ✓" : "تمت إضافة القطاع وأقسامه ✓");
      } else {
        const payload = {
          parent_id: form.parent_id,
          title: form.title.trim(),
          description: form.description.trim() || null,
          sort_order: Number(form.sort_order) || 0,
          is_hidden: form.parent_id ? false : form.is_hidden,
          ...(form.image_url ? { image_url: form.image_url } : {}),
        };
        const { data, error } = await supabase
          .from("categories")
          .update(payload)
          .eq("id", form.id)
          .select("id")
          .maybeSingle();
        if (error) throw new Error(error.message);
        if (!data)
          throw new Error("لم يعد هذا القطاع أو القسم موجودًا. حدّث القائمة ثم حاول مجددًا.");
        toast.success("تم حفظ التعديلات ✓");
      }
      closeForm();
      await reload();
    } catch (e) {
      toastFail(e, "تعذّر الحفظ");
    } finally {
      setSaving(false);
    }
  };

  const requestRemove = (row: CategoryRow) => {
    if (preventOfflineAction()) return;
    setDeleteTarget(row);
  };

  const confirmRemove = async () => {
    if (!deleteTarget || deleting || preventOfflineAction()) return;
    setDeleting(true);
    try {
      let hasLinkedShops = false;
      if (!deleteTarget.parent_id) {
        const { count: sectorCount, error: sectorError } = await supabase
          .from("shops")
          .select("id", { count: "exact", head: true })
          .eq("sector_id", deleteTarget.id);
        if (sectorError) throw new Error(sectorError.message);
        hasLinkedShops = (sectorCount ?? 0) > 0;
        const childIds = childrenOf(deleteTarget.id).flatMap((child) => [
          child.id,
          subsectionId(child),
        ]);
        if (childIds.length > 0) {
          const { count, error } = await supabase
            .from("shops")
            .select("id", { count: "exact", head: true })
            .eq("sector_id", deleteTarget.id)
            .in("subsection_id", [...new Set(childIds)]);
          if (error) throw new Error(error.message);
          hasLinkedShops = hasLinkedShops || (count ?? 0) > 0;
        }
      } else {
        const childIds = [...new Set([deleteTarget.id, subsectionId(deleteTarget)])];
        const { count, error } = await supabase
          .from("shops")
          .select("id", { count: "exact", head: true })
          .eq("sector_id", deleteTarget.parent_id)
          .in("subsection_id", childIds);
        if (error) throw new Error(error.message);
        hasLinkedShops = (count ?? 0) > 0;
      }

      if (hasLinkedShops) {
        toast.error(
          `لا يمكن حذف هذا ${deleteTarget.parent_id ? "القسم" : "القطاع"} لوجود محلات مرتبطة به.`,
        );
        return;
      }
      if (!deleteTarget.parent_id && parents.length === 1) {
        toast.error("يجب الإبقاء على قطاع واحد على الأقل في الدليل.");
        return;
      }

      await ensureBundledCategoriesPersisted();
      const { data, error } = await supabase
        .from("categories")
        .delete()
        .eq("id", deleteTarget.id)
        .select("id")
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data)
        throw new Error("لم يعد هذا القطاع أو القسم موجودًا. حدّث القائمة ثم حاول مجددًا.");
      toast.success(deleteTarget.parent_id ? "تم حذف القسم ✓" : "تم حذف القطاع وأقسامه ✓");
      setDeleteTarget(null);
      await reload();
    } catch (error) {
      toastFail(error, "تعذّر الحذف");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-xs text-muted-foreground">
          التعديلات تظهر مباشرة في الصفحة الرئيسية للتطبيق.
        </p>
        <button
          type="button"
          onClick={() => openForm(emptyForm(null))}
          className="bg-primary text-primary-foreground rounded-xl px-3 py-1.5 text-sm font-bold"
        >
          + قطاع جديد
        </button>
      </div>

      {usingBundledRows && !loading && (
        <p
          role="status"
          className="rounded-xl border border-primary/20 bg-primary/5 p-3 text-xs leading-5 text-muted-foreground"
        >
          {loadError
            ? "تعذّر تحميل القطاعات من قاعدة البيانات؛ المعروض نسخة التصفح المضمّنة. أعد الاتصال لتطبيق أي تعديل."
            : "جدول القطاعات فارغ حاليًا؛ المعروض هو نفس دليل الصفحة الرئيسية. سيُحفظ هذا الأساس بمعرّفاته الحالية عند أول إجراء إداري، دون تكرار أو تغيير ربط المحلات."}
        </p>
      )}

      {loading && (
        <div className="space-y-2" aria-busy="true">
          <Skeleton className="h-12 w-full rounded-xl" />
          <Skeleton className="h-12 w-full rounded-xl" />
        </div>
      )}

      <div className="grid gap-3">
        {parents.length === 0 && !loading && (
          <p className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            لا توجد قطاعات بعد. أضف أول قطاع لبدء تنظيم الأقسام.
          </p>
        )}
        {parents.map((parent) => {
          const children = childrenOf(parent.id);
          return (
            <article
              key={parent.id}
              className="overflow-hidden rounded-xl border border-border bg-card shadow-soft"
            >
              <div className="grid gap-3 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                <div className="flex min-w-0 items-start gap-3">
                  {safePreviewUrl(parent.image_url) && (
                    <img
                      src={safePreviewUrl(parent.image_url) ?? undefined}
                      alt=""
                      loading="lazy"
                      className="h-12 w-16 shrink-0 rounded-lg border border-border object-cover"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <h3 className="min-w-0 max-w-full text-sm font-black leading-snug sm:text-base">
                        {parent.title}
                      </h3>
                      {parent.is_hidden && (
                        <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                          مخفي من الرئيسية
                        </span>
                      )}
                      <span className="text-xs text-muted-foreground">{children.length} قسم</span>
                    </div>
                    {parent.description && (
                      <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">
                        {parent.description}
                      </p>
                    )}
                    {parent.keywords.length > 0 && (
                      <details className="mt-1 text-xs text-muted-foreground">
                        <summary className="w-fit cursor-pointer select-none rounded-md px-1 py-0.5 hover:bg-secondary">
                          كلمات البحث ({parent.keywords.length})
                        </summary>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {parent.keywords.map((keyword, index) => (
                            <span
                              key={`${parent.id}-keyword-${index}`}
                              className="rounded-full bg-secondary px-2 py-0.5"
                            >
                              {keyword}
                            </span>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-1.5 sm:flex sm:flex-wrap sm:justify-end">
                  <button
                    type="button"
                    onClick={() => startEdit(parent)}
                    className="whitespace-nowrap rounded-lg border border-border bg-secondary px-2 py-1.5 text-[11px] font-bold sm:px-2.5 sm:text-xs"
                  >
                    تعديل القطاع
                  </button>
                  <button
                    type="button"
                    onClick={() => openForm(emptyForm(parent.id))}
                    className="whitespace-nowrap rounded-lg border border-border bg-secondary px-2 py-1.5 text-[11px] font-bold sm:px-2.5 sm:text-xs"
                  >
                    + قسم جديد
                  </button>
                  <button
                    type="button"
                    onClick={() => requestRemove(parent)}
                    className="whitespace-nowrap rounded-lg bg-emergency px-2 py-1.5 text-[11px] font-bold text-emergency-foreground sm:px-2.5 sm:text-xs"
                  >
                    حذف القطاع
                  </button>
                </div>
              </div>

              {children.length > 0 ? (
                <details className="border-t border-border bg-secondary/20">
                  <summary className="flex cursor-pointer select-none items-center justify-between gap-2 px-3 py-2 text-xs font-bold text-foreground hover:bg-secondary/40 sm:px-4">
                    <span>عرض الأقسام الفرعية ({children.length})</span>
                    <span aria-hidden="true" className="text-muted-foreground">
                      ▾
                    </span>
                  </summary>
                  <ul className="divide-y divide-border border-t border-border">
                    {children.map((child) => (
                      <li
                        key={child.id}
                        className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-2 sm:px-4"
                      >
                        <div className="min-w-0">
                          <span className="block truncate text-sm font-bold">{child.title}</span>
                          {child.description && (
                            <span className="mt-0.5 block line-clamp-1 text-xs text-muted-foreground">
                              {child.description}
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() => startEdit(child)}
                            className="whitespace-nowrap rounded-lg border border-border bg-card px-2.5 py-1 text-xs font-bold"
                          >
                            تعديل
                          </button>
                          <button
                            type="button"
                            onClick={() => requestRemove(child)}
                            className="whitespace-nowrap rounded-lg bg-emergency px-2.5 py-1 text-xs font-bold text-emergency-foreground"
                          >
                            حذف
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : (
                <p className="border-t border-border bg-secondary/20 px-3 py-2 text-xs text-muted-foreground">
                  لا توجد أقسام فرعية ضمن هذا القطاع.
                </p>
              )}
            </article>
          );
        })}
      </div>

      {form && (
        <div
          className="fixed inset-0 z-[120] grid place-items-center bg-black/50 backdrop-blur-sm p-4 overflow-y-auto overscroll-contain"
          onClick={() => {
            if (!saving && !uploading) closeForm();
          }}
        >
          <div
            dir="rtl"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl space-y-4 overflow-y-auto overscroll-contain rounded-2xl bg-card p-5 text-foreground shadow-elegant max-h-[92dvh]"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-black">
                {form.isNew
                  ? form.parent_id
                    ? "قسم جديد"
                    : "قطاع جديد"
                  : form.parent_id
                    ? "تعديل القسم"
                    : "تعديل القطاع"}
              </h3>
              <ModalCloseButton
                onClose={() => {
                  if (!saving && !uploading) closeForm();
                }}
              />
            </div>
            <label className="block text-xs font-bold">
              {form.parent_id ? "عنوان القسم" : "عنوان القطاع"}
              <input
                value={form.title}
                onChange={(event) => updateForm({ title: event.target.value })}
                required
                minLength={2}
                maxLength={100}
                className="mt-1 w-full bg-background border border-border rounded-xl px-3 py-2 text-sm font-normal"
              />
            </label>
            <label className="block text-xs font-bold">
              تفاصيل القطاع / القسم
              <textarea
                value={form.description}
                onChange={(event) => updateForm({ description: event.target.value })}
                rows={3}
                maxLength={1000}
                className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm font-normal"
              />
            </label>

            {!form.parent_id && (
              <>
                <div className="space-y-2">
                  <span className="block text-xs font-bold">
                    صورة خلفية القطاع {form.isNew ? "*" : ""}
                  </span>
                  <div className="relative h-36 overflow-hidden rounded-xl border border-border bg-hero sm:h-44">
                    {safePreviewUrl(previewUrl) && (
                      <img
                        src={safePreviewUrl(previewUrl) ?? undefined}
                        alt="معاينة صورة القطاع"
                        className="absolute inset-0 h-full w-full object-cover"
                      />
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/25 to-black/10" />
                    <div className="absolute inset-x-0 bottom-0 p-4 text-white">
                      <span className="rounded-full bg-white/90 px-2.5 py-1 text-[10px] font-black text-foreground">
                        {form.isNew
                          ? form.newSubsections.filter((subsection) => subsection.title.trim())
                              .length
                          : childrenOf(form.id).length}{" "}
                        قسم
                      </span>
                      <h4 className="mt-2 font-black">{form.title || "عنوان القطاع"}</h4>
                      <p className="line-clamp-1 text-xs text-white/90">
                        {form.description ||
                          (form.isNew
                            ? form.newSubsections
                                .map((subsection) => subsection.title.trim())
                                .filter(Boolean)
                                .slice(0, 3)
                                .join(" • ")
                            : childrenOf(form.id)
                                .slice(0, 3)
                                .map((child) => child.title)
                                .join(" • "))}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploading || saving}
                      className="rounded-xl border border-border bg-secondary px-3 py-2 text-sm font-bold disabled:opacity-50"
                    >
                      {uploading ? "جارٍ ضغط ورفع الصورة..." : "اختيار صورة"}
                    </button>
                    <span className="text-[11px] text-muted-foreground">
                      JPG أو PNG أو WebP، حتى 8 ميغابايت قبل الضغط و1 ميغابايت بعده.
                    </span>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void uploadImage(file);
                        event.target.value = "";
                      }}
                    />
                  </div>
                </div>

                {form.isNew && (
                  <fieldset className="space-y-3 rounded-xl border border-border p-3">
                    <legend className="px-1 text-xs font-bold">الأقسام الفرعية *</legend>
                    {form.newSubsections.map((subsection, index) => (
                      <div
                        key={subsection.key}
                        className="space-y-2 rounded-xl border border-border bg-secondary/20 p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold">القسم {index + 1} *</span>
                          <button
                            type="button"
                            onClick={() => removeDraftSubsection(subsection.key)}
                            className="rounded-lg border border-border bg-card px-2 py-1 text-xs font-bold text-emergency"
                            aria-label={`حذف القسم ${index + 1}`}
                          >
                            حذف
                          </button>
                        </div>
                        <label className="block text-xs font-bold">
                          عنوان القسم *
                          <input
                            value={subsection.title}
                            onChange={(event) =>
                              updateDraftSubsection(subsection.key, { title: event.target.value })
                            }
                            required
                            minLength={2}
                            maxLength={100}
                            className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm font-normal"
                          />
                        </label>
                        <label className="block text-xs font-bold">
                          تفاصيل القسم
                          <textarea
                            value={subsection.description}
                            onChange={(event) =>
                              updateDraftSubsection(subsection.key, {
                                description: event.target.value,
                              })
                            }
                            rows={2}
                            maxLength={1000}
                            className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm font-normal"
                          />
                        </label>
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={addDraftSubsection}
                      className="w-full rounded-xl border border-dashed border-primary/40 bg-primary/5 px-3 py-2 text-sm font-bold text-primary"
                    >
                      + إضافة قسم آخر
                    </button>
                  </fieldset>
                )}
              </>
            )}

            <div className="flex items-center gap-3">
              <label className="text-xs font-bold flex-1">
                الترتيب
                <input
                  type="number"
                  value={form.sort_order}
                  onChange={(event) => updateForm({ sort_order: Number(event.target.value) || 0 })}
                  className="mt-1 w-full bg-background border border-border rounded-xl px-3 py-2 text-sm font-normal"
                />
              </label>
              {!form.parent_id && (
                <label className="text-xs font-bold flex items-center gap-2 mt-4">
                  <input
                    type="checkbox"
                    checked={form.is_hidden}
                    onChange={(event) => updateForm({ is_hidden: event.target.checked })}
                  />
                  إخفاء من الرئيسية
                </label>
              )}
            </div>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={saving || uploading}
                onClick={() => void save()}
                className="flex-1 bg-primary text-primary-foreground rounded-xl py-2.5 font-bold text-sm disabled:opacity-50"
              >
                {saving ? "جارٍ الحفظ..." : "حفظ"}
              </button>
              <button
                type="button"
                disabled={saving || uploading}
                onClick={closeForm}
                className="flex-1 bg-secondary border border-border rounded-xl py-2.5 font-bold text-sm"
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div
          className="fixed inset-0 z-[125] grid place-items-center bg-black/50 p-4 backdrop-blur-sm"
          onClick={() => {
            if (!deleting) setDeleteTarget(null);
          }}
        >
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="category-delete-title"
            className="w-full max-w-md space-y-4 rounded-2xl bg-card p-5 text-foreground shadow-elegant"
            onClick={(event) => event.stopPropagation()}
            dir="rtl"
          >
            <div className="flex items-center justify-between gap-3">
              <h3 id="category-delete-title" className="font-black">
                تأكيد حذف {deleteTarget.parent_id ? "القسم" : "القطاع"}
              </h3>
              <ModalCloseButton onClose={() => !deleting && setDeleteTarget(null)} />
            </div>
            <p className="text-sm leading-6">
              هل تريد حذف «{deleteTarget.title}»؟
              {!deleteTarget.parent_id && " سيؤدي ذلك أيضًا إلى حذف الأقسام الفرعية التابعة له."}
            </p>
            <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-5">
              لن يُحذف أي محل مرتبط. يفحص النظام ارتباطات المحلات أولًا ويمنع العملية عند وجودها.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void confirmRemove()}
                disabled={deleting}
                className="flex-1 rounded-xl bg-emergency py-2.5 text-sm font-bold text-emergency-foreground disabled:opacity-50"
              >
                {deleting ? "جارٍ التحقق والحذف..." : "تأكيد الحذف"}
              </button>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
                className="flex-1 rounded-xl border border-border bg-secondary py-2.5 text-sm font-bold disabled:opacity-50"
              >
                إلغاء
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
