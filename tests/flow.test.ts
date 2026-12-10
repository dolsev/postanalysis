import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { handle } from '../lib/http'
import { profileCSV } from '../lib/profile'
import { FILE_LIMIT, NO_INFORMATION } from '../lib/contracts'

const csv = readFileSync('public/demo/logistics.csv', 'utf8')
function request(data: string, question?: string) {
  const form = new FormData()
  form.append('file', new Blob([data]), 'report.csv')
  if (question) form.append('question', question)
  return new Request('http://localhost/api', { method: 'POST', body: form })
}
const bytes = (s: string) => new TextEncoder().encode(s)

describe('CSV → сводка → вопрос', () => {
  it('проверяет полный набор строк и группировку', async () => {
    const res = await handle(request(csv), 'analyze', async () => ({ factId:'sum-1', chartId:'bar-1' }))
    const data = await res.json()
    expect(res.status).toBe(200)
    expect(data.facts[0].value).toBe(1000)
    expect(data.chart.points.map((p: {value:number}) => p.value)).toEqual([300,450,250])
  })
  it('сохраняет BOM, ноль, дубликаты и числа с запятой', () => {
    const data = profileCSV(bytes('\ufeffГруппа;Количество\n"А;Б";-1,5\nВ;0\nВ;2\nВ;2\nВ;\n'))
    expect(data.rows).toBe(5)
    expect(data.facts[1].value).toBe(2.5)
  })
  it('не включает итоги и числовые идентификаторы в суммы', () => {
    expect(profileCSV(bytes('Артикул,Количество\n001,15\nИтого,15')).facts).toHaveLength(1)
  })
  it('отвечает по проверенному факту', async () => {
    const res = await handle(request(csv,'Сколько всего отправлений?'),'chat',async()=>({factId:'sum-1'}))
    expect((await res.json()).text).toBe('Отправления — 1 000.')
  })
  it('различает неизвестный ответ и ошибку AI', async () => {
    const req = () => request(csv,'Кто директор?')
    const missing = await handle(req(),'chat', async()=>({factId:null}))
    expect((await missing.json()).text).toBe(NO_INFORMATION)
    const invented = await handle(req(),'chat', async()=>({factId:'absent'}))
    expect(invented.status).toBe(502)
  })
  it('включает точный предел и отклоняет лишний байт до вызова AI', async () => {
    const near = 'metric\n' + 'x'.repeat(FILE_LIMIT-7)
    expect(profileCSV(bytes(near)).rows).toBe(1)
    const choose = vi.fn()
    expect((await handle(request(near+'x'),'analyze',choose)).status).toBe(413)
    expect(choose).not.toHaveBeenCalled()
  })
})
