import { z } from 'zod'
import { format, NO_INFORMATION, Profile, ReportError, type ChartType, type Series } from './contracts'
import { currencyCodeOf, numberOf, periodOf, tableSignals, type PeriodGrain } from './profile'
import { columnIdSchema, columnIndex, type TableSemantic, type TableSemantics } from './table-semantics'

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
    const index = columnIndex(filter.column)
    if (index >= p.headers.length) throw invalid()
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
    case 'median': {
      values.sort((a, b) => a - b)
      const mid = Math.floor(values.length / 2)
      return values.length % 2 ? values[mid] : values[mid - 1] / 2 + values[mid] / 2
    }
    case 'stddev': {
      const mean = sum / values.length
      return Math.sqrt(values.reduce((total, value) => total + (value - mean) ** 2, 0) / values.length)
    }
    default: return sum
  }
}

export const tableOperationSchema = z.object({
  op: z.enum(['sum', 'avg', 'min', 'max', 'count', 'share', 'change', 'ratio', 'planVsActual', 'weightedAvg', 'median', 'stddev', 'difference']),
  column: columnIdSchema.optional(),
  denominator: columnIdSchema.optional(),
  ratioKind: z.enum(['quotient','percent']).optional(),
  filters: z.array(filterSchema).max(4).optional(),
  baselineFilters: z.array(filterSchema).max(4).optional(),
  groupBy: z.union([columnIdSchema, z.array(columnIdSchema).min(1).max(2).refine(ids => new Set(ids).size === ids.length)]).optional(),
  grain: z.enum(['day', 'month', 'quarter']).optional(),
  sort: z.enum(['value-desc', 'value-asc', 'label-asc', 'gap-desc']).optional(),
  top: z.number().int().min(1).max(30).optional(),
}).strict()
export type TableOperation = z.infer<typeof tableOperationSchema>
export const groupingIds = (groupBy: TableOperation['groupBy']) => typeof groupBy === 'string' ? [groupBy] : groupBy ?? []
type Details = { numerator: number; denominator: number; delta?: number }
type TablePoint = Series['points'][number] & { unit?: string; observedPeriods?: number }
type Extremes<T> = { lowest: { item: T; ties: number }; highest: { item: T; ties: number } }
type TableComparison = { label: string; actual: number; plan: number; delta: number; unit?: string; basis: string }
export type TableResult = {
  status: 'ok' | 'missing' | 'unsupported' | 'clarify'
  failure?: 'semantic' | 'calculation' | 'unsupported'
  text: string
  basis: string | null
  warnings?: string[]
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
  groupCount?: number
}
type SelectedRows = ReturnType<typeof matching>
type Baseline = {
  rows: SelectedRows
  used: SelectedRows
  indexes: Set<number>
  total: number | null
  issue?: Problem
  hasNegative: boolean
  periods: {index: number; count: number}[]
}
type Measured = { value: number; used: SelectedRows; details?: Details; formula?: string; snapshotDate?: string }
type Problem = Pick<TableResult, 'status' | 'text' | 'basis' | 'failure'>
const unsupported = (text: string, failure: Problem['failure'] = 'unsupported'): Problem => ({ status: 'unsupported', text, basis: null, failure })
const clarify = (text: string): Problem => ({ status: 'clarify', text, basis: null, failure: 'semantic' })
const missing = (): Problem => ({ status: 'missing', text: NO_INFORMATION, basis: null })
const isSafe = (value: number) => Number.isSafeInteger(Math.trunc(value))
const canAdd = (column: TableSemantic, chatMode = false) => ['additive', 'plan', 'actual'].includes(column.role)
  || (column.role === 'unknown' && (chatMode || column.uncertain))
const numericRole = (column: TableSemantic) => !['identifier', 'category', 'date'].includes(column.role)
const grainOrder: PeriodGrain[] = ['day', 'month', 'quarter', 'year']
const tableOpLabels = {
  count: 'Число строк', sum: 'Сумма', avg: 'Среднее', min: 'Минимум', max: 'Максимум', share: 'Доля',
  change: 'Изменение', ratio: 'Доля', planVsActual: 'Выполнение плана', weightedAvg: 'Взвешенное среднее',
  median: 'Медиана', stddev: 'Стандартное отклонение', difference: 'Разница',
}

