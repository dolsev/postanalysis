import { z } from 'zod'
import { numberLiterals } from './chat-evidence'
import { executeTableOperation, groupingIds, tableOperationSchema, type TableOperation } from './calculation'
import { format, formatRows, NO_INFORMATION, OFF_TOPIC, ReportError, TEXT_LIMIT, type Chart, type ChatHistoryEntry, type ChatResult, type Dashboard, type Profile } from './contracts'
import { tableSignals } from './profile'
import { chatInstructions, draftInstructions, finalInstructions, fullInstructions, MAX_PLANS, sampleInstructions } from './prompts'
import { fitsModelBudget, type Choose } from './provider'
import { tableInput } from './table-input'
import { columnIdSchema, columnIndex, tableSemanticSchema, tableSemanticsSchema, validateTableSemantics, type TableSemantics } from './table-semantics'

const domainSchema = z.string().trim().min(1).max(80)
export const tableContextSchema = z.object({domain:domainSchema.optional(),semantics:tableSemanticsSchema}).strict()
export const tableReferentSchema = tableOperationSchema
type TableContext = z.infer<typeof tableContextSchema>
export type TableChatOptions = Partial<TableContext> & {referent?: TableOperation}

const planReference = z.number().int().min(0).max(MAX_PLANS - 1)
const modelSemantic = z.object(tableSemanticSchema.pick({column:true,role:true,related:true,uncertain:true}).shape)
const modelSemantics = z.array(modelSemantic).max(100)
const modelOperation = tableOperationSchema.extend({meaning:z.unknown().optional()})
  .transform(({meaning, ...operation}) => operation)
const chartSelection = z.object({
  plan:planReference, type:z.enum(['bar', 'line', 'pie', 'donut']).optional(), series:z.unknown().optional(),
})
const resultField = z.enum(['value','numerator','denominator','delta'])
const operand = z.object({
  plan:planReference,
  group:z.string().max(512).optional(),
  point:z.enum(['highest','lowest','changed','previous']).optional(),
  field:resultField.optional(),
}).strict().refine(value => !value.group || !value.point)
const simpleClaim = z.object({
  ...operand.shape, against:z.string().max(512).optional(),
}).strict().refine(item => (!item.group || !item.point) && (!item.against || !!item.group))
const claim = z.object({
  left:operand,
  compare:z.enum(['higher','lower','equal']).optional(),
  right:operand.optional(),
  field:resultField.optional(),
}).strict().refine(({left,right,compare,field}) => (!compare || !!right)
  && (!field || [left,right].every(ref => !ref?.field || ref.field === field)))
  .transform(({left,right,compare,field}) => ({
    left:field ? {...left,field} : left,
    right:field && right ? {...right,field} : right,
    compare,
  }))
type Claim = z.infer<typeof claim>
type ModelChart = Omit<z.infer<typeof chartSelection>, 'series'> & {series:number[]}
type Presentation = {
  claims:(Claim | undefined)[]; charts:ModelChart[]; hero?:string; questions:string[]
}
export type AnalysisIssues = Partial<Record<'provider' | 'json' | 'schema' | 'semantic' | 'calculation' | 'unsupported', number>>
type Issue = (kind:keyof AnalysisIssues) => void
const modelResponse = z.object({
  domain:z.unknown().optional(), semantics:z.unknown().optional(), plans:z.unknown().optional(), claims:z.unknown().optional(),
  charts:z.unknown().optional(), hero:z.unknown().optional(), questions:z.unknown().optional(),
})
const invalid = () => new ReportError('model_output', 'AI предложил основание или расчёт, который не удалось проверить.', 502)

function validPlanColumns(p: Profile, plan: Omit<TableOperation, 'op'>) {
  const ids = [plan.column, plan.denominator, ...groupingIds(plan.groupBy), ...[...(plan.filters ?? []), ...(plan.baselineFilters ?? [])].map(f => f.column)]
  return ids.every(id => id === undefined || columnIndex(id) < p.columns.length)
}

function checkedPlan(p: Profile, plan: TableOperation) {
  if (!validPlanColumns(p, plan)) throw invalid()
  return plan
}

type Executed = {plan: TableOperation; result: ReturnType<typeof executeTableOperation>}
type PlanResults = (Executed | undefined)[]
type ModelResponse = z.infer<typeof modelResponse>

const DRAFT_BYTES = 2300
const draftSchema = z.string().trim().min(1).max(900)

async function readDraft(choose: Choose, input: unknown, issue: Issue) {
  try {
    const raw = await choose(draftInstructions, input, {format:'text'})
    const parsed = readField(draftSchema, raw ?? null, issue)
    if (parsed && Buffer.byteLength(JSON.stringify(parsed)) <= DRAFT_BYTES) return parsed
    if (parsed) issue('schema')
  } catch (error) {
    if (!(error instanceof ReportError) || !['model_response','model_json'].includes(error.code)) throw error
    issue(error.code === 'model_json' ? 'json' : 'provider')
  }
}

function readField<T extends z.ZodType>(schema: T, raw: unknown, issue: Issue): z.output<T> | undefined {
  if (raw === undefined) return undefined
  const parsed = schema.safeParse(raw)
  if (parsed.success) return parsed.data
  issue('schema')
}

