import { describe, expect, it } from 'vitest'
import app from '../src/index'
import { addDays, diffDays, jstToday, nextByCategory, secondsUntilJstMidnight, weekdayJa } from '../src/schedule'

const req = (path: string) => app.request(`http://localhost${path}`)

describe('/arealist', () => {
  it('60エリアを返す', async () => {
    const res = await req('/arealist')
    expect(res.status).toBe(200)
    const j = (await res.json()) as any
    expect(j.count).toBe(60)
    expect(j.areas).toHaveLength(60)
    expect(j.areas.map((a: any) => a.id)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1))
  })

  it('各エリアに名前・町名・粗大ごみ規則がある', async () => {
    const j = (await (await req('/arealist')).json()) as any
    for (const a of j.areas) {
      expect(a.name).toBeTruthy()
      expect(a.towns.length).toBeGreaterThan(0)
      expect(a.bulky_rule).toMatch(/^第[1-5][月火水木金土日]曜日$/)
    }
  })

  it('全110町名が含まれる', async () => {
    const j = (await (await req('/arealist')).json()) as any
    const towns = j.areas.flatMap((a: any) => a.towns)
    expect(towns.length).toBe(110)
    expect(towns).toContain('赤阪1丁目')
    expect(towns).toContain('豊南町西')
    expect(towns).toContain('東豊中町2・3丁目')
  })

  it('未収録年度は400', async () => {
    const res = await req('/arealist?year=2019')
    expect(res.status).toBe(400)
  })
})

describe('/gomi', () => {
  it('今日・明日・明後日の3日分を返す', async () => {
    const j = (await (await req('/gomi?area=1')).json()) as any
    expect(j.upcoming).toHaveLength(3)
    expect(j.upcoming.map((u: any) => u.label)).toEqual([
      'today',
      'tomorrow',
      'day_after_tomorrow',
    ])
    expect(j.upcoming[0].date).toBe(jstToday())
    expect(j.upcoming[1].date).toBe(addDays(jstToday(), 1))
  })

  it('9種別すべての次回収集日を返す', async () => {
    const j = (await (await req('/gomi?area=1&date=2026-04-01')).json()) as any
    const keys = j.next_by_category.map((n: any) => n.key)
    expect(keys).toEqual([
      'burnable',
      'nonburnable',
      'plastic',
      'cans',
      'small_appliances',
      'paper_cloth',
      'bottles',
      'pet_bottles',
      'bulky',
    ])
    for (const n of j.next_by_category) {
      expect(n.next, `${n.key} に次回収集日がない`).not.toBeNull()
      expect(n.next.date >= '2026-04-01').toBe(true)
    }
  })

  it('PDF実物と一致する（エリア1・2026年4月）', async () => {
    const j = (await (await req('/gomi?area=1&date=2026-04-02')).json()) as any
    expect(j.upcoming[0].date).toBe('2026-04-02')
    expect(j.upcoming[0].categories.map((c: any) => c.key)).toEqual(['burnable'])
    expect(j.upcoming[1].categories.map((c: any) => c.key)).toEqual(['plastic'])
    // 4/4(土)は収集なし
    expect(j.upcoming[2].has_collection).toBe(false)
  })

  it('複数種別の日を正しく返す（ビン・缶・小型家電）', async () => {
    const j = (await (await req('/gomi?area=1&date=2026-04-07')).json()) as any
    expect(j.upcoming[0].categories.map((c: any) => c.key).sort()).toEqual([
      'bottles',
      'cans',
      'small_appliances',
    ])
  })

  it('粗大ごみの次回日が規則どおり（第4火曜日）', async () => {
    const j = (await (await req('/gomi?area=1&date=2026-04-01')).json()) as any
    const bulky = j.next_by_category.find((n: any) => n.key === 'bulky')
    expect(bulky.next.date).toBe('2026-04-28')
    expect(weekdayJa('2026-04-28')).toBe('火')
  })

  it('days_until が正しい', async () => {
    const j = (await (await req('/gomi?area=1&date=2026-04-01')).json()) as any
    const burn = j.next_by_category.find((n: any) => n.key === 'burnable')
    expect(burn.next.date).toBe('2026-04-02')
    expect(burn.next.days_until).toBe(1)
  })

  it('当日が収集日なら days_until=0', async () => {
    const j = (await (await req('/gomi?area=1&date=2026-04-02')).json()) as any
    const burn = j.next_by_category.find((n: any) => n.key === 'burnable')
    expect(burn.next.days_until).toBe(0)
  })

  it('不正な area を弾く', async () => {
    for (const q of ['', '0', '61', 'abc', '-1', '1.5']) {
      const res = await req(`/gomi?area=${q}`)
      expect(res.status, `area=${q}`).toBe(400)
    }
  })

  it('不正な date を弾く', async () => {
    for (const d of ['2026-13-01', '2026-02-30', 'yesterday', '20260401']) {
      const res = await req(`/gomi?area=1&date=${d}`)
      expect(res.status, `date=${d}`).toBe(400)
    }
  })

  it('収録範囲外の日付は in_coverage=false', async () => {
    const j = (await (await req('/gomi?area=1&date=2030-01-01')).json()) as any
    expect(j.upcoming[0].in_coverage).toBe(false)
    expect(j.upcoming[0].has_collection).toBe(false)
  })
})

