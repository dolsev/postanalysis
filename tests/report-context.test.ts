import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { handle } from '../lib/http'
import { readContext, reportBinding, signContext } from '../lib/report-context'

const source = 'Склад;Отправления\nА;12\nБ;18'
const binding = reportBinding(Buffer.from(source), 'xlsx', 'Март')
const schema = z.object({ columns: z.array(z.string()) }).strict()
const value = { columns: ['c1'] }

beforeEach(() => vi.stubEnv('REPORT_CONTEXT_SECRET', 'synthetic-context-test-key-at-least-32-bytes'))
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers() })

it('проверяет подпись, назначение, формат, содержимое и лист', () => {
  const token = signContext(value, 'table-report', binding)!
  expect(readContext(token, 'table-report', binding, schema)).toEqual(value)
  const tampered = `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`
  expect(readContext(tampered, 'table-report', binding, schema)).toBeUndefined()
  expect(readContext(token, 'table-chat', binding, schema)).toBeUndefined()
  expect(readContext(token, 'table-report', reportBinding(Buffer.from(source), 'xlsx', 'Апрель'), schema)).toBeUndefined()
  expect(readContext(token, 'table-report', reportBinding(Buffer.from(source), 'csv'), schema)).toBeUndefined()
  expect(readContext(token, 'table-report', reportBinding(Buffer.from(source + '\nВ;14'), 'xlsx', 'Март'), schema)).toBeUndefined()
  expect(readContext(token, 'table-report', binding, z.object({ other: z.number() }))).toBeUndefined()
})

it('обрабатывает истечение срока, отсутствие ключа и слишком длинное значение', () => {
  vi.useFakeTimers()
  const token = signContext(value, 'table-report', binding)!
  vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000)
  expect(readContext(token, 'table-report', binding, schema)).toBeUndefined()
  expect(signContext({ text: 'a'.repeat(20_000) }, 'table-report', binding)).toBeUndefined()
  vi.stubEnv('REPORT_CONTEXT_SECRET', '')
  expect(signContext(value, 'table-report', binding)).toBeUndefined()
})

function upload(data: string, extra: Record<string, string> = {}, name = 'shipments.csv') {
  const form = new FormData()
  form.append('file', new File([data], name))
  for (const [key, value] of Object.entries(extra)) form.append(key, value)
  return new Request('http://localhost/api', { method: 'POST', body: form })
}

it('повторно использует семантику при чате без второго вызова', async () => {
  const choose = vi.fn(async (_prompt: string, data: unknown) => {
    expect(data).toMatchObject({ userContext: 'Отчёт по складам' })
    return { domain: 'logistics', semantics: [{ column: 'c1', role: 'additive' }],
      plans: [{ op: 'sum', column: 'c1' }], claims: [{ plan: 0 }] }
  })
  const analyzed = await handle(upload(source, { context: 'Отчёт по складам' }), 'analyze', choose)
  expect(analyzed.status).toBe(200)
  const dashboard = await analyzed.json()
  expect(dashboard.reportContext).toEqual(expect.any(String))
  expect(dashboard).not.toHaveProperty('semantics')
  const ask = vi.fn(async (_prompt: string, data: unknown) => {
    expect(data).toMatchObject({ domain: 'logistics', semantics: expect.arrayContaining([expect.objectContaining({ column: 'c1', role: 'additive' })]) })
    return { plan: { op: 'sum', column: 'c1' } }
  })
  const reply = await handle(upload(source, { question: 'Сколько всего?', reportContext: dashboard.reportContext }), 'chat', ask)
  expect(await reply.json()).toMatchObject({ status: 'answer', text: expect.stringContaining('30'), chatContext: expect.any(String) })
  expect(choose).toHaveBeenCalledTimes(2)
  expect(ask).toHaveBeenCalledTimes(1)
})

it('передаёт в TXT-чат подписанные упоминания, включая часть и целое', async () => {
  const text = 'В понедельник обработано 1200 отправлений, во вторник — 1500, из которых 200 доставлены с опозданием.'
  const quantity = { semantics: 'amount', modality: 'actual' }
  const response = await handle(upload(text, {}, 'shift.txt'), 'analyze', async () => ({
    quoteIds: ['s0'], observations: [
      { ...quantity, id: 'n0', metric: 'обработано', unit: 'отправлений', period: 'В понедельник' },
      { ...quantity, id: 'n1', inheritFrom: 'n0', period: 'во вторник' },
      { ...quantity, id: 'n2', metric: 'доставлены с опозданием', subsetOf: 'n1' },
    ],
  }))
  expect(response.status).toBe(200)
  const dashboard = await response.json()
  expect(dashboard).not.toHaveProperty('textContext')
  const choose = vi.fn(async (_prompt: string, data: unknown) => {
    expect(data).toMatchObject({ observations: expect.arrayContaining([expect.objectContaining({ id: 'n2', subsetOf: 'n1' })]) })
    return { reply: { kind: 'share', partId: 'n2' } }
  })
  const chat = await handle(upload(text, {
    question: 'Какой процент вторничных отправлений опоздал?', reportContext: dashboard.reportContext,
  }, 'shift.txt'), 'chat', choose)
  expect(await chat.json()).toMatchObject({ status: 'answer', text: expect.stringContaining('13,33'), basis: expect.stringContaining(text) })
  expect(choose).toHaveBeenCalledTimes(1)
})
