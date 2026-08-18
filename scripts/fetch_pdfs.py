"""areas_<year>.json の pdf_url を全件ダウンロードして tmp/pdf/<year>_<id>.pdf に置く。"""
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

UA = "Mozilla/5.0 (compatible; toyonaka-gomidashi-etl/1.0)"


def main() -> int:
    year = int(sys.argv[1]) if len(sys.argv) > 1 else 2026
    root = Path(__file__).resolve().parent.parent
    areas = json.loads((root / "tmp" / f"areas_{year}.json").read_text("utf-8"))["areas"]
    dest = root / "tmp" / "pdf"
    dest.mkdir(parents=True, exist_ok=True)

    failed = []
    for i, a in enumerate(areas, 1):
        out = dest / f"{year}_{a['id']}.pdf"
        if out.exists() and out.stat().st_size > 100_000:
            print(f"[{i}/{len(areas)}] skip area {a['id']}", flush=True)
            continue
        for attempt in range(3):
            try:
                req = urllib.request.Request(a["pdf_url"], headers={"User-Agent": UA})
                with urllib.request.urlopen(req, timeout=180) as r:
                    body = r.read()
                if len(body) < 100_000 or not body.startswith(b"%PDF"):
                    raise ValueError(f"suspicious body {len(body)} bytes")
                out.write_bytes(body)
                print(f"[{i}/{len(areas)}] area {a['id']} {len(body) // 1024}KB", flush=True)
                break
            except Exception as e:  # noqa: BLE001
                print(f"[{i}/{len(areas)}] area {a['id']} attempt {attempt + 1} failed: {e}", flush=True)
                time.sleep(2 + attempt * 3)
        else:
            failed.append(a["id"])
        time.sleep(0.3)

    print("FAILED:", failed if failed else "none")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
