import { parse } from 'csv-parse/sync'
import { z } from 'zod'
import { CELL_LIMIT, COLUMN_LIMIT, Column, Fact, FILE_LIMIT, Profile, ReportError, Series, format } from './contracts'

export function numberOf(raw: string) {
  const clean = raw.replace(/[\u00a0\u202f ]/g, '').replace(',', '.')
  if (!/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(clean)) return null
  const n = Number(clean)
  return Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : null
}

export function hasSingleMeasure(headers: string[], rows: string[][]) {
  return headers.every((name, i) => {
    if (!/^(показатель|метрика|единиц.*|валюта|unit|metric|currency)$/i.test(name.trim())) return true
    return new Set(rows.map(row => row[i].trim().toLowerCase())).size <= 1
  })
}

function dateOf(raw: string) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  const russian = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(raw)
  if (!iso && !russian) return null
  const normalized = iso ? raw : russian![3] + '-' + russian![2] + '-' + russian![1]
  const time = Date.parse(normalized)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === normalized ? normalized : null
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
  const profile = profileTable(parsed.map(r => r.record), parsed.slice(1).map(r => r.info.lines))
  return profile
}

export function profileTable([headers = [], ...input]: string[][], sourceLines?: number[]): Profile {
  const entries = input.map((row, i) => ({ row, number: sourceLines?.[i] ?? i + 2 })).filter(({row}) => row.some(cell => cell.trim()))
  const rows = entries.map(({row}) => headers.map((_, i) => row[i] ?? ''))
  if (!rows.length) throw new ReportError('empty', 'В таблице есть только заголовки или пустые строки.')
  if (!headers.length || headers.length > COLUMN_LIMIT || headers.some(h => !h || h.length > 120) || new Set(headers).size !== headers.length)
    throw new ReportError('headers', 'Нужны уникальные заголовки до 120 символов и не более 100 столбцов.')
  if (rows.length * headers.length > CELL_LIMIT || input.some(row => row.length > headers.length))
    throw new ReportError('cells', 'Таблица превышает 250 000 ячеек или содержит строки шире заголовка.', 422)
  const totals = rows.some(row => row.some(cell => /^(итого|всего|итог|подытог|total)(?:\s|$)/i.test(cell)))
  headers.forEach((_, i) => {
    const values = rows.map(row => row[i]).filter(Boolean)
    if (values.length && values.every(value => dateOf(value) !== null)) {
      rows.forEach(row => { if (row[i]) row[i] = dateOf(row[i])! })
    }
  })
  const columns: Column[] = headers.map((name, i) => {
    const values = rows.map(r => r[i]).filter(v => v !== '')
    const identifier = /код|номер|телефон|артикул|индекс|^год$|^year$|(^|\W)id($|\W)/i.test(name) || values.some(v => /^0\d+$/.test(v))
    const numeric = values.length > 0 && values.every(v => numberOf(v) !== null)
    const date = values.length > 0 && values.every(v => dateOf(v) !== null)
    const kind = identifier ? 'identifier' : date ? 'date' : numeric ? 'number' : 'category'
    return { name, kind, additive: kind === 'number' && !totals && !/%|процент|доля|коэффициент|средн|цена|тариф|температур|остаток|баланс|rate|price|average/i.test(name),
      missing: rows.length - values.length, examples: [...new Set(values)].filter(v => v.length <= 100).slice(0, 8) }
  })
  const facts: Fact[] = [{ id: 'rows', label: 'Строк в отчёте', value: rows.length, basis: 'Все непустые записи после заголовка. Повторяющиеся записи сохранены.' }]
  const series: Series[] = []
  const category = headers.findIndex((h, i) => {
    if (/код|номер|телефон|артикул|\bid\b/i.test(h)) return false
    const values = rows.map(r => r[i])
    return values.every(v => v && v.length <= 100 && /\p{L}/u.test(v)) && new Set(values).size <= 12
  })
  for (const [i, h] of headers.entries()) {
    // Unknown numeric semantics are left out of sums. Rates and subtotals need a distinct denominator.
    if (!columns[i].additive || !hasSingleMeasure(headers, rows)) continue
    const present = rows.filter(r => r[i] !== '')
    const nums = present.map(r => numberOf(r[i]))
    if (!nums.length || !nums.every((n): n is number => n !== null)) continue
    if (rows.some(r => r.some(cell => /^(итого|всего|итог|подытог|total)(?:\s|$)/i.test(cell)))) continue
    const total = nums.reduce((a, b) => a + b, 0)
    if (!Number.isFinite(total) || Math.abs(total) > Number.MAX_SAFE_INTEGER) continue
    facts.push({ id: 'sum-' + i, label: h, value: total, column: h, basis: 'Сумма по столбцу «' + h + '». Числовых записей: ' + format(nums.length) + ' из ' + format(rows.length) + '. Пропуски исключены.' })
    if (category < 0 || category === i) continue
    const groups = new Map<string, number>()
    present.forEach((r, j) => groups.set(r[category], (groups.get(r[category]) ?? 0) + nums[j]))
    if (groups.size > 1) series.push({ id: 'bar-' + i, title: h + ' по группам «' + headers[category] + '»', points: Array.from(groups, ([label, value]) => ({label, value})) })
  }
  return { rows: rows.length, facts, series, headers, records: rows, rowNumbers: entries.map(e => e.number), columns,
    warnings: totals ? ['Обнаружены итоговые строки. Суммы отключены, чтобы избежать двойного подсчёта.'] : [] }
}