function readList(raw: unknown, limit: number, issue: Issue): unknown[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    issue('schema')
    return []
  }
  if (raw.length > limit) issue('schema')
  return raw.slice(0, limit)
}

function readSemantics(raw: unknown, issue: Issue) {
  const keyed = z.record(z.string(), z.unknown()).safeParse(raw)
  const entries = keyed.success ? Object.entries(keyed.data).slice(0, 100).flatMap(([column, item]) => {
    if (!item || typeof item !== 'object' || ('column' in item && item.column !== column)) {
      issue('schema')
      return []
    }
    return [{...item,column}]
  }) : readList(raw, 100, issue)
  return entries.flatMap(item => readField(modelSemantic, item, issue) ?? [])
}

function readPresentation(response: ModelResponse, issue: Issue): Presentation {
  return {
    claims:readList(response.claims, 2, issue).map(item => {
      if (item && typeof item === 'object' && 'plan' in item && !('left' in item)) {
        const simple = readField(simpleClaim, item, issue)
        if (!simple) return
        const {against,...left} = simple
        return {left, right:against === undefined ? undefined : {plan:left.plan,group:against,field:left.field}, compare:undefined}
      }
      return readField(claim, item, issue)
    }),
    charts:readList(response.charts, 3, issue).flatMap(item => {
      const chart = readField(chartSelection, typeof item === 'number' ? {plan:item} : item, issue)
      if (!chart) return []
      const series = readList(chart.series, 2, issue).flatMap(item => readField(planReference, item, issue) ?? [])
      return [{...chart,series}]
    }),
    hero:readField(z.string().trim().min(1).max(900), response.hero, issue),
    questions:readList(response.questions, 4, issue).flatMap(item => readField(z.string().trim().min(1).max(240).endsWith('?'), item, issue) ?? []),
  }
}

function runPlans(p: Profile, semantics: TableSemantics, raw: unknown, limit: number, issue: Issue): PlanResults {
  return readList(raw, limit, issue).map(item => {
    if (item && typeof item === 'object' && 'op' in item && typeof item.op === 'string'
      && !tableOperationSchema.shape.op.safeParse(item.op).success) {
      issue('unsupported')
      return
    }
    const plan = readField(modelOperation, item, issue)
    if (!plan) return
    if (!validPlanColumns(p, plan)) {
      issue('semantic')
      return
    }
    const result = executeTableOperation(p, semantics, plan)
    if (result.status !== 'ok') issue(result.failure ?? 'calculation')
    else if (result.comparableGroups === false) issue('semantic')
    return {plan,result}
  })
}

async function readModel(choose: Choose, instructions: string, input: unknown, issue: Issue, optional = false) {
  try {
    return readField(modelResponse, (await choose(instructions, input)) ?? null, issue)
  } catch (error) {
    if (error instanceof ReportError) {
      if (error.code === 'model_json' || error.code === 'model_response'
        || (optional && (error.code === 'unavailable' || error.code === 'quota' || error.code === 'context'))) {
        issue(error.code === 'model_json' ? 'json' : 'provider')
        return
      }
    }
    throw error
  }
}

function labelOf(p: Profile, {plan, result}: Executed) {
  const column = plan.column && p.headers[columnIndex(plan.column)]
  return plan.op === 'sum' && column ? column : result.label || column || 'Число строк'
}

function measurable(item: Executed | undefined): item is Executed {
  return !!item && item.result.status === 'ok' && item.result.comparableGroups !== false && (item.result.value !== undefined || !!item.result.points?.length)
}

function resolveOperand(p: Profile, executed: PlanResults, ref: z.infer<typeof operand>) {
  const item = executed[ref.plan]
  if (!item || !measurable(item)) return
  const {plan, result} = item
  const field = ref.field ?? 'value'
  const extreme = ref.point === 'highest' || ref.point === 'lowest' ? ref.point : undefined
  const point = extreme ? result.pointExtremes?.[extreme].point
    : ref.point === 'changed' ? result.dailyFocus?.point
    : ref.point === 'previous' ? result.dailyFocus?.previous
    : ref.group !== undefined ? uniquePoint(result.points, ref.group)
    : result.groupCount === 1 && result.points?.length === 1 ? result.points[0] : undefined
  const scopedToGroup = ref.group !== undefined || !!ref.point || !!point
  const comparison = scopedToGroup && field !== 'value' && (
    extreme && field === 'delta' ? result.comparisonExtremes?.[extreme].item
      : result.comparisons?.find(comparison => comparison.label === point?.label)
  )
  const value = field === 'value' ? scopedToGroup ? point?.value : result.value
    : scopedToGroup ? comparison ? comparison[field === 'numerator' ? 'actual' : field === 'denominator' ? 'plan' : 'delta'] : undefined
    : result.details?.[field]
  if (value === undefined || !Number.isFinite(value)) return
  // The numerator of a weighted average is a sum of products, not a value in the output unit.
  if (field !== 'value' && (plan.op === 'weightedAvg' || plan.ratioKind)) return
  const group = (comparison || point)?.label
  const unit = field === 'value' ? point?.unit ?? result.unit
    : field === 'delta' && result.sourceUnit === '%' ? 'п. п.' : (comparison || point)?.unit ?? result.sourceUnit
  const name = field === 'value' ? labelOf(p, item)
    : field === 'delta' ? (plan.op === 'planVsActual' ? 'Отклонение от плана' : 'Разница') + ' · ' + (p.headers[columnIndex(plan.column!)] ?? '')
    : field === 'numerator' ? 'Текущее значение · ' + labelOf(p, item) : 'Базовое значение · ' + labelOf(p, item)
  const scope = [group ? '«' + group + '»' : '', valueScope(p, plan)].filter(Boolean).join(', ')
  const label = name + (scope ? ' (' + scope + ')' : '')
  return {value, unit, label, scope, field, plan, observedPeriods:point?.observedPeriods, basis:(comparison || point)?.basis ?? result.basis ?? ''}
}

