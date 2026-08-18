# 豊中市ごみ出しAPI

[![CI](https://github.com/ogatomo21/toyonaka-gomidashi/actions/workflows/ci.yml/badge.svg)](https://github.com/ogatomo21/toyonaka-gomidashi/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

大阪府豊中市の「わが家のごみカレンダー」PDFを解析して、ごみ収集日程をJSON / iCalendarで返すAPI。
Hono + Cloudflare Workers で動作します。

**公開URL: https://toyonaka-gomi.ogtm.dev**

データ元: [令和8年（2026年）4月からのごみの収集日程](https://www.city.toyonaka.osaka.jp/kurashi/gomi_risaikuru_bika/gomi_recycl_bika_to/syuusyuunittei.html)

> [!IMPORTANT]
> **豊中市が提供する公式サービスではありません。** 個人が公開情報をもとに作成した非公式APIです。
> 収集日の最終確認は必ず[市の公式ページ](https://www.city.toyonaka.osaka.jp/kurashi/gomi_risaikuru_bika/gomi_recycl_bika_to/syuusyuunittei.html)で行ってください。

## クイックスタート

```bash
# エリア一覧から自分の町を探す
curl 'https://toyonaka-gomi.ogtm.dev/arealist'

# 今日・明日・明後日のごみ
curl 'https://toyonaka-gomi.ogtm.dev/gomi?area=1'

# カレンダーに購読登録（前日20時に通知）
https://toyonaka-gomi.ogtm.dev/ical?area=1&alarm=20
```

## 構成

```
src/
  index.ts        Hono アプリ（4エンドポイント）
  schedule.ts     日付ユーティリティと収集日程の照会ロジック
  ical.ts         iCalendar (RFC 5545) 生成
  registry.ts     年度データの登録簿
  types.ts        ごみ種別の定義
  data/
    schedule_2026.json   収集日程データ（405KB・Workerにバンドルされる）
scripts/          PDF取得・解析のETL（Python）
data/
  icon_map.json   アイコン画素署名とごみ種別の対応表
test/             vitest によるテスト（42件）
```

収集日程はビルド時にWorkerへバンドルされるため、実行時の外部アクセスやKV/R2は不要です。

## エンドポイント

### `GET /arealist`

エリア名とIDの一覧（60エリア・110町名）。

```bash
curl 'https://toyonaka-gomi.ogtm.dev/arealist'
```

```json
{
  "year": 2026,
  "count": 60,
  "areas": [
    {
      "id": 1,
      "name": "赤阪1丁目",
      "towns": ["赤阪1丁目"],
      "bulky_rule": "第4火曜日",
      "pdf_url": "https://www.city.toyonaka.osaka.jp/.../2026_1.pdf"
    }
  ]
}
```

`name` は代表町名です。同じ日程の町が複数ある場合は `towns` に全て入ります（例: エリア3は
石橋麻田町・柴原町・清風荘・待兼山町）。

### `GET /gomi?area={1-60}`

今日・明日・明後日のごみと、9種別すべての次回収集日。

| パラメータ | 必須 | 説明 |
| --- | --- | --- |
| `area` | ○ | エリアID（1〜60） |
| `date` | | 基準日（`YYYY-MM-DD`）。省略時はJSTの今日 |

```bash
curl 'https://toyonaka-gomi.ogtm.dev/gomi?area=1'
```

```json
{
  "area": { "id": 1, "name": "赤阪1丁目", "towns": ["赤阪1丁目"], "bulky_rule": "第4火曜日" },
  "today": "2026-08-19",
  "timezone": "Asia/Tokyo",
  "coverage": { "start": "2026-04-01", "end": "2027-03-31" },
  "upcoming": [
    {
      "label": "today", "label_ja": "今日",
      "date": "2026-08-19", "weekday": "水",
      "in_coverage": true, "has_collection": false,
      "categories": []
    }
  ],
  "next_by_category": [
    {
      "key": "burnable", "name": "可燃ごみ", "short": "可燃",
      "next": { "date": "2026-08-20", "weekday": "木", "days_until": 1 }
    }
  ]
}
```

`next.days_until` は基準日からの日数（`0` なら当日）。収録範囲の終わりまでに
見つからない種別は `next: null` になります。

### `GET /gomi_all?area={1-60}`

現在の年度の全日程。

| パラメータ | 必須 | 説明 |
| --- | --- | --- |
| `area` | ○ | エリアID（1〜60） |
| `year` | | 年度（省略時は最新年度）。収録済みの年度なら過去も参照可 |

```bash
curl 'https://toyonaka-gomi.ogtm.dev/gomi_all?area=1&year=2026'
```

```json
{
  "year": 2026,
  "fiscal_year_range": { "start": "2026-04-01", "end": "2027-03-31" },
  "available_years": [2026],
  "count": 219,
  "days": [
    {
      "date": "2026-04-07", "weekday": "火",
      "categories": [
        { "key": "cans", "name": "空き缶・危険ごみ", "short": "空き缶" },
        { "key": "small_appliances", "name": "充電式電池内蔵の小型家電・電池類", "short": "小型家電" },
        { "key": "bottles", "name": "ビン", "short": "ビン" }
      ]
    }
  ],
  "by_category": [
    { "key": "burnable", "name": "可燃ごみ", "count": 104, "dates": ["2026-04-02"] }
  ]
}
```

`by_category` は「可燃の日だけ欲しい」用途向けの逆引きです。

### `GET /ical?area={1-60}`

iCalendar形式（終日イベント）。Googleカレンダー・Apple カレンダー等で購読できます。

| パラメータ | 必須 | 説明 |
| --- | --- | --- |
| `area` | ○ | エリアID（1〜60） |
| `year` | | 年度。省略時は収録全期間 |
| `alarm` | | 前日の通知時刻（0〜23時）。指定すると `VALARM` を付与 |

```bash
curl 'https://toyonaka-gomi.ogtm.dev/ical?area=1&alarm=20' -o gomi.ics
```

```
BEGIN:VEVENT
UID:20260825-area1@toyonaka-gomidashi
DTSTART;VALUE=DATE:20260825
DTEND;VALUE=DATE:20260826
SUMMARY:空き缶・小型家電・ビン・粗大ごみ
DESCRIPTION:空き缶・危険ごみ\n充電式電池内蔵の小型家電・電池類\nビン\n粗大ごみ
BEGIN:VALARM
ACTION:DISPLAY
TRIGGER:-PT4H
END:VALARM
END:VEVENT
```

## ごみ種別

| キー | 名称 | 略称 | 頻度（実測） |
| --- | --- | --- | --- |
| `burnable` | 可燃ごみ | 可燃 | 週2回（年103〜104回） |
| `nonburnable` | 不燃ごみ | 不燃 | 4週1回（年13回） |
| `plastic` | プラスチック製容器包装 | プラ | 週1回（年51〜52回） |
| `cans` | 空き缶・危険ごみ | 空き缶 | 2週1回（年25〜26回） |
| `small_appliances` | 充電式電池内蔵の小型家電・電池類 | 小型家電 | 2週1回（年25〜26回） |
| `paper_cloth` | 紙・布 | 紙・布 | 2週1回（年25〜26回） |
| `bottles` | ビン | ビン | 2週1回（年25〜26回） |
| `pet_bottles` | ペットボトル | ペット | 4週1回（年12〜13回） |
| `bulky` | 粗大ごみ | 粗大ごみ | 月1回（年12回） |

豊中市ではビン・空き缶・小型家電は常に同じ日に収集されます。

## デプロイ

```bash
npm install
npx wrangler login
npm run deploy
```

`wrangler.toml` の `routes` で `toyonaka-gomi.ogtm.dev` をカスタムドメインとして設定しています。
`ogtm.dev` ゾーンがCloudflareアカウントにあれば、デプロイ時にDNSレコードが自動作成されます。
別のドメインで公開する場合は `routes` を書き換えるか、削除して `*.workers.dev` を使ってください。

### キャッシュ

年度データはビルド時にバンドルされるため、レスポンスは全てエッジでキャッシュ可能です。

| エンドポイント | `Cache-Control` |
| --- | --- |
| `/arealist`, `/gomi_all`, `/ical`, `/` | `max-age=86400` |
| `/gomi`（`date` 指定あり） | `max-age=86400` |
| `/gomi`（`date` 省略＝今日基準） | JSTの翌0時までの秒数 |

## 開発

```bash
npm install
npm run dev        # wrangler dev（http://localhost:8787）
npm test           # vitest（42件）
npm run typecheck
npm run deploy     # Cloudflare Workers へデプロイ
```

CI（GitHub Actions）で型チェック・テスト・本番と同じバンドル生成を検証します。

## データ更新（ETL）

新年度のPDFが公開されたら以下を実行します（Python 3 + PyMuPDF が必要）。

```bash
pip install pymupdf
python scripts/fetch_areas.py 2027      # 索引ページからエリアとPDF URLを抽出
python scripts/fetch_pdfs.py 2027       # 全PDFをダウンロード（約300MB、tmp/pdf/ へ）
python scripts/parse_pdf.py --year 2027 # 解析して src/data/schedule_2027.json を生成
python scripts/validate.py 2027         # 妥当性検証
```

最後に `src/registry.ts` へ import を1行追加します。

```ts
import schedule2027 from './data/schedule_2027.json'
const YEARS: YearData[] = [schedule2026 as unknown as YearData, schedule2027 as unknown as YearData]
```

### 解析の仕組み

PDFはA3縦2ページ（1ページ目=4〜9月、2ページ目=10〜3月）で、3列×2段の月グリッドです。

- **年月** — 月見出しに西暦が入る（「令和8年（2026年）4月」）ので、テキストから確定します。
- **日付** — 大きな数字テキスト。文字高で本文・注釈と区別します。
- **ごみ種別** — セルを覆う**合成画像アイコン**（テキストではない）。日付セルの左上と
  アイコンの左上を突き合わせて対応付けます。
- **粗大ごみ** — カレンダーには印字されないため、紙面左上の「第N回目X曜日」から日付を算出します。

アイコンはPDF内で再エンコードされるためバイト列が一致しません。そこで画素を10×10の平均色に
量子化した署名を作り、`data/icon_map.json` で種別に対応付けています。全60PDF・12,859個の
アイコン配置が19クラスタに収束し、それぞれ目視で特定済みです。

**未知の署名が出た場合、パーサは黙って誤判定せずエラーで停止します。** その場合は次の手順で
対応表を更新してください。

```bash
python scripts/cluster_icons.py   # tmp/iconsheet.png に全アイコンを一覧出力
# 画像を見て data/icon_map.json の signatures に追記
```

### 検証について

`scripts/validate.py` は種別ごとの年間回数が実運用の範囲に収まっているか、ビン・缶・小型家電の
回数が一致するか、粗大ごみ日が12回あるかなどを確認します。加えてエリア1の2026年4月・12月・
2027年1月についてはPDFの描画結果と抽出結果を目視で突き合わせ済みです（年末の12/30の
特別収集を含め一致）。

## ライセンス

このリポジトリの**ソースコード**（`src/`, `scripts/`, `test/`）は [MIT License](LICENSE) です。

```
MIT License / Copyright (c) 2026 Tomoya Ogawa
```

### データの出典と扱い

収集日程データは、豊中市「わが家のごみカレンダー」PDFをもとに作成した非公式データです。
PDF本体や画像は再配布せず、日付と収集種別の対応のみを収録しています。出典と原本PDFへのリンクはAPIレスポンスに含めています。
再利用・再配布の際は、[豊中市の案内](https://www.city.toyonaka.osaka.jp/aboutweb/link.html)を確認してください。

### 免責

本APIは豊中市の公式サービスではなく、内容の正確性・可用性を保証しません。祝日法の改正や災害等に
より収集日は変更されます。実際にごみを出す際は必ず市の公式情報を確認してください。本APIの利用に
より生じた損害について作者は責任を負いません。

## 仕様上の注意

- **粗大ごみは申込制**です。カレンダーに印字されないため、紙面記載の規則から算出した予定日を
  返しています。実際に出すには粗大ごみ受付センター（0570-666-861）へ電話は収集日の7日前まで、
  インターネットは14日前までに申し込んでください。
- **収録は2026年度のみです。** 豊中市は過去年度のPDFを公開終了しており、2023〜2025年度は
  すべて404になります（確認済み）。`year` オプションは将来の年度を追加していけば過去参照として
  機能します。
- エリアIDは市が付与したPDF番号（`2026_1.pdf` 〜 `2026_60.pdf`）に対応します。
- 収録範囲外の日付を問い合わせた場合、`in_coverage: false` を返します（`404` ではありません）。
