import { useEffect, useState } from "react";
import { resolveStorageUrl, type StorageImageTransform } from "@/lib/storage-url";

export const SHOP_THUMBNAIL_TRANSFORM: StorageImageTransform = { width: 640, quality: 65 };
const MOBILE_SHOP_THUMBNAIL_TRANSFORM: StorageImageTransform = { width: 480, quality: 65 };

/** Returns a displayable (signed) URL for an image stored in Cloud storage. */
export function useStorageImage(
  url: string | null | undefined,
  transform?: StorageImageTransform,
): string | null {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    if (!url) {
      setSrc(null);
      return;
    }
    setSrc(null);
    resolveStorageUrl(url, transform).then((u) => {
      if (alive) setSrc(u);
    });
    return () => {
      alive = false;
    };
  }, [url, transform]);

  return src;
}

/** Uses a narrower thumbnail on phones while preserving the desktop size. */
export function useResponsiveShopThumbnail(url: string | null | undefined): string | null {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    if (!url) {
      setSrc(null);
      return;
    }

    const mediaQuery = window.matchMedia("(max-width: 639px)");
    const updateSource = () => {
      setSrc(null);
      const transform = mediaQuery.matches
        ? MOBILE_SHOP_THUMBNAIL_TRANSFORM
        : SHOP_THUMBNAIL_TRANSFORM;
      resolveStorageUrl(url, transform).then((resolvedUrl) => {
        if (alive) setSrc(resolvedUrl);
      });
    };

    updateSource();
    mediaQuery.addEventListener("change", updateSource);
    return () => {
      alive = false;
      mediaQuery.removeEventListener("change", updateSource);
    };
  }, [url]);

  return src;
}