function uniquePoint(points: Executed['result']['points'], label: string) {
  const matches = points?.filter(point => point.label === label)
  return matches?.length === 1 ? matches[0] : undefined
}

function verifyClaim(p: Profile, executed: PlanResults, selection: Claim) {
  const left = resolveOperand(p, executed, selection.left)
  if (!left) return
  const shown = (operand: typeof left) => format(operand.value) + unitOf('', operand.unit)
  const title = left.label + ' — ' + shown(left)
  if (!selection.right) return {title, sentence:title + '.', left, basis:left.basis}
  const right = resolveOperand(p, executed, selection.right)
  if (!right || right.unit !== left.unit || right.field !== left.field || right.plan.ratioKind !== left.plan.ratioKind
    || right.plan.denominator !== left.plan.denominator) return
  const differingColumns = right.plan.column !== left.plan.column
  const differingOperations = right.plan.op !== left.plan.op
  if (differingColumns && (left.plan.op !== 'share' || left.field !== 'value' || left.scope !== right.scope
    || JSON.stringify(left.plan.baselineFilters) !== JSON.stringify(right.plan.baselineFilters))) return
  if (differingOperations && (differingColumns || ![left.plan.op,right.plan.op].every(op => op === 'min' || op === 'max'))) return
  if ((left.plan.op === 'sum' || left.plan.op === 'count') && left.observedPeriods !== right.observedPeriods) return
  const delta = left.value - right.value
  if (!Number.isFinite(delta) || Math.abs(delta) > Number.MAX_SAFE_INTEGER) return
  const equal = Math.abs(delta) <= Math.max(Math.abs(left.value), Math.abs(right.value), 1) * Number.EPSILON * 4
  const direction = equal ? 'equal' : delta > 0 ? 'higher' : 'lower'
  if (selection.compare && selection.compare !== direction) return
  const difference = format(Math.abs(delta)) + unitOf('', left.unit === '%' ? 'п. п.' : left.unit)
  const relation = equal ? 'совпадает с' : direction === 'higher' ? 'выше на ' + difference + ', чем' : 'ниже на ' + difference + ', чем'
  const counterpart = differingColumns || differingOperations ? right.label : right.scope || 'значение по всему отчёту'
  return {title,
    sentence:left.label + ' ' + relation + ' ' + counterpart + ' (' + shown(left) + ' и ' + shown(right) + ').',
    left, basis:[left.basis,right.basis].filter(Boolean).join('\n')}
}

function resultsForModel(p: Profile, selection: Presentation & {domain?:string}, executed: PlanResults, instructions: string) {
  const results = executed.flatMap((item, id) => {
    if (!item) return []
    const {plan,result} = item
    return [{
    id, operation:plan.op, ratioKind:plan.ratioKind, metric:plan.column && p.headers[columnIndex(plan.column)],
    denominator:plan.denominator && p.headers[columnIndex(plan.denominator)], dimension:result.dimension,
    filter:valueScope(p, plan).slice(0, 360), baseline:plan.baselineFilters && valueScope(p, { ...plan, filters:plan.baselineFilters }).slice(0, 360),
    unit:result.unit, sourceUnit:result.sourceUnit, status:result.status,
    value:result.value, details:result.details, comparable:result.comparableGroups, groupCount:result.groupCount,
    shownPoints:[] as {group:string; value:number; delta?:number; observedPeriods?:number}[],
    allowedTypes:result.allowedTypes,
    issue:result.status === 'ok' ? undefined : result.text,
    highest:result.pointExtremes && {group:result.pointExtremes.highest.point.label.slice(0, 180), value:result.pointExtremes.highest.point.value,
      ties:result.pointExtremes.highest.ties, observedPeriods:result.pointExtremes.highest.point.observedPeriods},
    lowest:result.pointExtremes && {group:result.pointExtremes.lowest.point.label.slice(0, 180), value:result.pointExtremes.lowest.point.value,
      ties:result.pointExtremes.lowest.ties, observedPeriods:result.pointExtremes.lowest.point.observedPeriods},
    changed:result.dailyFocus && {group:result.dailyFocus.point.label, value:result.dailyFocus.point.value},
    previous:result.dailyFocus && {group:result.dailyFocus.previous.label, value:result.dailyFocus.previous.value},
    lowestDelta:result.comparisonExtremes?.lowest.item.delta, highestDelta:result.comparisonExtremes?.highest.item.delta,
    }]
  })
  const payload = {rows:p.rows, domain:selection.domain, proposedCharts:selection.charts, results}
  const pointsByPlan = executed.map(item => {
    const points = item?.result.points ?? []
    const size = Math.min(points.length, 20)
    return Array.from({length:size}, (_, i) => points[Math.round(i * (points.length - 1) / Math.max(1, size - 1))])
      .filter(point => point.label.length <= 180)
  })
  for (let i = 0; i < 20; i++) {
    for (const result of results) {
      const point = pointsByPlan[result.id][i]
      if (!point) continue
      const delta = executed[result.id]?.result.comparisons?.find(group => group.label === point.label)?.delta
      result.shownPoints.push({group:point.label, value:point.value, delta, observedPeriods:point.observedPeriods})
      if (!fitsModelBudget(instructions, payload, 24_000)) result.shownPoints.pop()
    }
  }
  return payload
}

