// 离线时也能打开页面（识别还是要联网）。先走网络拿最新版，断网时用上次存下的。
// 翻译模型不在这里存，WebLLM 自己存在浏览器缓存里。
const CACHE = 'shell-v4';
const SHELL = ['./', 'index.html', 'app.css', 'js/app.js', 'js/text.js', 'js/stt.js', 'js/mt.js', 'js/mt-worker.js', 'js/gpu-watch.js', 'js/db.js', 'js/demo.js', 'vendor/web-llm/web-llm.js', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('shell-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
  );
});
