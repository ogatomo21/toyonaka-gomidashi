/** 豊中市ごみ収集日程API (Hono / Cloudflare Workers) */
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { buildIcal } from './ical'
import { AVAILABLE_YEARS, LATEST_YEAR, getArea, getYear } from './registry'
import {
  addDays,
  areaCalendar,
  coverage,
  dayInfo,
  fiscalRange,
  fiscalYear,
  isValidIsoDate,
  jstToday,
  nextByCategory,
  secondsUntilJstMidnight,
  weekdayJa,
  yearSchedule,
} from './schedule'
import type { Category } from './types'
import { CATEGORIES, CATEGORY_LABELS, CATEGORY_SHORT } from './types'

const SOURCE_URL =
  'https://www.city.toyonaka.osaka.jp/kurashi/gomi_risaikuru_bika/gomi_recycl_bika_to/syuusyuunittei.html'

/** 年度データはビルド時に固定されるので、日付に依存しない応答は長めにキャッシュできる。 */
const STATIC_CACHE = 'public, max-age=86400'

const app = new Hono()

app.use('*', cors({ origin: '*', allowMethods: ['GET', 'HEAD', 'OPTIONS'] }))

/** エリア番号のバリデーション。 */
function parseArea(raw: string | undefined): { id: number } | { error: string } {
  if (raw == null || raw === '') {
    return { error: 'area は必須です（1〜60）。例: /gomi?area=1' }
  }
  if (!/^\d+$/.test(raw)) {
    return { error: `area が数値ではありません: ${raw}` }
  }
  const id = Number(raw)
  if (id < 1 || id > 60) {
    return { error: `area は 1〜60 の範囲で指定してください: ${id}` }
  }
  if (!getArea(LATEST_YEAR, id)) {
    return { error: `エリア ${id} は収録されていません` }
  }
  return { id }
}

function categoryMeta(cats: Category[]) {
  return cats.map((key) => ({
    key,
    name: CATEGORY_LABELS[key],
    short: CATEGORY_SHORT[key],
  }))
}

// ------------------------------------------------------------------ ルート案内

app.get('/', (c) => {
  c.header('Cache-Control', STATIC_CACHE)
  return c.json({
    name: '豊中市ごみ収集日程API',
    source: SOURCE_URL,
    license: {
      code: 'MIT',
      repository: 'https://github.com/ogatomo21/toyonaka-gomidashi',
      data: '豊中市「わが家のごみカレンダー」に掲載された収集日程をもとに作成。本APIは豊中市の公式サービスではありません。',
    },
    available_years: AVAILABLE_YEARS,
    coverage: coverage(),
    endpoints: {
      '/arealist': 'エリア名とIDの一覧',
      '/gomi?area={1-60}': '今日・明日・明後日のごみと、種別ごとの次回収集日',
      '/gomi_all?area={1-60}&year={年度}': '年度の全日程（year省略時は最新年度）',
      '/ical?area={1-60}&year={年度}&alarm={0-23}': 'iCalendar形式で出力',
    },
    categories: CATEGORIES.map((key) => ({
      key,
      name: CATEGORY_LABELS[key],
      short: CATEGORY_SHORT[key],
    })),
    notes: [
      '粗大ごみは申込制のためカレンダーには印字されません。紙面記載の「第N回目X曜日」から算出した予定日です。事前に粗大ごみ受付センター（0570-666-861）へ申し込んでください。',
      '祝日法の改正や災害等により収集日が変更される場合があります。最新情報は必ず市の公式ページで確認してください。',
    ],
  })
})

// ------------------------------------------------------------------ /arealist

app.get('/arealist', (c) => {
  const yearRaw = c.req.query('year')
  const year = yearRaw ? Number(yearRaw) : LATEST_YEAR
  if (yearRaw && (!/^\d{4}$/.test(yearRaw) || !getYear(year))) {
    return c.json(
      { error: `年度 ${yearRaw} は収録されていません`, available_years: AVAILABLE_YEARS },
      400,
    )
  }
  const data = getYear(year)!
  c.header('Cache-Control', STATIC_CACHE)
  return c.json({
    year,
    source: SOURCE_URL,
    count: data.areas.length,
    areas: data.areas.map((a) => ({
      id: a.id,
      // エリア名は代表町名。同一日程の町が複数ある場合は towns に全て入る
      name: a.towns[0] ?? `エリア${a.id}`,
      towns: a.towns,
      bulky_rule: a.bulky ? `第${a.bulky.nth}${a.bulky.weekday_ja}曜日` : null,
      pdf_url: a.pdf_url,
    })),
  })
})

// ------------------------------------------------------------------ /gomi

