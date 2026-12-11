// Service worker: guarda la app para que abra sin conexión.
// Al cambiar cualquier archivo, subir el número de VERSION para que los teléfonos tomen la nueva versión.
const VERSION = "insumos-v10";
const ARCHIVOS = ["./", "index.html", "app.js", "inicio.js", "config.js", "vendor/jszip.min.js", "vendor/supabase.js", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(ARCHIVOS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Red primero (para ver siempre lo último); si no hay señal, usa lo guardado.
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const u = new URL(e.request.url);
  // Solo los archivos de la app y las fuentes. Los datos (Supabase) van siempre directo a la red.
  if (u.origin !== location.origin && !/fonts\.(googleapis|gstatic)\.com/.test(u.hostname)) return;
  e.respondWith(
    fetch(e.request).then(r => {
      if (r.ok && (new URL(e.request.url).origin === location.origin || /fonts\.(googleapis|gstatic)\.com/.test(e.request.url))) {
        const copia = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copia));
      }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match("index.html")))
  );
});