function countPeriods(rows: SelectedRows, index: number) {
  return new Set(rows.map(({row}) => periodOf(row[index])?.label).filter(Boolean)).size
}

function scopeProblem(p: Profile, rows: SelectedRows, chatWarnings?: Set<string>): Problem | undefined {
  if (rows.length > 1 && mixedMeasures(p, rows).length) {
    if (!chatWarnings) return clarify('Уточните показатель и единицу измерения: выбранные строки содержат разные меры.')
    chatWarnings.add('В выборке есть разные меры или единицы измерения. Интерпретируйте расчёт с осторожностью.')
  }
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
  const groupIndex = groupingIds(plan.groupBy).map(columnIndex).find(index => dateColumns.includes(index)) ?? -1
  const dateIndex = dateColumns.includes(groupIndex) ? groupIndex : dateColumns.length === 1 ? dateColumns[0] : -1
  const period = dateIndex >= 0 ? periodOf(rows[0].row[dateIndex]) : null
  if (!period || rows.some(({ row }) => periodOf(row[dateIndex])?.label !== period.label)) return undefined
  if (rows.length === 1) return period.label
  const key = semantics.flatMap((column, i) => ['category', 'identifier'].includes(column.role) && !metadata.columns[i].unitDimension ? [i] : [])
  if (rows.some(({ row }) => key.some(index => !row[index]))) return undefined
  const entities = new Set(rows.map(({ row }) => JSON.stringify(key.map(index => row[index]))))
  return entities.size === rows.length ? period.label : undefined
}

