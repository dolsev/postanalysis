import { z } from 'zod'
import type { Choose } from './provider'
import { NO_INFORMATION, ReportError } from './contracts'

export async function textReport(text: string, question: string | null, choose: Choose) {
  if (!text.trim() || text.length > 12000) throw new ReportError('text', 'Введите от 1 до 12 000 символов.')
  const raw = await choose('Выбери одно или два полных предложения исходного текста, передающих главное или прямо отвечающих на вопрос. Копируй дословно, сохраняя отрицания, планы и даты. При отсутствии ответа верни пустой список. Формат {"quotes":["..."]}.', { text, question })
  const parsed = z.object({quotes:z.array(z.string().trim().min(1)).max(2)}).safeParse(raw)
  if (!parsed.success || parsed.data.quotes.some(q => !text.split(/(?<=[.!?])\s+|\n+/).some(s=>s.trim()===q))) throw new ReportError('model_output','Не удалось подтвердить цитату в тексте.',502)
  const narrative = parsed.data.quotes.join(' ')
  if (question) return {text:narrative || NO_INFORMATION,basis:narrative || null}
  if (!narrative) throw new ReportError('empty','Не найдено подтверждённых наблюдений.',422)
  return {title:'Главное из отчёта',narrative,facts:[{basis:narrative}],chart:null,rows:0}
}