function chartSeriesKey(plan: TableOperation) {
  // Keep alternative views of one measure together, including different time grains and rankings.
  const metric = plan.denominator || plan.op === 'count' ? plan.op : undefined
  return JSON.stringify([plan.column, metric, plan.denominator, plan.ratioKind === 'quotient', [...groupingIds(plan.groupBy)].sort()])
}

function renderChart(p: Profile, executed: PlanResults, {plan:index, type:requested, series}: ModelChart, issue: Issue,
  used: Set<string>, id = 'planned-' + index): Chart | undefined {
  const item = executed[index]
  if (!measurable(item)) {
    if (!item) issue('semantic')
    return
  }
  const key = chartSeriesKey(item.plan)
  if (used.has(key)) return
  const {result} = item
  const type = requested ?? result.allowedTypes?.[0]
  if (!type || !result.allowedTypes?.includes(type)) {
    issue('unsupported')
    return
  }
  const sourcePoints = result.points
  if (!sourcePoints || sourcePoints.length < 2) return
  const comparisons = type === 'bar' && item.plan.op === 'planVsActual' ? result.comparisons : undefined
  const label = comparisons ? 'Отклонение от плана' : labelOf(p, item)
  const dimension = result.dimension
  const points = comparisons ? comparisons.map(point => ({label:point.label,value:point.delta,
    basis:point.basis + ' Факт ' + format(point.actual) + ' − план ' + format(point.plan) + ' = ' + format(point.delta) + '.'})) : sourcePoints
  const seriesOperations = new Set([item.plan.op + key])
  const compatible = !comparisons && (type === 'bar' || type === 'line') ? series.flatMap(id => {
    const other = executed[id]
    if (!measurable(other) || !other.result.allowedTypes?.includes(type)
      || other.result.unit !== result.unit || (!result.unit && other.plan.column !== item.plan.column)
      || (type === 'bar' && other.plan.op === 'planVsActual')
      || JSON.stringify(groupingIds(other.plan.groupBy)) !== JSON.stringify(groupingIds(item.plan.groupBy))
      || other.plan.grain !== item.plan.grain || JSON.stringify(other.plan.filters ?? []) !== JSON.stringify(item.plan.filters ?? [])
      || other.result.points?.length !== points.length) return []
    const seriesKey = chartSeriesKey(other.plan)
    const operation = other.plan.op + seriesKey
    if (used.has(seriesKey) || seriesOperations.has(operation)) return []
    const matched = new Map(other.result.points.map(point => [point.label, point]))
    if (matched.size !== points.length || new Set(points.map(point => point.label)).size !== points.length
      || points.some(point => !matched.has(point.label))) return []
    seriesOperations.add(operation)
    return [{key:seriesKey, label:labelOf(p, other), matched}]
  }) : []
  used.add(key)
  for (const metric of compatible) used.add(metric.key)
  const metrics = compatible.length ? [label, ...compatible.map(metric => metric.label)] : undefined
  const title = metrics?.join(' / ') ?? label
  return {id,type,title:dimension ? title + ' · ' + dimension : title,
    points:metrics ? points.map(point => ({...point,extra:compatible.map(({matched}) => matched.get(point.label)!)})) : points,
    metrics, dimension, unit:comparisons ? comparisons[0]?.unit : result.unit, basis:result.basis ?? undefined, timeGrain:result.timeGrain,
    denominator:type === 'pie' || type === 'donut' ? result.denominator : undefined}
}

function sentenceList(text = '') {
  return [...new Intl.Segmenter('ru', {granularity:'sentence'}).segment(text.trim())]
    .map(({segment}) => segment.trim()).filter(Boolean)
}

function composeHero(hero: string | undefined, draft: string | undefined, slots: ReturnType<typeof verifyClaim>[], fallback: string[]) {
  const verified = slots.flatMap(slot => slot ? [slot.sentence] : [])
  const drafted = sentenceList(draft)
  const template = hero?.split(/(\{\{[12]\}\})/) ?? []
  const authored = template.flatMap(part => {
    const marker = /^\{\{([12])\}\}$/.exec(part)
    if (marker) return slots[Number(marker[1]) - 1]?.sentence ?? []
    return sentenceList(part.replace(/^\s*\./, ''))
  })
  const hasMarker = template.some(part => slots[part === '{{1}}' ? 0 : part === '{{2}}' ? 1 : -1])
  const lead = authored.length
    ? [...authored.slice(0, verified.length && !hasMarker ? 2 : 3), ...verified]
    : [...verified, ...drafted]
  if (lead.length === 1 && hasMarker) lead.push(...drafted.slice(-1))
  const sentences = [...new Set(lead)]
  if (sentences.length < 2) {
    sentences.push(...fallback.filter(sentence => !sentences.includes(sentence)).slice(0, 2 - sentences.length))
  }
  return sentences.slice(0, 3).map(sentence => /[.!?…]$/u.test(sentence) ? sentence : sentence + '.').join(' ')
}

