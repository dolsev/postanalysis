import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { handle } from '../lib/http'
import { cloudflare, type Choose } from '../lib/provider'
import { workbook } from '../lib/workbook'

const run = process.env.LIVE_ANALYST
it.skipIf(run !== '1' && run !== 'small')('проверяет отчёты на реальной Gemma 4 26B', async () => {
  process.loadEnvFile('.env.local')
  const folder = process.env.ANALYST_ACCEPTANCE_DIR
  const checks: { name: string; content: BlobPart; sheet?: string; calls: number; question?: string }[] = []
  if (folder) {
    const workbookName = 'test_resource_imbalance.xlsx'
    const book = readFileSync(join(folder, workbookName))
    const { sheets } = await workbook(book)
    checks.push(
      {name:'test_margin_anomaly.csv',content:readFileSync(join(folder, 'test_margin_anomaly.csv')),calls:1},
      {name:workbookName,content:book,sheet:sheets[0],calls:1},
    )
  }
  if (run === 'small') {
    const water = [
      'Дата;Зона водоснабжения;Объём подачи, м³;Потери, м³;Доля потерь, %',
      '2026-03-03;Верхняя;1000;40;4', '2026-03-03;Нижняя;1200;60;5',
      '2026-03-04;Верхняя;1000;50;5', '2026-03-04;Нижняя;1200;60;5',
      '2026-03-05;Верхняя;1000;160;16', '2026-03-05;Нижняя;1200;60;5',
    ].join('\n')
    checks.push({name:'water-network.csv',content:water,calls:1})
  } else {
    const days = Array.from({length:300}, (_, i) => {
      const date = new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10)
      return [date, 'Участок А', i === 149 ? 918 : 80 + i % 4, 'Синтетический контроль измерения стабильной партии'].join(';')
    })
    const csv = ['Дата;Участок;Количество проб;Комментарий', ...days].join('\n')
    checks.push({name:'lab.csv',content:csv,calls:2})
    checks.push({name:'lab.csv',content:csv,calls:1,question:'В какой день количество проб было максимальным?'})
  }
  let reportContext: string | undefined
  for (const {name, content, sheet, calls, question} of checks) {
    if (process.env.ANALYST_ACCEPTANCE_FILE && process.env.ANALYST_ACCEPTANCE_FILE !== name) continue
    const form = new FormData()
    form.append('file', new Blob([content]), name)
    if (sheet) form.append('sheet', sheet)
    if (question) {
      form.append('question', question)
      if (reportContext) form.append('reportContext', reportContext)
    }
    let attempts = 0
    const outputs: unknown[] = []
    const adapter: Choose = async (instructions,data,options) => {
      attempts++
      const output = await cloudflare(instructions,data,options)
      outputs.push(output)
      return output
    }
    const response = await handle(new Request('http://localhost/api', {method:'POST',body:form}), question ? 'chat' : 'analyze', adapter)
    const result = await response.json()
    reportContext = result.reportContext
    // Print dashboard summaries only for the synthetic fixtures in this opt-in run.
    console.info(JSON.stringify({fixture:name, question:!!question, status:response.status, code:result.code, calls:attempts,
      hero:result.narrative, answer:result.text, chartCount:result.charts?.length, facts:result.facts?.map((fact: {value:number}) => fact.value)}))
    if (response.status !== 200 || process.env.LIVE_ANALYST_DIAGNOSTICS === '1') console.info(JSON.stringify({outputShapes:outputs.map(shape)}))
    expect.soft(response.status).toBe(200)
    if (calls === 1 && !question) expect.soft(attempts).toBeLessThanOrEqual(2)
    else expect.soft(attempts).toBe(calls)
    if (question) expect.soft(result.text ?? '').toContain('918')
    else {
      expect.soft(result.facts?.length ?? 0).toBeGreaterThan(0)
      if (!sheet && name === 'lab.csv') expect.soft(result.narrative ?? '').toContain('918')
    }
  }
}, 180000)

function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shape)
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shape(item)]))
  return value === null ? null : typeof value
}
