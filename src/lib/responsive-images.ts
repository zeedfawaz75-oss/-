export function getUnsplashSrcSet(src: string, widths: readonly number[]): string | undefined {
  let baseUrl: URL;
  try {
    baseUrl = new URL(src);
  } catch {
    return undefined;
  }

  if (baseUrl.hostname !== "images.unsplash.com") return undefined;

  return widths
    .map((width) => {
      const imageUrl = new URL(baseUrl);
      imageUrl.searchParams.set("w", String(width));
      return `${imageUrl.toString()} ${width}w`;
    })
    .join(", ");
}
