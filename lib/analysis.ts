import { z } from 'zod'
import { Chart, Dashboard, format, formatRows, NO_INFORMATION, Profile, ReportError } from './contracts'
import type { Choose } from './provider'
import { calculate, calculationSchema } from './calculation'

const invalid = () => new ReportError('model_output', 'AI выбрал основание, которое не удалось проверить.', 502)
const evidence = (p: Profile) => p.facts.map(({ id, label, value }) => ({ id, label, value }))

export async function analyze(p: Profile, choose: Choose): Promise<Dashboard> {
  const catalog = p.series.slice(0, 12)
  const raw = await choose(
    'Выбери главный факт и до трёх разных осмысленных графиков. Ответ JSON {"factId":"ID","charts":[{"seriesId":"ID","type":"bar|line|pie|donut"}]}. '
    + 'Копируй ID точно. Предпочитай содержательный показатель числу строк. Если доступно 2–3 разных разреза, выбери их все (максимум 3). '
    + 'Для каждого ряда тип только из allowedTypes. При наличии разных типов используй их: bar для категорий, line для времени, donut или pie для частей целого. '
    + 'Не повторяй один ряд в разных формах. При пустом каталоге charts верни [].',
    { facts: evidence(p).slice(0, 30), charts: catalog.map(({id,title,allowedTypes,dimension}) => ({id,title,allowedTypes,dimension})) })
  const pick = z.object({
    factId: z.string(),
    charts: z.array(z.object({seriesId:z.string(),type:z.enum(['bar','line','pie','donut'])})).max(3).optional(),
    chartId: z.string().nullable().optional(),
  }).safeParse(raw)
  if (!pick.success) throw invalid()
  const main = p.facts.find(f => f.id === pick.data.factId)
  if (!main || (pick.data.charts === undefined && pick.data.chartId === undefined)) throw invalid()
  const selected = pick.data.charts ?? (pick.data.chartId ? [{seriesId:pick.data.chartId,type:'bar' as const}] : [])
  if (new Set(selected.map(s => s.seriesId)).size !== selected.length) throw invalid()
  const charts: Chart[] = selected.map(selection => {
    const series = catalog.find(s => s.id === selection.seriesId)
    if (!series || !(series.allowedTypes ?? ['bar']).includes(selection.type)) throw invalid()
    return {...series,type:selection.type}
  })
  const chart = charts[0] ?? null
  const warnings = [...p.warnings]
  if (!charts.length) warnings.push('Для графиков недостаточно сопоставимых числовых данных.')
  if (p.facts.length > 30 || p.series.length > 12)
    warnings.push('В сводке представлен ограниченный набор показателей. Чат выполняет расчёты по всем строкам отчёта.')
  return { title: main.label + ' — ' + format(main.value), narrative: main.column
    ? 'По столбцу «' + main.column + '» суммарное значение составляет ' + format(main.value) + '. В отчёте ' + formatRows(p.rows) + ' данных.'
    : 'В таблице ' + formatRows(p.rows) + ' данных. Подсчёт включает все непустые записи после заголовка.',
    facts: [main, ...p.facts.filter(f => f.id !== main.id && f.column).slice(0, 2)],
    chart, charts, rows: p.rows, warnings,
    suggestedQuestions: main.column ? ['Какова сумма по столбцу «' + main.column + '»?', 'Каково среднее по столбцу «' + main.column + '»?'] : ['Сколько строк в отчёте?'] }
}

export async function answer(p: Profile, question: string, choose: Choose, previousQuestions: string[] = []) {
  const groups = p.series.flatMap(s=>s.points.map((pt,i)=>({
    id:s.id+'-group-'+i, label:s.title+' · '+pt.label,value:pt.value,basis:'Сумма по всем строкам группы «'+pt.label+'».'
  })))
  const chatFacts = [...p.facts,...groups]
  const raw = await choose(`Составь план расчёта по вопросу. Копируй имена столбцов из columns.
Доступны sum, avg, min, max, count. Формат {"op":"sum","column":"точное имя","filters":[{"column":"имя","op":"eq","value":"значение"}]}.
Фильтры AND: eq, ne, gt, gte, lt, lte. До 4 фильтров. Сравнение дат только ISO YYYY-MM-DD. Для сравнения категорий добавь groupBy с точным именем столбца.
Для доли суммы используй op:share, filters для числителя, baselineFilters для знаменателя (пустой массив означает весь отчёт).
Для процентного изменения используй op:change, filters для текущего периода, baselineFilters для предыдущего. Не выбирай базу сам, если период неоднозначен.
Числа рассчитывает сервер по всем строкам. Для причин, неизвестных сведений или неподдерживаемой операции верни {"factId":null}.
Для неоднозначного вопроса верни {"clarify":true}. Либо выбери полностью соответствующий факт {"factId":"ID"}. Не подменяй среднее суммой и не игнорируй период, единицы и фильтры.`, {
    question, previousQuestions, columns: p.columns, facts: chatFacts.slice(0, 30).map(({id,label,value}) => ({id,label,value})), warnings: p.warnings,
  })
  if (z.object({ clarify: z.literal(true) }).strict().safeParse(raw).success)
    return { text: 'Уточните показатель, категорию и период, которые нужно сравнить.', basis: null }
  const plan = calculationSchema.safeParse(raw)
  if (plan.success) return calculate(p, plan.data)
  const pick = z.object({ factId: z.string().nullable() }).safeParse(raw)
  if (!pick.success) throw invalid()
  if (pick.data.factId === null) return { text: NO_INFORMATION, basis: null }
  const f = chatFacts.find(f => f.id === pick.data.factId)
  if (!f) throw invalid()
  return { text: f.label + ' — ' + format(f.value) + '.', basis: f.basis }
}