app.get('/gomi', (c) => {
  const parsed = parseArea(c.req.query('area'))
  if ('error' in parsed) return c.json({ error: parsed.error }, 400)
  const areaId = parsed.id

  const dateRaw = c.req.query('date')
  if (dateRaw && !isValidIsoDate(dateRaw)) {
    return c.json({ error: `date の形式が不正です（YYYY-MM-DD）: ${dateRaw}` }, 400)
  }
  const today = dateRaw ?? jstToday()

  const area = getArea(fiscalYear(today), areaId) ?? getArea(LATEST_YEAR, areaId)!
  const cov = coverage()

  const upcoming = [0, 1, 2].map((offset) => {
    const iso = addDays(today, offset)
    const info = dayInfo(areaId, iso)
    return {
      label: ['today', 'tomorrow', 'day_after_tomorrow'][offset]!,
      label_ja: ['今日', '明日', '明後日'][offset]!,
      date: iso,
      weekday: info.weekday,
      in_coverage: info.in_coverage,
      has_collection: info.categories.length > 0,
      categories: categoryMeta(info.categories),
    }
  })

  const next = nextByCategory(areaId, today)

  // date 指定なしの応答は「今日」に依存するので、JSTの日付が変わるまでだけキャッシュする
  c.header(
    'Cache-Control',
    dateRaw ? STATIC_CACHE : `public, max-age=${secondsUntilJstMidnight()}`,
  )

  return c.json({
    area: {
      id: areaId,
      name: area.towns[0] ?? `エリア${areaId}`,
      towns: area.towns,
      bulky_rule: area.bulky ? `第${area.bulky.nth}${area.bulky.weekday_ja}曜日` : null,
    },
    today,
    timezone: 'Asia/Tokyo',
    coverage: cov,
    upcoming,
    /** 種別ごとの次回収集日。収録範囲外で見つからない場合は null。 */
    next_by_category: CATEGORIES.map((key) => ({
      key,
      name: CATEGORY_LABELS[key],
      short: CATEGORY_SHORT[key],
      next: next[key],
    })),
    source: SOURCE_URL,
    notes:
      area.bulky
        ? '粗大ごみは申込制です。粗大ごみ受付センター 0570-666-861 へ収集日の7日前まで（インターネットは14日前まで）に申し込んでください。'
        : undefined,
  })
})

// ------------------------------------------------------------------ /gomi_all

app.get('/gomi_all', (c) => {
  const parsed = parseArea(c.req.query('area'))
  if ('error' in parsed) return c.json({ error: parsed.error }, 400)
  const areaId = parsed.id

  const yearRaw = c.req.query('year')
  const year = yearRaw ? Number(yearRaw) : LATEST_YEAR
  if (yearRaw && !/^\d{4}$/.test(yearRaw)) {
    return c.json({ error: `year の形式が不正です: ${yearRaw}` }, 400)
  }
  if (!getYear(year)) {
    return c.json(
      {
        error: `年度 ${year} は収録されていません`,
        available_years: AVAILABLE_YEARS,
        hint: '豊中市は過去年度のPDFを公開終了するため、収録できるのは公開中の年度のみです。',
      },
      404,
    )
  }

  const area = getArea(year, areaId)
  if (!area) {
    return c.json({ error: `年度 ${year} にエリア ${areaId} は収録されていません` }, 404)
  }

  const entries = yearSchedule(areaId, year)!
  const range = fiscalRange(year)
  c.header('Cache-Control', STATIC_CACHE)

  // 種別ごとの日付一覧も返す（アプリ側で「可燃の日だけ」を取りやすくするため）
  const byCategory = {} as Record<Category, string[]>
  for (const key of CATEGORIES) byCategory[key] = []
  for (const e of entries) {
    for (const cat of e.categories) byCategory[cat].push(e.date)
  }

  return c.json({
    area: {
      id: areaId,
      name: area.towns[0] ?? `エリア${areaId}`,
      towns: area.towns,
      bulky_rule: area.bulky ? `第${area.bulky.nth}${area.bulky.weekday_ja}曜日` : null,
      pdf_url: area.pdf_url,
    },
    year,
    fiscal_year_range: range,
    available_years: AVAILABLE_YEARS,
    count: entries.length,
    days: entries.map((e) => ({
      date: e.date,
      weekday: weekdayJa(e.date),
      categories: categoryMeta(e.categories),
    })),
    by_category: CATEGORIES.map((key) => ({
      key,
      name: CATEGORY_LABELS[key],
      count: byCategory[key].length,
      dates: byCategory[key],
    })),
    source: SOURCE_URL,
  })
})

// ------------------------------------------------------------------ /ical

app.get('/ical', (c) => {
  const parsed = parseArea(c.req.query('area'))
  if ('error' in parsed) return c.json({ error: parsed.error }, 400)
  const areaId = parsed.id

  const yearRaw = c.req.query('year')
  if (yearRaw && (!/^\d{4}$/.test(yearRaw) || !getYear(Number(yearRaw)))) {
    return c.json(
      { error: `年度 ${yearRaw} は収録されていません`, available_years: AVAILABLE_YEARS },
      404,
    )
  }

  const alarmRaw = c.req.query('alarm')
  let alarmHourBefore: number | null = null
  if (alarmRaw != null && alarmRaw !== '') {
    if (!/^\d{1,2}$/.test(alarmRaw) || Number(alarmRaw) > 23) {
      return c.json({ error: `alarm は 0〜23 の時（前日の通知時刻）で指定してください: ${alarmRaw}` }, 400)
    }
    alarmHourBefore = Number(alarmRaw)
  }

  // year 指定があればその年度のみ、無ければ収録全期間を出力する
  let entries: Array<{ date: string; categories: Category[] }>
  if (yearRaw) {
    const y = Number(yearRaw)
    if (!getArea(y, areaId)) {
      return c.json({ error: `年度 ${y} にエリア ${areaId} は収録されていません` }, 404)
    }
    entries = yearSchedule(areaId, y)!
  } else {
    entries = [...areaCalendar(areaId)].map(([date, categories]) => ({ date, categories }))
  }

  const area = getArea(yearRaw ? Number(yearRaw) : LATEST_YEAR, areaId)!
  const body = buildIcal({ areaId, towns: area.towns, entries, alarmHourBefore })

  return new Response(body, {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="toyonaka-gomi-area${areaId}.ics"`,
      'Cache-Control': 'public, max-age=86400',
    },
  })
})

// ------------------------------------------------------------------ 404 / エラー

app.notFound((c) =>
  c.json(
    {
      error: 'エンドポイントが見つかりません',
      endpoints: ['/arealist', '/gomi?area=1', '/gomi_all?area=1', '/ical?area=1'],
    },
    404,
  ),
)

app.onError((err, c) => {
  console.error(err)
  return c.json({ error: 'internal error' }, 500)
})

export default app
