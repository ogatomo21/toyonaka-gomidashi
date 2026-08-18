/** ごみ種別と年度データの型定義。 */

export const CATEGORIES = [
  'burnable',
  'nonburnable',
  'plastic',
  'cans',
  'small_appliances',
  'paper_cloth',
  'bottles',
  'pet_bottles',
  'bulky',
] as const

export type Category = (typeof CATEGORIES)[number]

/** APIレスポンスで返す日本語名。豊中市の紙面表記に合わせる。 */
export const CATEGORY_LABELS: Record<Category, string> = {
  burnable: '可燃ごみ',
  nonburnable: '不燃ごみ',
  plastic: 'プラスチック製容器包装',
  cans: '空き缶・危険ごみ',
  small_appliances: '充電式電池内蔵の小型家電・電池類',
  paper_cloth: '紙・布',
  bottles: 'ビン',
  pet_bottles: 'ペットボトル',
  bulky: '粗大ごみ',
}

/** iCal / 短い表示用の略称。 */
export const CATEGORY_SHORT: Record<Category, string> = {
  burnable: '可燃',
  nonburnable: '不燃',
  plastic: 'プラ',
  cans: '空き缶',
  small_appliances: '小型家電',
  paper_cloth: '紙・布',
  bottles: 'ビン',
  pet_bottles: 'ペット',
  bulky: '粗大ごみ',
}

export interface BulkyRule {
  /** 第N回目 */
  nth: number
  /** 月曜=0 の曜日番号 */
  weekday: number
  weekday_ja: string
}

export interface AreaRecord {
  id: number
  towns: string[]
  pdf_url: string
  bulky: BulkyRule | null
  /** 粗大ごみの収集日（申込制・PDFのカレンダーには載らないため規則から展開したもの） */
  bulky_days: string[]
  /** 'YYYY-MM-DD' -> 種別キー配列（粗大ごみを除く） */
  days: Record<string, string[]>
}

export interface YearData {
  year: number
  source: string
  areas: AreaRecord[]
}
