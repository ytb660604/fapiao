#!/usr/bin/env python3
"""抓財政部統一發票中獎號碼（官方 RSS），寫進 numbers.json。GitHub Actions 會自動跑。"""
import datetime
import html
import json
import pathlib
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET

URL = 'https://invoice.etax.nat.gov.tw/invoice.xml'
TW = datetime.timezone(datetime.timedelta(hours=8))
HERE = pathlib.Path(__file__).resolve().parent


def grab(desc, label, digits):
    """取出「頭獎：12345678、23456789」這種段落裡指定位數的號碼"""
    found = []
    for m in re.finditer(label + r'\s*[：:]?\s*((?:\d+[\s、,，;；]*)+)', desc):
        found += [n for n in re.findall(r'\d+', m.group(1)) if len(n) == digits]
    return found


def parse_feed(raw):
    root = ET.fromstring(raw)
    periods, problems = {}, []
    for index, item in enumerate(root.iter('item')):
        title = (item.findtext('title') or '').strip()
        desc = html.unescape(re.sub(r'<[^>]+>', ' ', item.findtext('description') or ''))
        m = re.search(r'(\d{2,3})\s*年\s*0?(\d{1,2})\s*(?:月)?\s*[~～\-–—至、.]*\s*(?:0?\d{1,2})?\s*月', title)
        nums = {
            'special': grab(desc, '特別獎', 8),
            'grand': grab(desc, '特獎', 8),
            'first': grab(desc, '頭獎', 8),
        }
        extra = grab(desc, '增開六獎', 3)
        if extra:
            nums['extra'] = extra
        ok = m and int(m.group(2)) % 2 == 1 and nums['special'] and nums['grand'] and nums['first']
        if ok:
            periods[f'{int(m.group(1))}{int(m.group(2)):02d}'] = nums
        else:
            problems.append(f'第 {index + 1} 筆看不懂：標題={title!r} 內容={desc[:120]!r}')
            if index == 0:
                raise ValueError(problems[-1])  # 最新一期看不懂就整批不收
    if not periods:
        raise ValueError('RSS 裡沒有任何一期號碼')
    for p in problems:
        print(p)
    return periods


def main():
    now = datetime.datetime.now(TW)
    # 每個月會變一次內容，讓儲存庫有動靜，排程比較不會因為太久沒更新被停用
    (HERE / 'last-check.txt').write_text(now.strftime('%Y-%m') + '\n', encoding='utf-8')
    status = {'checkedAt': now.strftime('%Y-%m-%d %H:%M'), 'ok': False, 'message': ''}
    try:
        req = urllib.request.Request(URL, headers={'User-Agent': 'Mozilla/5.0 (fapiao-checker)'})
        with urllib.request.urlopen(req, timeout=60) as res:
            periods = parse_feed(res.read())
        target = HERE / 'numbers.json'
        old = json.loads(target.read_text(encoding='utf-8'))['periods'] if target.exists() else {}
        for key in periods:
            if key in old and old[key] != periods[key]:
                print(f'注意：{key} 的號碼和原本不同，改用官方 RSS：{old[key]} -> {periods[key]}')
        merged = {**old, **periods}
        merged = {k: merged[k] for k in sorted(merged, key=int, reverse=True)[:12]}
        if merged != old:
            target.write_text(json.dumps({'updated': now.strftime('%Y-%m-%d %H:%M'), 'source': '財政部官方 RSS', 'periods': merged},
                                         ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
        status.update(ok=True, message=f'讀到 {len(periods)} 期，最新 {max(periods, key=int)}')
    except Exception as err:  # 抓不到就沿用舊資料，並回報失敗
        status['message'] = f'{type(err).__name__}: {err}'[:300]
    (HERE / 'status.json').write_text(json.dumps(status, ensure_ascii=False) + '\n', encoding='utf-8')
    print(status)
    return 0 if status['ok'] else 1


if __name__ == '__main__':
    sys.exit(main())
