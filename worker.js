/* 背景工作：掃 QR、辨識發票上的字。全部在手機上算，照片不上傳。 */
'use strict';
importScripts('logic.js', 'zxing.js', 'ort.wasm.min.js');

const BASE = new URL('./', self.location.href).href;
const SIZES = {
  'zxing_reader.wasm': 958792,
  'ort-wasm-simd-threaded.wasm': 14848852,
  'det.onnx': 4745517,
  'rec.onnx': 10822323,
  'keys.txt': 26249
};
const TOTAL = Object.values(SIZES).reduce((a, b) => a + b, 0);
let loaded = 0, lastReport = 0;
let qrReady = false, ocrReady = false;
let det = null, rec = null, keys = null;

const BIG_CACHE = 'fapiao-big-v1'; // 要和 sw.js 同名

async function fetchBuf(name) {
  const url = BASE + name;
  // 自己也存一份：第一次開啟時 service worker 可能還沒接手
  const cache = await caches.open(BIG_CACHE).catch(() => null);
  let res = cache && await cache.match(url);
  const saved = !!res;
  if (!res) res = await fetch(url);
  if (!res.ok) throw new Error(name + ' 下載失敗（HTTP ' + res.status + '）');
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    loaded += value.length;
    if (Date.now() - lastReport > 200) {
      lastReport = Date.now();
      postMessage({ type: 'progress', loaded, total: TOTAL, saved });
    }
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  if (!saved && cache && !(await cache.match(url))) {
    await cache.put(url, new Response(out, { headers: { 'Content-Type': res.headers.get('content-type') || 'application/octet-stream' } })).catch(() => {});
  }
  return out;
}

async function init() {
  const t0 = performance.now();
  try {
    const zx = await fetchBuf('zxing_reader.wasm');
    await ZXingWASM.prepareZXingModule({ overrides: { wasmBinary: zx.buffer }, fireImmediately: true });
    qrReady = true;
    postMessage({ type: 'qr-ready' });

    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = BASE;
    ort.env.wasm.wasmBinary = (await fetchBuf('ort-wasm-simd-threaded.wasm')).buffer;
    const opt = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
    det = await ort.InferenceSession.create(await fetchBuf('det.onnx'), opt);
    rec = await ort.InferenceSession.create(await fetchBuf('rec.onnx'), opt);
    keys = new TextDecoder().decode(await fetchBuf('keys.txt')).split('\n').map(s => s.replace(/\r$/, ''));
    ocrReady = true;
    postMessage({ type: 'ready', ms: Math.round(performance.now() - t0) });
  } catch (err) {
    postMessage({ type: 'load-error', message: String(err && err.message || err) });
  }
}

function canvas(w, h) {
  const c = new OffscreenCanvas(w, h);
  return [c, c.getContext('2d', { willReadFrequently: true })];
}

// ---------- QR ----------
async function readQR(bitmap) {
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale), h = Math.round(bitmap.height * scale);
  const [, g] = canvas(w, h);
  g.drawImage(bitmap, 0, 0, w, h);
  const results = await ZXingWASM.readBarcodes(g.getImageData(0, 0, w, h),
    { formats: ['QRCode'], tryHarder: true, maxNumberOfSymbols: 4 });
  let rightOnly = false;
  for (const r of results) {
    const qr = FP.parseQR(r.text);
    if (qr) return { qr };
    if (r.text && r.text.startsWith('**')) rightOnly = true;
  }
  return { qr: null, rightOnly };
}

// ---------- 找出畫面裡的文字列 ----------
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

async function detectLines(src) {
  const W = src.width, H = src.height;
  const dw = Math.max(32, Math.round(W / 32) * 32), dh = Math.max(32, Math.round(H / 32) * 32);
  const [, g] = canvas(dw, dh);
  g.drawImage(src, 0, 0, dw, dh);
  const px = g.getImageData(0, 0, dw, dh).data;
  const n = dw * dh, input = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) input[c * n + i] = (px[i * 4 + 2 - c] / 255 - MEAN[c]) / STD[c]; // 模型吃 BGR
  }
  const out = await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, dh, dw]) });
  const prob = out[det.outputNames[0]].data;

  // 把機率 > 0.3 的像素分成一塊一塊，每塊算出中心、傾斜角、長寬
  const seen = new Uint8Array(n), queue = new Int32Array(n), boxes = [];
  for (let s = 0; s < n; s++) {
    if (seen[s] || prob[s] <= 0.3) continue;
    let head = 0, tail = 0, sx = 0, sy = 0, score = 0;
    queue[tail++] = s; seen[s] = 1;
    while (head < tail) {
      const p = queue[head++], x = p % dw, y = (p / dw) | 0;
      sx += x; sy += y; score += prob[p];
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const nx = x + ox, ny = y + oy;
          if (nx < 0 || ny < 0 || nx >= dw || ny >= dh) continue;
          const q = ny * dw + nx;
          if (!seen[q] && prob[q] > 0.3) { seen[q] = 1; queue[tail++] = q; }
        }
      }
    }
    if (tail < 24 || score / tail < 0.5) continue;
    const cx = sx / tail, cy = sy / tail;
    let xx = 0, yy = 0, xy = 0;
    for (let i = 0; i < tail; i++) {
      const p = queue[i], dx = (p % dw) - cx, dy = ((p / dw) | 0) - cy;
      xx += dx * dx; yy += dy * dy; xy += dx * dy;
    }
    let angle = 0.5 * Math.atan2(2 * xy, xx - yy);
    const spread = Math.sqrt((xx - yy) * (xx - yy) + 4 * xy * xy);
    const elongation = (xx + yy + spread) / Math.max(1e-6, xx + yy - spread);
    if (elongation < 4 || Math.abs(angle) > 0.6) angle = 0;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (let i = 0; i < tail; i++) {
      const p = queue[i], dx = (p % dw) - cx, dy = ((p / dw) | 0) - cy;
      const u = dx * cos + dy * sin, v = -dx * sin + dy * cos;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    let w = u1 - u0 + 1, h = v1 - v0 + 1;
    if (h < 5 || w < h) continue;
    const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
    const d = (w * h * 1.6) / (2 * (w + h)); // 模型給的範圍偏小，要往外擴
    w += 2 * d; h += 2 * d;
    const kx = W / dw, ky = H / dh;
    const mx = (cx + cu * cos - cv * sin) * kx, my = (cy + cu * sin + cv * cos) * ky;
    boxes.push({ cx: mx, cy: my, w: w * kx, h: h * ky, angle,
      box: { x: mx - (w * kx) / 2, y: my - (h * ky) / 2, w: w * kx, h: h * ky } });
  }
  return boxes;
}