function automaticCharts(executed: PlanResults, claims: Presentation['claims']): Presentation['charts'] {
  const referenced = new Set((claims ?? []).flatMap(claim => claim
    ? [claim.left.plan, ...(claim.right ? [claim.right.plan] : [])] : []))
  return executed.flatMap((item, plan) => measurable(item) && item.result.allowedTypes?.length && item.result.points?.length
    ? [{plan, series:[]}] : []).sort((a,b) => Number(referenced.has(b.plan)) - Number(referenced.has(a.plan))
      || (executed[b.plan]?.result.groupCount ?? 0) - (executed[a.plan]?.result.groupCount ?? 0))
}

function structuredDashboard(p: Profile, semantics: TableSemantics, planned: PlanResults, selection: Presentation, issue: Issue, draft?: string): Dashboard {
  const slots = (selection.claims ?? []).map(claim => {
    if (!claim) return undefined
    const verified = verifyClaim(p, planned, claim)
    if (!verified) issue('calculation')
    return verified
  })
  const verified = slots.flatMap(item => item ?? [])
  const charts: Chart[] = []
  const used = new Set<string>()
  for (const candidate of [...selection.charts, ...automaticCharts(planned, selection.claims)]) {
    const chart = renderChart(p, planned, candidate, issue, used)
    if (chart) charts.push(chart)
    if (charts.length === 3) break
  }
  const useBackupForSummary = !charts.length
  const backup: Executed[] = []
  if (charts.length < 3) {
    for (const item of fallbackChartPlans(p, semantics, used)) {
      const chart = renderChart(p, [item], {plan:0,series:[]}, issue, used, 'fallback-' + backup.length)
      if (!chart) continue
      backup.push(item)
      charts.push(chart)
      if (charts.length === 3) break
    }
  }
  const summaryBackup = useBackupForSummary ? backup : []
  const measured = planned.filter(measurable)
  const main = measured.find(item => item.plan.op !== 'count') ?? safeSingleMeasure(p, semantics) ?? summaryBackup[0] ?? measured[0]
  const summary = main && describe(p, main)
  const support = main && (main.result.dailyFocus ? main : [...measured, ...summaryBackup].find(item =>
    item.result.dailyFocus && item.plan.op === main.plan.op && item.plan.column === main.plan.column
    && item.plan.denominator === main.plan.denominator && item.plan.ratioKind === main.plan.ratioKind
    && valueScope(p, item.plan) === valueScope(p, main.plan)))
  const daily = support && support.result.dailyFocus && dailySummary(p, support, support.result.dailyFocus)
  const warnings = [...new Set([...p.warnings, ...[...planned, ...backup, main].flatMap(item => item?.result.warnings ?? [])])]
  const coverage = summary
    ? `В исходном отчёте ${formatRows(p.rows)} данных.`
    : `В таблице ${formatRows(p.rows)} данных и ${format(p.columns.length)} столбцов.`
  const fallback = [summary?.sentence, daily?.sentence, coverage,
    'Для дальнейшего разбора можно уточнить интересующий показатель или разрез в чате.'].filter((text): text is string => !!text)
  const title = verified[0]?.title ?? summary?.heading ?? 'Строк в отчёте — ' + format(p.rows)
  const facts = verified.length
    ? verified.map(({left,basis}, index) => ({id:'claim-' + index,label:left.label,value:left.value,basis}))
    : [main && summary ? {id:'lead',label:labelOf(p, main),value:summary.value,
      basis:[...new Set([main.result.basis, ...(summary.source ?? []), daily?.basis].filter(Boolean))].join('\n')}
      : {id:'rows',label:'Строк в отчёте',value:p.rows,basis:'Все непустые записи после заголовка.'}]
  const questions = [...new Set(selection.questions)]
  const questionPlan = verified[0]?.left.plan ?? main?.plan
  return {
    title, narrative:composeHero(selection.hero, draft, slots, fallback), facts, chart:charts[0] ?? null, charts, rows:p.rows, warnings,
    suggestedQuestions:questions.length ? questions : questionPlan ? suggestionsFor(p, questionPlan) : ['Сколько строк в отчёте?'],
  }
}

function unitOf(label: string, unit: string | undefined) {
  if (!unit || unit === label) return ''
  return unit === '%' ? '%' : ' ' + unit
}

function valueScope(p: Profile, plan: TableOperation) {
  const signs = {eq:'=',ne:'≠',gt:'>',gte:'≥',lt:'<',lte:'≤'}
  return (plan.filters ?? []).map(filter => {
    const column = p.headers[columnIndex(filter.column)]
    return `«${column}» ${signs[filter.op]} «${filter.value}»`
  }).join(', ')
}

