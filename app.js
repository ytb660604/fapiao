/* 發票對獎：畫面、語音、相機 */
(function () {
  'use strict';
  var VERSION = '0.5';
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  var store = {
    get: function (k, d) { try { var v = localStorage.getItem('fapiao.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('fapiao.' + k, JSON.stringify(v)); } catch (e) {} }
  };

  var settings = { lang: store.get('lang', 'zh'), font: store.get('font', 'big'), phone: store.get('phone', ''), test: store.get('test', false) };
  var log = store.get('log', []);
  // iPhone／iPad（新版 iPad 會自稱 Mac，所以多看觸控點數）
  var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  // 照相對獎要用到兩樣東西：背景畫布、WebAssembly SIMD。太舊的手機沒有，就直接引導按後三碼，也不下載那 30 MB
  var canScan = (function () {
    try {
      return !!new OffscreenCanvas(2, 2).getContext('2d') &&
        WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    } catch (e) { return false; }
  })();
  // 給家人看的權限開啟步驟，兩種手機分開寫
  var HELP = isIOS ? {
    cam: '家人看這裡：iPhone「設定」→「App」→「Safari」→「相機」改成「允許」，再把這個 App 關掉重開',
    mic: '（家人到 iPhone「設定」→「App」→「Safari」→「麥克風」打開）',
    noVoice: '（家人：「設定」→「一般」→「鍵盤」打開「啟用聽寫」）',
    rec: '到 iPhone「設定」→「App」→「Safari」→「麥克風」改成「允許」，再把這個 App 關掉重開。'
  } : {
    cam: '家人看這裡：開 Chrome → 右上角 ⋮ → 設定 → 網站設定 → 攝影機 → 點這個網站 → 允許',
    mic: '（家人到 Chrome 的網站設定打開）',
    noVoice: '',
    rec: '到 Chrome → ⋮ → 設定 → 網站設定 → 麥克風，把這個網站改成允許。'
  };
  var diag = { engineMs: null, engineError: '', camera: '', torch: false, tts: '尚未播放', scanError: '' };
  var data = { periods: {}, updated: '', source: '讀不到' };
  var autoCheck = null; // GitHub 上次自動抓號碼的結果

  // ---------- 圖示（線條圖，跟著文字顏色走） ----------
  var ICONS = {
    camera: '<path d="M3 8h4l2-3h6l2 3h4v12H3z"/><circle cx="12" cy="13" r="3.6"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.5M4 12h.5M4 18h.5"/>',
    bulb: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/>',
    speaker: '<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>',
    phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
    check: '<path d="M4 12.5l5 5L20 6.5"/>',
    cross: '<path d="M6 6l12 12M18 6L6 18"/>',
    back: '<path d="M9 5l-5 5 5 5M4 10h11a5 5 0 0 1 0 10h-3"/>',
    alert: '<path d="M12 4l9.5 16.5h-19z"/><path d="M12 10v4.5M12 17.6h.01"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
    star: '<path d="M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-3-5.4 3 1.1-6-4.5-4.2 6.1-.8z"/>',
    people: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2.5"/><path d="M17 14.5a5 5 0 0 1 4.5 5"/>',
    dot: '<circle cx="12" cy="12" r="6" fill="currentColor"/>',
    play: '<path d="M8 5l11 7-11 7z"/>',
    stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/>'
  };
  function icon(n) { return '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + ICONS[n] + '</svg>'; }
  // 圖示加文字（文字一律用 textContent 放，不會被當成網頁語法）
  function setLabel(el, name, text) {
    el.innerHTML = name ? icon(name) : '';
    var span = document.createElement('span'); span.textContent = text; el.appendChild(span);
  }
  $$('i[data-icon]').forEach(function (i) { i.outerHTML = icon(i.dataset.icon); });

  // ---------- 要唸的句子（台語用家人錄音，一句一個檔） ----------
  var PHRASES = [
    ['start', '開始對獎', '開始對獎。把發票放進框框。'],
    ['win200', '中兩百元', '中獎了！兩百元。帶這張發票和身分證，到超商換。'],
    ['win1000', '中一千元', '中獎了！一千元。帶這張發票和身分證，到超商換。'],
    ['winbig', '中大獎', '中大獎了！發票收好，打電話給家人。'],
    ['lose', '沒中', '這張沒中。'],
    ['wait', '還沒開獎', '這張還沒開獎，先收好。'],
    ['nodata', '號碼還沒更新', '號碼還沒更新，先收好。'],
    ['notyet', '還不能領', '中獎了，可是還不能領，先收好。'],
    ['soon', '快過期', '快過期了，趕快去換。'],
    ['expired', '過期了', '這張過期了。'],
    ['retry', '看不清楚', '看不清楚，再照一次。'],
    ['family', '拿給家人看', '這張拿給家人看。'],
    ['hit3', '後三碼對到', '後三碼對到了！再講前面五個號碼。'],
    ['maybe', '可能中大獎', '可能中大獎！再講前面五個號碼看看。'],
    ['hitmonth', '號碼對到，問幾月', '號碼有對到！看發票最上面寫幾月。'],
    ['nomatch', '開過獎的都沒中', '開過獎的都沒中。'],
    ['keep', '還沒開獎的先收好', '還沒開獎的月份，要先收好。'],
    ['howsay', '講後三碼', '請講後面三個號碼，也可以用按的。']
  ];
  var phraseText = function (k) { return PHRASES.find(function (p) { return p[0] === k; })[2]; };

  // ---------- 錄音存在手機裡 ----------
  var dbPromise = null;
  function db() {
    if (!dbPromise) dbPromise = new Promise(function (ok, no) {
      var q = indexedDB.open('fapiao', 1);
      q.onupgradeneeded = function () { q.result.createObjectStore('rec'); };
      q.onsuccess = function () { ok(q.result); };
      q.onerror = function () { no(q.error); };
    });
    return dbPromise;
  }
  function recOp(mode, fn) {
    return db().then(function (d) {
      return new Promise(function (ok, no) {
        var tx = d.transaction('rec', mode), req = fn(tx.objectStore('rec'));
        tx.oncomplete = function () { ok(req.result); };
        tx.onerror = function () { no(tx.error); };
      });
    }).catch(function () { return undefined; });
  }
  var recGet = function (k) { return recOp('readonly', function (s) { return s.get(k); }); };
  var recPut = function (k, v) { return recOp('readwrite', function (s) { return s.put(v, k); }); };
  var recDel = function (k) { return recOp('readwrite', function (s) { return s.delete(k); }); };
  var recKeys = function () { return recOp('readonly', function (s) { return s.getAllKeys(); }).then(function (a) { return a || []; }); };

  // ---------- 說話 ----------
  var synth = window.speechSynthesis;
  var player = new Audio();
  var sayToken = 0;
  function zhVoices() { return synth ? synth.getVoices().filter(function (v) { return /^(zh|cmn)/i.test(v.lang.replace('_', '-')); }) : []; }
  function pickVoice() {
    var v = zhVoices();
    return v.find(function (x) { return /TW/i.test(x.lang); }) || v.find(function (x) { return !/HK|yue/i.test(x.lang); }) || null;
  }
  function tts(text) {
    return new Promise(function (done) {
      if (!synth) { diag.tts = '這個瀏覽器沒有語音功能'; return done(); }
      var go = function () {
        var u = new SpeechSynthesisUtterance(text), started = false;
        var v = pickVoice();
        u.lang = 'zh-TW'; if (v) u.voice = v; u.rate = 0.85;
        var timer = setTimeout(function () { diag.tts = started ? '有開始播、沒收到結束' : '沒有播出來'; done(); }, 4000 + text.length * 350);
        u.onstart = function () { started = true; diag.tts = '正常' + (v ? '（' + v.name + '）' : ''); };
        u.onend = function () { clearTimeout(timer); done(); };
        u.onerror = function (e) { clearTimeout(timer); if (e.error !== 'interrupted' && e.error !== 'canceled') diag.tts = '錯誤：' + e.error; done(); };
        synth.speak(u);
      };
      // 剛停掉上一句就馬上講，有些手機會沒聲音，所以等一下
      if (synth.speaking || synth.pending) { synth.cancel(); setTimeout(go, 150); } else go();
    });
  }
  function playBlob(blob) {
    return new Promise(function (done) {
      var url = URL.createObjectURL(blob);
      var end = function () { player.onended = player.onerror = player.onpause = null; URL.revokeObjectURL(url); done(); };
      player.src = url;
      player.onended = player.onerror = end;
      player.play().then(function () { player.onpause = end; }).catch(end);
    });
  }
  function hush() { sayToken++; if (synth && (synth.speaking || synth.pending)) synth.cancel(); player.pause(); }
  // items: [{key, text}]。台語有錄音就放錄音，否則用國語唸 text
  async function say(items) {
    hush();
    var mine = sayToken;
    for (var i = 0; i < items.length; i++) {
      var it = items[i], blob = null;
      if (settings.lang === 'tw' && it.key) blob = await recGet(it.key);
      if (mine !== sayToken) return;
      if (blob) await playBlob(blob); else await tts(it.text || phraseText(it.key));
      if (mine !== sayToken) return;
    }
  }
  var one = function (key, text) { return say([{ key: key, text: text }]); };

  // ---------- 畫面切換 ----------
  var current = 'home';
  var recorder = null, recStream = null;
  function show(id) {
    if (id !== 'scan') stopCamera();
    if (id !== 'setup' && recorder) recorder.stop();
    if (id !== 'key') stopListening();
    if (current === 'home' && id !== 'home') history.pushState({ s: 1 }, '');
    $$('section').forEach(function (s) { s.classList.toggle('on', s.id === id); });
    current = id;
    window.scrollTo(0, 0);
  }
  function goHome() {
    hush();
    if (history.state && history.state.s) history.back(); // 會觸發 popstate
    else { show('home'); renderHome(); }
  }
  window.addEventListener('popstate', function () { hush(); show('home'); renderHome(); });
  $$('.goHome').forEach(function (b) { b.addEventListener('click', goHome); });

  // ---------- 首頁 ----------
  var dataError = false;
  var periodName = function (key) { var p = FP.periodParts(key); return p.m + '、' + (p.m + 1) + '月'; };
  // 有開獎、卻沒抓到號碼的那一期；資料根本沒讀到時由 dataError 處理
  function missingKey() { return Object.keys(data.periods).length ? FP.missingNumbers(data, new Date()) : null; }
  function warnBox(name, text) {
    var p = document.createElement('p'); p.className = 'warn'; setLabel(p, name, text); return p;
  }
  // 首頁只留三個大按鈕；只有「有事要做」才出現黃色提醒
  function renderHome() {
    $$('[data-lang]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.lang === settings.lang)); });
    var now = new Date(), r = FP.reminders(data, now), box = $('#remind');
    box.textContent = '';
    var add = function (name, text) { box.appendChild(warnBox(name, text)); };
    if (dataError) add('alert', '中獎號碼讀不到\n請家人檢查網路');
    var miss = missingKey();
    if (miss) add('alert', periodName(miss) + '號碼還沒更新\n發票先收好，請家人看');
    if (r.claim) {
      var days = Math.round((r.claim.sch.claimEnd - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
      var k = FP.periodParts(r.claim.key);
      if (days <= 14) add('clock', k.m + '、' + (k.m + 1) + '月發票快過期\n最後一天 ' + FP.mdText(r.claim.sch.claimEnd));
    }
    // 台語錄過音才在首頁放切換鈕，沒錄就不多一排按鈕
    recKeys().then(function (keys) { $('#langRow').hidden = !keys.length && settings.lang !== 'tw'; });
  }
  $$('[data-lang]').forEach(function (b) {
    b.addEventListener('click', function () {
      settings.lang = b.dataset.lang; store.set('lang', settings.lang); renderHome();
      one('start', settings.lang === 'tw' ? '現在用台語。' : '現在用國語。');
    });
  });

  // ---------- 辨識工具（背景工作） ----------
  var worker = null, waiting = {}, frameId = 0;
  var engine = { qr: false, ocr: false, text: '準備中，請等一下…' };
  function engineText(t) {
    engine.text = t; $('#engine').textContent = t; $('#scanEngine').textContent = engine.ocr || !canScan ? '' : t;
    $('#engine').hidden = engine.ocr && !diag.engineError; // 準備好就不顯示
    $('#engine').classList.toggle('err', !!diag.engineError || !canScan);
    $('#engineRetry').hidden = !diag.engineError;
  }
  // 畫面上講白話；技術訊息只留在使用紀錄給家人查
  function engineFail(detail) {
    diag.engineError = detail;
    engineText('照發票的工具沒下載好\n請連上網路，再試一次');
  }
  function startWorker() {
    if (!canScan) { engineText('這支手機太舊，不能照相對獎\n請用「對後三碼」'); return; }
    try { worker = new Worker('worker.js'); }
    catch (e) { engineFail(String(e)); return; }
    worker.onmessage = function (e) {
      var m = e.data;
      if (m.type === 'progress') engineText((m.saved ? '準備中 ' : '第一次要下載，請等一下 ') + Math.round(m.loaded / 1048576) + '／' + Math.round(m.total / 1048576) + ' MB');
      else if (m.type === 'qr-ready') engine.qr = true;
      else if (m.type === 'ready') { engine.ocr = true; diag.engineMs = m.ms; engineText('辨識工具準備好了'); }
      else if (m.type === 'load-error') engineFail(m.message);
      else if (m.type === 'result' && waiting[m.id]) { waiting[m.id](m); delete waiting[m.id]; }
    };
    worker.onerror = function (e) { engineFail(e.message || '背景工作錯誤'); };
    worker.postMessage({ type: 'init' });
  }
  // 下載失敗多半是網路斷了：網路回來、切回 App、按按鈕、或按「照發票」時重來一次
  function retryEngine() {
    if (!diag.engineError) return;
    if (worker) worker.terminate();
    worker = null;
    Object.keys(waiting).forEach(function (id) { waiting[id]({ error: '重新載入' }); delete waiting[id]; });
    diag.engineError = ''; engine.qr = engine.ocr = false;
    engineText('準備中，請等一下…');
    startWorker();
  }
  $('#engineRetry').addEventListener('click', retryEngine);
  window.addEventListener('online', retryEngine);
  function ask(msg, transfer) {
    msg.id = ++frameId;
    return new Promise(function (ok) { waiting[msg.id] = ok; worker.postMessage(msg, transfer || []); });
  }

  // ---------- 相機 ----------
  var video = $('#video'), stream = null, scanToken = 0, wakeLock = null, torchOn = false;
  var pending = null; // 進行中的掃描；超過 5 秒放棄要記一筆「沒讀到」
  function addLog(entry) { log.push(entry); log = log.slice(-60); store.set('log', log); }
  function stopCamera() {
    if (pending) {
      var spent = (performance.now() - pending.t0) / 1000;
      if (spent > 5) addLog({ m: '沒讀到', s: Math.round(spent * 10) / 10, no: pending.no, p: pending.p, ok: '', raw: pending.raw });
      pending = null;
    }
    scanToken++;
    if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
    stream = null; video.srcObject = null; torchOn = false;
    if (wakeLock) { wakeLock.release().catch(function () {}); wakeLock = null; }
  }
  function hint(t) { $('#hint').textContent = t; }

  async function startScan(sayStart, skipDigits) {
    stopCamera();
    show('scan');
    $('#scan').classList.remove('nocam');
    $('#camHelp').textContent = '';
    $('#torch').hidden = true; $('#toKey').hidden = true;
    $('#toKey span').textContent = !canScan ? '改用對後三碼' : (Recognizer ? '照不到？用講的' : '照不到？用按的');
    if (!canScan) { // 太舊的手機：不開相機，直接給另一條路
      ++scanToken;
      $('#scan').classList.add('nocam'); $('#toKey').hidden = false; $('#scanEngine').textContent = '';
      hint('這支手機太舊\n不能照相對獎');
      say([{ text: '這支手機太舊，不能照相對獎。請按下面的按鈕。' }]);
      return;
    }
    retryEngine(); // 上次沒下載好，這次再試
    hint('把發票放進框框');
    $('#scanEngine').textContent = engine.ocr ? '' : engine.text;
    if (sayStart) one('start'); else hush();
    var mine = ++scanToken;
    // 黑畫面，或相機一直打不開也不報錯：時間到就給出路。要獨立計時，因為下面的 await 可能永遠不回來
    setTimeout(function () {
      if (mine !== scanToken || video.videoWidth || !$('#scan').classList.contains('on') || $('#scan').classList.contains('nocam')) return;
      diag.camera = '沒有畫面';
      $('#toKey').hidden = false;
      hint('相機還沒有畫面\n回首頁再按一次');
      $('#camHelp').textContent = '如果手機正在問能不能用相機，請按「允許」';
      say([{ text: '相機還沒有畫面，回首頁再按一次。' }]);
    }, NOFRAME_LIMIT);
    try {
      var s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
      if (mine !== scanToken) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
      stream = s; video.srcObject = s; await video.play();
    } catch (e) {
      if (mine !== scanToken) return; // 還沒打開就離開了，不用再講
      diag.camera = '打不開：' + e.name; $('#toKey').hidden = false;
      $('#scan').classList.add('nocam');
      // 長輩看大字就好；怎麼開寫小字給家人（iPhone 和 Android 開的地方不同）
      var off = e.name === 'NotAllowedError';
      hint(off ? '相機被關掉了\n請家人幫忙' : '相機打不開\n回首頁再按一次');
      $('#camHelp').textContent = off ? HELP.cam : '';
      say([{ text: off ? '相機被關掉了，請家人幫忙。' : '相機打不開，回首頁再按一次。' }]);
      return;
    }
    if (mine !== scanToken) return;
    var track = stream.getVideoTracks()[0];
    try { await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch (e) {}
    var caps = track.getCapabilities ? track.getCapabilities() : {};
    diag.torch = !!caps.torch; $('#torch').hidden = !caps.torch; setLabel($('#torch'), 'bulb', '開燈');
    var lock = null;
    try { lock = navigator.wakeLock ? await navigator.wakeLock.request('screen') : null; } catch (e) {}
    if (mine !== scanToken) { if (lock) lock.release().catch(function () {}); return; }
    wakeLock = lock;
    scanLoop(mine, skipDigits);
  }
  $('#toKey').addEventListener('click', function () { openKey(); });
  $('#torch').addEventListener('click', function () {
    if (!stream) return;
    torchOn = !torchOn;
    stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: torchOn }] }).catch(function () {});
    setLabel(this, 'bulb', torchOn ? '關燈' : '開燈');
  });

  // 畫面上的虛線框，換算成相機影像裡的範圍
  function guideRect() {
    var vr = video.getBoundingClientRect(), fr = $('#frame').getBoundingClientRect();
    var W = video.videoWidth, H = video.videoHeight;
    var k = Math.max(vr.width / W, vr.height / H);
    var ox = (vr.width - W * k) / 2, oy = (vr.height - H * k) / 2;
    var x = Math.max(0, (fr.left - vr.left - ox) / k), y = Math.max(0, (fr.top - vr.top - oy) / k);
    return { x: x, y: y, w: Math.min(W - x, fr.width / k), h: Math.min(H - y, fr.height / k) };
  }

  var NOFRAME_LIMIT = 8000;
  var LOSE_CONF = 0.85; // 要說「沒中」之前，字讀得不夠清楚就多對一次
  async function scanLoop(mine, skipDigits) {
    var t0 = performance.now(), prev = '', same = 0, noPeriod = 0, nagged = false, told = false, broken = 0;
    var litFrom = t0; // 工具準備好以後，才開始算「照太久」
    pending = { t0: t0, no: '', p: '', raw: [] };
    while (mine === scanToken) {
      // 工具還在下載或下載失敗時，講清楚是工具的問題，不要叫長輩調光線
      if (!engine.ocr) {
        litFrom = performance.now();
        if (!told && video.videoWidth && performance.now() - t0 > (diag.engineError ? 4000 : 12000)) {
          told = true;
          var failed = !!diag.engineError;
          hint(failed ? '照相功能沒下載好\n請按下面的按鈕' : '工具還在下載\n請等一下');
          say([{ text: failed ? '照相功能沒下載好，請按下面的按鈕。' : '工具還在下載，請等一下。' }]);
          $('#toKey').hidden = false;
        }
      } else if (told) { told = false; hint('把發票放進框框'); }
      if (!video.videoWidth || !engine.qr) { await sleep(150); continue; }
      if (diag.camera === '沒有畫面') { hint('把發票放進框框'); $('#camHelp').textContent = ''; } // 晚到的畫面
      diag.camera = video.videoWidth + '×' + video.videoHeight;
      var r;
      try {
        var bitmap = await createImageBitmap(video);
        r = await ask({ type: 'frame', bitmap: bitmap, roi: guideRect(), now: Date.now() }, [bitmap]);
      } catch (e) { diag.scanError = String(e); await sleep(300); continue; }
      if (mine !== scanToken) return;
      // 連續好幾張都出錯＝這支手機跑不動，早點講，別讓長輩一直照
      if (r.error && r.error !== '重新載入') {
        diag.scanError = r.error;
        if (++broken === 5) { nagged = true; $('#toKey').hidden = false; hint('這支手機照不出來\n請按下面的按鈕'); say([{ text: '這支手機照不出來，請按下面的按鈕。' }]); }
      } else if (!r.error) broken = 0;
      var secs = (performance.now() - t0) / 1000;
      var o = r.ocr;
      if (o) { pending.raw = o.lines.slice(0, 8); if (o.number) pending.no = o.number.letters + o.number.digits; if (o.period) pending.p = o.period.key; }
      // 按「下一張」後，上一張還在鏡頭前就先不理它
      var seen = r.qr ? r.qr.digits : (o && o.number ? o.number.digits : '');
      if (skipDigits && seen === skipDigits && secs < 6) { hint('這張剛剛對過了，換下一張'); t0 = pending.t0; await sleep(300); continue; }
      if (r.qr) return finish({ method: 'QR', digits: r.qr.digits, letters: r.qr.letters, period: r.qr.period, buyer: r.qr.buyer, total: r.qr.total, secs: secs });
      if (o && o.number && o.period) {
        var sig = o.number.digits + '|' + o.period.key;
        same = sig === prev ? same + 1 : 1; prev = sig;
        // 文字辨識要連續兩次讀到一樣才算；沒中又讀得不夠清楚時要三次（漏掉中獎最虧）
        var sure = o.number.conf >= LOSE_CONF || FP.judge({ digits: o.number.digits, period: o.period.key }, data, new Date()).kind !== 'lose';
        if (same >= (sure ? 2 : 3)) return finish({ method: '文字辨識', digits: o.number.digits, letters: o.number.letters, period: o.period.key, secs: secs, from: o.period.from, checked: o.period.checked, conf: o.number.conf, raw: o.lines.slice(0, 8) });
        hint('看到了，拿穩一下…');
      } else if (o && o.number) {
        if (++noPeriod === 3) { hint('上面的「幾月」要照清楚'); one('retry', '看不清楚是幾月。上面的年月要照清楚。'); nagged = true; $('#toKey').hidden = false; }
      } else if (r.rightOnly) {
        hint('要照到左邊的方塊或大字號碼');
      }
      if (secs > 15 && $('#toKey').hidden) $('#toKey').hidden = false;
      if (!nagged && engine.ocr && performance.now() - litFrom > 15000) { hint('發票放平，光線亮一點'); one('retry'); nagged = true; }
      await sleep(60);
    }
  }

  // ---------- 對獎結果 ----------
  var last = null;
  function describe(j) {
    var md = FP.mdText;
    switch (j.kind) {
      case 'win': {
        var big = j.prize.amount > 1000;
        var key = big ? 'winbig' : (j.prize.amount === 1000 ? 'win1000' : 'win200');
        var v = { cls: 'win', icon: 'star', title: '中獎了！', amount: j.prize.text, note: big ? '發票收好\n打給家人' : '帶發票和身分證\n到超商換', call: big,
          speech: [{ key: key, text: big ? '中大獎了！' + j.prize.text + '。發票收好，打電話給家人。' : phraseText(key) }] };
        if (j.notYet) {
          v.note = md(j.sch.claimStart) + '以後才能領\n先收好';
          v.speech = [{ key: 'notyet', text: '中獎了！' + j.prize.text + '。' + md(j.sch.claimStart) + '以後才能領，先收好。' }];
        } else if (j.soon) {
          v.note += '\n' + md(j.sch.claimEnd) + '以前要換';
          v.speech.push({ key: 'soon', text: '快過期了，' + md(j.sch.claimEnd) + '以前要去換。' });
        }
        return v;
      }
      case 'lose': return { cls: 'lose', title: '這張沒中', amount: '', note: '', speech: [{ key: 'lose' }] };
      case 'wait': return { cls: 'hold', icon: 'clock', title: '還沒開獎', amount: '先收好', note: md(j.sch.draw) + '再對', speech: [{ key: 'wait', text: '這張還沒開獎，先收好。' + md(j.sch.draw) + '再對。' }] };
      case 'today': return { cls: 'hold', icon: 'clock', title: '今天開獎', amount: '先收好', note: '號碼出來再對', speech: [{ key: 'nodata', text: '今天開獎，號碼還沒出來，先收好。' }] };
      case 'nodata': return { cls: 'hold', icon: 'clock', title: '號碼還沒更新', amount: '先收好', note: '請家人看一下', speech: [{ key: 'nodata' }] };
      case 'expired': return { cls: 'lose', title: '這張過期了', amount: '', note: '', speech: [{ key: 'expired' }] };
      case 'taxid': return { cls: 'hold', icon: 'people', title: '拿給家人看', amount: '', note: '這張打了公司統編', speech: [{ key: 'family', text: '這張有打公司統編，拿給家人看。' }] };
      default: return { cls: 'hold', icon: 'people', title: '拿給家人看', amount: '', note: '這張金額是 0 元', speech: [{ key: 'family', text: '這張金額是零元，拿給家人看。' }] };
    }
  }

  function render(inv, view) {
    $('#result').classList.remove('table'); $('#months').hidden = true;
    $('#card').className = 'card ' + view.cls;
    $('#rIcon').innerHTML = view.icon ? icon(view.icon) : '';
    $('#rTitle').textContent = view.title;
    $('#rAmount').textContent = view.amount;
    $('#rNote').textContent = view.note;
    // 後三碼放大加底線，方便和手上的發票對一下（不用紅色，紅色在號碼頁代表中獎）
    var num = $('#rNumber'); num.textContent = '';
    if (inv.digits) {
      num.appendChild(document.createTextNode((inv.letters ? inv.letters + '-' : '') + inv.digits.slice(0, -3)));
      var tailEl = document.createElement('em'); tailEl.textContent = inv.digits.slice(-3); num.appendChild(tailEl);
    }
    // 照相讀字看不出買方統編，中獎時提醒一下
    $('#rPeriod').textContent = (inv.period ? FP.periodLabel(inv.period) : '') + (inv.method === '文字辨識' && view.cls === 'win' ? '\n打公司統編的發票不能領' : '');
    var tel = settings.phone.replace(/[^\d+]/g, '');
    $('#call').hidden = !(view.call && tel);
    $('#call').href = 'tel:' + tel;
    $('#result').classList.toggle('bigwin', view.cls === 'win'); // 中獎畫面字多（大獎還多一顆「打給家人」），下面兩顆並排
    var scanned = inv.method !== '按鍵';
    setLabel($('#next'), scanned ? 'camera' : 'mic', scanned ? '再照一張' : '再對一張');
    $('#feedback').hidden = !scanned || !settings.test;
    $$('[data-fb]').forEach(function (b) { b.setAttribute('aria-pressed', 'false'); });
  }

  function finish(inv) {
    pending = null;
    var j = FP.judge(inv, data, new Date()), view = describe(j);
    // 月份只讀到表頭、沒有日期可對時，不直接叫長輩當過期丟掉
    if (j.kind === 'expired' && inv.method === '文字辨識' && !inv.checked)
      view = { cls: 'hold', icon: 'people', title: '拿給家人看', amount: '', note: '看起來過期了\n請家人看月份對不對', speech: [{ key: 'family', text: '這張看起來過期了，拿給家人看一下。' }] };
    // 掃出來沒中：把讀到的後三碼唸出來，讀錯了聽得出來
    if (j.kind === 'lose' && inv.method !== '按鍵') {
      view.note = '後三碼 ' + inv.digits.slice(-3);
      view.speech.push({ text: '後三碼，' + readDigits(inv.digits.slice(-3)) + '。' });
    }
    last = { inv: inv, view: view };
    show('result');
    render(inv, view);
    if (navigator.vibrate) navigator.vibrate(j.kind === 'win' ? [300, 150, 300, 150, 600] : 120);
    say(view.speech);
    if (inv.method !== '按鍵') {
      last.entry = { m: inv.method, s: Math.round(inv.secs * 10) / 10, no: (inv.letters || '') + inv.digits, p: inv.period, from: (inv.from || '') + (inv.checked ? '＋日期' : ''), ok: '', c: inv.conf ? Math.round(inv.conf * 100) / 100 : '', raw: inv.raw };
      addLog(last.entry);
    }
  }
  $('#start').addEventListener('click', function () { startScan(true); });
  $('#next').addEventListener('click', function () {
    if (last && last.inv.method === '按鍵') { hush(); return openKey(); } // 對一疊：直接按下一張的後三碼
    startScan(false, last && last.inv.digits);
  });
  $('#again').addEventListener('click', function () { if (last) say(last.view.speech); });
  $$('[data-fb]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (!last || !last.entry) return;
      last.entry.ok = b.dataset.fb; store.set('log', log);
      $$('[data-fb]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
    });
  });

  // ---------- 對後三碼 ----------
  // 不用先選月份：給後三碼，一次對所有還能領的期別；號碼對到了才問是幾月
  var kp = { period: '', tail: '', head: '', lead: '' };
  function keyView(entry) { $('#kPeriods').hidden = entry; $('#kEntry').hidden = !entry; }
  function openKey() {
    show('key');
    kp = { period: '', tail: '', head: '', lead: '' };
    keyView(true);
    stopListening(); said = null; closeConfirm(); $('#kHeard').textContent = '';
    titles(); drawSlots();
    one('howsay', Recognizer ? undefined : '請按後面三個號碼。');
  }
  function verb() { return Recognizer ? '講' : '按'; }
  function titleFor() { return kp.period ? kp.lead + '\n再' + verb() + '前面 5 碼' : '後三碼多少？'; }
  function titles() {
    $('#kTitle').textContent = titleFor();
    $('#kSub').textContent = kp.period ? FP.periodParts(kp.period).y + '年 ' + periodName(kp.period) + '的發票' : '發票號碼最後 3 個字';
  }
  function drawSlots() {
    var box = $('#slots'); box.textContent = '';
    var add = function (ch, cls) { var s = document.createElement('span'); s.textContent = ch; if (cls) s.className = cls; box.appendChild(s); };
    if (kp.period) {
      for (var i = 0; i < 5; i++) add(kp.head[i] || '');
      kp.tail.split('').forEach(function (c) { add(c, 'fixed'); });
    } else for (var j = 0; j < 3; j++) add(kp.tail[j] || '');
  }
  function checkTail() {
    if (!Object.keys(data.periods).length) return showNoData();
    var res = FP.checkAll(kp.tail, data, new Date());
    if (res.hits.length) askMonth(res); else showMiss(kp.tail, res);
  }
  // 號碼有對到：這時才請長輩看發票上的月份
  function askMonth(res) {
    var tail = kp.tail, box = $('#kPeriods');
    keyView(false); box.textContent = '';
    var add = function (label, tag, fn) {
      var b = document.createElement('button'); b.className = 'big';
      b.appendChild(document.createTextNode(label));
      if (tag) { var t = document.createElement('small'); t.textContent = tag; b.appendChild(t); }
      b.addEventListener('click', fn); box.appendChild(b);
    };
    var one1 = res.hits.length === 1;   // 只有一期對到就問「是不是」，兩期以上才問「哪一個」
    res.hits.forEach(function (c) { add((one1 ? '是 ' : '') + periodName(c.key), c.daysLeft <= 14 ? '快過期' : '', function () { chooseMonth(c); }); });
    add(one1 ? '不是' : '都不是', '', function () { hush(); showMiss(tail, res); });
    $('#kTitle').textContent = '號碼有對到！';
    $('#kSub').textContent = '後三碼 ' + tail + (one1 ? '\n發票最上面寫 ' + periodName(res.hits[0].key) + '嗎？' : '\n看發票最上面寫幾月？');
    if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    say([{ key: 'hitmonth', text: '號碼有對到！看發票最上面，是' + res.hits.map(function (c) { return periodName(c.key); }).join('，還是') + '嗎？' }]);
  }
  function chooseMonth(c) {
    kp.period = c.key; kp.lead = c.first ? '對到了！' : '可能中大獎！';
    keyView(true); $('#kHeard').textContent = ''; closeConfirm(); titles(); drawSlots();
    one(c.first ? 'hit3' : 'maybe', c.first ? '後三碼對到了！至少有兩百元。再' + verb() + '前面五個號碼，看中多少。' : '可能中大獎！再' + verb() + '前面五個號碼看看。');
  }
  // 沒對到：照發票上的月份分兩塊講清楚。還沒有號碼的月份一定要叫他留著
  function showMiss(tail, res) {
    var names = function (list) { return list.map(function (c) { return periodName(c.key); }); };
    var keep = names(res.pending), allWait = res.pending.every(function (c) { return c.why === 'wait'; });
    var stale = res.pending.some(function (c) { return c.why === 'nodata'; });
    var why = allWait ? '還沒開獎' : (stale ? '號碼沒更新，請家人看' : '號碼還沒出來');
    var speech = [];
    if (res.miss.length) speech.push({ key: 'nomatch', text: '開過獎的都沒中。' });
    if (keep.length) speech.push({ key: 'keep', text: keep.join('，和') + '的' + (allWait ? '還沒開獎' : (stale ? '號碼沒更新' : '號碼還沒出來')) + '，要先收好。' + (stale ? '請家人看一下。' : '') });
    last = { inv: { method: '按鍵' }, view: { speech: speech } };
    show('result');
    $('#result').classList.add('table'); $('#result').classList.remove('bigwin');
    $('#months').hidden = false; $('#call').hidden = true;
    setLabel($('#next'), 'mic', '再對一張');
    $('#mTail').textContent = '後三碼 ' + tail;
    $('#mMiss').hidden = !res.miss.length; $('#mMiss .mm').textContent = names(res.miss).join('　');
    $('#mKeep').hidden = !keep.length; $('#mKeep .mm').textContent = keep.join('　'); $('#mKeep .ms').textContent = why;
    if (navigator.vibrate) navigator.vibrate(120);
    say(speech);
  }
  function showNoData() {
    var view = { cls: 'hold', icon: 'clock', title: '號碼讀不到', amount: '先收好', note: '請家人看一下', speech: [{ key: 'nodata', text: '號碼讀不到，先收好。' }] };
    last = { inv: { method: '按鍵' }, view: view };
    show('result'); render({ method: '按鍵', digits: '' }, view); say(view.speech);
  }
  var fullEntry = function () { finish({ method: '按鍵', digits: kp.head + kp.tail, period: kp.period }); };
  function press(ch) {
    stopListening(); closeConfirm();
    if (ch === '清除') {
      if (kp.head.length) kp.head = kp.head.slice(0, -1);
      else { kp.tail = kp.tail.slice(0, -1); kp.period = ''; kp.lead = ''; }
      titles(); return drawSlots();
    }
    if (kp.tail.length < 3) {
      kp.tail += ch; drawSlots();
      if (kp.tail.length === 3) checkTail();
    } else if (kp.period && kp.head.length < 5) {
      kp.head += ch; drawSlots();
      if (kp.head.length === 5) fullEntry();
    }
  }

  // ---------- 用講的（手機內建國語辨識，要網路） ----------
  // 按了之後太久沒有任何回應（有些 iPhone 的主畫面版會這樣），就叫長輩改用按的
  var LISTEN_LIMIT = 12000;
  var Recognizer = window.SpeechRecognition || window.webkitSpeechRecognition;
  var listening = null, said = null;
  var voiceLog = store.get('voiceLog', []);
  function micButton(on) {
    setLabel($('#kMic'), 'mic', on ? '請說…（按一下取消）' : '按我，用講的');
    $('#kMic').classList.toggle('listening', on);
  }
  function stopListening() {
    if (listening) { var r = listening; listening = null; clearTimeout(r.watch); try { r.abort(); } catch (e) {} }
    micButton(false);
  }
  function closeConfirm() {
    if (said) $('#kTitle').textContent = titleFor();
    said = null;
    $('#kConfirm').hidden = true; $('#pad').hidden = false; $('#slots').hidden = false; $('#kVoice').hidden = !Recognizer;
  }
  function listen() {
    if (listening) return stopListening();
    hush(); // 先停掉自己的聲音，才不會聽到自己
    var n = kp.tail.length < 3 ? 3 : 5, r = new Recognizer(), got = false;
    var tip = n === 3 ? '一個字一個字講，像：八、三、五' : '一個字一個字講前面 5 個字';
    listening = r; r.lang = 'zh-TW'; r.interimResults = false; r.continuous = false; r.maxAlternatives = 5;
    micButton(true);
    $('#kHeard').textContent = tip;
    r.onresult = function (e) {
      if (listening !== r) return;
      got = true;
      var alts = Array.prototype.map.call(e.results[e.results.length - 1], function (a) { return a.transcript; });
      var digits = null;
      for (var i = 0; i < alts.length && !digits; i++) digits = FP.spokenDigits(alts[i], n);
      var entry = { heard: alts.slice(0, 3).join('／'), got: digits || '', ok: '' };
      voiceLog.push(entry); voiceLog = voiceLog.slice(-30); store.set('voiceLog', voiceLog);
      stopListening();
      if (digits) return confirmSaid(digits, entry);
      $('#kHeard').textContent = '沒聽清楚（聽到「' + alts[0] + '」），再按一次麥克風';
      say([{ text: '沒聽清楚，請再講一次。' }]);
    };
    r.onerror = function (e) {
      if (listening !== r || e.error === 'aborted') return;
      got = true; diag.voice = e.error; clearTimeout(r.watch);
      $('#kHeard').textContent = ({ 'not-allowed': '麥克風被關掉了，先用按的。' + HELP.mic, 'service-not-allowed': '這支手機不能用語音辨識，請用按的' + HELP.noVoice, network: '沒有網路，請用按的', 'no-speech': '沒聽到聲音，再按一次', 'audio-capture': '麥克風打不開' })[e.error] || '聽不到（' + e.error + '），請用按的';
    };
    r.onend = function () {
      if (listening !== r) return;
      stopListening();
      if (!got) $('#kHeard').textContent = '沒聽到聲音，再按一次';
    };
    try { r.start(); } catch (e) { diag.voice = e.name; stopListening(); $('#kHeard').textContent = '語音打不開，請用按的'; return; }
    r.watch = setTimeout(function () {
      if (listening !== r) return;
      diag.voice = 'timeout';
      stopListening();
      $('#kHeard').textContent = '聽不到，請用按的';
      say([{ text: '聽不到，請用按的。' }]);
    }, LISTEN_LIMIT);
  }
  function confirmSaid(digits, entry) {
    said = { digits: digits, entry: entry };
    $('#kSaid').textContent = digits.split('').join(' ');
    $('#kConfirm').hidden = false; $('#pad').hidden = true; $('#slots').hidden = true; $('#kVoice').hidden = true;
    $('#kTitle').textContent = '你講的是這個嗎？';
    say([{ text: '你說的是，' + readDigits(digits) + '。對的話，按「對」。' }]);
  }
  function answerSaid(yes) {
    if (!said) return;
    var digits = said.digits;
    said.entry.ok = yes ? '對' : '重講'; store.set('voiceLog', voiceLog);
    closeConfirm(); hush();
    if (!yes) return listen();
    if (digits.length === 3) { kp.tail = digits; kp.head = ''; kp.period = ''; drawSlots(); checkTail(); }
    else { kp.head = digits; drawSlots(); fullEntry(); }
  }
  $('#kMic').addEventListener('click', listen);
  $('#kYes').addEventListener('click', function () { answerSaid(true); });
  $('#kNo').addEventListener('click', function () { answerSaid(false); });
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '清除', '0', ''].forEach(function (ch) {
    var b = document.createElement(ch ? 'button' : 'span'); // 最後一格留空，0 保持在中間
    if (ch) { b.textContent = ch; if (ch.length > 1) b.className = 'word'; b.addEventListener('click', function () { press(ch); }); }
    $('#pad').appendChild(b);
  });
  $('#openKey').addEventListener('click', openKey);

  // ---------- 中獎號碼 ----------
  var numsKey = '';
  function claimablePeriods() { return FP.openPeriods(data, new Date()).ready.reverse(); }
  // 還沒有號碼的月份，例如「11、12月還沒開獎」
  function pendingText() {
    var list = FP.openPeriods(data, new Date()).pending;
    if (!list.length) return '';
    return list.map(function (c) { return periodName(c.key); }).join('和') + (list.every(function (c) { return c.why === 'wait'; }) ? '還沒開獎' : '號碼還沒出來');
  }
  function openNums() {
    show('nums');
    var list = claimablePeriods(), tabs = $('#nTabs');
    tabs.textContent = '';
    list.forEach(function (c) {
      var p = FP.periodParts(c.key), b = document.createElement('button');
      b.textContent = p.m + '、' + (p.m + 1) + '月';
      b.addEventListener('click', function () { hush(); drawNums(c.key); });
      b.dataset.p = c.key; tabs.appendChild(b);
    });
    if (list.length) drawNums(list[0].key);
    else { numsKey = ''; $('#nBody').textContent = '現在讀不到號碼。'; }
  }
  function drawNums(key) {
    numsKey = key;
    var n = data.periods[key], s = FP.schedule(key), body = $('#nBody');
    body.textContent = '';
    $$('#nTabs button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.p === key)); });
    // 紅字＝後三碼一樣就有獎，只能標在頭獎和增開六獎；特獎、特別獎要 8 碼全對，不標紅
    var box = function (title, list, red) {
      var d = document.createElement('div'); d.className = red ? 'numbox' : 'numbox small';
      var h = document.createElement('b'); h.textContent = title; d.appendChild(h);
      list.forEach(function (num) {
        var row = document.createElement('div');
        if (red) {
          row.appendChild(document.createTextNode(num.slice(0, -3)));
          var em = document.createElement('em'); em.textContent = num.slice(-3); row.appendChild(em);
        } else row.textContent = num;
        d.appendChild(row);
      });
      body.appendChild(d);
    };
    var miss = missingKey();
    if (miss) { // 預設顯示的是上一期，不講清楚長輩會拿新發票去比舊號碼
      body.appendChild(warnBox('alert', periodName(miss) + '號碼還沒更新\n下面是舊的，新發票先收好'));
    } else if (pendingText()) body.appendChild(warnBox('clock', pendingText() + '，先收好'));
    box('頭獎', n.first, true);
    if (n.extra && n.extra.length) box('增開六獎 200元', n.extra, true);
    var rows = [];
    n.special.forEach(function (x) { rows.push('特別獎 1000萬　' + x); });
    n.grand.forEach(function (x) { rows.push('特獎 200萬　' + x); });
    box('大獎：8 碼全部一樣', rows, false);
    var p = document.createElement('p'); p.className = 'note';
    p.textContent = '領獎到 ' + (s.claimEnd.getFullYear() - 1911) + '年' + FP.mdText(s.claimEnd);
    body.appendChild(p);
  }
  var readDigits = function (s) { return s.split('').map(function (d) { return '零一二三四五六七八九'[Number(d)]; }).join('、'); };
  $('#nRead').addEventListener('click', function () {
    var n = data.periods[numsKey];
    if (!n) return;
    var p = FP.periodParts(numsKey);
    var tails = n.first.concat(n.extra || []).map(function (x) { return readDigits(x.slice(-3)); });
    var miss = missingKey();
    var warn = miss ? [{ text: '注意，' + periodName(miss) + '的號碼還沒更新，新發票先收好。下面是舊的。' }]
      : (pendingText() ? [{ text: pendingText() + '，先收好。' }] : []);
    say(warn.concat([{ text: p.m + '月、' + (p.m + 1) + '月。後三碼跟下面一樣，就有中獎。' },
      { text: tails.join('。　') + '。' },
      { text: '大獎要八個字全部一樣，請看畫面。' }]));
  });
  $('#openNums').addEventListener('click', openNums);

  // ---------- 家人設定 ----------
  async function renderRecList() {
    var have = await recKeys(), box = $('#recList');
    box.textContent = '';
    PHRASES.forEach(function (ph) {
      var key = ph[0], done = have.indexOf(key) >= 0;
      var item = document.createElement('div'); item.className = 'item';
      var p = document.createElement('p');
      var b = document.createElement('b'); b.textContent = ph[1]; p.appendChild(b);
      if (done) { var mark = document.createElement('span'); mark.className = 'ok'; mark.innerHTML = '　' + icon('check') + '已錄'; p.appendChild(mark); }
      p.appendChild(document.createElement('br')); p.appendChild(document.createTextNode(ph[2]));
      var row = document.createElement('div'); row.className = 'row';
      var mk = function (name, label, fn, off) { var x = document.createElement('button'); setLabel(x, name, label); x.disabled = !!off; x.addEventListener('click', function () { fn(x); }); row.appendChild(x); };
      mk('dot', '錄音', function (btn) { toggleRecord(key, btn); });
      mk('play', '聽', async function () { hush(); var blob = await recGet(key); if (blob) playBlob(blob); }, !done);
      mk('', '刪除', async function () { await recDel(key); renderRecList(); }, !done);
      item.appendChild(p); item.appendChild(row); box.appendChild(item);
    });
  }
  async function toggleRecord(key, btn) {
    if (recorder) { if (recorder.key === key) recorder.stop(); return; }
    hush();
    try { recStream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) { alert('麥克風打不開（' + e.name + '）。' + HELP.rec); return; }
    var type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find(function (t) { return window.MediaRecorder && MediaRecorder.isTypeSupported(t); });
    var chunks = [];
    recorder = new MediaRecorder(recStream, type ? { mimeType: type } : {});
    recorder.key = key;
    recorder.ondataavailable = function (e) { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = async function () {
      var blob = new Blob(chunks, { type: recorder.mimeType });
      recStream.getTracks().forEach(function (t) { t.stop(); });
      recorder = null;
      if (blob.size) { await recPut(key, blob); if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); }
      renderRecList();
    };
    recorder.start();
    setLabel(btn, 'stop', '停'); btn.style.background = '#B00020'; btn.style.color = '#fff';
  }
  function voiceInfo() {
    var v = zhVoices();
    $('#voiceInfo').textContent = v.length ? '這支手機有 ' + v.length + ' 個中文聲音' : '目前沒抓到中文聲音清單（還是可能念得出來，按試聽確認）';
  }
  if (synth) synth.onvoiceschanged = voiceInfo;
  $('#openSetup').addEventListener('click', function () {
    show('setup'); $('#phone').value = settings.phone; voiceInfo(); renderRecList();
    $('#verInfo').textContent = '版本 ' + VERSION;
    $('#srcInfo').textContent = '中獎號碼：' + data.source + (data.updated ? '，更新 ' + data.updated.slice(0, 10) : '');
  });
  $('#testZh').addEventListener('click', function () { hush(); tts('你好。中獎了！兩百元。帶這張發票和身分證，到超商換。'); });
  $('#phone').addEventListener('input', function () { settings.phone = this.value; store.set('phone', this.value); });
  function applyFont() {
    document.documentElement.classList.toggle('huge', settings.font === 'huge');
    $$('[data-font]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.font === settings.font)); });
  }
  $$('[data-font]').forEach(function (b) { b.addEventListener('click', function () { settings.font = b.dataset.font; store.set('font', settings.font); applyFont(); }); });

  // 查讀錯號碼用的「號碼對嗎？」，平常關著
  function applyTest() { $$('[data-test]').forEach(function (b) { b.setAttribute('aria-pressed', String((b.dataset.test === 'on') === settings.test)); }); }
  $$('[data-test]').forEach(function (b) { b.addEventListener('click', function () { settings.test = b.dataset.test === 'on'; store.set('test', settings.test); applyTest(); }); });

  // ---------- 使用紀錄 ----------
  async function buildReport() {
    var have = await recKeys();
    var lines = ['【發票對獎使用紀錄】版本 ' + VERSION, '時間：' + new Date().toLocaleString('zh-TW'),
      '手機：' + navigator.userAgent.replace(/^Mozilla\/5\.0 /, ''),
      '畫面：' + screen.width + '×' + screen.height,
      '相機：' + (diag.camera || '這次沒開') + '；可開燈：' + (diag.torch ? '是' : '否或未知'),
      '國語語音：中文聲音 ' + zhVoices().length + ' 個；最後一次播放：' + diag.tts,
      '震動：' + (navigator.vibrate ? '支援' : '不支援'),
      '照相對獎：' + (canScan ? '支援' : '這支手機不支援'),
      '辨識工具：' + (diag.engineMs !== null ? '載入 ' + (diag.engineMs / 1000).toFixed(1) + ' 秒' : (diag.engineError || '還沒載完')),
      '號碼資料：' + Object.keys(data.periods).length + ' 期；' + data.source + '；' + data.updated,
      '自動抓號碼：' + (!autoCheck ? '讀不到狀態' : autoCheck.ok === null ? '還沒抓過' : (autoCheck.ok ? '成功 ' : '失敗 ') + autoCheck.checkedAt + ' ' + autoCheck.message),
      '台語錄音：' + have.length + '／' + PHRASES.length + ' 句'];
    if (diag.scanError) lines.push('掃描錯誤：' + diag.scanError);
    lines.push('語音輸入：' + (Recognizer ? '瀏覽器有' : '瀏覽器沒有') + (diag.voice ? '；最後一次錯誤：' + diag.voice : ''));
    voiceLog.forEach(function (e, i) { lines.push('　講' + (i + 1) + '：聽到「' + e.heard + '」→ ' + (e.got || '看不懂') + (e.ok ? '（按了' + e.ok + '）' : '')); });
    var count = { ok: 0, bad: 0, none: 0, fail: 0 };
    lines.push('', '掃描紀錄（方法｜秒｜讀到的號碼｜期別｜結果）');
    log.forEach(function (e, i) {
      var failed = e.m === '沒讀到';
      count[failed ? 'fail' : (e.ok || 'none')]++;
      lines.push((i + 1) + '. ' + e.m + '｜' + e.s + '秒｜' + (e.no || '-') + '｜' + (e.p || '-') + (e.from ? '(' + e.from + ')' : '') + (e.c ? '｜信心' + e.c : '') + (failed ? '' : '｜' + ({ ok: '一樣', bad: '不一樣' }[e.ok] || '沒按')));
      if ((failed || e.ok === 'bad') && e.raw && e.raw.length) lines.push('　讀到的字：' + e.raw.join('／'));
    });
    lines.push('合計 ' + log.length + ' 次：一樣 ' + count.ok + '、不一樣 ' + count.bad + '、沒按 ' + count.none + '、沒讀到 ' + count.fail);
    lines.push('', '遇到什麼問題（寫在這裡）：');
    $('#reportText').value = lines.join('\n');
  }
  $('#openReport').addEventListener('click', function () { show('report'); buildReport(); });
  $('#copy').addEventListener('click', function () {
    var t = $('#reportText'), btn = this;
    var ok = function () { btn.textContent = '已複製'; setTimeout(function () { btn.textContent = '複製'; }, 2000); };
    var fallback = function () { t.select(); if (document.execCommand('copy')) ok(); };
    if (navigator.clipboard) navigator.clipboard.writeText(t.value).then(ok, fallback); else fallback();
  });
  $('#clearLog').addEventListener('click', function () { if (confirm('要清除掃描紀錄嗎？')) { log = []; voiceLog = []; store.set('log', log); store.set('voiceLog', voiceLog); buildReport(); } });

  // ---------- 啟動 ----------
  // 手機可能把網頁留在背景好幾天，所以每次切回來都重抓一次號碼
  function loadNumbers() {
    fetch('numbers.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (j) { data = j; dataError = false; renderHome(); })
      .catch(function () { if (!Object.keys(data.periods).length) { dataError = true; renderHome(); } });
    fetch('status.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }).then(function (j) { autoCheck = j; }).catch(function () {});
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) { loadNumbers(); retryEngine(); } else if (current === 'scan') goHome();
  });

  applyFont();
  applyTest();
  renderHome();
  loadNumbers();
  if (!canScan) engineText('這支手機太舊，不能照相對獎\n請用「對後三碼」'); // 一打開就講，不等背景工作

  (async function () {
    if ('serviceWorker' in navigator) {
      try {
        await navigator.serviceWorker.register('sw.js');
        await Promise.race([new Promise(function (ok) {
          if (navigator.serviceWorker.controller) ok();
          else navigator.serviceWorker.addEventListener('controllerchange', function () { ok(); });
        }), sleep(3000)]);
      } catch (e) {}
    }
    startWorker();
  })();
})();
