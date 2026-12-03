/* html2apk 離線快取（每次產生網頁版時自動重寫，請勿手動修改） */
const CACHE = 'html2apk-d59af254e307';
const FILES = ["_offline/1173a94b5a-font.woff2","_offline/4ddc62b06d-font.woff2","_offline/63d0d31771-css2.css","_offline/build-info.js","_offline/d0629f047f-font.woff2","_offline/save-state.js","icons/apple-touch-icon.png","icons/icon-192.png","icons/icon-512.png","icons/icon-maskable-512.png","index.html","manifest.webmanifest"];

// 第一次打開：把所有檔案存進手機，之後沒網路也能用
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

// 有新版時：刪掉舊版的快取
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('html2apk-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 讀檔案時：先用手機裡存的，沒有才上網抓
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  // 「資料夾/」和「資料夾/index.html」是同一頁，只存一份
  const url = new URL(req.url);
  const key = url.pathname.endsWith('/') ? new Request(url.pathname + 'index.html') : req;
  event.respondWith(
    caches.open(CACHE).then((c) => c.match(key, { ignoreSearch: true }).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok && res.type === 'basic') c.put(req, res.clone());
      return res;
    }).catch(() => (req.mode === 'navigate' ? c.match('./index.html') : Response.error()))))
  );
});
