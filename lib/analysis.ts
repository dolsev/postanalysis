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
  const raw = await choose('Выбери факт, полностью отвечающий на вопрос (показатель, операция и охват должны совпадать). Факты sum — суммы по всей таблице. Для вопросов о подгруппах, причинах или недостающих сведениях верни {"factId":null}. Иначе верни {"factId":"ID"}.', { question, facts: evidence(p) })
  const pick = z.object({ factId: z.string().nullable() }).safeParse(raw)
  if (!pick.success) throw invalid()
  if (pick.data.factId === null) return { text: NO_INFORMATION, basis: null }
  const f = p.facts.find(f => f.id === pick.data.factId)
  if (!f) throw invalid()
  return { text: f.label + ' — ' + format(f.value) + '.', basis: f.basis }
}
