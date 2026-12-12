import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { handle } from '../lib/http'
import { profileCSV } from '../lib/profile'
import { executeTableOperation } from '../lib/calculation'
import { validateTableSemantics } from '../lib/table-semantics'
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
    const choose = vi.fn().mockResolvedValueOnce('По регионам объём отправлений различается.').mockResolvedValueOnce({
      semantics: [{ column: 'c1', role: 'additive' }],
      plans: [{ op: 'sum', column: 'c1' }, { op: 'sum', column: 'c1', groupBy: 'c0' }],
      claims: [{plan:0}], charts: [1],
    })
    const res = await handle(request(csv), 'analyze', choose)
    const data = await res.json()
    expect(res.status).toBe(200)
    expect(data.facts[0].value).toBe(1000)
    expect(data.chart.points.map((p: {value:number}) => p.value)).toEqual([300,450,250])
    expect(choose).toHaveBeenCalledTimes(2)
  })
  it('сохраняет BOM, ноль, дубликаты и числа с запятой', () => {
    const data = profileCSV(bytes('\ufeffГруппа;Количество\n"А;Б";-1,5\nВ;0\nВ;2\nВ;2\nВ;\n'))
    expect(data.rows).toBe(5)
    expect(executeTableOperation(data, validateTableSemantics(data, []), {op:'sum',column:'c1'}).value).toBe(2.5)
  })
  it('не включает итоги и числовые идентификаторы в суммы', () => {
    const data = profileCSV(bytes('Артикул,Количество\n001,15\nИтого:,15'))
    const semantics = validateTableSemantics(data, [])
    expect(semantics[0].role).toBe('identifier')
    expect(executeTableOperation(data, semantics, {op:'sum',column:'c0'}).status).toBe('unsupported')
    expect(executeTableOperation(data, semantics, {op:'sum',column:'c1'})).toMatchObject({
      status:'ok', value:15, warnings:[expect.stringContaining('Итоговые строки исключены')],
      basis:expect.stringContaining('Исходные строки: 2.'),
    })
  })
  it('отвечает на основании расчёта по выбранной мере', async () => {
    const res = await handle(request(csv,'Сколько всего отправлений?'),'chat',async()=>({
      plan: { op: 'sum', column: 'c1' }, semantics: [{ column: 'c1', role: 'additive' }],
    }))
    expect(await res.json()).toMatchObject({ status: 'answer', text: expect.stringContaining('1 000') })
  })
  it('различает неизвестный ответ и ошибку AI', async () => {
    const req = () => request(csv,'Кто директор?')
    const missing = await handle(req(),'chat', async()=>({status:'no_information'}))
    expect(await missing.json()).toMatchObject({ status: 'no_information', text: NO_INFORMATION })
    const unsupported = await handle(req(),'chat', async()=>({status:'unsupported'}))
    expect(await unsupported.json()).toMatchObject({ status: 'unsupported', text: expect.not.stringContaining(NO_INFORMATION) })
    const invented = await handle(req(),'chat', async()=>({plan:{op:'sum',column:'c99'}}))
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
