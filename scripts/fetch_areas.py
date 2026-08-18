"""豊中市ごみカレンダーの索引ページからエリア(1..60)とPDF URL・町名を抽出する。"""
import json
import re
import sys
import urllib.request
from pathlib import Path

BASE = "https://www.city.toyonaka.osaka.jp/kurashi/gomi_risaikuru_bika/bunbetsu_dashikata"
ROWS = ["a", "ka", "sa", "ta", "na", "ha", "ma", "yw"]
UA = "Mozilla/5.0 (compatible; toyonaka-gomidashi-etl/1.0)"

LINK_RE = re.compile(
    r'href="([^"]*?(\d{4})gomicalendar_(\w+)\.files/\2_(\d+)\.pdf)"[^>]*>(.*?)</a>',
    re.S,
)


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def build(year: int, cache: Path) -> dict:
    cache.mkdir(parents=True, exist_ok=True)
    areas: dict[int, dict] = {}
    order: list[int] = []

    for row in ROWS:
        url = f"{BASE}/{year}gomicalendar_{row}.html"
        cached = cache / f"index_{year}_{row}.html"
        if cached.exists():
            html = cached.read_text("utf-8", errors="replace")
        else:
            html = fetch(url).decode("utf-8", errors="replace")
            cached.write_text(html, "utf-8")
            print(f"  fetched index {row}", file=sys.stderr)

        for m in LINK_RE.finditer(html):
            href, _y, sub, num, label = m.groups()
            aid = int(num)
            town = re.sub(r"<[^>]+>", "", label)
            town = re.sub(r"（PDF.*$", "", town).strip()
            town = town.replace("　", " ").strip()
            if not town:
                continue
            pdf_url = f"{BASE}/{year}gomicalendar_{sub}.files/{year}_{aid}.pdf"
            a = areas.setdefault(aid, {"id": aid, "pdf_url": pdf_url, "towns": []})
            if town not in a["towns"]:
                a["towns"].append(town)
            if aid not in order:
                order.append(aid)

    return {"year": year, "areas": [areas[i] for i in sorted(areas)]}


if __name__ == "__main__":
    year = int(sys.argv[1]) if len(sys.argv) > 1 else 2026
    root = Path(__file__).resolve().parent.parent
    out = build(year, root / "tmp" / "cache")
    dest = root / "tmp" / f"areas_{year}.json"
    dest.write_text(json.dumps(out, ensure_ascii=False, indent=1), "utf-8")
    print(f"areas={len(out['areas'])} towns={sum(len(a['towns']) for a in out['areas'])} -> {dest}")