function measure(p: Profile, semantics: TableSemantics, plan: TableOperation, rows: SelectedRows, index: number, pairedIndex: number, baseline?: Baseline, chatWarnings?: Set<string>): Measured | Problem {
  if (plan.op === 'count') {
    const used = index < 0 ? rows : rows.filter(({ row }) => row[index] !== '')
    return { value: used.length, used }
  }
  if (!rows.length) return missing()
  const issue = scopeProblem(p, rows, chatWarnings)
  if (issue) return issue
  const used = rows.filter(({ row }) => row[index] !== '')
  if (!used.length) return missing()
  if (pairedIndex >= 0) {
    const pairs = used.filter(({ row }) => row[pairedIndex] !== '')
    if (!pairs.length) return chatWarnings
      ? unsupported('В выборке нет строк с двумя заполненными показателями.', 'calculation') : missing()
    if (pairs.length !== rows.length) {
      if (!chatWarnings) return clarify('В части строк отсутствует значение или знаменатель. Уточните фильтр для сопоставимых строк.')
      chatWarnings.add('Расчёт выполнен только по строкам с заполненными парами значений.')
    }
    const values = pairs.map(({ row }) => [numberOf(row[index])!, numberOf(row[pairedIndex])!])
    const weighted = plan.op === 'weightedAvg'
    const quotient = plan.ratioKind === 'quotient'
    if (values.some(([, weight]) => weight < 0))
      return unsupported('Показатели не образуют допустимые пары числителя и знаменателя.', 'semantic')
    const denominator = values.reduce((total, [, b]) => total + b, 0)
    if (!denominator) return unsupported('Расчёт невозможен: знаменатель равен нулю.', 'calculation')
    if (plan.op === 'ratio' && !plan.ratioKind && values.some(([a, b]) => a < 0 || a > b))
      return unsupported('Показатели не образуют допустимые пары числителя и знаменателя.', 'semantic')
    const numerator = values.reduce((total, [a, b]) => total + (weighted ? a * b : a), 0)
    const delta = plan.op === 'planVsActual' ? numerator - denominator : undefined
    if (![denominator, numerator, delta ?? 0].every(isSafe) || (weighted && values.some(([value, weight]) => !isSafe(value * weight))))
      return unsupported('Промежуточные значения выходят за допустимый диапазон.', 'calculation')
    return { value: numerator / denominator * (weighted || quotient ? 1 : 100), used: pairs, details: { numerator, denominator, delta },
      formula: weighted ? 'сумма произведений значения на вес / сумма весов' : 'сумма числителя / сумма знаменателя' + (quotient ? '' : ' × 100') }
  }
  let snapshotDate: string | undefined
  if (plan.op === 'sum' && semantics[index].role === 'snapshot') {
    snapshotDate = snapshotPeriod(p, semantics, rows, plan)
    if (!snapshotDate || used.length !== rows.length) {
      if (!chatWarnings) return clarify('Для суммы остатков выберите одну дату и строки с однозначным ключом и полными значениями.')
      chatWarnings.add('Сумма включает доступные остатки. Единая дата, полнота значений или уникальность записей не подтверждены.')
    }
  }
  const value = aggregate(used, index, plan.op)
  if (value === null || !isSafe(value)) return unsupported('Результат выходит за допустимый диапазон.', 'calculation')
  if (!baseline) return { value, used, snapshotDate,
    formula: plan.op === 'stddev' ? 'корень из среднего квадрата отклонений от среднего (по всей выборке)' : undefined }
  const baselineIssue = plan.op === 'share' ? baseline.issue : scopeProblem(p, [...rows, ...baseline.rows], chatWarnings)
  if (baselineIssue) return baselineIssue
  if (!canAdd(semantics[index], !!chatWarnings) && (rows.length !== 1 || baseline.rows.length !== 1)) {
    if (!chatWarnings) return clarify('Для сравнения неаддитивной меры укажите по одному наблюдению в текущей и базовой выборках.')
    chatWarnings.add('В сравнении использованы суммы наблюдений по неаддитивному показателю.')
  }
  const denominator = baseline.total
  if (denominator === null) return unsupported('Базовое значение отсутствует или непригодно для расчёта.', 'calculation')
  if (denominator === 0 && plan.op !== 'difference') return unsupported('Расчёт невозможен: знаменатель равен нулю.', 'calculation')
  if (!isSafe(denominator)) return unsupported('Базовое значение выходит за допустимый диапазон.', 'calculation')
  if (plan.op === 'share') {
    if (!plan.groupBy && !plan.filters?.length && !plan.baselineFilters?.length)
      return unsupported('Укажите часть отчёта для доли или две меры для отношения сумм.')
    if (rows.some(row => !baseline.indexes.has(row.index)) || baseline.hasNegative)
      return unsupported('Для доли нужны неотрицательные значения и выборка, входящая в знаменатель.')
  } else {
    if (rows.some(row => baseline.indexes.has(row.index))) {
      if (!chatWarnings) return clarify('Текущая и базовая выборки пересекаются. Уточните периоды сравнения.')
      chatWarnings.add('Текущая и базовая выборки пересекаются.')
    }
    if (baseline.periods.some(({index,count}) => countPeriods(used,index) !== count)) {
      if (!chatWarnings) return clarify('Текущая и базовая выборки содержат разное число наблюдаемых периодов. Выберите сопоставимый охват.')
      chatWarnings.add('Текущая и базовая выборки охватывают разное число наблюдаемых периодов.')
    }
  }
  const change = plan.op === 'change'
  if (plan.op === 'difference') return { value: value - denominator, used, details: { numerator: value, denominator, delta: value - denominator },
    formula: 'текущее − база' }
  return { value: (change ? (value - denominator) / Math.abs(denominator) : value / denominator) * 100, used,
    details: { numerator: value, denominator, delta: change ? value - denominator : undefined },
    formula: change ? '(текущее − база) / |база| × 100' : 'часть / целое × 100' }
}

