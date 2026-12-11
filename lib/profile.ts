import { parse } from 'csv-parse/sync'
import { z } from 'zod'
import { CELL_LIMIT, COLUMN_LIMIT, Column, FILE_LIMIT, Profile, ReportError, format } from './contracts'

type ProfileOptions = { percentColumns?: readonly number[] }
export type PeriodGrain = 'day' | 'month' | 'quarter' | 'year'
export type ColumnHint = 'identifier' | 'category' | 'date' | 'additive' | 'rate' | 'average' | 'snapshot' | 'cumulative' | 'plan' | 'actual' | 'unknown'
type ColumnSignals = {
  hint: ColumnHint; distinct: number; unit?: string; min?: number; max?: number
  grains: PeriodGrain[]; examples: string[]; unitDimension: boolean
}
type TableSignals = { columns: ColumnSignals[]; totals: Set<number>; duplicates: number }
const signals = new WeakMap<Profile, TableSignals>()

export function numberOf(raw: string) {
  const clean = raw.replace(/[\u00a0\u202f ]/g, '').replace(',', '.')
  if (!/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(clean)) return null
  const n = Number(clean)
  return Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : null
}

function dateOf(raw: string) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  const russian = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(raw)
  if (!iso && !russian) return null
  const normalized = iso ? raw : russian![3] + '-' + russian![2] + '-' + russian![1]
  const time = Date.parse(normalized)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === normalized ? normalized : null
}

export function periodOf(raw: string): { label: string; grain: PeriodGrain } | null {
  const day = dateOf(raw)
  if (day) return { label: day, grain: 'day' }
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) return { label: raw, grain: 'month' }
  if (/^\d{4}-Q[1-4]$/i.test(raw)) return { label: raw.toUpperCase(), grain: 'quarter' }
  if (/^(19|20)\d{2}$/.test(raw)) return { label: raw, grain: 'year' }
  return null
}

export function currencyCodeOf(value: string) {
  const code = value.trim().toUpperCase()
  if (/^(₽|РУБ\.?|РУБЛЕЙ)$/.test(code)) return 'RUB'
  return /^(RUB|USD|EUR|CNY|JPY|GBP|KZT|BYN|AMD|AED|INR|CHF|CAD|AUD)$/.test(code) ? code : undefined
}

function isUnitDimension(name: string, values: readonly string[]) {
  return /^(показатель|метрика|единиц.*|валюта|units?|metric|currency|iso\s*4217)$/i.test(name.trim())
    || (values.length > 0 && values.every(value => currencyCodeOf(value)))
}

