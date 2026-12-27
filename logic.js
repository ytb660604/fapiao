/* 發票對獎：期別、領獎期限、對獎、QR 與文字辨識結果解析。
   全部是純函式，網頁、背景工作（worker）和 node 測試都用同一份。 */
(function (root) {
  'use strict';

  // ---------- 期別與期限 ----------
  // 期別代碼 = 民國年 + 該期第一個月，例如 115年9-10月 → "11509"
  function periodKey(rocYear, month) {
    var start = month % 2 === 1 ? month : month - 1;
    return String(rocYear) + String(start).padStart(2, '0');
  }
  function periodParts(key) {
    return { y: Number(key.slice(0, -2)), m: Number(key.slice(-2)) };
  }
  function periodLabel(key) {
    var p = periodParts(key);
    return p.y + '年' + p.m + '-' + (p.m + 1) + '月';
  }
  function day(y, m, d) { return new Date(y, m - 1, d); } // m 超過 12 會自動進位到隔年
  function today0(now) { return new Date(now.getFullYear(), now.getMonth(), now.getDate()); }
  function weekendShift(d) { // 截止日遇週六、週日順延到週一
    var w = d.getDay();
    if (w === 6) d.setDate(d.getDate() + 2);
    else if (w === 0) d.setDate(d.getDate() + 1);
    return d;
  }
  function schedule(key) {
    var p = periodParts(key), ad = p.y + 1911;
    return {
      draw: day(ad, p.m + 2, 25),
      claimStart: day(ad, p.m + 3, 6),
      claimEnd: weekendShift(day(ad, p.m + 6, 5))
    };
  }
  function mdText(d) { return (d.getMonth() + 1) + '月' + d.getDate() + '日'; }

  // ---------- 對獎 ----------
  var PRIZES = {
    special: { id: 'special', name: '特別獎', text: '一千萬元', amount: 10000000 },
    grand: { id: 'grand', name: '特獎', text: '兩百萬元', amount: 2000000 },
    8: { id: 'first', name: '頭獎', text: '二十萬元', amount: 200000 },
    7: { id: 'second', name: '二獎', text: '四萬元', amount: 40000 },
    6: { id: 'third', name: '三獎', text: '一萬元', amount: 10000 },
    5: { id: 'fourth', name: '四獎', text: '四千元', amount: 4000 },
    4: { id: 'fifth', name: '五獎', text: '一千元', amount: 1000 },
    3: { id: 'sixth', name: '六獎', text: '兩百元', amount: 200 }
  };

  function matchPrize(digits, nums) {
    if ((nums.special || []).indexOf(digits) >= 0) return PRIZES.special;
    if ((nums.grand || []).indexOf(digits) >= 0) return PRIZES.grand;
    var best = 0;
    (nums.first || []).forEach(function (f) {
      for (var len = 8; len >= 3; len--) {
        if (digits.slice(-len) === f.slice(-len)) { if (len > best) best = len; break; }
      }
    });
    if (best) return PRIZES[best];
    if ((nums.extra || []).some(function (x) { return digits.slice(-x.length) === x; })) return PRIZES[3];
    return null;
  }

  // inv: { digits:'12345678', period:'11509', buyer?:'00000000', total?:number }
  function judge(inv, data, now) {
    var sch = schedule(inv.period), t = today0(now);
    var nums = data && data.periods ? data.periods[inv.period] : null;
    if (t > sch.claimEnd) return { kind: 'expired', sch: sch };
    if (inv.buyer && inv.buyer !== '00000000') return { kind: 'taxid', sch: sch };
    if (inv.total === 0) return { kind: 'zero', sch: sch };
    if (t < sch.draw) return { kind: 'wait', sch: sch };
    if (!nums) return { kind: t > sch.draw ? 'nodata' : 'today', sch: sch }; // today：開獎日當天、號碼還沒抓到
    var prize = matchPrize(inv.digits, nums);
    if (!prize) return { kind: 'lose', sch: sch };
    var daysLeft = Math.round((sch.claimEnd - t) / 86400000);
    var notYet = t < sch.claimStart;
    return { kind: 'win', prize: prize, sch: sch, notYet: notYet, soon: !notYet && daysLeft <= 14, daysLeft: daysLeft };
  }

  // 按末三碼：特別獎、特獎要 8 碼全對；頭獎（含二到六獎）最少要末 3 碼一樣。
  // 兩邊末 3 碼都對不到，就一定沒中。
  function checkLast3(last3, nums) {
    var same = function (n) { return n.slice(-3) === last3; };
    return {
      first: (nums.first || []).some(same) || (nums.extra || []).some(same),
      big: (nums.special || []).some(same) || (nums.grand || []).some(same)
    };
  }

  // 手上可能有、還用得到的發票期別（那兩個月已經開始、領獎期限還沒過），由舊到新。
  // ready：開過獎、號碼也抓到了，可以直接對。
  // pending：還沒有號碼可對（還沒開獎、今天才開、或自動更新沒成功），這種發票絕對不能叫人丟。
  function openPeriods(data, now) {
    var t = today0(now), y = t.getFullYear() - 1911, ready = [], pending = [];
    for (var yy = y - 1; yy <= y; yy++) {
      for (var m = 1; m <= 11; m += 2) {
        var key = periodKey(yy, m), s = schedule(key);
        if (s.claimEnd < t || day(yy + 1911, m, 1) > t) continue;
        var c = { key: key, sch: s, daysLeft: Math.round((s.claimEnd - t) / 86400000) };
        if (t >= s.draw && data && data.periods && data.periods[key]) ready.push(c);
        else { c.why = t < s.draw ? 'wait' : (t > s.draw ? 'nodata' : 'today'); pending.push(c); }
      }
    }
    return { ready: ready, pending: pending };
  }

  // 只給後三碼：一次對所有可以對的期別，長輩不用先選月份
  // hits：後三碼有對到的期別；miss：確定沒中的期別（兩者都是新的排前面）
  function checkAll(last3, data, now) {
    var p = openPeriods(data, now), hits = [], miss = [];
    p.ready.reverse().forEach(function (c) {
      var h = checkLast3(last3, data.periods[c.key]);
      c.first = h.first; c.big = h.big;
      (h.first || h.big ? hits : miss).push(c);
    });
    return { hits: hits, miss: miss, pending: p.pending };
  }

  // 首頁提醒：最快到期的那一期、下一次開獎
  function reminders(data, now) {
    var t = today0(now), claim = null, next = null;
    var y = t.getFullYear() - 1911;
    for (var yy = y - 1; yy <= y; yy++) {
      for (var m = 1; m <= 11; m += 2) {
        var key = periodKey(yy, m), s = schedule(key);
        if (t >= s.claimStart && t <= s.claimEnd && (!claim || s.claimEnd < claim.sch.claimEnd)) claim = { key: key, sch: s };
        if (s.draw > t && (!next || s.draw < next.sch.draw)) next = { key: key, sch: s };
      }
    }
    return { claim: claim, next: next };
  }

  // 開獎日已過、卻還沒有號碼的期別（代表自動更新沒成功），回最新的那一期
  function missingNumbers(data, now) {
    var late = openPeriods(data, now).pending.filter(function (c) { return c.why === 'nodata'; });
    return late.length ? late[late.length - 1].key : null;
  }

  // ---------- 電子發票左方 QR ----------
  // 字軌號碼10 日期7(民國) 隨機碼4 銷售額8(16進位) 總計額8(16進位) 買方統編8 賣方統編8 加密24
  var QR_RE = /^([A-Z]{2})(\d{8})(\d{3})(\d{2})(\d{2})(\d{4})([0-9A-Fa-f]{8})([0-9A-Fa-f]{8})(\d{8})(\d{8})/;
  function parseQR(text) {
    var m = QR_RE.exec(text || '');
    if (!m) return null;
    var month = Number(m[4]), dd = Number(m[5]);
    if (month < 1 || month > 12 || dd < 1 || dd > 31) return null;
    return {
      letters: m[1], digits: m[2], rocYear: Number(m[3]), month: month, day: dd,
      total: parseInt(m[8], 16), buyer: m[9], period: periodKey(Number(m[3]), month)
    };
  }

  // ---------- 用講的數字 ----------
  // 國語語音辨識可能回「835」「八三五」「八百三十五」，有時是同音字
  var SPOKEN = {};
  ['零〇○洞靈鈴玲', '一么幺壹衣依醫', '二兩貳而耳', '三參叁山', '四肆寺', '五伍舞午無', '六陸溜劉', '七柒拐漆', '八捌爸', '九玖勾酒久']
    .forEach(function (chars, n) { Array.from(chars).forEach(function (c) { SPOKEN[c] = String(n); }); });

  // 剛好聽出 n 位數才回傳，否則回 null（寧可請他重講，不猜）
  function spokenDigits(text, n) {
    var s = normalize(text).replace(/(末|後|后)(三|3)(碼|码|個字|位)?|號碼|是|[\s,，、.。!?\-啊喔哦嗯呃啦耶喲呦唷欸吼齁厚嘛呢吧的號号]/g, '');
    if (!s) return null;
    if (s.indexOf('百') >= 0 || s.indexOf('十') >= 0) { // 「八百三十五」「三百五」這種念法
      if (n !== 3) return null;
      var t = Array.from(s).map(function (c) { return SPOKEN[c] !== undefined ? SPOKEN[c] : c; }).join('');
      var m = /^([1-9])百(?:0([1-9])|([1-9])十([1-9])?|([1-9]))?$/.exec(t);
      if (!m) return null;
      if (m[2]) return m[1] + '0' + m[2];
      if (m[3]) return m[1] + m[3] + (m[4] || '0');
      return m[1] + (m[5] || '0') + '0';
    }
    var out = '';
    var chars = Array.from(s);
    for (var i = 0; i < chars.length; i++) {
      if (/\d/.test(chars[i])) out += chars[i];
      else if (SPOKEN[chars[i]] !== undefined) out += SPOKEN[chars[i]];
      else return null;
    }
    return out.length === n ? out : null;
  }

  // ---------- 文字辨識結果 ----------
  function normalize(s) {
    return String(s)
      .replace(/[\uFF01-\uFF5E]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/[\u2010-\u2015\u2212_]/g, '-')
      .replace(/\u3000/g, ' ');
  }

  // lines: [{text, probs:[每個字的信心值], box:{x,y,w,h}}]，把同一橫列的框接起來
  function joinRows(lines) {
    var sorted = lines.slice().sort(function (a, b) { return a.box.y - b.box.y; });
    var rows = [];
    sorted.forEach(function (l) {
      var row = rows.find(function (r) { return Math.abs(r.y - l.box.y) < Math.min(r.h, l.box.h) * 0.6; });
      if (row) row.items.push(l);
      else rows.push({ y: l.box.y, h: l.box.h, items: [l] });
    });
    return rows.filter(function (r) { return r.items.length > 1; }).map(function (r) {
      r.items.sort(function (a, b) { return a.box.x - b.box.x; });
      var text = '', probs = [], h = 0;
      r.items.forEach(function (it, i) {
        if (i) { text += ' '; probs.push(1); }
        text += it.text; probs = probs.concat(it.probs);
        h = Math.max(h, it.box.h);
      });
      return { text: text, probs: probs, box: { h: h } };
    });
  }

  // 找「兩個英文字母 + 8 位數字」。一定要有字母，避免把統一編號當成發票號碼
  function findNumber(lines) {
    var all = lines.concat(joinRows(lines)), found = [];
    var re = /(^|[^A-Z0-9])([A-Z]{2})[ ]?[-.]?[ ]?(\d{4})[ ]?(\d{4})(?!\d)/g;
    all.forEach(function (l) {
      var chars = Array.from(l.text), norm = chars.map(function (c) { return normalize(c).toUpperCase(); }).join('');
      if (norm.length !== chars.length) return;
      var m; re.lastIndex = 0;
      while ((m = re.exec(norm))) {
        var from = m.index + m[1].length, to = m.index + m[0].length;
        var conf = 1;
        for (var i = from; i < to; i++) {
          if (/[A-Z0-9]/.test(norm[i]) && l.probs[i] !== undefined) conf = Math.min(conf, l.probs[i]);
        }
        found.push({ letters: m[2], digits: m[3] + m[4], conf: conf, h: l.box ? l.box.h : 0 });
      }
    });
    // 發票號碼印得大。先留下字最大的那一群，再挑信心最高的，免得被小字的流水號搶走
    var tallest = found.reduce(function (a, c) { return Math.max(a, c.h); }, 0);
    return found.filter(function (c) { return c.h >= tallest * 0.8; })
      .sort(function (a, b) { return b.conf - a.conf; })[0] || null;
  }

  // 找期別。優先用「115年9-10月」這種表頭；沒有才用開立日期。兩邊矛盾就回 null（不猜）
  // checked：表頭和日期兩邊都讀到、而且一致
  function findPeriod(lines, now) {
    var cur = now.getFullYear() - 1911, t = today0(now);
    var all = lines.concat(joinRows(lines));
    var pair = new Set(), single = new Set(), dates = new Set();
    all.forEach(function (l) {
      var s = normalize(l.text).replace(/\s+/g, '');
      var m, re = /(1\d{2})年(\d{1,2})(?:月)?(?:[-~,.、丶・･·\/至一]*(\d{1,2}))?月/g;
      while ((m = re.exec(s))) {
        var y = Number(m[1]), m1 = Number(m[2]), m2 = m[3] === undefined ? null : Number(m[3]);
        if (y < cur - 1 || y > cur || m1 < 1 || m1 > 12) continue;
        if (m2 === null) single.add(periodKey(y, m1));
        else if (m1 % 2 === 1 && m2 === m1 + 1) pair.add(periodKey(y, m1));
      }
      // 分隔號常被漏讀：「7、8月份」會變成「78月份」
      var jre = /(1\d{2})年(\d{2,4})月(份)?/g;
      while ((m = jre.exec(s))) {
        var jy = Number(m[1]), digits = m[2];
        if (jy < cur - 1 || jy > cur) continue;
        for (var cut = 1; cut < digits.length; cut++) {
          var a = Number(digits.slice(0, cut)), b = Number(digits.slice(cut));
          // 「12月」沒有「份」字時是十二月，不是一、二月
          if (a % 2 === 1 && b === a + 1 && b <= 12 && (digits !== '12' || m[3])) pair.add(periodKey(jy, a));
        }
      }
      var dre = /(^|\D)(20\d{2}|1\d{2})[-\/.](\d{1,2})[-\/.](\d{1,2})(?!\d)/g;
      var plain = normalize(l.text);
      while ((m = dre.exec(plain))) {
        var yy = Number(m[2]); if (yy > 1911) yy -= 1911;
        var mm = Number(m[3]), dd = Number(m[4]);
        if (yy < cur - 1 || yy > cur || mm < 1 || mm > 12 || dd < 1 || dd > 31) continue;
        if (day(yy + 1911, mm, dd) > t) continue; // 未來的日期不是開立日
        dates.add(periodKey(yy, mm));
      }
    });
    if (pair.size > 1) return null;
    var cands = pair.size ? pair : single;
    if (cands.size === 1) {
      var k = cands.values().next().value;
      if (dates.size && !dates.has(k)) return null; // 其中一邊讀錯了
      return { key: k, from: '表頭', checked: dates.has(k) };
    }
    if (cands.size === 0 && dates.size === 1) return { key: dates.values().next().value, from: '日期', checked: false };
    return null;
  }

  var api = {
    periodKey: periodKey, periodParts: periodParts, periodLabel: periodLabel, schedule: schedule,
    mdText: mdText, PRIZES: PRIZES, matchPrize: matchPrize, judge: judge, reminders: reminders, missingNumbers: missingNumbers,
    checkLast3: checkLast3, openPeriods: openPeriods, checkAll: checkAll, spokenDigits: spokenDigits,
    parseQR: parseQR, normalize: normalize, joinRows: joinRows, findNumber: findNumber, findPeriod: findPeriod
  };
  root.FP = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
