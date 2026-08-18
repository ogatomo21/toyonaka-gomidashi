/** 年度データの登録簿。新年度を追加するときはここに import を1行足すだけでよい。 */
import schedule2026 from './data/schedule_2026.json'
import type { AreaRecord, YearData } from './types'

const YEARS: YearData[] = [schedule2026 as unknown as YearData]

const BY_YEAR = new Map<number, YearData>(YEARS.map((y) => [y.year, y]))

/** 収録されている年度（昇順）。 */
export const AVAILABLE_YEARS: number[] = [...BY_YEAR.keys()].sort((a, b) => a - b)

/** 最新の収録年度。 */
export const LATEST_YEAR: number = AVAILABLE_YEARS[AVAILABLE_YEARS.length - 1]!

export function getYear(year: number): YearData | undefined {
  return BY_YEAR.get(year)
}

const AREA_INDEX = new Map<string, AreaRecord>()
for (const y of YEARS) {
  for (const a of y.areas) AREA_INDEX.set(`${y.year}:${a.id}`, a)
}

export function getArea(year: number, areaId: number): AreaRecord | undefined {
  return AREA_INDEX.get(`${year}:${areaId}`)
}
