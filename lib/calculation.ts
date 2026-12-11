import { z } from 'zod'
import { format, NO_INFORMATION, Profile, ReportError } from './contracts'
import { hasSingleMeasure, numberOf } from './profile'

const filterSchema = z.object({
  column: z.string().max(120),
  op: z.enum(['eq', 'ne', 'gt', 'gte', 'lt', 'lte']).default('eq'),
  value: z.string().max(500),
}).strict()
export const calculationSchema = z.object({
  op: z.enum(['sum', 'avg', 'min', 'max', 'count', 'share', 'change']),
  column: z.string().max(120),
  filters: z.array(filterSchema).max(4).default([]),
  filter: filterSchema.nullable().optional(),
  baselineFilters: z.array(filterSchema).max(4).optional(),
  groupBy: z.string().max(120).optional(),
}).strict()
type Filter = z.infer<typeof filterSchema>
type Calculation = z.infer<typeof calculationSchema>
const unavailable = () => ({ text: NO_INFORMATION, basis: null })
const invalid = () => new ReportError('model_output', 'AI предложил расчёт, который не удалось проверить.', 502)
const operationLabels = {count:'Число строк',sum:'Сумма',avg:'Среднее',min:'Минимум',max:'Максимум',share:'Доля',change:'Изменение'}
function describeFilters(filters: Filter[]) {
  const signs = { eq:'=', ne:'≠', gt:'>', gte:'≥', lt:'<', lte:'≤' }
  return filters.map(f => f.column + ' ' + signs[f.op] + ' ' + f.value).join('; ') || 'весь отчёт'
}

function matching(p: Profile, filters: Filter[]) {
  for (const filter of filters) {
    const column = p.columns.find(c => c.name === filter.column)
    if (!column || (filter.op !== 'eq' && filter.op !== 'ne' && !['number', 'date'].includes(column.kind))) throw invalid()
    if (column.kind === 'number' && numberOf(filter.value) === null) throw invalid()
    if (column.kind === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(filter.value) || Number.isNaN(Date.parse(filter.value)))) throw invalid()
  }
  return p.records.map((row, i) => ({ row, number: p.rowNumbers[i] })).filter(({row}) => filters.every(filter => {
    const index = p.headers.indexOf(filter.column)
    if (row[index] === '') return false
    const numeric = p.columns[index].kind === 'number'
    const a = numeric ? numberOf(row[index])! : row[index]
    const b = numeric ? numberOf(filter.value)! : filter.value
    switch (filter.op) {
      case 'eq': return a === b
      case 'ne': return a !== b
      case 'gt': return a > b
      case 'gte': return a >= b
      case 'lt': return a < b
      case 'lte': return a <= b
    }
  }))
}

function aggregate(rows: ReturnType<typeof matching>, index: number, op: Calculation['op']) {
  if (op === 'count') return rows.length
  const values = rows.map(({row}) => numberOf(row[index])).filter((n): n is number => n !== null)
  if (!values.length) return null
  const sum = values.reduce((a, b) => a + b, 0)
  switch (op) {
    case 'avg': return sum / values.length
    case 'min': return values.reduce((a, b) => Math.min(a, b))
    case 'max': return values.reduce((a, b) => Math.max(a, b))
    default: return sum
  }
}

export function calculate(p: Profile, plan: Calculation) {
  const filters = plan.filter ? [...plan.filters, plan.filter] : plan.filters
  const index = p.headers.indexOf(plan.column)
  if (index < 0 && plan.op !== 'count') throw invalid()
  const column = p.columns[index]
  if (plan.op !== 'count' && (column.kind !== 'number' || (['sum', 'share', 'change'].includes(plan.op) && !column.additive))) return unavailable()
  const rows = matching(p, filters)
  if (!rows.length && plan.op === 'count') return { text: 'Число строк — 0.', basis: 'Ни одна строка полного отчёта не соответствует фильтрам «' + describeFilters(filters) + '».' }
  if (!rows.length) return unavailable()
  if (plan.op !== 'count' && !plan.groupBy && !hasSingleMeasure(p.headers, rows.map(r => r.row)))
    return { text: 'Уточните показатель и единицу измерения: выбранные строки содержат разные меры.', basis: null }
  const scope = describeFilters(filters)
  const numbers = rows.map(r => r.number)
  const basis = 'Столбец «' + plan.column + '», ' + scope + '. Строк: ' + rows.length
    + '. Исходные строки: ' + numbers.slice(0, 20).join(', ') + (numbers.length > 20 ? ' (первые 20; расчёт по всем совпавшим строкам)' : '') + '.'
  if (plan.groupBy) {
    if (['share', 'change'].includes(plan.op)) throw invalid()
    const groupIndex = p.headers.indexOf(plan.groupBy)
    if (groupIndex < 0) throw invalid()
    const groups = new Map<string, typeof rows>()
    for (const row of rows) {
      const key = row.row[groupIndex] || '(пропуск)'
      const group = groups.get(key) ?? []
      group.push(row)
      groups.set(key, group)
    }
    if (groups.size > 30) return { text: 'Найдено более 30 групп. Уточните фильтр для расчёта.', basis: null }
    if (plan.op !== 'count' && [...groups.values()].some(group => !hasSingleMeasure(p.headers, group.map(r => r.row))))
      return { text: 'Уточните показатель и единицу измерения внутри групп.', basis: null }
    const results = [...groups].map(([label, group]) => ({label, value: aggregate(group, index, plan.op)}))
    if (results.some(r => r.value !== null && !Number.isSafeInteger(Math.trunc(r.value)))) throw invalid()
    return {text: results.map(r => r.label + ' — ' + (r.value === null ? 'нет числовых значений' : format(r.value))).join('\n'), basis: basis + ' Группировка по «' + plan.groupBy + '». Операция — ' + operationLabels[plan.op].toLowerCase() + '.'}
  }
  const value = aggregate(rows, index, plan.op)
  if (value === null || !Number.isSafeInteger(Math.trunc(value))) return unavailable()
  if (plan.op === 'share' || plan.op === 'change') {
    if (!plan.baselineFilters) throw invalid()
    const baseline = matching(p, plan.baselineFilters)
    if (!hasSingleMeasure(p.headers, [...rows, ...baseline].map(r => r.row))) return unavailable()
    const denominator = aggregate(baseline, index, 'sum')
    if (denominator === null || denominator === 0) return {text:'Расчёт процента невозможен: базовое значение отсутствует или равно нулю.',basis}
    if (plan.op === 'share') {
      const baseNumbers = new Set(baseline.map(r => r.number))
      if (rows.some(r => !baseNumbers.has(r.number)) || baseline.some(r => (numberOf(r.row[index]) ?? 0) < 0)) throw invalid()
    }
    const result = plan.op === 'share' ? value / denominator * 100 : (value - denominator) / Math.abs(denominator) * 100
    if (!Number.isFinite(result)) throw invalid()
    return {text:(plan.op === 'share' ? 'Доля' : 'Изменение') + ' — ' + format(result) + '%.',
      basis: basis + ' Текущее значение — ' + format(value) + '. База — ' + format(denominator) + ', строк — ' + baseline.length + ', фильтры — ' + describeFilters(plan.baselineFilters) + '. Формула — ' + (plan.op === 'share' ? 'текущее / база × 100' : '(текущее − база) / |база| × 100') + '.'}
  }
  const validCount = plan.op === 'count' ? rows.length : rows.filter(r => numberOf(r.row[index]) !== null).length
  return {text: operationLabels[plan.op] + ' — ' + format(value) + '.', basis: basis + ' Значений в расчёте: ' + validCount + '. Пустые ячейки исключены.'}
}
