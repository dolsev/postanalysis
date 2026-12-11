import { z } from 'zod'
import { Dashboard, format, formatRows, NO_INFORMATION, Profile, ReportError } from './contracts'
import type { Choose } from './provider'
import { calculate, calculationSchema } from './calculation'

const invalid = () => new ReportError('model_output', 'AI выбрал основание, которое не удалось проверить.', 502)
const evidence = (p: Profile) => p.facts.map(({ id, label, value }) => ({ id, label, value }))

export async function analyze(p: Profile, choose: Choose): Promise<Dashboard> {
  const raw = await choose('Выбери главный показатель из facts и подходящий столбчатый график из charts. Копируй ID точно. Предпочитай содержательный показатель числу строк. Если charts пуст, chartId обязательно null. Верни {"factId":"ID","chartId":"ID"} или {"factId":"ID","chartId":null}.', { facts: evidence(p).slice(0, 30), charts: p.series.slice(0, 12).map(({id,title}) => ({id,title})) })
  const pick = z.object({ factId: z.string(), chartId: z.string().nullable() }).safeParse(raw)
  if (!pick.success) throw invalid()
  const main = p.facts.find(f => f.id === pick.data.factId)
  const chart = p.series.find(s => s.id === pick.data.chartId) ?? null
  if (!main || (pick.data.chartId !== null && !chart)) throw invalid()
  return { title: main.label + ' — ' + format(main.value), narrative: main.column
    ? 'По столбцу «' + main.column + '» суммарное значение составляет ' + format(main.value) + '. В отчёте ' + formatRows(p.rows) + ' данных.'
    : 'В таблице ' + formatRows(p.rows) + ' данных. Подсчёт включает все непустые записи после заголовка.',
    facts: [main], chart, rows: p.rows, warnings: p.warnings }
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


