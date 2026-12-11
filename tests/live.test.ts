import { expect, it } from 'vitest'
import { handle } from '../lib/http'
import { readFileSync } from 'node:fs'
import { cloudflare } from '../lib/provider'

// Explicit opt-in; regular test runs do not consume the cloud quota.
it.skipIf(process.env.LIVE_AI !== '1')('проверяет живую модель на трёх форматах и расчёте', async () => {
  if (!process.env.SMOKE_URL) process.loadEnvFile('.env.local')
  async function send(name: string, content: BlobPart, sheet?: string, question?: string) {
    const form = new FormData()
    form.append('file', new Blob([content]), name)
    if (sheet) form.append('sheet', sheet)
    if (question) form.append('question', question)
    const outputs: unknown[] = []
    const adapter = async (instructions: string, data: unknown) => {
      const output = await cloudflare(instructions,data)
      outputs.push(output)
      return output
    }
    const action = question ? 'chat' : 'analyze'
    const response = process.env.SMOKE_URL
      ? await fetch(process.env.SMOKE_URL + '/api/' + action, {method:'POST',body:form,signal:AbortSignal.timeout(60000)})
      : await handle(new Request('http://localhost/api', { method:'POST',body:form }), action, adapter)
    const data = await response.json()
    // Only synthetic fixture results are printed here.
    console.info(name, sheet ?? '', question ?? '', response.status, JSON.stringify(data))
    if (response.status !== 200) console.info('Synthetic fixture model outputs', JSON.stringify(outputs))
    expect(response.status).toBe(200)
    return data
  }
  if (process.env.LIVE_TEXT_ONLY !== '1') {
  const book = readFileSync('public/demo/regions.xlsx')
  expect((await send('report.xlsx',book,'Север')).facts[0].value).toBe(4)
  expect((await send('report.xlsx',book,'Юг')).facts[0].value).toBe(8)
  const csv = 'Регион;Расходы, руб.\nЮг;20\nСевер;60\nЮг;40\nСевер;80'
  expect((await send('report.csv',csv,undefined,'Какова сумма расходов на Юге?')).text).toContain('60')
  expect((await send('report.csv',csv,undefined,'Какова доля расходов Юга в общих расходах?')).text).toContain('30')
  }
  const prose = 'На Севере за январь обработано 20 заказов. На Юге за январь обработано 30 заказов. План на Западе за январь — 90 заказов.'
  expect((await send('report.txt',prose)).narrative).toBeTruthy()
  expect((await send('report.txt',prose,undefined,'Сколько заказов обработано за январь на Севере и Юге вместе?')).text).toContain('50')
}, 180000)
