/** iCalendar (RFC 5545) 出力。終日イベントとして1日1件にまとめる。 */
import { addDays } from './schedule'
import type { Category } from './types'
import { CATEGORY_LABELS, CATEGORY_SHORT } from './types'

const CRLF = '\r\n'

/** RFC 5545 のテキストエスケープ。 */
function esc(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n')
}

/** 75オクテットで折り返す。マルチバイトを壊さないようコードポイント単位でバイト数を数える。 */
function fold(line: string): string {
  const enc = new TextEncoder()
  if (enc.encode(line).length <= 75) return line

  const out: string[] = []
  let cur = ''
  let curBytes = 0
  let limit = 75
  for (const ch of line) {
    const n = enc.encode(ch).length
    if (curBytes + n > limit) {
      out.push(cur)
      cur = ch
      curBytes = n
      limit = 74 // 継続行は先頭の空白1バイトを含めて75
    } else {
      cur += ch
      curBytes += n
    }
  }
  out.push(cur)
  return out.join(`${CRLF} `)
}

function stamp(now: number): string {
  return `${new Date(now).toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`
}

export interface IcalOptions {
  areaId: number
  towns: string[]
  entries: Array<{ date: string; categories: Category[] }>
  now?: number
  /** VALARM を付ける場合、収集日の前日何時に通知するか（例: 20 なら前日20:00） */
  alarmHourBefore?: number | null
}

export function buildIcal(opts: IcalOptions): string {
  const now = opts.now ?? Date.now()
  const dtstamp = stamp(now)
  const areaName = opts.towns[0] ?? `エリア${opts.areaId}`

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//toyonaka-gomidashi//Toyonaka Gomi Calendar//JA',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(`豊中市ごみ収集 エリア${opts.areaId} (${areaName})`)}`,
    'X-WR-TIMEZONE:Asia/Tokyo',
    `X-WR-CALDESC:${esc(`豊中市わが家のごみカレンダー エリア${opts.areaId}: ${opts.towns.join('、')}`)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:P1D',
  ]

  for (const e of opts.entries) {
    const compact = e.date.replace(/-/g, '')
    const summary = e.categories.map((c) => CATEGORY_SHORT[c]).join('・')
    const description = e.categories.map((c) => CATEGORY_LABELS[c]).join('\n')
    lines.push(
      'BEGIN:VEVENT',
      `UID:${compact}-area${opts.areaId}@toyonaka-gomidashi`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART;VALUE=DATE:${compact}`,
      `DTEND;VALUE=DATE:${addDays(e.date, 1).replace(/-/g, '')}`,
      `SUMMARY:${esc(summary)}`,
      `DESCRIPTION:${esc(description)}`,
      'TRANSP:TRANSPARENT',
      'CATEGORIES:ごみ収集',
    )
    if (opts.alarmHourBefore != null) {
      const h = String(opts.alarmHourBefore).padStart(2, '0')
      lines.push(
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        `DESCRIPTION:${esc(`明日は ${summary} の収集日です`)}`,
        // 収集日 00:00 から見て前日 h 時 = -(24 - h) 時間
        `TRIGGER:-PT${24 - Number(h)}H`,
        'END:VALARM',
      )
    }
    lines.push('END:VEVENT')
  }

  lines.push('END:VCALENDAR')
  return lines.map(fold).join(CRLF) + CRLF
}
