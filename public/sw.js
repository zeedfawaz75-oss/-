const BUILD_ID = "__BUILD_ID__";
const SHELL_CACHE = `marib-shell-${BUILD_ID}`;
const ASSET_CACHE = `marib-assets-${BUILD_ID}`;
const OFFLINE_PAGE = "/offline.html";
const PRELOAD_FILES = [
  OFFLINE_PAGE,
  "/manifest.webmanifest",
  "/favicon.png",
  "/logo-gold.png",
  "/icons/icon-192-v2.png",
  "/icons/icon-512-v2.png",
  "/icons/maskable-192-v2.png",
  "/icons/maskable-512-v2.png",
  "/icons/apple-touch-icon-v2.png",
];
const UUID_PATH = /^\/shop\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/i;

function isStaticAsset(url, request) {
  if (url.origin !== self.location.origin) return false;
  if (!["script", "style", "font", "image"].includes(request.destination)) return false;
  return (
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname.startsWith("/images/") ||
    url.pathname === "/favicon.png" ||
    url.pathname === "/logo-gold.png"
  );
}

function isPublicRoute(pathname) {
  return pathname === "/" || UUID_PATH.test(pathname);
}

function findAssets(text, baseUrl = self.location.origin) {
  const assets = new Set();
  const references = [
    ...text.matchAll(/["']([^"'#\s]+?\.(?:js|css|woff2?)(?:\?[^"']*)?)["']/gi),
    ...text.matchAll(/url\(\s*["']?([^"')]+?\.(?:woff2?|css)(?:\?[^"')]+)?)[\"']?\s*\)/gi),
  ];
  for (const reference of references) {
    try {
      const url = new URL(reference[1], baseUrl);
      if (url.origin === self.location.origin && url.pathname.startsWith("/assets/")) {
        assets.add(url.href);
      }
    } catch {
      // Ignore malformed asset references in the app shell.
    }
  }
  return assets;
}

async function cacheShellAssets(response) {
  const pending = [...findAssets(await response.clone().text())];
  const cache = await caches.open(ASSET_CACHE);
  const cached = new Set();
  while (pending.length > 0 && cached.size < 200) {
    const batch = [];
    while (pending.length > 0 && batch.length < 8 && cached.size < 200) {
      const asset = pending.shift();
      if (!asset || cached.has(asset)) continue;
      cached.add(asset);
      batch.push(asset);
    }
    const discoveredAssets = await Promise.all(
      batch.map(async (asset) => {
        try {
          const cachedResponse = await cache.match(asset);
          const assetResponse =
            cachedResponse ?? (await fetch(asset, { cache: "no-store", credentials: "omit" }));
          if (!assetResponse.ok || assetResponse.type !== "basic") return [];
          const text = asset.endsWith(".js") ? await assetResponse.clone().text() : "";
          if (!cachedResponse) await cache.put(asset, assetResponse);
          return text ? [...findAssets(text, asset)].filter((url) => !cached.has(url)) : [];
        } catch {
          return [];
        }
      }),
    );
    pending.push(...discoveredAssets.flat());
  }
}

async function cacheAppShell() {
  try {
    const shellUrl = new URL("/", self.location.origin);
    const response = await fetch(shellUrl, {
      cache: "no-store",
      credentials: "omit",
      headers: { Accept: "text/html" },
    });
    if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) return;
    await (await caches.open(SHELL_CACHE)).put(shellUrl, response.clone());
    await cacheShellAssets(response);
  } catch {
    // The static offline page remains available if the app shell cannot be fetched.
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await Promise.allSettled(
        PRELOAD_FILES.map((file) => cache.add(new URL(file, self.location.origin))),
      );
      await cacheAppShell();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const ownedCaches = new Set([SHELL_CACHE, ASSET_CACHE]);
      const legacyPattern =
        /(^|-)precache-v\d+-|(^|-)runtime-|(^|-)googleAnalytics-|^(html-pages|app-assets|images|supabase-data|supabase-images|gfonts-css|gfonts-files)$|^marib-/;
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames
          .filter((name) => legacyPattern.test(name) && !ownedCaches.has(name))
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    const navigationPromise = fetch(request);
    if (url.pathname === "/") {
      event.waitUntil(
        navigationPromise
          .then(async (response) => {
            if (!response.ok) return;
            await (
              await caches.open(SHELL_CACHE)
            ).put(new URL("/", self.location.origin), response.clone());
            await cacheShellAssets(response);
          })
          .catch(() => {
            // The live navigation must not depend on optional cache writes.
          }),
      );
    }
    const navigationFallback = async () => {
      if (isPublicRoute(url.pathname)) {
        const shell = await caches.match(new URL("/", self.location.origin));
        if (shell) return shell;
      }
      return (
        (await caches.match(new URL(OFFLINE_PAGE, self.location.origin))) ??
        new Response("غير متصل بالإنترنت", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        })
      );
    };
    event.respondWith(
      navigationPromise
        .then((response) => {
          if (
            isPublicRoute(url.pathname) &&
            (!response.ok || !response.headers.get("content-type")?.includes("text/html"))
          ) {
            return navigationFallback();
          }
          return response;
        })
        .catch(navigationFallback),
    );
    return;
  }

  if (!isStaticAsset(url, request)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(ASSET_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok && response.type === "basic") {
        await cache.put(request, response.clone());
      }
      return response;
    })(),
  );
});