function describe(p: Profile, item: Executed) {
  const {plan, result} = item
  const label = labelOf(p, item)
  const unit = unitOf(label, result.unit)
  if (result.value !== undefined) {
    const heading = label + ' — ' + format(result.value) + unit
    const scope = valueScope(p, plan)
    const qualifier = scope ? ' для выборки ' + scope : ''
    if (plan.op === 'planVsActual' && result.details) {
      const {numerator, denominator, delta} = result.details
      const baseUnit = unitOf(label, result.sourceUnit)
      return {
        heading: delta === undefined ? heading : delta === 0 ? 'Факт соответствует плану' : `Факт ${delta < 0 ? 'ниже' : 'выше'} плана на ${format(Math.abs(delta))}${baseUnit}`,
        sentence: `Фактическое значение составило ${format(numerator)}${baseUnit} при плане ${format(denominator)}${baseUnit}${qualifier} (выполнение ${format(result.value)}%).`,
        value: result.value,
      }
    }
    return {heading, sentence: heading + qualifier + '.', value: result.value}
  }
  const points = result.points ?? []
  const largest = result.pointExtremes?.highest.point ?? points.reduce((top, point) => point.value > top.value ? point : top)
  const smallest = result.pointExtremes?.lowest.point ?? points.reduce((bottom, point) => point.value < bottom.value ? point : bottom)
  const source = [smallest.basis, largest.basis]
  if (points.length === 1) {
    const heading = `${label} в группе «${largest.label}» — ${format(largest.value)}${unit}`
    return {heading, sentence:heading + '.', value:largest.value, source}
  }
  if (largest.value === smallest.value) {
    return {heading: label + ' совпадает по сопоставимым группам', sentence: `По сопоставимым группам значение равно ${format(largest.value)}${unit}.`, value: largest.value, source}
  }
  const ties = result.pointExtremes?.highest.ties ?? points.filter(point => point.value === largest.value).length
  return {
    heading: ties === 1 ? `${label}: максимум в группе «${largest.label}»` : `${label}: групп с максимальным значением — ${format(ties)}`,
    sentence: `По сопоставимым группам значения составили от ${format(smallest.value)}${unit} до ${format(largest.value)}${unit}.`,
    value: largest.value,
    source,
  }
}

function suggestionsFor(p: Profile, plan: TableOperation) {
  const metric = plan.column ? p.headers[columnIndex(plan.column)] : undefined
  const paired = plan.denominator ? p.headers[columnIndex(plan.denominator)] : undefined
  if (!metric) return ['Сколько строк в отчёте?']
  const group = plan.groupBy ? groupingIds(plan.groupBy).map(id => p.headers[columnIndex(id)]).join(' · ')
    : p.columns.find(column => column.kind === 'category')?.name
  const questions = paired ? [`Как соотносятся «${metric}» и «${paired}»?`] : [`Каково максимальное значение показателя «${metric}»?`]
  if (group) questions.push(`Как различается «${metric}» по группам «${group}»?`)
  return questions
}

function safeSingleMeasure(p: Profile, semantics: TableSemantics): Executed | undefined {
  const measures = tableSignals(p).columns.flatMap(({ hint }, index) =>
    hint === 'additive' && semantics[index].role === 'additive' && !semantics[index].uncertain ? [index] : [])
  if (measures.length !== 1) return
  const plan: TableOperation = { op: 'sum', column: 'c' + measures[0] }
  const result = executeTableOperation(p, semantics, plan)
  if (result.status === 'ok') return { plan, result }
}

function* fallbackChartPlans(p: Profile, semantics: TableSemantics, used: ReadonlySet<string>): Iterable<Executed> {
  const signals = tableSignals(p).columns
  const dimensions = p.columns.flatMap(({kind}, index) => {
    const {distinct} = signals[index]
    return distinct > 1 && (kind === 'date' || kind === 'category' && distinct <= 30 && semantics[index].role !== 'identifier')
      ? [{id:semantics[index].column, kind, distinct}] : []
  }).sort((a,b) => Number(b.kind === 'date') - Number(a.kind === 'date') || b.distinct - a.distinct).slice(0, 3)
    .map(({id:groupBy, kind, distinct}): Pick<TableOperation, 'groupBy' | 'sort' | 'top'> => kind === 'category' && distinct > 12
      ? {groupBy,sort:'value-desc',top:12} : {groupBy})
  const measures = semantics.filter(({column, role}) => p.columns[columnIndex(column)].kind === 'number'
    && !['identifier','category','date','unknown'].includes(role)).slice(0, 3)
  for (const grouping of dimensions) {
    for (const {column, role} of measures) {
      const op = role === 'additive' ? 'sum' : role === 'measurement' ? 'avg' : 'max'
      const plan: TableOperation = {op, column, ...grouping}
      if (used.has(chartSeriesKey(plan))) continue
      const result = executeTableOperation(p, semantics, plan)
      if (result.allowedTypes?.length) yield {plan,result}
    }
  }
  if (used.size) return
  for (const grouping of dimensions) {
    const plan: TableOperation = {op:'count', ...grouping}
    const result = executeTableOperation(p, semantics, plan)
    if (result.allowedTypes?.length) {
      yield {plan,result}
      return
    }
  }
}