async function readLine(src, b) {
  const H = 48, W = Math.min(1280, Math.max(48, Math.round(H * b.w / b.h)));
  const [, g] = canvas(W, H);
  g.imageSmoothingQuality = 'high';
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  g.translate(W / 2, H / 2);
  g.scale(W / b.w, H / b.h);
  g.rotate(-b.angle);
  g.translate(-b.cx, -b.cy);
  g.drawImage(src, 0, 0);
  const px = g.getImageData(0, 0, W, H).data;
  const IW = Math.max(320, W), n = IW * H, input = new Float32Array(3 * n);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < 3; c++) input[c * n + y * IW + x] = px[(y * W + x) * 4 + 2 - c] / 127.5 - 1;
    }
  }
  const out = await rec.run({ [rec.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, H, IW]) });
  const t = out[rec.outputNames[0]], data = t.data, T = t.dims[1], C = t.dims[2];
  let prev = 0, text = '';
  const probs = [];
  for (let i = 0; i < T; i++) {
    let best = 0, bp = 0;
    for (let c = 0, at = i * C; c < C; c++, at++) if (data[at] > bp) { bp = data[at]; best = c; }
    if (best !== 0 && best !== prev) {
      text += best <= keys.length ? keys[best - 1] : ' ';
      probs.push(bp);
    }
    prev = best;
  }
  return { text, probs, box: b.box };
}

async function readText(bitmap, roi, now) {
  // 找文字列用縮小圖（快），認字回原始畫面裁（清楚）
  const width = 736, k = width / roi.w, height = Math.max(64, Math.round(roi.h * k));
  const [c, g] = canvas(width, height);
  g.drawImage(bitmap, roi.x, roi.y, roi.w, roi.h, 0, 0, width, height);
  const boxes = await detectLines(c);
  boxes.sort((a, b) => b.h - a.h); // 字大的先讀（號碼和年月通常最大）
  const lines = [];
  let number = null, period = null;
  const queue = boxes.slice(0, 18);
  let extra = -1; // 號碼和表頭都有了以後，最多再讀幾行來對日期
  while (queue.length) {
    const b = queue.shift();
    lines.push(await readLine(bitmap, { cx: roi.x + b.cx / k, cy: roi.y + b.cy / k, w: b.w / k, h: b.h / k, angle: b.angle, box: b.box }));
    number = FP.findNumber(lines);
    period = FP.findPeriod(lines, now);
    if (!(number && number.conf >= 0.6 && period)) continue;
    if (period.checked) break;                    // 表頭和日期對上了
    if (period.from !== '表頭') { if (lines.length >= 10) break; continue; } // 只有日期：多讀幾行找表頭
    if (extra < 0) { extra = 4; queue.sort((x, y) => y.w / y.h - x.w / x.h); } // 日期那行是長條形，先讀長的
    if (extra-- === 0) break;
  }
  if (number && number.conf < 0.6) number = null;
  return { number, period, lines: lines.map(l => l.text), boxes: boxes.length };
}

// 一次只處理一張畫面（辨識模型不能同時跑兩張）
let chain = Promise.resolve();
onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') init();
  else if (m.type === 'frame') chain = chain.then(() => handleFrame(m));
};

async function handleFrame(m) {
  const out = { type: 'result', id: m.id, qr: null, rightOnly: false, ocr: null, ocrReady };
  try {
    const t0 = performance.now();
    if (qrReady) Object.assign(out, await readQR(m.bitmap));
    out.msQr = Math.round(performance.now() - t0);
    if (!out.qr && ocrReady) {
      const t1 = performance.now();
      out.ocr = await readText(m.bitmap, m.roi, new Date(m.now));
      out.msOcr = Math.round(performance.now() - t1);
    }
  } catch (err) {
    out.error = String(err && err.message || err);
  }
  m.bitmap.close();
  postMessage(out);
}
