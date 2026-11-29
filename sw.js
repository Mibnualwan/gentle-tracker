// Gentle Tracker service worker — cache app shell; data terakhir tampil dari localStorage app.
var CACHE = "gentle-tracker-v26";
var SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./config.js",
  "./manifest.json",
  "./assets/mascot.webp",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/pose-ship.webp",
  "./assets/pose-shield.webp",
  "./assets/pose-treasure.webp",
  "./assets/pose-ship-cut.webp",
  "./assets/pose-shield-cut.webp",
  "./assets/pose-treasure-cut.webp",
  "./assets/splash-ship.webp",
  "./assets/baloo2.woff2",
  "./assets/fraunces.woff2",
  "./assets/plusjakartasans.woff2"
];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) { if (k !== CACHE) return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  // App shell & aset sendiri: cache-first, lalu perbarui di latar belakang.
  if (url.origin === self.location.origin) {
    e.respondWith(
      caches.match(e.request).then(function (hit) {
        var net = fetch(e.request).then(function (res) {
          if (res && res.status === 200) {
            var copy = res.clone();
            caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
          }
          return res;
        }).catch(function () { return hit; });
        return hit || net;
      })
    );
    return;
  }
  // Supabase & CDN: network-first, fallback cache bila ada.
  e.respondWith(
    fetch(e.request).catch(function () { return caches.match(e.request); })
  );
});
