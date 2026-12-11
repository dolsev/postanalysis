import { z } from 'zod'
import { format, NO_INFORMATION, Profile, ReportError, type ChartType, type Series } from './contracts'
import { currencyCodeOf, numberOf, periodOf, tableSignals, type PeriodGrain } from './profile'
import { columnIdSchema, columnIndex, type TableSemantics } from './table-semantics'

const filterSchema = z.object({
  column: columnIdSchema,
  op: z.enum(['eq', 'ne', 'gt', 'gte', 'lt', 'lte']).default('eq'),
  value: z.string().max(500),
}).strict()
type Filter = z.infer<typeof filterSchema>
const invalid = () => new ReportError('model_output', 'AI предложил расчёт, который не удалось проверить.', 502)
function describeFilters(filters: Filter[]) {
  const signs = { eq:'=', ne:'≠', gt:'>', gte:'≥', lt:'<', lte:'≤' }
  return filters.map(f => f.column + ' ' + signs[f.op] + ' ' + f.value).join('; ') || 'весь отчёт'
}

function matching(p: Profile, filters: Filter[]) {
  const { columns } = tableSignals(p)
  const compiled = filters.map(filter => {
    const index = p.headers.indexOf(filter.column)
    if (index < 0) throw invalid()
    const date = columns[index].grains.length > 0
    const numeric = p.columns[index].kind === 'number' && !date
    if (filter.op !== 'eq' && filter.op !== 'ne' && !numeric && !date) throw invalid()
    const period = date ? periodOf(filter.value) : null
    const currency = columns[index].unitDimension ? currencyCodeOf(filter.value) : undefined
    const value = numeric ? numberOf(filter.value) : period?.label ?? currency ?? filter.value
    if ((date && !period) || value === null) throw invalid()
    return { index, date, numeric, period, currency, value, op: filter.op }
  })
  return p.records.map((row, index) => ({ row, index, number: p.rowNumbers[index] })).filter(({row}) => compiled.every(filter => {
    const { index } = filter
    if (row[index] === '') return false
    const period = filter.date ? periodOf(row[index]) : null
    if (period && period.grain !== filter.period?.grain) return false
    const a = filter.numeric ? numberOf(row[index])! : period?.label ?? (filter.currency ? currencyCodeOf(row[index]) : undefined) ?? row[index]
    const b = filter.value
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

function aggregate(rows: ReturnType<typeof matching>, index: number, op: TableOperation['op']) {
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

export const tableOperationSchema = z.object({
  op: z.enum(['sum', 'avg', 'min', 'max', 'count', 'share', 'change', 'ratio', 'planVsActual', 'weightedAvg']),
  column: columnIdSchema.optional(),
  denominator: columnIdSchema.optional(),
  filters: z.array(filterSchema).max(4).optional(),
  baselineFilters: z.array(filterSchema).max(4).optional(),
  groupBy: columnIdSchema.optional(),
  grain: z.enum(['day', 'month', 'quarter']).optional(),
  sort: z.enum(['value-desc', 'label-asc', 'gap-desc']).optional(),
}).strict()
export type TableOperation = z.infer<typeof tableOperationSchema>
type Details = { numerator: number; denominator: number; delta?: number }
type TablePoint = Series['points'][number] & { unit?: string }
type Extremes<T> = { lowest: { item: T; ties: number }; highest: { item: T; ties: number } }
type TableComparison = { label: string; actual: number; plan: number; delta: number; unit?: string; basis: string }
export type TableResult = {
  status: 'ok' | 'missing' | 'unsupported' | 'clarify'
  text: string
  basis: string | null
  value?: number
  label?: string
  unit?: string
  sourceUnit?: string
  points?: TablePoint[]
  denominator?: number
  dimension?: string
  timeGrain?: 'day' | 'month' | 'quarter'
  allowedTypes?: ChartType[]
  details?: Details
  dailyFocus?: { points: TablePoint[]; point: TablePoint; previous: TablePoint }
  comparisons?: TableComparison[]
  comparisonExtremes?: Extremes<TableComparison>
  pointExtremes?: { lowest: { point: TablePoint; ties: number }; highest: { point: TablePoint; ties: number } }
  comparableGroups?: boolean
}
type SelectedRows = ReturnType<typeof matching>
type Measured = { value: number; used: SelectedRows; details?: Details; formula?: string; snapshotDate?: string }
type Problem = Pick<TableResult, 'status' | 'text' | 'basis'>
const unsupported = (text: string): Problem => ({ status: 'unsupported', text, basis: null })
const clarify = (text: string): Problem => ({ status: 'clarify', text, basis: null })
const missing = (): Problem => ({ status: 'missing', text: NO_INFORMATION, basis: null })
const isSafe = (value: number) => Number.isSafeInteger(Math.trunc(value))
const additiveRoles = ['additive', 'plan', 'actual']
const grainOrder: PeriodGrain[] = ['day', 'month', 'quarter', 'year']
const tableOpLabels = {
  count: 'Число строк', sum: 'Сумма', avg: 'Среднее', min: 'Минимум', max: 'Максимум', share: 'Доля',
  change: 'Изменение', ratio: 'Доля', planVsActual: 'Выполнение плана', weightedAvg: 'Взвешенное среднее',
}

function scopeProblem(p: Profile, rows: SelectedRows): Problem | undefined {
  if (rows.length <= 1) return
  const metadata = tableSignals(p)
  if (rows.some(row => metadata.totals.has(row.index)))
    return clarify('В выборке есть итоговые строки. Уточните фильтр, чтобы выбрать один уровень детализации.')
  if (mixedMeasures(p, rows).length)
    return clarify('Уточните показатель и единицу измерения: выбранные строки содержат разные меры.')
  if (metadata.columns.some((column, i) => column.grains.length > 1
    && new Set(rows.map(({ row }) => periodOf(row[i])?.grain).filter(Boolean)).size > 1))
    return clarify('В выборке смешаны уровни периода. Уточните, какие периоды нужно использовать.')
}

function mixedMeasures(p: Profile, rows: SelectedRows) {
  return tableSignals(p).columns.flatMap((column, index) => column.unitDimension
    && new Set(rows.map(({ row }) => currencyCodeOf(row[index]) ?? row[index].trim().toLowerCase())).size > 1 ? [index] : [])
}

function scopeCurrency(p: Profile, rows: SelectedRows, measure: number) {
  if (!rows.length || measure < 0) return
  const isAmount = /сумм|затрат|расход|доход|выручк|цен[аы]|стоимост|деньг|оплат|средний чек|amount|cost|revenue|price|budget/i.test(p.headers[measure])
  if (!isAmount && p.columns.filter(column => column.kind === 'number').length !== 1) return
  const codes = tableSignals(p).columns.flatMap((column, index) => {
    if (!column.unitDimension) return []
    const code = currencyCodeOf(rows[0].row[index])
    return code && rows.every(({ row }) => currencyCodeOf(row[index]) === code) ? [code] : []
  })
  return codes.every(code => code === codes[0]) ? codes[0] : undefined
}

function sourceRows(rows: SelectedRows) {
  if (!rows.length) return 'Нет исходных строк, соответствующих выборке.'
  const numbers = rows.slice(0, 20).map(row => row.number)
  return 'Исходные строки: ' + numbers.join(', ') + (rows.length > 20 ? ' (первые 20 из ' + format(rows.length) + ')' : '') + '.'
}

function snapshotPeriod(p: Profile, semantics: TableSemantics, rows: SelectedRows, plan: TableOperation) {
  const metadata = tableSignals(p)
  const dateColumns = metadata.columns.flatMap((column, i) => column.grains.length ? [i] : [])
  const groupIndex = plan.groupBy ? columnIndex(plan.groupBy) : -1
  const dateIndex = dateColumns.includes(groupIndex) ? groupIndex : dateColumns.length === 1 ? dateColumns[0] : -1
  const period = dateIndex >= 0 ? periodOf(rows[0].row[dateIndex]) : null
  if (!period || rows.some(({ row }) => periodOf(row[dateIndex])?.label !== period.label)) return undefined
  if (rows.length === 1) return period.label
  const key = semantics.flatMap((column, i) => ['category', 'identifier'].includes(column.role) && !metadata.columns[i].unitDimension ? [i] : [])
  if (rows.some(({ row }) => key.some(index => !row[index]))) return undefined
  const entities = new Set(rows.map(({ row }) => JSON.stringify(key.map(index => row[index]))))
  return entities.size === rows.length ? period.label : undefined
}

function measure(p: Profile, semantics: TableSemantics, plan: TableOperation, rows: SelectedRows, index: number, pairedIndex: number, baseline: SelectedRows): Measured | Problem {
  if (plan.op === 'count') return { value: rows.length, used: rows }
  if (!rows.length) return missing()
  const issue = scopeProblem(p, rows)
  if (issue) return issue
  const used = rows.filter(({ row }) => row[index] !== '')
  if (!used.length) return missing()
  if (pairedIndex >= 0) {
    const pairs = used.filter(({ row }) => row[pairedIndex] !== '')
    if (!pairs.length) return missing()
    if (pairs.length !== rows.length) return clarify('В части строк отсутствует значение или знаменатель. Уточните фильтр для сопоставимых строк.')
    const values = pairs.map(({ row }) => [numberOf(row[index])!, numberOf(row[pairedIndex])!])
    const weighted = plan.op === 'weightedAvg'
    if (values.some(([a, b]) => b < 0 || (plan.op === 'ratio' && (a < 0 || a > b))))
      return unsupported('Показатели не образуют допустимые пары числителя и знаменателя.')
    const denominator = values.reduce((total, [, b]) => total + b, 0)
    if (!denominator) return unsupported('Расчёт невозможен: знаменатель равен нулю.')
    const numerator = values.reduce((total, [a, b]) => total + (weighted ? a * b : a), 0)
    const delta = plan.op === 'planVsActual' ? numerator - denominator : undefined
    if (![denominator, numerator].every(isSafe)) return unsupported('Суммы выходят за допустимый диапазон.')
    return { value: numerator / denominator * (weighted ? 1 : 100), used: pairs, details: { numerator, denominator, delta },
      formula: weighted ? 'сумма произведений значения на вес / сумма весов' : 'сумма числителя / сумма знаменателя × 100' }
  }
  let snapshotDate: string | undefined
  if (plan.op === 'sum' && semantics[index].role === 'snapshot') {
    snapshotDate = snapshotPeriod(p, semantics, rows, plan)
    if (!snapshotDate || used.length !== rows.length)
      return clarify('Для суммы остатков выберите одну дату и строки с однозначным ключом и полными значениями.')
  }
  const value = aggregate(used, index, plan.op)
  if (value === null || !isSafe(value)) return unsupported('Результат выходит за допустимый диапазон.')
  if (plan.op !== 'share' && plan.op !== 'change') return { value, used, snapshotDate }
  const baselineIssue = scopeProblem(p, [...rows, ...baseline])
  if (baselineIssue) return baselineIssue
  const denominator = aggregate(baseline, index, 'sum')
  if (denominator === null || denominator === 0) return unsupported('Расчёт процента невозможен: базовое значение отсутствует или равно нулю.')
  if (!isSafe(denominator)) return unsupported('Базовое значение выходит за допустимый диапазон.')
  if (plan.op === 'share') {
    if (!plan.filters?.length && !plan.baselineFilters?.length)
      return unsupported('Укажите часть отчёта для доли или две меры для отношения сумм.')
    const indexes = new Set(baseline.map(row => row.index))
    if (rows.some(row => !indexes.has(row.index)) || baseline.some(({ row }) => (numberOf(row[index]) ?? 0) < 0))
      return unsupported('Для доли нужны неотрицательные значения и выборка, входящая в знаменатель.')
  } else {
    const indexes = new Set(baseline.map(row => row.index))
    if (rows.some(row => indexes.has(row.index))) return clarify('Текущая и базовая выборки пересекаются. Уточните периоды сравнения.')
  }
  const change = plan.op === 'change'
  return { value: (change ? (value - denominator) / Math.abs(denominator) : value / denominator) * 100, used,
    details: { numerator: value, denominator, delta: change ? value - denominator : undefined },
    formula: change ? '(текущее − база) / |база| × 100' : 'часть / целое × 100' }
}

function periodLabel(value: string, grain?: TableOperation['grain']) {
  const period = periodOf(value)
  if (!period || !grain || period.grain === grain) return period?.label ?? value
  if (grain === 'month') return period.label.slice(0, 7)
  if (grain === 'quarter') return period.label.slice(0, 4) + '-Q' + Math.ceil(Number(period.label.slice(5, 7)) / 3)
  return period.label
}

type GroupMeasurement = { label: string; result: Measured; size: number }
function groupExtremes<T>(groups: GroupMeasurement[], score: (group: GroupMeasurement) => number,
  convert: (group: GroupMeasurement) => T): Extremes<T> {
  const lowest = groups.reduce((best, group) => score(group) < score(best) ? group : best)
  const highest = groups.reduce((best, group) => score(group) > score(best) ? group : best)
  const ties = (extreme: GroupMeasurement) => groups.filter(group => {
    const left = score(group)
    const right = score(extreme)
    return Math.abs(left - right) <= Math.max(Math.abs(left), Math.abs(right), 1) * Number.EPSILON * 4
  }).length
  return { lowest: { item: convert(lowest), ties: ties(lowest) }, highest: { item: convert(highest), ties: ties(highest) } }
}

function largestDailyChange(groups: GroupMeasurement[], toPoint: (group: GroupMeasurement) => TablePoint) {
  const days = groups.filter(group => periodOf(group.label)?.grain === 'day')
  let distance = 0
  let selected = -1
  for (let i = 1; i < days.length; i++) {
    const difference = Math.abs(days[i].result.value - days[i - 1].result.value)
    if (difference > distance) {
      distance = difference
      selected = i
    }
  }
  if (selected < 0) return
  const start = Math.max(0, Math.min(selected - 15, days.length - 31))
  return { points: days.slice(start, start + 31).map(toPoint), point: toPoint(days[selected]), previous: toPoint(days[selected - 1]) }
}

export function executeTableOperation(p: Profile, semantics: TableSemantics, plan: TableOperation): TableResult {
  const index = plan.column ? columnIndex(plan.column) : -1
  const pairedIndex = plan.denominator ? columnIndex(plan.denominator) : -1
  const groupIndex = plan.groupBy ? columnIndex(plan.groupBy) : -1
  const column = semantics[index]
  const paired = semantics[pairedIndex]
  const group = semantics[groupIndex]
  const pairedOperation = ['ratio', 'planVsActual', 'weightedAvg'].includes(plan.op)
  const baselineOperation = ['share', 'change'].includes(plan.op)
  if (((plan.column || plan.op !== 'count') && !column) || (plan.groupBy && !group) || (plan.denominator && !paired)
    || pairedOperation !== !!paired || baselineOperation !== (plan.baselineFilters !== undefined)
    || (baselineOperation && group) || (plan.grain && group?.role !== 'date') || (plan.sort === 'gap-desc' && plan.op !== 'planVsActual'))
    return unsupported('Параметры расчёта не согласованы с таблицей.')
  if (plan.op !== 'count') {
    if (column.uncertain || (paired && paired.uncertain)) return clarify('Уточните смысл показателя и его единицу измерения.')
    if (p.columns[index].kind !== 'number') return unsupported('Выбранный столбец не содержит сопоставимых числовых значений.')
    if (['identifier', 'category', 'date'].includes(column.role)) return unsupported('Операция недоступна для выбранного столбца.')
    const snapshotSum = plan.op === 'sum' && column.role === 'snapshot'
    if (['sum', 'avg', 'share', 'change'].includes(plan.op) && !additiveRoles.includes(column.role) && !snapshotSum)
      return unsupported('Показатель требует другого способа агрегации или проверенного знаменателя.')
  }
  if (paired) {
    const linked = column.related === paired.column || paired.related === column.column
    const comparable = column.unit?.toLowerCase() === paired.unit?.toLowerCase()
    const validRoles = plan.op === 'weightedAvg'
      ? ['rate', 'average'].includes(column.role) && additiveRoles.includes(paired.role)
      : plan.op === 'planVsActual'
        ? ['actual', 'additive'].includes(column.role) && paired.role === 'plan' && comparable
        : additiveRoles.includes(column.role) && additiveRoles.includes(paired.role) && comparable
    if (!linked || !validRoles || p.columns[pairedIndex].kind !== 'number' || index === pairedIndex)
      return unsupported('Связь, единицы или роли выбранных показателей не позволяют выполнить расчёт.')
  }
  const resolve = (filters: NonNullable<TableOperation['filters']>) =>
    filters.map(filter => ({ ...filter, column: p.headers[columnIndex(filter.column)] ?? '' }))
  const filters = resolve(plan.filters ?? [])
  const baselineFilters = resolve(plan.baselineFilters ?? [])
  let rows: SelectedRows
  let baseline: SelectedRows
  try {
    rows = matching(p, filters)
    baseline = baselineOperation ? matching(p, baselineFilters) : []
  } catch (error) {
    if (!(error instanceof ReportError)) throw error
    return unsupported('Не удалось применить фильтр к столбцу, включая формат даты или значения.')
  }
  const label = plan.op === 'count' ? tableOpLabels.count
    : tableOpLabels[plan.op] + ' · ' + p.headers[index] + (paired ? ' / ' + p.headers[pairedIndex] : '')
  const sourceUnit = plan.op === 'count' ? undefined : tableSignals(p).columns[index]?.unit ?? scopeCurrency(p, rows, index)
  const unit = baselineOperation || plan.op === 'ratio' || plan.op === 'planVsActual' ? '%' : sourceUnit
  const shown = (value: number, valueUnit = unit) => format(value) + (valueUnit === '%' ? '%' : valueUnit ? ' ' + valueUnit : '')
  const scope = label + (label.endsWith('.') ? ' ' : '. ') + 'Выборка: ' + describeFilters(filters) + '.'
  const formatBasis = (result: Measured, count: number, groupLabel?: string, valueUnit = sourceUnit) => [
    scope,
    groupLabel ? 'Группа «' + groupLabel + '».' : '',
    valueUnit ? 'Единица исходной меры — ' + valueUnit + '.' : '',
    result.snapshotDate ? 'Срез остатков на ' + result.snapshotDate + '.' : '',
    'Значений в расчёте: ' + format(result.used.length) + ' из ' + format(count) + '.',
    sourceRows(result.used),
    tableSignals(p).duplicates ? 'Совпадающие записи не удалены.' : '',
    result.details ? 'Числитель — ' + format(result.details.numerator) + ', знаменатель — ' + format(result.details.denominator) + '. Формула: ' + result.formula + '.' : '',
    baselineOperation ? 'База: ' + describeFilters(baselineFilters) + '. ' + sourceRows(baseline.filter(({ row }) => row[index] !== '')) : '',
  ].filter(Boolean).join(' ')
  if (!group) {
    const result = measure(p, semantics, plan, rows, index, pairedIndex, baseline)
    if ('status' in result) return result
    if (!isSafe(result.value)) return unsupported('Результат выходит за допустимый диапазон.')
    return { status: 'ok', text: label + ' — ' + shown(result.value) + '.', basis: formatBasis(result, rows.length), value: result.value,
      label, unit, sourceUnit, details: result.details }
  }
  if (!rows.length) return missing()
  if (group.uncertain || !['category', 'date', 'identifier'].includes(group.role))
    return clarify('Уточните категорию или период группировки.')
  const mixed = mixedMeasures(p, rows)
  const comparableGroups = plan.op === 'count' || !mixed.length
  if (plan.op !== 'count') {
    if (rows.length > 1 && rows.some(row => tableSignals(p).totals.has(row.index)))
      return clarify('В выборке есть итоговые строки. Уточните фильтр, чтобы выбрать один уровень детализации.')
  }
  const time = group.role === 'date'
  const grains = time ? [...new Set(rows.map(({ row }) => periodOf(row[groupIndex])?.grain).filter(grain => grain !== undefined))] : []
  if (grains.length > 1) return clarify('В выборке смешаны уровни периода. Уточните фильтр.')
  if (plan.grain && grains[0] && grainOrder.indexOf(plan.grain) < grainOrder.indexOf(grains[0]))
    return unsupported('Точность исходных дат меньше выбранного уровня детализации.')
  const groupRowsBy = (grain: TableOperation['grain']) => {
    const groups = new Map<string, SelectedRows>()
    for (const row of rows) {
      const raw = row.row[groupIndex]
      const key = time ? periodLabel(raw, grain) : tableSignals(p).columns[groupIndex].unitDimension ? currencyCodeOf(raw) ?? raw : raw
      const collected = groups.get(key) ?? []
      collected.push(row)
      groups.set(key, collected)
    }
    return groups
  }
  const groups = groupRowsBy(plan.grain)
  const timeGrain = plan.grain ?? (grains[0] === 'year' ? undefined : grains[0])
  const ranking = comparableGroups && !time && ['value-desc', 'gap-desc'].includes(plan.sort ?? '')
  if ((groups.size > 120 && timeGrain !== 'day') || (groups.size > 30 && !time && !ranking))
    return unsupported('Слишком много групп. Добавьте фильтр или выберите более крупный период.')
  const calculateGroups = (selection: Map<string, SelectedRows>): GroupMeasurement[] | Problem => {
    const measured: GroupMeasurement[] = []
    for (const [label, groupRows] of selection) {
      const result = measure(p, semantics, plan, groupRows, index, pairedIndex, [])
      if ('status' in result) {
        if (result.status === 'missing') continue
        return result
      }
      if (!isSafe(result.value)) return unsupported('Результат выходит за допустимый диапазон.')
      measured.push({ label, result, size: groupRows.length })
    }
    if (time || plan.sort === 'label-asc') measured.sort((a, b) => a.label.localeCompare(b.label, 'ru'))
    else if (ranking) {
      const score = (group: GroupMeasurement) => plan.sort === 'gap-desc' ? Math.abs(group.result.details!.delta!) : group.result.value
      measured.sort((a, b) => score(b) - score(a) || a.label.localeCompare(b.label, 'ru'))
    }
    return measured
  }
  const measured = calculateGroups(groups)
  if (!Array.isArray(measured)) return measured
  if (!measured.length) return missing()
  const toPoint = ({ label, result, size }: GroupMeasurement): TablePoint => {
    const groupUnit = sourceUnit ?? scopeCurrency(p, result.used, index)
    return { label: label || '(пропуск)', value: result.value, basis: formatBasis(result, size, label || '(пропуск)', groupUnit),
      unit: unit ?? groupUnit }
  }
  const dayMeasurements = time && grains[0] === 'day'
    ? timeGrain === 'day' ? measured : calculateGroups(groupRowsBy('day'))
    : []
  const dailyFocus = Array.isArray(dayMeasurements) ? largestDailyChange(dayMeasurements, toPoint) : undefined
  const windowed = timeGrain === 'day' && measured.length > 120
  const focusedLabels = new Set(dailyFocus?.points.map(point => point.label))
  const visible = windowed ? dailyFocus ? measured.filter(group => focusedLabels.has(group.label)) : measured.slice(-31)
    : ranking ? measured.slice(0, 12) : measured
  const points = visible.map(toPoint)
  const allowedTypes: ChartType[] = points.length < 2 || !comparableGroups
    ? [] : time ? (timeGrain && !groups.has('') ? ['line'] : []) : points.length <= 12 ? ['bar'] : []
  let denominator: number | undefined
  if (allowedTypes.includes('bar') && (plan.op === 'count' || (plan.op === 'sum' && column.role !== 'snapshot'))
    && points.length === groups.size && points.length <= 6
    && !groups.has('') && rows.every(({ row }) => plan.op === 'count' || (row[index] !== '' && numberOf(row[index])! >= 0))
    && !scopeProblem(p, rows)) {
    const total = points.reduce((sum, point) => sum + point.value, 0)
    if (total > 0 && isSafe(total)) {
      denominator = total
      allowedTypes.push('pie', 'donut')
    }
  }
  const toComparison = (group: GroupMeasurement): TableComparison => {
    const details = group.result.details!
    return { label: group.label || '(пропуск)', actual: details.numerator, plan: details.denominator, delta: details.delta!,
      unit: sourceUnit ?? scopeCurrency(p, group.result.used, index),
      basis: formatBasis(group.result, group.size, group.label || '(пропуск)', sourceUnit ?? scopeCurrency(p, group.result.used, index)) }
  }
  const comparisons = plan.op === 'planVsActual' ? visible.map(toComparison) : undefined
  const comparisonExtremes = comparisons && comparableGroups
    ? groupExtremes(measured, group => group.result.details!.delta!, toComparison) : undefined
  const extremes = comparableGroups ? groupExtremes(measured, group => group.result.value, toPoint) : undefined
  const pointExtremes = extremes && { lowest: { point: extremes.lowest.item, ties: extremes.lowest.ties },
    highest: { point: extremes.highest.item, ties: extremes.highest.ties } }
  const formatDelta = (delta: number) => (delta > 0 ? '+' : '') + format(delta)
  return { status: 'ok', text: points.map(point => {
    const delta = comparisons?.find(comparison => comparison.label === point.label)
    const value = point.unit === point.label ? format(point.value) : shown(point.value, point.unit)
    return point.label + ' — ' + value + (delta ? ' (факт − план: ' + formatDelta(delta.delta) + (delta.unit ? ' ' + delta.unit : '') + ')' : '')
  }).join('\n'),
    basis: scope + ' Группировка по «' + p.headers[groupIndex] + '». ' + sourceRows(rows)
      + (windowed ? dailyFocus
        ? ' Показан интервал вокруг наибольшего изменения между соседними наблюдаемыми датами из ' + format(measured.length) + ' дат.'
        : ' Показаны последние ' + format(points.length) + ' из ' + format(measured.length) + ' дат.'
        : ranking && points.length < measured.length ? ' Показаны ' + points.length + ' лидеров из ' + measured.length + ' групп.' : '')
      + (!comparableGroups ? ' Группы показаны отдельно по единицам измерения.' : '')
      + (measured.length < groups.size ? ' Группы без числовых значений исключены.' : ''),
    label, unit, points, dimension: p.headers[groupIndex], allowedTypes, denominator, timeGrain, dailyFocus, comparisons, comparisonExtremes,
    pointExtremes, comparableGroups }
}
