"""全PDFのセルアイコンをピクセル署名でクラスタリングし、目視特定用コンタクトシートを作る。

アイコンは合成画像（例: ビン+缶+小電）で、同じ絵柄でもPDF内で再エンコードされ
バイトハッシュが変わる。そのため画素を正規化した署名でまとめる。
"""
import collections
import hashlib
import json
import sys
from pathlib import Path

import pymupdf

CAL_TOP, CAL_BOT = 330.0, 890.0
GRID = 10  # 署名の分割数
QUANT = 24  # 量子化幅（JPEG再エンコード差を吸収）


def icon_signature(doc: pymupdf.Document, xref: int) -> str | None:
    """アイコン画像を GRID x GRID の平均色に落として量子化した署名を返す。"""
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

    w, h, s = pix.width, pix.height, pix.samples
    stride = pix.stride
    vals = []
    for gy in range(GRID):
        y0, y1 = h * gy // GRID, max(h * (gy + 1) // GRID, h * gy // GRID + 1)
        for gx in range(GRID):
            x0, x1 = w * gx // GRID, max(w * (gx + 1) // GRID, w * gx // GRID + 1)
            tr = tg = tb = n = 0
            for y in range(y0, y1):
                base = y * stride
                for x in range(x0, x1):
                    o = base + x * 3
                    tr += s[o]; tg += s[o + 1]; tb += s[o + 2]
                    n += 1
            vals.append(((tr // n) // QUANT, (tg // n) // QUANT, (tb // n) // QUANT))
    flat = ",".join(f"{r}{g}{b}" for r, g, b in vals)
    return hashlib.md5(flat.encode()).hexdigest()[:12]


def collect(pdf_paths: list[Path]) -> tuple[dict, collections.Counter]:
    sample: dict[str, tuple[Path, int, int, tuple]] = {}
    counts: collections.Counter = collections.Counter()
    for p in pdf_paths:
        doc = pymupdf.open(p)
        for pno in range(len(doc)):
            page = doc[pno]
            seen_xref: dict[int, str | None] = {}
            for ii in page.get_image_info(xrefs=True):
                w, h, bbox, xref = ii["width"], ii["height"], ii["bbox"], ii["xref"]
                if xref == 0 or not (55 <= w <= 70 and 58 <= h <= 72):
                    continue
                if not (CAL_TOP <= bbox[1] <= CAL_BOT):
                    continue
                if xref not in seen_xref:
                    seen_xref[xref] = icon_signature(doc, xref)
                sig = seen_xref[xref]
                if sig is None:
                    continue
                counts[sig] += 1
                sample.setdefault(sig, (p, pno, xref, bbox))
        doc.close()
    return sample, counts


def sheet(sample: dict, counts: collections.Counter, out: Path) -> list[str]:
    keys = sorted(sample, key=lambda k: -counts[k])
    ZOOM, COLS, PAD, LABEL_H = 6.0, 6, 16, 26
    tiles = []
    for i, k in enumerate(keys):
        p, pno, _xref, bbox = sample[k]
        d = pymupdf.open(p)
        pix = d[pno].get_pixmap(matrix=pymupdf.Matrix(ZOOM, ZOOM), clip=pymupdf.Rect(bbox))
        tiles.append((i, k, pix))
        d.close()
    tw = max(t[2].width for t in tiles)
    th = max(t[2].height for t in tiles)
    rows = (len(tiles) + COLS - 1) // COLS
    pw = COLS * (tw + PAD) + PAD
    ph = rows * (th + LABEL_H + PAD) + PAD
    doc = pymupdf.open()
    page = doc.new_page(width=pw, height=ph)
    page.draw_rect(pymupdf.Rect(0, 0, pw, ph), fill=(1, 1, 1))
    for i, k, pix in tiles:
        r, c = divmod(i, COLS)
        x = PAD + c * (tw + PAD)
        y = PAD + r * (th + LABEL_H + PAD)
        rect = pymupdf.Rect(x, y + LABEL_H, x + pix.width, y + LABEL_H + pix.height)
        page.insert_image(rect, pixmap=pix)
        page.draw_rect(rect, color=(0.6, 0.6, 0.6), width=0.8)
        page.insert_text((x + 2, y + 18), f"#{i} n={counts[k]}", fontsize=13, color=(0.85, 0, 0))
    doc[0].get_pixmap(dpi=100).save(out)
    return keys


if __name__ == "__main__":
    root = Path(__file__).resolve().parent.parent
    pdfs = sorted((root / "tmp" / "pdf").glob("2026_*.pdf"), key=lambda p: int(p.stem.split("_")[1]))
    if len(sys.argv) > 1:
        pdfs = pdfs[: int(sys.argv[1])]
    print(f"scanning {len(pdfs)} pdfs...", flush=True)
    sample, counts = collect(pdfs)
    print(f"distinct icon signatures: {len(sample)}  total placements: {sum(counts.values())}")
    keys = sheet(sample, counts, root / "tmp" / "iconsheet.png")
    meta = {
        k: {"index": i, "count": counts[k], "sample": str(sample[k][0].name), "page": sample[k][1]}
        for i, k in enumerate(keys)
    }
    (root / "tmp" / "iconsigs.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), "utf-8")
    for i, k in enumerate(keys):
        print(f"#{i:2d} {k} n={counts[k]:5d} sample={sample[k][0].name} p{sample[k][1]}")
