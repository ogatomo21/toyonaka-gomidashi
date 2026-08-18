/** 日付ユーティリティと収集日程の照会ロジック。 */
import { AVAILABLE_YEARS, getArea, getYear } from './registry'
import type { Category } from './types'
import { CATEGORIES } from './types'

const JST_OFFSET_MS = 9 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

const WEEKDAY_JA = ['日', '月', '火', '水', '木', '金', '土'] as const

/** JSTでの「今日」を YYYY-MM-DD で返す。Workers は UTC で動くため必ずこれを使う。 */
export function jstToday(now: number = Date.now()): string {
  return new Date(now + JST_OFFSET_MS).toISOString().slice(0, 10)
}

/** JSTの翌0時までの秒数。日付で内容が変わるレスポンスのキャッシュ期間に使う。 */
export function secondsUntilJstMidnight(now: number = Date.now()): number {
  const jst = now + JST_OFFSET_MS
  const remain = DAY_MS - (jst % DAY_MS)
  return Math.max(60, Math.ceil(remain / 1000))
}

export function isValidIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = parseIso(s)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

export function parseIso(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`)
}

export function addDays(iso: string, n: number): string {
  return new Date(parseIso(iso).getTime() + n * DAY_MS).toISOString().slice(0, 10)
}

/** 2つの日付の日数差（toIso - fromIso）。どちらもUTC0時なので割り切れる。 */
export function diffDays(fromIso: string, toIso: string): number {
  return Math.round((parseIso(toIso).getTime() - parseIso(fromIso).getTime()) / DAY_MS)
}

export function weekdayJa(iso: string): string {
  return WEEKDAY_JA[parseIso(iso).getUTCDay()]!
}

/** 4月始まりの年度。1〜3月は前年の年度。 */
export function fiscalYear(iso: string): number {
  const y = Number(iso.slice(0, 4))
  const m = Number(iso.slice(5, 7))
  return m >= 4 ? y : y - 1
}

/** 年度の期間（4/1 〜 翌3/31）。 */
export function fiscalRange(year: number): { start: string; end: string } {
  return { start: `${year}-04-01`, end: `${year + 1}-03-31` }
}

/**
 * エリアの全収録年度をまたいだ「日付 -> 種別」索引。
 * 粗大ごみは申込制でカレンダーに印字されないため、規則から展開した日付を bulky として合成する。
 */
const calendarCache = new Map<number, Map<string, Category[]>>()

export function areaCalendar(areaId: number): Map<string, Category[]> {
  const cached = calendarCache.get(areaId)
  if (cached) return cached

  const merged = new Map<string, Set<string>>()
  for (const year of AVAILABLE_YEARS) {
    const area = getArea(year, areaId)
    if (!area) continue
    for (const [date, cats] of Object.entries(area.days)) {
      let set = merged.get(date)
      if (!set) merged.set(date, (set = new Set()))
      for (const c of cats) set.add(c)
    }
    for (const date of area.bulky_days) {
      let set = merged.get(date)
      if (!set) merged.set(date, (set = new Set()))
      set.add('bulky')
    }
  }

  // 種別の並びは CATEGORIES の定義順に正規化しておく（レスポンスの安定のため）
  const order = new Map(CATEGORIES.map((c, i) => [c as string, i]))
  const out = new Map<string, Category[]>()
  for (const date of [...merged.keys()].sort()) {
    const cats = [...merged.get(date)!]
      .filter((c): c is Category => order.has(c))
      .sort((a, b) => order.get(a)! - order.get(b)!)
    out.set(date, cats)
  }
  calendarCache.set(areaId, out)
  return out
}

/** その日に収集される種別。 */
export function collectionsOn(areaId: number, iso: string): Category[] {
  return areaCalendar(areaId).get(iso) ?? []
}

/** 収録データが存在する日付範囲。範囲外の問い合わせを正しく「不明」と答えるために使う。 */
export function coverage(): { start: string; end: string } {
  const first = AVAILABLE_YEARS[0]!
  const last = AVAILABLE_YEARS[AVAILABLE_YEARS.length - 1]!
  return { start: fiscalRange(first).start, end: fiscalRange(last).end }
}

export interface NextHit {
  date: string
  weekday: string
  /** fromIso から何日後か（0 = 当日） */
  days_until: number
}

/**
 * 種別ごとの「次の収集日」。fromIso 当日を含む。
 * 収録範囲の末尾まで探して見つからなければ null（＝翌年度データ未収録）。
 *
 * 走査は収集日だけを日付順に見る。1日ずつ進めると収録範囲外の遠い過去日
 * （例 0001-01-01）で数十万回のループになりCPU時間を使い切るため。
 */
export function nextByCategory(
  areaId: number,
  fromIso: string,
): Record<Category, NextHit | null> {
  const remaining = new Set<Category>(CATEGORIES)
  const result = {} as Record<Category, NextHit | null>
  for (const c of CATEGORIES) result[c] = null

  for (const [date, cats] of areaCalendar(areaId)) {
    if (remaining.size === 0) break
    if (date < fromIso) continue
    for (const c of cats) {
      if (remaining.has(c)) {
        result[c] = { date, weekday: weekdayJa(date), days_until: diffDays(fromIso, date) }
        remaining.delete(c)
      }
    }
  }
  return result
}

/** 指定日の情報（日付・曜日・種別）。 */
export function dayInfo(areaId: number, iso: string) {
  const cats = collectionsOn(areaId, iso)
  const { start, end } = coverage()
  return {
    date: iso,
    weekday: weekdayJa(iso),
    in_coverage: iso >= start && iso <= end,
    categories: cats,
  }
}

/** その年度に収録されているエリアの全日程（粗大ごみ含む）を日付順で返す。 */
export function yearSchedule(areaId: number, year: number): Array<{ date: string; categories: Category[] }> | null {
  const data = getYear(year)
  if (!data) return null
  const area = getArea(year, areaId)
  if (!area) return null

  const { start, end } = fiscalRange(year)
  const cal = areaCalendar(areaId)
  const out: Array<{ date: string; categories: Category[] }> = []
  for (const [date, cats] of cal) {
    if (date >= start && date <= end) out.push({ date, categories: cats })
  }
  return out
}
