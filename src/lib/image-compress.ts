// Client-side image compression: downscale + re-encode before upload.
// Keeps storage small and the app fast on weak connections.

const MAX_DIMENSION = 1280;
const TARGET_QUALITY = 0.75;
const MAX_PIXELS = 40_000_000;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export async function compressImage(file: File): Promise<File> {
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    throw new Error("اختر صورة بصيغة JPG أو PNG أو WebP.");
  }
  if (file.size === 0) throw new Error("ملف الصورة فارغ.");
  if (typeof window === "undefined") {
    throw new Error("يتطلب تجهيز الصورة متصفحًا حديثًا.");
  }

  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width * bitmap.height > MAX_PIXELS) {
      throw new Error("أبعاد الصورة كبيرة جدًا.");
    }
    const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("تعذّر تجهيز الصورة.");
    ctx.drawImage(bitmap, 0, 0, w, h);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", TARGET_QUALITY),
    );
    if (!blob) throw new Error("تعذّر ضغط الصورة.");
    if (blob.size >= file.size) return file;

    const name = file.name.replace(/\.[^.]+$/, "") + ".webp";
    return new File([blob], name, { type: "image/webp", lastModified: Date.now() });
  } finally {
    bitmap.close();
  }
}
