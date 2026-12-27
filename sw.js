/* 網頁本體安裝時就先存一份；有網路時抓新的，但最多等 3 秒，等不到就用手機裡那份。
   辨識用的大檔案下載一次就一直留著。 */
const BIG_CACHE = 'fapiao-big-v1';
const APP_CACHE = 'fapiao-app-v3';
const SHELL = ['./', 'index.html', 'app.js', 'logic.js', 'worker.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'numbers.json', 'status.json'];
const BIG_SMALL = ['zxing.js', 'ort.wasm.min.js', 'ort-wasm-simd-threaded.mjs']; // 很小，安裝時一起存
const BIG = BIG_SMALL.concat(['zxing_reader.wasm', 'ort-wasm-simd-threaded.wasm', 'det.onnx', 'rec.onnx', 'keys.txt']);
const WAIT = 3000;

self.addEventListener('install', (e) => e.waitUntil((async () => {
  const fresh = (list) => list.map((u) => new Request(u, { cache: 'reload' }));
  await (await caches.open(APP_CACHE)).addAll(fresh(SHELL));
  await (await caches.open(BIG_CACHE)).addAll(fresh(BIG_SMALL));
  await self.skipWaiting();
})()));

self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) {
    if (k.startsWith('fapiao-') && k !== BIG_CACHE && k !== APP_CACHE) await caches.delete(k);
  }
  await self.clients.claim();
})()));

async function bigFile(e, req) {
  const cache = await caches.open(BIG_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) e.waitUntil(cache.put(req, res.clone()).catch(() => {}));
  return res;
}

async function appFile(e, req) {
  const cache = await caches.open(APP_CACHE);
  const old = await cache.match(req, { ignoreSearch: true });
  const net = fetch(req).then((res) => {
    if (!res.ok) return old || res;
    e.waitUntil(cache.put(req, res.clone()).catch(() => {}));
    return res;
  });
  if (!old) return net;
  e.waitUntil(net.catch(() => {})); // 就算先用舊的，新的抓完還是存起來
  const late = new Promise((ok) => setTimeout(() => ok(old), WAIT));
  return Promise.race([net.catch(() => old), late]);
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const big = BIG.includes(url.pathname.split('/').pop());
  e.respondWith(big ? bigFile(e, e.request) : appFile(e, e.request));
});