function unitOf(name: string) {
  const end = name.trim().replace(/[\])]+$/, '').trim()
  const tail = end.split(/[,\[(]/).at(-1)?.trim().toLowerCase() ?? ''
  const scaled = /(?:^|\s)(тыс\.?|тысяч[аи]?|млн\.?|млрд\.?|thousand|million|billion)\s*([%а-яёa-z₽$]+\.?)$/i.exec(tail)
  const token = (scaled?.[2] ?? tail.split(/\s+/).at(-1))?.replace(/\.$/, '')
  if (!token) return
  const unit = currencyCodeOf(token) ?? (/^(%|шт|кг|г|тонн|т|м|км|час|ч|мин|сек|дн|s|kg|km|pcs)$/.test(token) ? token : undefined)
  if (!unit || !scaled) return unit
  const scale = scaled[1]
  const prefix = /^(тыс|thousand)/i.test(scale) ? 'тыс.' : /^(млрд|billion)/i.test(scale) ? 'млрд' : 'млн'
  return prefix + ' ' + unit
}

function measureHint(name: string): ColumnHint {
  if (/%|процент|дол[яиею]|коэффициент|конверси|\bsla\b|\brate\b|\bpercent/i.test(name)) return 'rate'
  if (/средн|цена|тариф|температур|\baverage\b|\bavg\b|\bprice\b/i.test(name)) return 'average'
  if (/остат|баланс|на (?:конец|начало)|\bstock\b|\bbalance\b/i.test(name)) return 'snapshot'
  if (/накоп|нарастающ|с начала|\bytd\b|\bmtd\b|\bcumulat/i.test(name)) return 'cumulative'
  if (/\bplan\b|\btarget\b|(?:^|[^а-яё])план(?:$|[^а-яё])|целев/i.test(name)) return 'plan'
  if (/\bactual\b|(?:^|[^а-яё])факт(?:$|[^а-яё])/i.test(name)) return 'actual'
  if (/количество|отправлен|обработано|доставлен|просрочен|всего заказ|обращени|расход|затрат|выручк|продаж|оплат|объ[её]м|сумма|\bcount\b|\bvolume\b|\brevenue\b|\bcost\b/i.test(name)) return 'additive'
  return 'unknown'
}

function columnSignals(name: string, kind: Column['kind'], values: string[], percent: boolean): ColumnSignals {
  const distinct = new Set(values)
  const dateLike = kind === 'date' || /дата|период|квартал|месяц|^год$|\bdate\b|\bperiod\b|\byear\b/i.test(name)
    || (values.length > 0 && values.every(value => /^\d{4}-(?:\d{2}|Q[1-4])$/i.test(value)))
  const periods = dateLike ? values.map(periodOf) : []
  const grains = periods.length && periods.every(period => period !== null)
    ? [...new Set(periods.map(period => period!.grain))] : []
  const unit = percent ? '%' : unitOf(name)
  let hint = grains.length ? 'date' : kind !== 'number' ? kind : unit === '%' ? 'rate' : measureHint(name)
  if (hint === 'unknown' && /^корректировка(?:$|[^а-яё])/i.test(name.trim()) && currencyCodeOf(unit?.split(' ').at(-1) ?? ''))
    hint = 'additive'
  let min: number | undefined
  let max: number | undefined
  if (kind === 'number') {
    for (const raw of values) {
      const value = numberOf(raw)!
      min = min === undefined ? value : Math.min(min, value)
      max = max === undefined ? value : Math.max(max, value)
    }
  }
  // Identifier values do not help with aggregation and may contain personal data.
  const candidates = kind === 'identifier' ? [] : min !== undefined
    ? [values[0], String(min), values[Math.floor(values.length / 2)], String(max)]
    : distinct.size <= 8 ? [...distinct] : [values[0], values[Math.floor(values.length / 2)], values[values.length - 1]]
  return { hint, distinct: distinct.size, unit, min, max, grains,
    examples: [...new Set(candidates.filter(value => value && value.length <= 100))],
    unitDimension: isUnitDimension(name, values) }
}

export function tableSignals(profile: Profile) {
  return signals.get(profile)!
}

export function tablePromptProfile(profile: Profile, budget = 9000) {
  const descriptors = tableSignals(profile).columns
  const clean = (value: string) => value.replace(/[\u0000-\u001f\u007f]/g, ' ')
  const names = profile.headers.map(clean)
  let nameLimit = 120
  let compact = profile.columns.map((column, i) => ({
    id: 'c' + i, name: names[i], kind: column.kind, hint: descriptors[i].hint,
  }))
  const namesBudget = Math.max(Math.min(budget, compact.length * 82), Math.floor(budget * 0.72))
  while (nameLimit > 0 && JSON.stringify(compact).length > namesBudget) {
    nameLimit = Math.floor(nameLimit * 0.75)
    compact = compact.map((column, i) => ({ ...column, name: names[i].slice(0, nameLimit) }))
  }
  // Allocate optional statistics across columns after reserving space for their stable IDs.
  let length = JSON.stringify(compact).length
  const include = (entries: object[]) => {
    compact = compact.map((column, i) => {
      const full = { ...column, ...entries[i] }
      const extra = JSON.stringify(full).length - JSON.stringify(column).length
      if (length + extra > budget) return column
      length += extra
      return full
    })
  }
  include(descriptors.map(({ unit, grains, unitDimension }) => ({
    unit, grains: grains.length ? grains : undefined, unitDimension: unitDimension || undefined,
  })))
  include(descriptors.map(({ distinct }, i) => ({ distinct, missing: profile.columns[i].missing })))
  include(descriptors.map(({ min, max }) => ({ min, max })))
  include(descriptors.map(({ examples }) => ({ examples: examples.length ? examples.map(clean) : undefined })))
  return compact
}

function records(text: string): { record: string[]; info: { lines: number } }[] {
  // Compare complete parses so separators inside quoted fields stay intact.
  let best: { record: string[]; info: { lines: number } }[] | undefined
  for (const delimiter of [';', ',']) {
    try {
      const table = z.array(z.object({
        record: z.array(z.string()), info: z.object({ lines: z.number() }),
      })).parse(parse(text, { delimiter, bom: true, skip_empty_lines: true, trim: true, info: true }))
      if (table.length && (!best || table[0].record.length > best[0].record.length)) best = table
    } catch { /* Try the other dialect. */ }
  }
  if (!best) throw new ReportError('csv', 'Не удалось прочитать CSV. Проверьте разделители и кавычки.')
  return best
}

export function profileCSV(bytes: Uint8Array): Profile {
  if (bytes.length > FILE_LIMIT) throw new ReportError('size', 'Размер файла превышает 1 МБ.', 413)
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new ReportError('encoding', 'Сохраните CSV в кодировке UTF-8.') }
  if (!text.trim() || text.includes('\u0000')) throw new ReportError('csv', 'Ожидается непустой текстовый CSV.')
  const parsed = records(text)
  return profileTable(parsed.map(record => record.record), parsed.slice(1).map(record => record.info.lines))
}

