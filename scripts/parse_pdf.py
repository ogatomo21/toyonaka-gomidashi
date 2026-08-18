"""わが家のごみカレンダーPDFを解析して収集日程JSONを作る。

PDFの構造（A3縦・2ページ）:
  - 1ページ目 = 4〜9月、2ページ目 = 10〜3月。各ページ3列×2段の月グリッド。
  - 月見出しに西暦が入る（例「令和8年（2026年）4月」）ので年月はテキストから確定できる。
  - 日付は大きな数字テキスト、ごみ種別はセルを覆う合成画像アイコン。
  - アイコンは画素署名で data/icon_map.json 経由で種別に変換する。
  - 粗大ごみは紙面左上の「第N回目X曜日」テキストから取得（カレンダーには載らない）。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

import pymupdf

ROOT = Path(__file__).resolve().parent.parent

CAL_TOP, CAL_BOT = 330.0, 890.0
BLOCK_HALF_W = 140.0      # 月ブロックの左右半幅
BLOCK_H = 272.0           # 月見出し下端からブロック下端まで
DATE_MIN_H = 16.5         # 日付数字の最小文字高（本文・注釈を除外）
DATE_MAX_H = 21.0

MONTH_RE = re.compile(r"令和\d+年（(\d{4})年）(\d{1,2})月")
BULKY_RE = re.compile(r"第\s*(\d)\s*回目\s*([月火水木金土日])曜日")
WEEKDAY_IDX = {"月": 0, "火": 1, "水": 2, "木": 3, "金": 4, "土": 5, "日": 6}

GRID, QUANT = 10, 24


class ParseError(RuntimeError):
    pass


# ---------------------------------------------------------------- icon signature

def icon_signature(doc: pymupdf.Document, xref: int) -> str | None:
    """アイコン画像を GRID x GRID 平均色に量子化した署名。JPEG再エンコード差を吸収する。"""
    import hashlib

    try:
        pix = pymupdf.Pixmap(doc, xref)
    except Exception:
        return None
    if pix.alpha:
        pix = pymupdf.Pixmap(pix, 0)
    if pix.n != 3:
        try:
            pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
        except Exception:
            return None
        if pix.alpha:
            pix = pymupdf.Pixmap(pix, 0)

    w, h, s, stride = pix.width, pix.height, pix.samples, pix.stride
    out = []
    for gy in range(GRID):
        y0 = h * gy // GRID
        y1 = max(h * (gy + 1) // GRID, y0 + 1)
        for gx in range(GRID):
            x0 = w * gx // GRID
            x1 = max(w * (gx + 1) // GRID, x0 + 1)
            tr = tg = tb = n = 0
            for y in range(y0, y1):
                base = y * stride
                for x in range(x0, x1):
                    o = base + x * 3
                    tr += s[o]; tg += s[o + 1]; tb += s[o + 2]
                    n += 1
            out.append(f"{(tr // n) // QUANT}{(tg // n) // QUANT}{(tb // n) // QUANT}")
    return hashlib.md5(",".join(out).encode()).hexdigest()[:12]


# ---------------------------------------------------------------- page parsing

def month_blocks(page: pymupdf.Page) -> list[tuple[int, int, float, float, float, float]]:
    """月見出しを探して (year, month, x0, x1, y0, y1) を返す。"""
    blocks = []
    for x0, y0, x1, y1, text, *_ in page.get_text("words"):
        m = MONTH_RE.fullmatch(text.strip())
        if not m:
            continue
        cx = (x0 + x1) / 2
        blocks.append((int(m.group(1)), int(m.group(2)),
                       cx - BLOCK_HALF_W, cx + BLOCK_HALF_W, y1, y1 + BLOCK_H))
    return blocks


def date_cells(page: pymupdf.Page, blk) -> list[tuple[int, float, float]]:
    """ブロック内の日付数字を (day, x0, y0) で返す。"""
    _y, _m, bx0, bx1, by0, by1 = blk
    cells = []
    for x0, y0, x1, y1, text, *_ in page.get_text("words"):
        t = text.strip()
        if not re.fullmatch(r"\d{1,2}", t):
            continue
        d = int(t)
        if not 1 <= d <= 31:
            continue
        if not (DATE_MIN_H <= y1 - y0 <= DATE_MAX_H):
            continue
        if not (bx0 <= x0 <= bx1 and by0 <= y0 <= by1):
            continue
        cells.append((d, x0, y0))
    return cells


def page_icons(doc: pymupdf.Document, page: pymupdf.Page, cache: dict) -> list[tuple[str, tuple]]:
    """カレンダー領域のセルアイコンを (signature, bbox) で返す。"""
    icons = []
    for ii in page.get_image_info(xrefs=True):
        w, h, bbox, xref = ii["width"], ii["height"], ii["bbox"], ii["xref"]
        if xref == 0 or not (55 <= w <= 70 and 58 <= h <= 72):
            continue
        if not (CAL_TOP <= bbox[1] <= CAL_BOT):
            continue
        if xref not in cache:
            cache[xref] = icon_signature(doc, xref)
        sig = cache[xref]
        if sig:
            icons.append((sig, bbox))
    return icons


def parse_pdf(path: Path, icon_map: dict[str, list[str]], strict: bool = True) -> dict:
    doc = pymupdf.open(path)
    days: dict[str, set[str]] = defaultdict(set)
    unknown: dict[str, int] = defaultdict(int)
    months_seen: set[tuple[int, int]] = set()
    unmatched = 0
    xref_cache: dict[int, str | None] = {}

    bulky = None
    top = doc[0].get_text("text", clip=pymupdf.Rect(10, 95, 295, 160))
    mb = BULKY_RE.search(" ".join(top.split()).replace(" ", ""))
    if mb:
        bulky = {"nth": int(mb.group(1)), "weekday": WEEKDAY_IDX[mb.group(2)],
                 "weekday_ja": mb.group(2)}

    for pno in range(len(doc)):
        page = doc[pno]
        icons = page_icons(doc, page, xref_cache)
        for blk in month_blocks(page):
            year, month, bx0, bx1, by0, by1 = blk
            if (year, month) in months_seen:
                continue          # 同一月の見出しが複数マッチした場合は最初だけ使う
            cells = date_cells(page, blk)
            if not cells:
                continue
            months_seen.add((year, month))

            # 日付アンカー（セル左上）とアイコン左上を突き合わせる
            for sig, bbox in icons:
                ix0, iy0 = bbox[0], bbox[1]
                if not (bx0 <= ix0 <= bx1 and by0 <= iy0 <= by1):
                    continue
                best, bestd = None, 1e9
                for d, dx0, dy0 in cells:
                    ddx, ddy = dx0 - ix0, dy0 - iy0
                    if not (-8 <= ddx <= 14 and -14 <= ddy <= 10):
                        continue
                    dist = abs(ddx) + abs(ddy)
                    if dist < bestd:
                        best, bestd = d, dist
                if best is None:
                    unmatched += 1
                    continue
                cats = icon_map.get(sig)
                if cats is None:
                    unknown[sig] += 1
                    continue
                try:
                    key = date(year, month, best).isoformat()
                except ValueError:
                    unmatched += 1
                    continue
                days[key].update(cats)
    doc.close()

    if strict and unknown:
        raise ParseError(
            f"{path.name}: 未知のアイコン署名 {dict(unknown)} — "
            f"scripts/cluster_icons.py で iconsheet.png を作り data/icon_map.json に追記してください"
        )

    return {
        "months": sorted(months_seen),
        "days": {k: sorted(v) for k, v in sorted(days.items())},
        "bulky": bulky,
        "unmatched_icons": unmatched,
        "unknown_signatures": dict(unknown),
    }


# ---------------------------------------------------------------- bulky expansion

def nth_weekday_dates(year: int, month: int, nth: int, weekday: int) -> date | None:
    """その月の第nth X曜日を返す（月曜=0）。"""
    d = date(year, month, 1)
    shift = (weekday - d.weekday()) % 7
    d = d + timedelta(days=shift + 7 * (nth - 1))
    return d if d.month == month else None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--year", type=int, default=2026)
    ap.add_argument("--areas", default="", help="例 1,2,3（既定は全件）")
    ap.add_argument("--out", default="")
    ap.add_argument("--loose", action="store_true", help="未知アイコンでも中断しない")
    args = ap.parse_args()

    icon_map = json.loads((ROOT / "data" / "icon_map.json").read_text("utf-8"))["signatures"]
    areas_meta = json.loads((ROOT / "tmp" / f"areas_{args.year}.json").read_text("utf-8"))["areas"]
    if args.areas:
        want = {int(x) for x in args.areas.split(",")}
        areas_meta = [a for a in areas_meta if a["id"] in want]

    out_areas = []
    problems = []
    for a in areas_meta:
        pdf = ROOT / "tmp" / "pdf" / f"{args.year}_{a['id']}.pdf"
        if not pdf.exists():
            problems.append(f"area {a['id']}: PDF なし")
            continue
        r = parse_pdf(pdf, icon_map, strict=not args.loose)

        # 粗大ごみを日付に展開
        bulky_days = []
        if r["bulky"]:
            for (yy, mm) in r["months"]:
                d = nth_weekday_dates(yy, mm, r["bulky"]["nth"], r["bulky"]["weekday"])
                if d:
                    bulky_days.append(d.isoformat())

        out_areas.append({
            "id": a["id"],
            "towns": a["towns"],
            "pdf_url": a["pdf_url"],
            "bulky": r["bulky"],
            "bulky_days": sorted(bulky_days),
            "days": r["days"],
        })
        n_days = len(r["days"])
        flag = "" if not r["unmatched_icons"] else f"  unmatched={r['unmatched_icons']}"
        print(f"area {a['id']:2d}: months={len(r['months'])} days={n_days} "
              f"bulky={r['bulky']['nth'] if r['bulky'] else None}"
              f"{r['bulky']['weekday_ja'] if r['bulky'] else ''}{flag}", flush=True)
        if len(r["months"]) != 12:
            problems.append(f"area {a['id']}: 月数 {len(r['months'])} != 12")
        if r["unmatched_icons"]:
            problems.append(f"area {a['id']}: 未対応アイコン {r['unmatched_icons']} 個")

    payload = {
        "year": args.year,
        "source": "https://www.city.toyonaka.osaka.jp/kurashi/gomi_risaikuru_bika/gomi_recycl_bika_to/syuusyuunittei.html",
        "areas": out_areas,
    }
    dest = Path(args.out) if args.out else ROOT / "src" / "data" / f"schedule_{args.year}.json"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), "utf-8")
    print(f"\nwrote {dest}  areas={len(out_areas)}  size={dest.stat().st_size // 1024}KB")

    if problems:
        print("\n=== 要確認 ===")
        for p in problems:
            print(" ", p)
        return 1
    print("問題なし")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