describe('/gomi_all', () => {
  it('年度の全日程を返す', async () => {
    const j = (await (await req('/gomi_all?area=1')).json()) as any
    expect(j.year).toBe(2026)
    expect(j.fiscal_year_range).toEqual({ start: '2026-04-01', end: '2027-03-31' })
    expect(j.count).toBeGreaterThan(200)
    for (const d of j.days) {
      expect(d.date >= '2026-04-01' && d.date <= '2027-03-31').toBe(true)
      expect(d.categories.length).toBeGreaterThan(0)
    }
  })

  it('日付が昇順', async () => {
    const j = (await (await req('/gomi_all?area=7')).json()) as any
    const dates = j.days.map((d: any) => d.date)
    expect([...dates].sort()).toEqual(dates)
  })

  it('種別別の集計が実運用と整合する', async () => {
    const j = (await (await req('/gomi_all?area=1')).json()) as any
    const byKey = Object.fromEntries(j.by_category.map((b: any) => [b.key, b.count]))
    expect(byKey.burnable).toBeGreaterThanOrEqual(100) // 週2回
    expect(byKey.plastic).toBeGreaterThanOrEqual(49) // 週1回
    expect(byKey.nonburnable).toBe(13) // 4週1回
    expect(byKey.bulky).toBe(12) // 月1回
    expect(byKey.bottles).toBe(byKey.cans)
    expect(byKey.cans).toBe(byKey.small_appliances)
  })

  it('year オプションで年度指定できる', async () => {
    const res = await req('/gomi_all?area=1&year=2026')
    expect(res.status).toBe(200)
    expect(((await res.json()) as any).year).toBe(2026)
  })

  it('未収録年度は404で収録年度を案内する', async () => {
    const res = await req('/gomi_all?area=1&year=2020')
    expect(res.status).toBe(404)
    const j = (await res.json()) as any
    expect(j.available_years).toEqual([2026])
  })

  it('全60エリアで日程が取れる', async () => {
    for (let id = 1; id <= 60; id++) {
      const res = await req(`/gomi_all?area=${id}`)
      expect(res.status, `area=${id}`).toBe(200)
      const j = (await res.json()) as any
      expect(j.count, `area=${id}`).toBeGreaterThan(200)
    }
  })
})

describe('/ical', () => {
  it('有効なiCalendarを返す', async () => {
    const res = await req('/ical?area=1')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/calendar')
    const body = await res.text()
    expect(body.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true)
    expect(body.trimEnd().endsWith('END:VCALENDAR')).toBe(true)
    expect(body.match(/BEGIN:VEVENT/g)!.length).toBe(body.match(/END:VEVENT/g)!.length)
  })

  it('全行がCRLF区切りで75オクテット以内', async () => {
    const body = await (await req('/ical?area=1')).text()
    expect(body.includes('\n\n')).toBe(false)
    const enc = new TextEncoder()
    for (const line of body.split('\r\n')) {
      expect(enc.encode(line).length, `too long: ${line}`).toBeLessThanOrEqual(75)
    }
  })

  it('終日イベントでDTENDが翌日', async () => {
    const body = await (await req('/ical?area=1&year=2026')).text()
    expect(body).toContain('DTSTART;VALUE=DATE:20260402')
    expect(body).toContain('DTEND;VALUE=DATE:20260403')
  })

  it('UIDが一意', async () => {
    const body = await (await req('/ical?area=1')).text()
    const uids = [...body.matchAll(/UID:(.+)\r\n/g)].map((m) => m[1])
    expect(new Set(uids).size).toBe(uids.length)
  })

  it('alarm指定でVALARMが入る', async () => {
    const body = await (await req('/ical?area=1&alarm=20')).text()
    expect(body).toContain('BEGIN:VALARM')
    expect(body).toContain('TRIGGER:-PT4H') // 前日20時 = 収集日0時の4時間前
  })

  it('alarm未指定ではVALARMなし', async () => {
    const body = await (await req('/ical?area=1')).text()
    expect(body).not.toContain('BEGIN:VALARM')
  })

  it('不正なalarmは400', async () => {
    expect((await req('/ical?area=1&alarm=24')).status).toBe(400)
    expect((await req('/ical?area=1&alarm=xx')).status).toBe(400)
  })

  it('SUMMARYに複数種別が並ぶ（種別の定義順）', async () => {
    const body = await (await req('/ical?area=1&year=2026')).text()
    expect(body).toMatch(/SUMMARY:空き缶・小型家電・ビン/)
  })

  it('全60エリアで生成できる', async () => {
    for (let id = 1; id <= 60; id++) {
      const res = await req(`/ical?area=${id}`)
      expect(res.status, `area=${id}`).toBe(200)
      const body = await res.text()
      expect(body.match(/BEGIN:VEVENT/g)!.length, `area=${id}`).toBeGreaterThan(200)
    }
  })
})

