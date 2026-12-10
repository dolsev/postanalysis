import { parse } from 'csv-parse/sync'
import { Fact, FILE_LIMIT, Profile, ReportError, Series, format } from './contracts'

function numberOf(raw: string) {
  const clean = raw.replace(/[\u00a0\u202f ]/g, '').replace(',', '.')
  if (!/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(clean)) return null
  const n = Number(clean)
  return Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : null
}

function records(text: string): string[][] {
  // Compare complete parses so separators inside quoted fields stay intact.
  let best: string[][] | undefined
  for (const delimiter of [';', ',']) {
    try {
      const table: string[][] = parse(text, { delimiter, bom: true, skip_empty_lines: true, trim: true })
      if (table.length && (!best || table[0].length > best[0].length)) best = table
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
  return profileTable(records(text))
}

export function profileTable([headers, ...input]: string[][]): Profile {
  const rows = input.filter(row => row.some(cell => cell.trim()))
  if (!rows.length) throw new ReportError('empty', 'В таблице есть только заголовки или пустые строки.')
  if (headers.length > 100 || headers.some(h => !h || h.length > 120) || new Set(headers).size !== headers.length)
    throw new ReportError('headers', 'Нужны уникальные заголовки до 120 символов и не более 100 столбцов.')
  const facts: Fact[] = [{ id: 'rows', label: 'Строк в отчёте', value: rows.length, basis: 'Все непустые записи после заголовка. Повторяющиеся записи сохранены.' }]
  const series: Series[] = []
  const category = headers.findIndex((h, i) => {
    if (/код|номер|телефон|артикул|\bid\b/i.test(h)) return false
    const values = rows.map(r => r[i])
    return values.every(v => v && v.length <= 100 && /\p{L}/u.test(v)) && new Set(values).size <= 12
  })
  for (const [i, h] of headers.entries()) {
    // Unknown numeric semantics are left out of sums. Rates and subtotals need a distinct denominator.
    if (!/^(отправления|отправлений|заказы|заказов|продажи, руб\.?|количество|штук|выручка, руб\.?)$/i.test(h)) continue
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
  return { rows: rows.length, facts, series, headers, records: rows }
}
