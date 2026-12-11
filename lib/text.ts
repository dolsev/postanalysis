import { z } from 'zod'
import type { Choose } from './provider'
import { format, NO_INFORMATION, ReportError, Series, TEXT_LIMIT } from './contracts'
import { numberOf } from './profile'

const observationSchema = z.object({
  quote: z.string().min(1), metric: z.string().min(1).max(100),
  value: z.number().finite(), unit: z.string().max(40),
  category: z.string().max(100), period: z.string().max(100),
}).strict()
type Observation = z.infer<typeof observationSchema> & { id: string; status: 'actual' | 'uncertain' }
const invalid = () => new ReportError('model_output', 'Не удалось подтвердить наблюдение в тексте.', 502)

function anchor(label: string, quote: string) {
  if (!label || quote.toLowerCase().includes(label.toLowerCase())) return label
  const words = quote.match(/[\p{L}]+/gu) ?? []
  const parts = label.match(/[\p{L}]+/gu) ?? []
  if (!parts.length) throw invalid()
  return parts.map(part => {
    const candidates = [...new Set(words.filter(word => {
      const start = part.toLowerCase()
      const target = word.toLowerCase()
      return target === start || (start.length >= 2 && target.startsWith(start) && /^(е|а|у|ом|ы|и|ов|ей|ами|ах|ям|ях)$/.test(target.slice(start.length)))
    }))]
    if (candidates.length !== 1) throw invalid()
    return candidates[0]
  }).join(' ')
}

function verify(text: string, quotes: string[], observations: z.infer<typeof observationSchema>[]) {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean)
  if (quotes.some(q => !sentences.includes(q))) throw invalid()
  return observations.map((item, index): Observation => {
    if (!sentences.includes(item.quote)) throw invalid()
    // A single numeric mention avoids assigning another value or date to the metric.
    const mentions = item.quote.match(/[+-]?\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d+)?/g) ?? []
    if (mentions.length !== 1 || numberOf(mentions[0]) !== item.value) throw invalid()
    if (/номер|идентификатор|телефон|артикул|^год|^дата/i.test(item.metric)) throw invalid()
    const metric = anchor(item.metric, item.quote)
    const unit = anchor(item.unit, item.quote)
    const category = anchor(item.category, item.quote)
    const period = anchor(item.period, item.quote)
    const uncertain = /план|прогноз|ожида|будет|будут|примерно|около|приблиз|(?:^|\s)не\s|менее|более|до\s+\d|от\s+\d/i.test(item.quote)
    return { ...item, metric, unit, category, period, id: 'observation-' + index, status: uncertain ? 'uncertain' : 'actual' }
  })
}

function comparable(items: Observation[]) {
  const first = items[0]
  return items.length > 0 && items.every(i => i.status === 'actual' && i.metric === first.metric && i.unit === first.unit && i.period === first.period)
    && items.every(i => i.category && !/итого|всего|из них|в том числе/i.test(i.quote))
    && new Set(items.map(i => i.category)).size === items.length
}

export async function textReport(text: string, question: string | null, choose: Choose, previousQuestions: string[] = []) {
  if (!text.trim() || text.length > TEXT_LIMIT || text.includes('\0')) throw new ReportError('text', 'Введите от 1 до 12 000 символов.')
  const raw = await choose(
    'Извлеки данные из всего отчёта. Верни {"quotes":["полное предложение дословно"],"observations":[{"quote":"полное предложение дословно","metric":"название показателя из цитаты","value":10,"unit":"единица из цитаты или пустая строка","category":"категория из цитаты или пустая строка","period":"период из цитаты или пустая строка"}]}. '
    + 'quotes: одно или два главных предложения. observations: до 20 наблюдений, только предложения с ровно одним числовым значением, остальные пропусти. Все строки копируй из цитаты, сохраняя отрицания, планы и даты. Не извлекай номера, даты или идентификаторы как показатели. Не сокращай предложения. Если данных нет, observations пуст.',
    { text })
  const parsed = z.object({ quotes: z.array(z.string().trim().min(1)).max(2), observations: z.array(observationSchema).max(20).default([]) }).safeParse(raw)
  if (!parsed.success) throw invalid()
  const items = verify(text, parsed.data.quotes, parsed.data.observations)
  if (question) {
    const reply = await choose(
      'Ответь только по исходному тексту. Верни {"quotes":["полное предложение дословно"]} (до 2) или {"quotes":[]} если сведений нет. '
      + 'Для числового расчёта выбери {"op":"sum|avg|min|max","observationIds":["ID"]}. Выбери ВСЕ относящиеся к вопросу наблюдения. '
      + 'Расчёт допустим только для actual с одинаковыми metric, unit, period и разными category, без пересечения групп. Планы и прогнозы можно цитировать с сохранением контекста. Причинный вывод требует прямого утверждения в тексте.',
      { text, question, previousQuestions, observations: items })
    const calculation = z.object({op:z.enum(['sum','avg','min','max']),observationIds:z.array(z.string()).min(1).max(20)}).strict().safeParse(reply)
    if (calculation.success) {
      const selected = calculation.data.observationIds.map(id => items.find(i => i.id === id))
      if (selected.some(i => !i) || new Set(calculation.data.observationIds).size !== selected.length) throw invalid()
      const valid = selected as Observation[]
      if (!comparable(valid)) return { text: 'Уточните показатель и период. Наблюдения нельзя надёжно объединить.', basis: null }
      const values = valid.map(i => i.value)
      const sum = values.reduce((a,b) => a+b, 0)
      const op = calculation.data.op
      const value = op === 'sum' ? sum : op === 'avg' ? sum / values.length : op === 'min' ? Math.min(...values) : Math.max(...values)
      if (!Number.isSafeInteger(Math.trunc(value))) throw invalid()
      return {text: ({sum:'Сумма',avg:'Среднее',min:'Минимум',max:'Максимум'})[op] + ' — ' + format(value) + (valid[0].unit ? ' ' + valid[0].unit : '') + '.',
        basis: valid.map(i => i.quote).join('\n') + '\nРасчёт: ' + op + ' (' + values.map(format).join(', ') + ').'}
    }
    const quoted = z.object({quotes:z.array(z.string().min(1)).max(2)}).strict().safeParse(reply)
    if (!quoted.success) throw invalid()
    verify(text, quoted.data.quotes, [])
    const narrative = quoted.data.quotes.join(' ')
    return { text: narrative || NO_INFORMATION, basis: narrative || null }
  }
  const narrative = parsed.data.quotes.join(' ')
  if (!narrative) throw new ReportError('empty', 'Не найдено подтверждённых наблюдений.', 422)
  const actual = items.filter(i => i.status === 'actual')
  let chart: Series | null = null
  if (actual.length >= 2 && actual.length <= 12 && comparable(actual)) {
    chart = { id: 'observations', title: actual[0].metric + (actual[0].unit ? ', ' + actual[0].unit : ''),
      points: actual.map(i => ({ label: i.category, value: i.value })) }
  }
  const warnings = ['Числовые наблюдения извлечены только из однозначных предложений с одним значением. Для ответа на вопрос доступен весь исходный текст.']
  if (!chart) warnings.push('Для графика недостаточно сопоставимых числовых наблюдений. Планы, прогнозы и приблизительные значения сохранены в цитатах.')
  return { title: 'Главное из отчёта', narrative, facts: [{basis: narrative}], chart, rows: 0,
    observations: items, warnings }
}