describe('内部ロジック', () => {
  it('nextByCategory は収録範囲外で null を返す', () => {
    const r = nextByCategory(1, '2027-03-31')
    // 年度末なので多くの種別は翌年度に落ちて null
    expect(Object.values(r).some((v) => v === null)).toBe(true)
  })

  it('収録範囲外の遠い日付でも走査量が一定（1日ずつ進めない）', async () => {
    const t0 = Date.now()
    const res = await req('/gomi?area=1&date=0001-01-01')
    const elapsed = Date.now() - t0
    expect(res.status).toBe(200)
    // 1日ずつ進める実装だと約74万回ループしてCPU時間を使い切る
    expect(elapsed, `${elapsed}ms かかった`).toBeLessThan(100)
    const j = (await res.json()) as any
    expect(j.upcoming[0].in_coverage).toBe(false)
    // 遠い過去でも次回収集日は収録範囲の先頭側で見つかる
    const burn = j.next_by_category.find((n: any) => n.key === 'burnable')
    expect(burn.next.date).toBe('2026-04-02')
  })

  it('diffDays が addDays と往復で一致する', () => {
    expect(diffDays('2026-04-01', '2026-04-02')).toBe(1)
    expect(diffDays('2026-04-02', '2026-04-02')).toBe(0)
    expect(diffDays('2026-12-31', '2027-01-01')).toBe(1)
    // 夏時間の無いUTC固定なので長期間でもズレない
    expect(diffDays('2026-04-01', '2027-03-31')).toBe(364)
    expect(addDays('2026-04-01', diffDays('2026-04-01', '2027-03-31'))).toBe('2027-03-31')
  })

  it('weekdayJa が正しい', () => {
    expect(weekdayJa('2026-04-01')).toBe('水')
    expect(weekdayJa('2026-04-05')).toBe('日')
  })

  it('addDays が月末をまたぐ', () => {
    expect(addDays('2026-04-30', 1)).toBe('2026-05-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })
})

describe('公開API向けの応答ヘッダ', () => {
  it('日付に依存しない応答は長めにキャッシュする', async () => {
    for (const p of ['/', '/arealist', '/gomi_all?area=1', '/gomi?area=1&date=2026-04-02']) {
      const res = await req(p)
      expect(res.headers.get('cache-control'), p).toBe('public, max-age=86400')
    }
  })

  it('今日基準の /gomi はJSTの日付が変わるまでキャッシュする', async () => {
    const res = await req('/gomi?area=1')
    const cc = res.headers.get('cache-control')!
    const maxAge = Number(cc.match(/max-age=(\d+)/)![1])
    expect(maxAge).toBeGreaterThan(0)
    expect(maxAge).toBeLessThanOrEqual(86400)
  })

  it('secondsUntilJstMidnight がJSTの残り秒を返す', () => {
    // 2026-08-19T00:00:00+09:00 = 2026-08-18T15:00:00Z ちょうど日付が変わった直後
    const justAfterMidnightJst = Date.UTC(2026, 7, 18, 15, 0, 0)
    expect(secondsUntilJstMidnight(justAfterMidnightJst)).toBe(86400)
    // JSTで 23:00 なら残り1時間
    expect(secondsUntilJstMidnight(Date.UTC(2026, 7, 18, 14, 0, 0))).toBe(3600)
  })

  it('/ical は添付ファイルとして返る', async () => {
    const res = await req('/ical?area=1')
    expect(res.headers.get('content-disposition')).toContain('toyonaka-gomi-area1.ics')
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400')
  })

  it('/ にライセンスと出典が含まれる', async () => {
    const j = (await (await req('/')).json()) as any
    expect(j.license.code).toBe('MIT')
    expect(j.source).toContain('city.toyonaka.osaka.jp')
  })
})

describe('その他', () => {
  it('/ が案内を返す', async () => {
    const j = (await (await req('/')).json()) as any
    expect(j.available_years).toEqual([2026])
    expect(j.categories).toHaveLength(9)
  })

  it('未知パスは404', async () => {
    expect((await req('/nope')).status).toBe(404)
  })

  it('CORSヘッダが付く', async () => {
    const res = await req('/arealist')
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
  })
})
