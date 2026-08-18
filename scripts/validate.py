"""抽出結果の妥当性検証。各種別の年間回数が現実的な範囲か、抜けが無いかを確認する。"""
from __future__ import annotations

import json
import sys
from collections import Counter
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# 種別ごとの想定年間回数。豊中市の実運用（全60エリアの実測値で確認）:
#   可燃=週2回(103-104) / プラ=週1回(51-52) / 紙布・ビン・缶・小電=2週1回(25-26)
#   不燃=4週1回(13) / ペット=4週1回(12-13)
EXPECT = {
    "burnable": (100, 106),
    "plastic": (49, 54),
    "paper_cloth": (24, 28),
    "nonburnable": (12, 14),
    "bottles": (24, 28),
    "cans": (24, 28),
    "small_appliances": (24, 28),
    "pet_bottles": (11, 14),
}


def main() -> int:
    year = int(sys.argv[1]) if len(sys.argv) > 1 else 2026
    data = json.loads((ROOT / "src" / "data" / f"schedule_{year}.json").read_text("utf-8"))
    areas = data["areas"]
    problems: list[str] = []

    # 年度の全日付（4/1 〜 翌3/31）
    start, end = date(year, 4, 1), date(year + 1, 3, 31)
    span = (end - start).days + 1

    print(f"areas={len(areas)}  年度={year}  日数={span}")
    if len(areas) != 60:
        problems.append(f"エリア数 {len(areas)} != 60")

    ids = sorted(a["id"] for a in areas)
    if ids != list(range(1, 61)):
        problems.append(f"エリアIDが1..60でない: {ids}")

    agg: dict[str, Counter] = {}
    for a in areas:
        c = Counter()
        for d, cats in a["days"].items():
            dd = date.fromisoformat(d)
            if not (start <= dd <= end):
                problems.append(f"area {a['id']}: 年度外の日付 {d}")
            for cat in cats:
                c[cat] += 1
        agg[a["id"]] = c

        # 想定範囲チェック
        for cat, (lo, hi) in EXPECT.items():
            n = c.get(cat, 0)
            if n == 0:
                problems.append(f"area {a['id']}: {cat} が0件")
            elif not (lo <= n <= hi):
                problems.append(f"area {a['id']}: {cat}={n} が想定範囲({lo}-{hi})外")

        # ビン・缶・小電は同日運用なので一致するはず
        if not (c["bottles"] == c["cans"] == c["small_appliances"]):
            problems.append(
                f"area {a['id']}: ビン/缶/小電の回数不一致 "
                f"{c['bottles']}/{c['cans']}/{c['small_appliances']}"
            )

        # 可燃の間隔（3日超の空きが年末年始以外に多発しないか）
        burn = sorted(date.fromisoformat(d) for d, cs in a["days"].items() if "burnable" in cs)
        gaps = [(burn[i + 1] - burn[i]).days for i in range(len(burn) - 1)]
        big = [g for g in gaps if g > 5]
        if len(big) > 2:
            problems.append(f"area {a['id']}: 可燃の間隔が5日超が{len(big)}回 {big}")

        # 粗大ごみ
        if not a["bulky"]:
            problems.append(f"area {a['id']}: 粗大ごみ情報なし")
        elif len(a["bulky_days"]) != 12:
            problems.append(f"area {a['id']}: 粗大ごみ日 {len(a['bulky_days'])} != 12")

    print("\n=== 種別別 年間回数（全エリア min / 中央 / max）===")
    for cat in EXPECT:
        vals = sorted(agg[i].get(cat, 0) for i in agg)
        print(f"  {cat:17s} min={vals[0]:3d}  med={vals[len(vals) // 2]:3d}  max={vals[-1]:3d}")

    # 収集日ゼロの日（年末年始）を確認
    print("\n=== エリア1: 収集が無い日（週末除く）===")
    a1 = next(a for a in areas if a["id"] == 1)
    d = start
    none_days = []
    while d <= end:
        if d.weekday() < 5 and d.isoformat() not in a1["days"]:
            none_days.append(d.isoformat())
        d += timedelta(days=1)
    print(" ", ", ".join(none_days))

    if problems:
        print(f"\n=== 要確認 {len(problems)}件 ===")
        for p in problems[:40]:
            print(" ", p)
        return 1
    print("\n検証OK: 問題なし")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
