import { z } from 'zod'
import { Dashboard, format, NO_INFORMATION, Profile, ReportError } from './contracts'
import type { Choose } from './provider'

const invalid = () => new ReportError('model_output', 'AI выбрал основание, которое не удалось проверить.', 502)
const evidence = (p: Profile) => p.facts.map(({ id, label, value }) => ({ id, label, value }))

export async function analyze(p: Profile, choose: Choose): Promise<Dashboard> {
  const raw = await choose('Выбери главный показатель и подходящий столбчатый график. Предпочитай содержательный показатель числу строк. Верни {"factId":"ID","chartId":"ID"} или chartId:null.', { facts: evidence(p), charts: p.series.map(({id,title}) => ({id,title})) })
  const pick = z.object({ factId: z.string(), chartId: z.string().nullable() }).safeParse(raw)
  if (!pick.success) throw invalid()
  const main = p.facts.find(f => f.id === pick.data.factId)
  const chart = p.series.find(s => s.id === pick.data.chartId) ?? null
  if (!main || (pick.data.chartId !== null && !chart)) throw invalid()
  return { title: main.label + ' — ' + format(main.value), narrative: main.column
    ? 'По столбцу «' + main.column + '» суммарное значение составляет ' + format(main.value) + '. В отчёте ' + format(p.rows) + ' строк данных.'
    : 'В таблице ' + format(p.rows) + ' строк данных. Подсчёт включает все непустые записи после заголовка.',
    facts: [main], chart, rows: p.rows }
}

export async function answer(p: Profile, question: string, choose: Choose) {
  const groups = p.series.flatMap(s=>s.points.map((pt,i)=>({
    id:s.id+'-group-'+i, label:s.title+' · '+pt.label,value:pt.value,basis:'Сумма по всем строкам группы «'+pt.label+'».'
  })))
  const chatFacts = [...p.facts,...groups]
  const raw = await choose('Выбери факт, полностью отвечающий на вопрос (показатель, операция и охват должны совпадать). Факты sum — суммы по всей таблице. Если вопрос относится к известной категории, обязательно выбери вычисление с точным значением фильтра. Для расчёта верни {"op":"sum|avg|min|max|count","column":"заголовок","filter":null} либо filter в виде {"column":"заголовок","value":"точное значение"}. Для причин или недостающих сведений верни {"factId":null}. Иначе верни {"factId":"ID"}.', { question, headers:p.headers, categories:p.series.map(s=>({title:s.title,labels:s.points.map(pt=>pt.label)})), facts: chatFacts.map(({id,label,value})=>({id,label,value})) })
  const plan = z.object({op:z.enum(['sum','avg','min','max','count']),column:z.string(),filter:z.object({column:z.string(),value:z.string()}).nullable()}).safeParse(raw)
  if (plan.success) {
    const {op,column,filter} = plan.data
    const index = p.headers.indexOf(column)
    const group = filter ? p.headers.indexOf(filter.column) : -1
    if (index < 0 || (filter && group < 0)) throw invalid()
    const rows = p.records.filter(r => !filter || r[group] === filter.value)
    if (!rows.length || (op !== 'count' && !p.facts.some(f=>f.column===column))) return {text:NO_INFORMATION,basis:null}
    const values = rows.map(r=>r[index]).filter(Boolean).map(v=>Number(v.replace(/\s/g,'').replace(',','.')))
    if (op !== 'count' && !values.length) return {text:NO_INFORMATION,basis:null}
    const sum = values.reduce((a,b)=>a+b,0)
    const value = op==='count'?rows.length:op==='sum'?sum:op==='avg'?sum/values.length:op==='min'?values.reduce((a,b)=>Math.min(a,b)):values.reduce((a,b)=>Math.max(a,b))
    const label = {count:'Число строк',sum:'Сумма',avg:'Среднее',min:'Минимум',max:'Максимум'}[op]
    return {text:label+' — '+format(value)+'.',basis:column+(filter?' · '+filter.column+' = '+filter.value:'')+' · строк: '+rows.length}
  }
  const pick = z.object({ factId: z.string().nullable() }).safeParse(raw)
  if (!pick.success) throw invalid()
  if (pick.data.factId === null) return { text: NO_INFORMATION, basis: null }
  const f = chatFacts.find(f => f.id === pick.data.factId)
  if (!f) throw invalid()
  return { text: f.label + ' — ' + format(f.value) + '.', basis: f.basis }
}