export function profileTable([headers = [], ...input]: string[][], sourceLines?: number[], options: ProfileOptions = {}): Profile {
  const entries = input.map((row, i) => ({ row, number: sourceLines?.[i] ?? i + 2 })).filter(({row}) => row.some(cell => cell.trim()))
  const rows = entries.map(({row}) => headers.map((_, i) => row[i] ?? ''))
  if (!rows.length) throw new ReportError('empty', 'В таблице есть только заголовки или пустые строки.')
  if (!headers.length || headers.length > COLUMN_LIMIT || headers.some(h => !h || h.length > 120) || new Set(headers).size !== headers.length)
    throw new ReportError('headers', 'Нужны уникальные заголовки до 120 символов и не более 100 столбцов.')
  if (rows.length * headers.length > CELL_LIMIT || input.some(row => row.length > headers.length))
    throw new ReportError('cells', 'Таблица превышает 250 000 ячеек или содержит строки шире заголовка.', 422)
  const totalsRows = new Set(rows.flatMap((row, i) => row.some(cell => /^(итого|всего|итог|подытог|total|subtotal|grand total)(?:[\s:;,.—–-]|$)/i.test(cell.trim())) ? [i] : []))
  const totals = totalsRows.size > 0
  const percentColumns = new Set(options.percentColumns)
  headers.forEach((_, i) => {
    const values = rows.map(row => row[i]).filter(Boolean)
    if (values.length && values.every(value => /%$/.test(value) && numberOf(value.slice(0, -1)) !== null)) {
      percentColumns.add(i)
      rows.forEach(row => { if (row[i]) row[i] = row[i].slice(0, -1).trim() })
    }
    if (values.length && values.every(value => dateOf(value) !== null)) {
      rows.forEach(row => { if (row[i]) row[i] = dateOf(row[i])! })
    }
  })
  const columns: Column[] = headers.map((name, i) => {
    const values = rows.map(r => r[i]).filter(v => v !== '')
    const identifier = /код|номер|телефон|артикул|^индекс$|^год$|^year$|(^|\W)(?:id|sku|inn)($|\W)/i.test(name) || values.some(v => /^0\d+$/.test(v))
    const numeric = values.length > 0 && values.every(v => numberOf(v) !== null)
    const date = values.length > 0 && values.every(v => dateOf(v) !== null)
    const kind = identifier ? 'identifier' : date ? 'date' : numeric ? 'number' : 'category'
    return { name, kind, missing: rows.length - values.length }
  })
  const profile: Profile = { rows: rows.length, headers, records: rows, rowNumbers: entries.map(e => e.number), columns,
    warnings: totals ? ['Обнаружены итоговые строки. Для расчёта выберите один уровень детализации.'] : [] }
  const descriptors = columns.map((column, i) => columnSignals(column.name, column.kind, rows.map(row => row[i]).filter(Boolean), percentColumns.has(i)))
  const duplicates = rows.length - new Set(rows.map(row => JSON.stringify(row))).size
  signals.set(profile, { columns: descriptors, totals: totalsRows, duplicates })
  if (duplicates) profile.warnings.push('Обнаружено повторяющихся записей: ' + format(duplicates) + '. Записи сохранены.')
  return profile
}