export async function analyze(p: Profile, choose: Choose, userContext?: string, issues: AnalysisIssues = {}): Promise<Dashboard & TableContext> {
  const issue: Issue = kind => { issues[kind] = (issues[kind] ?? 0) + 1 }
  const input = tableInput(p, {userContext}, fullInstructions, sampleInstructions, DRAFT_BYTES + 32)
  const sampled = input.mode === 'SAMPLED_DATA'
  const draft = sampled ? undefined : await readDraft(choose, input, issue)
  const response = sampled ? await readModel(choose, sampleInstructions, input, issue)
    : await readModel(choose, fullInstructions, {...input,analysis:draft}, issue, !!draft)
  const context = {
    domain:readField(domainSchema, response?.domain, issue),
    semantics:validateTableSemantics(p, readSemantics(response?.semantics, issue)),
  }
  const {semantics} = context
  const selection = readPresentation(response ?? {}, issue)
  const executed = runPlans(p, semantics, response?.plans, MAX_PLANS, issue)
  if (!sampled) return {...structuredDashboard(p, semantics, executed, selection, issue, draft), ...context}
  const initial = {...selection,claims:[]}
  if (!executed.some(measurable)) return {...structuredDashboard(p, semantics, executed, initial, issue), ...context}
  const payload = resultsForModel(p, {...selection,domain:context.domain}, executed, finalInstructions)
  const final = await readModel(choose, finalInstructions, payload, issue, true)
  if (!final) return {...structuredDashboard(p, semantics, executed, initial, issue), ...context}
  const refined = readPresentation(final, issue)
  return {...structuredDashboard(p, semantics, executed, {
    ...refined, hero:refined.hero ?? initial.hero, charts:[...refined.charts, ...selection.charts],
    questions:refined.questions.length ? refined.questions : selection.questions,
  }, issue), ...context}
}

function dailySummary(p: Profile, item: Executed, focus: NonNullable<Executed['result']['dailyFocus']>) {
  const {point,previous} = focus
  const label = labelOf(p, item)
  const unit = unitOf(label, item.result.unit)
  const sentence = `Наибольшее изменение между соседними датами с данными по показателю «${label}»: с ${format(previous.value)}${unit} (${previous.label}) до ${format(point.value)}${unit} (${point.label}).`
  return {sentence,basis:[sentence,previous.basis,point.basis].filter(Boolean).join(' ')}
}

const clarify = {
  metric:'Уточните, какой показатель нужно рассчитать.',
  category:'Уточните, какую группу нужно сравнить.',
  period:'Уточните, какой период нужно рассмотреть.',
  unit:'Уточните единицу измерения нужного показателя.',
  baseline:'Уточните, с какой базой нужно сравнить значение.',
}
const resultStatus = {ok:'answer', missing:'no_information', unsupported:'unsupported', clarify:'clarify'} as const

const analyticalAnswer = z.object({
  text:z.string().trim().min(1).max(2000),
  sources:z.array(z.object({row:z.number().int().positive(), columns:z.array(columnIdSchema).min(1).max(8)}).strict()).min(1).max(8),
})
const chatPlan = tableOperationSchema.extend({op:z.string().min(1).max(80), meaning:z.unknown().optional()})
const chatOutput = z.union([
  z.object({plan:chatPlan, semantics:modelSemantics.optional(), focus:z.enum(['highest','lowest']).optional(), fallback:analyticalAnswer.strict().optional()}).strict(),
  analyticalAnswer.extend({status:z.literal('analytical')}).strict(),
  z.object({status:z.enum(['no_information','off_topic','limited'])}).strict(),
  z.object({status:z.literal('unsupported'), fallback:analyticalAnswer.strict().optional()}).strict(),
  z.object({status:z.literal('clarify'), about:z.enum(['metric','category','period','unit','baseline']).optional(), fallback:analyticalAnswer.strict().optional()}).strict(),
])

function respondAnalytically(input: ReturnType<typeof tableInput>, answer: z.infer<typeof analyticalAnswer>): ChatResult {
  const rows = new Map(input.dataRows)
  const observedNumbers = new Set<string>()
  const evidence = answer.sources.map(({row, columns}) => {
    const record = rows.get(row)
    if (!record) throw invalid()
    const cells = [...new Set(columns)].map(id => {
      const i = columnIndex(id)
      const column = input.profiles[i]
      if (!column) throw invalid()
      const raw = record[i]
      const value = raw && column.unit === '%' && !raw.endsWith('%') ? raw + '%' : raw
      for (const token of [...numberLiterals(column.name), ...numberLiterals(value)]) observedNumbers.add(token)
      return `«${column.name}» — ${value || 'нет значения'}`
    })
    return `Строка ${row}. ${cells.join('; ')}.`
  }).join('\n')
  const sampled = input.mode === 'SAMPLED_DATA'
  const prefix = sampled ? 'По доступной выборке отчёта.\n' : ''
  if (numberLiterals(answer.text).some(value => !observedNumbers.has(value))) {
    const text = prefix + 'В отчёте подтверждаются следующие значения.\n' + evidence
    return {status:'limited',text:text.length <= TEXT_LIMIT ? text : text.slice(0, TEXT_LIMIT - 1) + '…',basis:evidence}
  }
  return {status:sampled ? 'limited' : 'answer',text:prefix + answer.text,basis:evidence}
}

