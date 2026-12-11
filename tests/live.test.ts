import { expect, it } from 'vitest'
import { handle } from '../lib/http'
import { readFileSync } from 'node:fs'
import { cloudflare } from '../lib/provider'

// Explicit opt-in; regular test runs do not consume the cloud quota.
it.skipIf(process.env.LIVE_AI !== '1')('проверяет живую модель на трёх форматах и расчёте', async () => {
  if (!process.env.SMOKE_URL) process.loadEnvFile('.env.local')
  async function send(name: string, content: BlobPart, sheet?: string, question?: string, reportContext?: string) {
    const form = new FormData()
    form.append('file', new Blob([content]), name)
    if (sheet) form.append('sheet', sheet)
    if (question) form.append('question', question)
    if (reportContext) form.append('reportContext', reportContext)
    const outputs: unknown[] = []
    const adapter: typeof cloudflare = async (instructions, data, options) => {
      const output = await cloudflare(instructions,data,options)
      outputs.push(output)
      return output
    }
    const action = question ? 'chat' : 'analyze'
    const response = process.env.SMOKE_URL
      ? await fetch(process.env.SMOKE_URL + '/api/' + action, {method:'POST',body:form,signal:AbortSignal.timeout(60000)})
      : await handle(new Request('http://localhost/api', { method:'POST',body:form }), action, adapter)
    const data = await response.json()
    // Only synthetic fixture results are printed here.
    const { reportContext: reportToken, chatContext: chatToken, ...result } = data
    console.info(name, sheet ?? '', question ?? '', response.status, JSON.stringify(result))
    if (response.status !== 200 || (question && !['answer', 'limited'].includes(result.status))
      || (name === 'finance.csv' && !question && !result.narrative?.includes('90%')))
      console.info('Synthetic fixture model outputs', JSON.stringify(outputs))
    expect(response.status).toBe(200)
    if (!process.env.SMOKE_URL) expect(outputs).toHaveLength(1)
    return data
  }
  if (process.env.LIVE_TEXT_ONLY !== '1') {
    const book = readFileSync('public/demo/regions.xlsx')
    expect((await send('report.xlsx',book,'Север')).facts[0].value).toBe(4)
    expect((await send('report.xlsx',book,'Юг')).facts[0].value).toBe(8)
    const csv = 'Регион;Расходы, руб.\nЮг;20\nСевер;60\nЮг;40\nСевер;80'
    expect((await send('report.csv',csv,undefined,'Какова сумма расходов на Юге?')).text).toContain('60')
    expect((await send('report.csv',csv,undefined,'Какова доля расходов Юга в общих расходах?')).text).toContain('30')

    const finance = 'Филиал;Валюта;План выручки;Фактическая выручка;Количество продаж;Средний чек\nА;RUB;1000;1200;12;100\nБ;RUB;3000;2400;4;600'
    const financeReport = await send('finance.csv', finance)
    expect.soft(financeReport.narrative).toContain('90%')
    expect.soft(financeReport.title).toContain('400')
    const weighted = await send('finance.csv', finance, undefined,
      'Какой общий средний чек по всем продажам, с учётом количества продаж?', financeReport.reportContext)
    expect.soft(weighted).toMatchObject({ status: 'answer', text: expect.stringContaining('225') })

    const logistics = 'Подразделение;Отправлено;В срок;SLA, %\nСевер;20;20;100\nЮг;80;60;75'
    const share = await send('quality.csv', logistics, undefined, 'Какова доля отправлений, доставленных в срок, среди всех отправлений?')
    expect(share).toMatchObject({ status: 'answer', text: expect.stringContaining('80%') })
  }
  if (process.env.LIVE_TABLE_ONLY === '1') return
  const prose = 'На Севере за январь обработано 20 заказов. На Юге за январь обработано 30 заказов. План на Западе за январь — 90 заказов.'
  const proseReport = await send('report.txt',prose)
  expect(proseReport.narrative).toBeTruthy()
  expect((await send('report.txt',prose,undefined,'Сколько заказов обработано за январь на Севере и Юге вместе?',proseReport.reportContext)).text).toContain('50')
  const multi = 'В понедельник обработано 1200 отправлений, во вторник — 1500, из которых 200 доставлены с опозданием. План на среду — 1800 отправлений.'
  const multiReport = await send('shift.txt', multi)
  expect(multiReport.narrative).toContain('1500')
  expect((await send('shift.txt', multi, undefined, 'Сколько отправлений обработано за понедельник и вторник вместе?', multiReport.reportContext)).text).toContain('2 700')
  expect((await send('shift.txt', multi, undefined, 'Какой процент вторничных отправлений доставлен с опозданием?', multiReport.reportContext)).text).toContain('13,33')
}, 180000)