function periodLabel(value: string, grain?: TableOperation['grain']) {
  const period = periodOf(value)
  if (!period || !grain || grainOrder.indexOf(period.grain) >= grainOrder.indexOf(grain)) return period?.label ?? value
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

export function executeTableOperation(p: Profile, semantics: TableSemantics, plan: TableOperation, { chatMode = false } = {}): TableResult {
  const index = plan.column ? columnIndex(plan.column) : -1
  const pairedIndex = plan.denominator ? columnIndex(plan.denominator) : -1
  const groupIndices = groupingIds(plan.groupBy).map(columnIndex)
  const groupIndex = groupIndices[0]
  const column = semantics[index]
  const paired = semantics[pairedIndex]
  const group = semantics[groupIndex]
  const dates = groupIndices.filter(i => semantics[i]
    && (semantics[i].role === 'date' || (chatMode && tableSignals(p).columns[i].grains.length > 0)))
  const pairedOperation = ['ratio', 'planVsActual', 'weightedAvg'].includes(plan.op)
  const baselineOperation = ['share', 'change', 'difference'].includes(plan.op)
  if (((plan.column || plan.op !== 'count') && !column) || groupIndices.some(i => !semantics[i]) || (plan.denominator && !paired)
    || pairedOperation !== !!paired || baselineOperation !== (plan.baselineFilters !== undefined)
    || (baselineOperation && group && plan.op !== 'share') || (plan.grain && !dates.length)
    || (plan.sort === 'gap-desc' && plan.op !== 'planVsActual') || ((plan.top || plan.sort) && !group)
    || (plan.ratioKind && plan.op !== 'ratio'))
    return unsupported('Параметры расчёта не согласованы с таблицей.', 'semantic')
  if (plan.op !== 'count') {
    if (p.columns[index].kind !== 'number') return unsupported('Выбранный столбец не содержит сопоставимых числовых значений.', 'semantic')
    if (!numericRole(column)) return unsupported('Операция недоступна для выбранного столбца.', 'semantic')
    const snapshotSum = plan.op === 'sum' && column.role === 'snapshot'
    if (['sum', 'avg', 'share'].includes(plan.op) && !canAdd(column, chatMode)
      && !snapshotSum && !(plan.op === 'avg' && column.role === 'measurement'))
      return unsupported('Показатель требует другого способа агрегации или проверенного знаменателя.', 'semantic')
  }
  const warnings = new Set<string>()
  const chatWarnings = chatMode ? new Set<string>() : undefined
  if (paired) {
    const comparable = column.unit?.toLowerCase() === paired.unit?.toLowerCase()
    const compatible = plan.op === 'weightedAvg' || (plan.ratioKind === 'quotient' ? Boolean(column.unit && paired.unit) : comparable)
    const unknownUnit = !column.unit || !paired.unit
    if ((!compatible && !(chatMode && unknownUnit)) || !numericRole(paired) || p.columns[pairedIndex].kind !== 'number' || index === pairedIndex)
      return unsupported('Столбцы или единицы выбранных показателей не позволяют выполнить расчёт.', 'semantic')
    if (unknownUnit && plan.op !== 'weightedAvg')
      chatWarnings?.add('Единицы измерения одной или обеих мер не распознаны.')
  }
  if (groupIndices.some(i => !semantics[i].uncertain && !['category', 'date', 'identifier'].includes(semantics[i].role))) {
    if (!chatMode) return clarify('Уточните категорию или период группировки.')
    warnings.add('Группы сформированы по исходным значениям столбца без подтверждённой роли.')
  }
  const metadata = tableSignals(p)
  for (const i of new Set([index, pairedIndex, ...groupIndices])) {
    if (semantics[i]?.uncertain || (chatMode && semantics[i]?.role === 'unknown'))
      warnings.add('Смысл или единица столбца «' + p.headers[i] + '» требуют уточнения.')
  }
  const withWarnings = (result: TableResult): TableResult => {
    const notes = [...(chatWarnings ?? [])]
    return warnings.size || notes.length ? { ...result, warnings: [...warnings, ...notes],
      text: result.status === 'ok' && notes.length ? [result.text, ...notes].join('\n') : result.text } : result
  }
  let excludedValues: SelectedRows = []
  const selectRows = (filters: NonNullable<TableOperation['filters']>, isBaseline = false) => {
    const selected = matching(p, filters)
    const detail = selected.filter(row => !metadata.totals.has(row.index))
    if (chatMode && !detail.length && selected.length === 1 && plan.op !== 'count') {
      chatWarnings?.add('Использована единственная итоговая строка выбранного разреза.')
      return selected
    }
    if (chatMode && !isBaseline && index >= 0)
      excludedValues = selected.filter(({row, index: rowIndex}) => metadata.totals.has(rowIndex) && row[index] !== '')
    if (detail.length < selected.length) warnings.add('Итоговые строки исключены из расчёта.')
    if (metadata.columns.some((column, i) => column.scenarioDimension && !groupIndices.includes(i)
      && new Set(detail.map(({ row }) => row[i].trim().toLowerCase()).filter(Boolean)).size > 1))
      warnings.add('В расчёт вошли строки разных сценариев, например план и факт.')
    if (metadata.columns.some((column, i) => column.grains.length > 1
      && new Set(detail.map(({ row }) => periodOf(row[i])?.grain).filter(Boolean)).size > 1))
      warnings.add('В расчёт вошли периоды разного уровня детализации. Они могут пересекаться.')
    return detail
  }
  const resolve = (filters: NonNullable<TableOperation['filters']>) =>
    filters.map(filter => ({ ...filter, column: p.headers[columnIndex(filter.column)] ?? '' }))
  const filters = plan.filters ?? []
  const baselineFilters = plan.baselineFilters ?? []
  let rows: SelectedRows
  let baseline: Baseline | undefined
  try {
    rows = selectRows(filters)
    if (baselineOperation) {
      const base = selectRows(baselineFilters, true)
      const used = base.filter(({ row }) => row[index] !== '')
      const compared = groupingIds(plan.groupBy).concat([...filters, ...baselineFilters].map(filter => filter.column))
      const periods = plan.op === 'share' ? [] : [...new Set(compared.map(columnIndex))].flatMap(index =>
        metadata.columns[index]?.grains.length ? [{index,count:countPeriods(used,index)}] : [])
      baseline = { rows:base, used, indexes:new Set(base.map(row => row.index)), total:aggregate(used, index, 'sum'),
        issue:scopeProblem(p, base, chatWarnings), hasNegative:used.some(({ row }) => numberOf(row[index])! < 0), periods }
    }
  } catch (error) {
    if (!(error instanceof ReportError)) throw error
    return unsupported('Не удалось применить фильтр к столбцу, включая формат даты или значения.', 'semantic')
  }
  const operationLabel = plan.ratioKind ? 'Отношение' : tableOpLabels[plan.op]
  const label = plan.op === 'count' && !column ? operationLabel
    : (plan.op === 'count' ? 'Непустые значения' : operationLabel) + ' · ' + p.headers[index] + (paired ? ' / ' + p.headers[pairedIndex] : '')
  const sourceUnit = plan.op === 'count' ? undefined : metadata.columns[index]?.unit ?? scopeCurrency(p, rows, index)
  const unit = plan.ratioKind === 'quotient' ? (chatMode && (!sourceUnit || !paired.unit) ? undefined : sourceUnit + ' / ' + paired.unit)
    : plan.op === 'difference' && sourceUnit === '%' ? 'п. п.'
    : (baselineOperation && plan.op !== 'difference') || plan.op === 'ratio' || plan.op === 'planVsActual' ? '%' : sourceUnit
  const shown = (value: number, valueUnit = unit) => format(value) + (valueUnit === '%' ? '%' : valueUnit ? ' ' + valueUnit : '')
  const scope = label + (label.endsWith('.') ? ' ' : '. ') + 'Выборка: ' + describeFilters(resolve(filters)) + '.'
  const baselineBasis = baseline ? 'База: ' + describeFilters(resolve(baselineFilters)) + '. Значений в расчёте: '
    + format(baseline.used.length) + ' из ' + format(baseline.rows.length) + '. ' + sourceRows(baseline.used) : ''
  const formatBasis = (result: Measured, count: number, groupLabel?: string, valueUnit = sourceUnit) => [
    scope,
    groupLabel ? 'Группа «' + groupLabel + '».' : '',
    valueUnit ? 'Единица исходной меры — ' + valueUnit + '.' : '',
    result.snapshotDate ? 'Срез остатков на ' + result.snapshotDate + '.' : '',
    'Значений в расчёте: ' + format(result.used.length) + ' из ' + format(count) + '.',
    sourceRows(result.used),
    metadata.duplicates ? 'Совпадающие записи не удалены.' : '',
    result.details ? (plan.op === 'difference' ? 'Текущее — ' : 'Числитель — ') + format(result.details.numerator)
      + (plan.op === 'difference' ? ', базовое — ' : ', знаменатель — ') + format(result.details.denominator) + '.' : '',
    result.formula ? 'Формула: ' + result.formula + '.' : '',
    baselineBasis,
  ].filter(Boolean).join(' ')
  const calculate = (selected: SelectedRows): Measured | Problem => {
    const result = measure(p, semantics, plan, selected, index, pairedIndex, baseline, chatWarnings)
    return 'status' in result || isSafe(result.value) ? result : unsupported('Результат выходит за допустимый диапазон.', 'calculation')
  }
  const withExcludedValues = (problem: Problem): Problem => problem.status === 'missing' && excludedValues.length
    ? {status:'unsupported',text:'Значения есть в итоговых строках выборки. Для запрошенного расчёта недостаточно исходных записей.',
      basis:sourceRows(excludedValues),failure:'calculation'} : problem
  if (!group) {
    const result = calculate(rows)
    if ('status' in result) return withWarnings(withExcludedValues(result))
    return withWarnings({ status: 'ok', text: label + ' — ' + shown(result.value) + '.', basis: formatBasis(result, rows.length), value: result.value,
      label, unit, sourceUnit, details: result.details })
  }
  if (!rows.length) return withWarnings(withExcludedValues(missing()))
  const mixed = mixedMeasures(p, rows)
  const comparableGroups = plan.op === 'count' || !mixed.length
  const time = groupIndices.length === 1 && dates.length === 1
  const grains = [...new Set(dates.flatMap(i => rows.map(({ row }) => periodOf(row[i])?.grain)).filter(grain => grain !== undefined))]
  if (plan.grain && grains.length === 1 && grainOrder.indexOf(plan.grain) < grainOrder.indexOf(grains[0]))
    return unsupported('Точность исходных дат меньше выбранного уровня детализации.')
  const groupRowsBy = (grain: TableOperation['grain']) => {
    const groups = new Map<string, { label: string; rows: SelectedRows }>()
    for (const row of rows) {
      const parts = groupIndices.map(i => {
        const raw = row.row[i]
        return dates.includes(i) ? periodLabel(raw, grain) : metadata.columns[i].unitDimension ? currencyCodeOf(raw) ?? raw : raw
      })
      const key = parts.length === 1 ? parts[0] : JSON.stringify(parts)
      const label = parts.length === 1 ? parts[0] : parts.map(part => part ? JSON.stringify(part) : '(пропуск)').join(' · ')
      const collected = groups.get(key) ?? { label, rows: [] }
      collected.rows.push(row)
      groups.set(key, collected)
    }
    return groups
  }
  const groups = groupRowsBy(plan.grain)
  const displayedGrains = time && plan.grain ? [...new Set([...groups.keys()].flatMap(label => periodOf(label)?.grain ?? []))] : grains
  const timeGrain = time && displayedGrains.length === 1 && displayedGrains[0] !== 'year' ? displayedGrains[0] : undefined
  const ranking = comparableGroups && ['value-desc', 'value-asc', 'gap-desc'].includes(plan.sort ?? '')
  const tooManyGroups = ((groups.size > 120 && timeGrain !== 'day') || (groups.size > 30 && !time)) && !ranking && !plan.top
  if (tooManyGroups && !chatMode) return unsupported('Слишком много групп. Добавьте фильтр или выберите более крупный период.')
  const calculateGroups = (selection: ReturnType<typeof groupRowsBy>, reportSkips = true): GroupMeasurement[] | Problem => {
    if (selection.size > 10_000) return unsupported('Слишком много групп. Добавьте фильтр или выберите более крупный период.')
    const measured: GroupMeasurement[] = []
    const skipped = new Map<string, number>()
    let failure: Problem | undefined
    for (const { label, rows: groupRows } of selection.values()) {
      const result = calculate(groupRows)
      if ('status' in result) {
        const reason = result.status === 'missing' ? 'Нет числовых значений.' : result.text
        skipped.set(reason, (skipped.get(reason) ?? 0) + 1)
        if (result.status !== 'missing') failure ??= result
      } else {
        measured.push({ label, result, size: groupRows.length })
      }
    }
    if (reportSkips) for (const [reason, count] of skipped) warnings.add('Пропущено групп: ' + format(count) + '. ' + reason)
    if (!measured.length) return failure ?? missing()
    if (ranking) {
      const score = (group: GroupMeasurement) => plan.sort === 'gap-desc' ? Math.abs(group.result.details!.delta!) : group.result.value
      const direction = plan.sort === 'value-asc' ? -1 : 1
      measured.sort((a, b) => direction * (score(b) - score(a)) || a.label.localeCompare(b.label, 'ru'))
    } else if (time || plan.sort === 'label-asc') measured.sort((a, b) => a.label.localeCompare(b.label, 'ru'))
    return measured
  }
  const measured = calculateGroups(groups)
  if (!Array.isArray(measured)) return withWarnings(withExcludedValues(measured))
  const toPoint = ({ label, result, size }: GroupMeasurement): TablePoint => {
    const groupUnit = sourceUnit ?? scopeCurrency(p, result.used, index)
    const observedPeriods = time && timeGrain !== grains[0]
      ? new Set(result.used.map(({row}) => row[groupIndex]).filter(Boolean)).size : undefined
    return { label: label || '(пропуск)', value: result.value, basis: formatBasis(result, size, label || '(пропуск)', groupUnit),
      unit: unit ?? groupUnit, observedPeriods }
  }
  const dayMeasurements = time && grains.length === 1 && grains[0] === 'day'
    ? timeGrain === 'day' && !ranking ? measured : calculateGroups(groupRowsBy('day'), false)
    : []
  if (ranking && Array.isArray(dayMeasurements)) dayMeasurements.sort((a, b) => a.label.localeCompare(b.label, 'ru'))
  const dailyFocus = Array.isArray(dayMeasurements) ? largestDailyChange(dayMeasurements, toPoint) : undefined
  const windowed = timeGrain === 'day' && measured.length > 120 && !plan.top && !ranking
  const focusedLabels = new Set(dailyFocus?.points.map(point => point.label))
  const visible = windowed ? dailyFocus ? measured.filter(group => focusedLabels.has(group.label)) : measured.slice(-31)
    : plan.top || ranking || (chatMode && (tooManyGroups || !comparableGroups)) ? measured.slice(0, plan.top ?? 12) : measured
  if (time && ranking && visible !== measured) visible.sort((a, b) => a.label.localeCompare(b.label, 'ru'))
  const points = visible.map(toPoint)
  const allowedTypes: ChartType[] = points.length < 2 || !comparableGroups
    ? [] : time && displayedGrains.length <= 1 ? (timeGrain && !groups.has('') ? ['line'] : []) : points.length <= 12 ? ['bar'] : []
  let denominator: number | undefined
  if (!time && allowedTypes.includes('bar') && (plan.op === 'count' || (plan.op === 'sum' && column.role !== 'snapshot'))
    && points.length === groups.size && points.length <= 6
    && !groups.has('') && rows.every(({ row }) => (index < 0 || row[index] !== '') && (plan.op === 'count' || numberOf(row[index])! >= 0))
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
  return withWarnings({ status: 'ok', text: points.map(point => {
    const delta = comparisons?.find(comparison => comparison.label === point.label)
    const value = point.unit === point.label ? format(point.value) : shown(point.value, point.unit)
    return point.label + ' — ' + value + (delta ? ' (факт − план: ' + formatDelta(delta.delta) + (delta.unit ? ' ' + delta.unit : '') + ')' : '')
  }).join('\n'),
    basis: scope + ' Группировка по «' + groupIndices.map(i => p.headers[i]).join('», «') + '». ' + sourceRows(rows)
      + (windowed ? dailyFocus
        ? ' Показан интервал вокруг наибольшего изменения между соседними наблюдаемыми датами из ' + format(measured.length) + ' дат.'
        : ' Показаны последние ' + format(points.length) + ' из ' + format(measured.length) + ' дат.'
        : points.length < measured.length ? ' Показаны ' + points.length + ' из ' + measured.length + ' рассчитанных групп.' : '')
      + (!comparableGroups ? chatMode ? ' Единицы измерения групп могут различаться.' : ' Группы показаны отдельно по единицам измерения.' : '')
      + (measured.length < groups.size ? ' Группы, для которых расчёт невозможен, исключены.' : ''),
    label, unit, points, dimension: groupIndices.map(i => p.headers[i]).join(' · '), allowedTypes, denominator, timeGrain, dailyFocus, comparisons, comparisonExtremes,
    pointExtremes, comparableGroups, groupCount: measured.length })
}