function answerFocus(p: Profile, plan: TableOperation, item: Executed, focus: 'highest' | 'lowest'): ChatResult & {referent?: TableOperation} {
  const {result} = item
  if (!result.pointExtremes) {
    const detail = result.comparableGroups === false
      ? 'Сравнение ограничено из-за различий в мерах или единицах.'
      : 'Для сравнения групп доступен только общий результат по выбранным данным.'
    return {status:'limited',text:detail + '\n' + result.text,basis:result.basis}
  }
  const useGap = plan.op === 'planVsActual' && plan.sort === 'gap-desc'
  const comparison = useGap ? result.comparisonExtremes?.[focus] : undefined
  const ranked = result.pointExtremes[focus]
  const leader = comparison?.item ?? ranked.point
  const value = comparison?.item.delta ?? ranked.point.value
  const ties = comparison?.ties ?? ranked.ties
  const unit = unitOf(labelOf(p,item), comparison ? comparison.item.unit : result.unit)
  const basis = [leader.basis,result.basis].filter(Boolean).join('\n')
  if (ties !== 1) {
    return {status:'answer',text:`${focus === 'highest' ? 'Наибольшее' : 'Наименьшее'} значение — ${format(value)}${unit}. Оно совпадает у ${format(ties)} групп.`,basis,referent:plan}
  }
  const singleGroup = groupingIds(plan.groupBy)
  if (singleGroup.length !== 1) return {status:'answer',text:leader.label + ' — ' + format(value) + unit + '.',basis,referent:plan}
  const column = columnIndex(singleGroup[0])
  const filters = plan.filters ?? []
  const refersToSource = leader.label.length <= 500 && filters.length < 4 && p.records.some(row => row[column] === leader.label)
  const referent = refersToSource ? tableOperationSchema.parse({...plan, groupBy:undefined, grain:undefined, sort:undefined, top:undefined, filters:[...filters,{column:singleGroup[0],op:'eq',value:leader.label}]}) : plan
  return {status:'answer',text:`${leader.label} — ${format(value)}${unit}.`,basis,referent}
}

function semanticsForQuestion(p: Profile, plan: TableOperation, prior: TableSemantics, proposed: TableSemantics) {
  const working = new Map(prior.map(column => [column.column, column]))
  for (const column of proposed) {
    if (column.column !== plan.column && column.column !== plan.denominator) continue
    const established = working.get(column.column)
    const paired = column.column === plan.column ? plan.denominator : plan.column
    const related = column.related === paired ? column.related : undefined
    working.set(column.column, established && established.role !== 'unknown'
      ? {...established,related:related ?? established.related}
      : {...column,related})
  }
  return validateTableSemantics(p, [...working.values()])
}

export async function answer(p: Profile, question: string, choose: Choose, history: (ChatHistoryEntry | string)[] = [], options: TableChatOptions = {}): Promise<ChatResult & {referent?: TableOperation}> {
  const priorPlan = options.referent ? checkedPlan(p, options.referent) : undefined
  const semantics = options.semantics?.map(({column,role,uncertain,related}) => ({column,role,uncertain,related})) ?? []
  const data = {question,history:history.map(item => typeof item === 'string' ? {question:item} : item),priorPlan,semantics,domain:options.domain}
  const input = tableInput(p, data, chatInstructions, chatInstructions)
  const output = chatOutput.safeParse(await choose(chatInstructions, input))
  if (!output.success) throw invalid()
  const pick = output.data
  const fallback = () => 'fallback' in pick && pick.fallback ? respondAnalytically(input, pick.fallback) : undefined
  if ('status' in pick) {
    if (pick.status === 'analytical') return respondAnalytically(input, pick)
    if (pick.status === 'off_topic') return {status:'clarify',text:OFF_TOPIC,basis:null}
    if (pick.status === 'limited') return {status:'limited',text:'В доступной выборке сведений по вопросу не найдено. Их наличие в полном отчёте не проверено.',basis:null}
    if (pick.status === 'no_information') return {status:'no_information',text:NO_INFORMATION,basis:null}
    if (pick.status === 'clarify') return fallback() ?? {status:'clarify',text:pick.about ? clarify[pick.about] : 'Уточните показатель, категорию и период.',basis:null}
    return fallback() ?? {status:'unsupported',text:'В отчёте есть связанные сведения, но надёжный расчёт по этому вопросу недоступен.',basis:null}
  }
  if (!validPlanColumns(p, pick.plan) || pick.semantics?.some(({column, related}) =>
    !p.columns[columnIndex(column)] || (related && !p.columns[columnIndex(related)]))) throw invalid()
  const parsedPlan = modelOperation.safeParse(pick.plan)
  if (!parsedPlan.success) return fallback() ?? {status:'unsupported',text:'Запрошенный расчёт недоступен для этого отчёта.',basis:null}
  const plan = parsedPlan.data
  const resolved = semanticsForQuestion(p, plan, options.semantics ?? [], pick.semantics ?? [])
  const result = executeTableOperation(p, resolved, plan)
  if (result.status !== 'ok' || (pick.focus && !result.pointExtremes)) {
    const analytical = fallback()
    if (analytical) return analytical
  }
  if (result.basis && result.warnings?.length) result.basis = [result.basis, ...result.warnings].join('\n')
  if (result.status === 'ok' && pick.focus) return answerFocus(p, plan, {plan,result}, pick.focus)
  return {status:resultStatus[result.status],text:result.text,basis:result.basis,...(result.status === 'ok' ? {referent:plan} : {})}
}
