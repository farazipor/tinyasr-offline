// TinyASR offline copy: cache-first for the page, the WebAssembly engine and the
// model files, so a model downloaded once is reused after refresh / tab close /
// browser restart and works with no connection. Also adds the COOP/COEP headers
// GitHub Pages cannot send, so SharedArrayBuffer threads work (as upstream).
const CACHE = "tinyasr-offline-v1";

self.addEventListener("install", ev => {
  ev.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./apple-touch-icon.png"]))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", ev => {
  ev.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function withIsolation(res) {
  if (!res || res.status === 0) return res; // opaque: as it is
  const h = new Headers(res.headers);
  h.set("Cross-Origin-Opener-Policy", "same-origin");
  h.set("Cross-Origin-Embedder-Policy", "require-corp");
  h.set("Cross-Origin-Resource-Policy", "cross-origin");
  if (!h.has("Access-Control-Allow-Origin")) h.set("Access-Control-Allow-Origin", "*");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

// A speech model may be stored gzipped (…/fa.tzf.gz, as downloaded) or plain
// (…/fa.tzf, as imported from Files). Either stored form answers either request;
// the page gunzips by magic bytes, so plain bytes are fine too.
async function matchModel(cache, url) {
  const hit = await cache.match(url, { ignoreSearch: true });
  if (hit) return hit;
  if (/\.tzf\.gz$/.test(url.pathname)) return cache.match(url.href.replace(/\.gz$/, ""), { ignoreSearch: true });
  if (/\.tzf$/.test(url.pathname)) return cache.match(url.href + ".gz", { ignoreSearch: true });
  return undefined;
}

self.addEventListener("fetch", ev => {
  const r = ev.request;
  if (r.method !== "GET") return;
  if (r.cache === "only-if-cached" && r.mode !== "same-origin") return;
  const url = new URL(r.url);
  const isModel = url.pathname.includes("/models/");
  const sameOrigin = url.origin === self.location.origin;
  const upstream = url.hostname === "dkaraush.github.io"; // engine (.wasm) + models, cached after first load
  if (!isModel && !sameOrigin && !upstream) return; // anything else: plain network

  ev.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // The page itself is network-first so updates arrive; the cached copy is
    // only the offline fallback. Engine and models stay cache-first.
    const isPage = sameOrigin && (r.mode === "navigate" || url.pathname.endsWith("/") || url.pathname.endsWith("/index.html"));
    if (isPage) {
      try {
        const fresh = await fetch(r);
        if (fresh.ok) ev.waitUntil(cache.put(r, fresh.clone()).catch(() => {}));
        return withIsolation(fresh);
      } catch {
        const cachedPage = await cache.match(r, { ignoreSearch: true }) || await cache.match("./index.html");
        if (cachedPage) return withIsolation(cachedPage);
        throw new Error("offline and no cached page");
      }
    }
    const cached = isModel
      ? await matchModel(cache, url)
      : await cache.match(r, { ignoreSearch: true });
    if (cached) return withIsolation(cached);

    const res = await fetch(r);
    if (res.ok) {
      // Speech models (.tzf / .tzf.gz) are stored by the page itself once the
      // download has fully arrived, so a half-downloaded model is never cached.
      const isSpeechModel = /\.tzf(\.gz)?$/.test(url.pathname);
      if (!isSpeechModel) ev.waitUntil(cache.put(r, res.clone()).catch(() => {}));
    }
    return withIsolation(res);
  })());
});
