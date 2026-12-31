// 電子衣櫃 Service Worker：快取 App 本體，讓它離線也能開啟。
// 網址抓圖、AI 請求不快取，一律走網路。
const CACHE = "electronic-wardrobe-v14";
const ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./wardrobe-bg.jpg",
  "./three.min.js",
  "./doll3d.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png"
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // 外部 API（AI、商品網址）不攔截
  if (url.origin !== self.location.origin) return;
  if (e.request.method !== "GET") return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((cached) => {
      const network = fetch(e.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return res;
        })
        .catch(() => cached);
      // 先用快取快速開啟，背景再更新
      return cached || network;
    })
  );
});
