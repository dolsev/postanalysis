import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { handle } from '../lib/http'
import { cloudflare, type Choose } from '../lib/provider'
import { ReportError } from '../lib/contracts'
import { tableOperationSchema } from '../lib/calculation'
import { workbook } from '../lib/workbook'

type Check = { name:string; content:BlobPart; sheet?:string; stages:number; question?:string }
const run = process.env.LIVE_ANALYST
it.skipIf(run !== '1' && run !== 'small')('проверяет отчёты на реальной Gemma 4 26B', async () => {
  process.loadEnvFile('.env.local')
  const folder = process.env.ANALYST_ACCEPTANCE_DIR
  const checks: Check[] = []
  if (folder) {
    const workbookName = 'test_resource_imbalance.xlsx'
    const book = readFileSync(join(folder, workbookName))
    const { sheets } = await workbook(book)
    checks.push(
      {name:'test_margin_anomaly.csv',content:readFileSync(join(folder, 'test_margin_anomaly.csv')),stages:1},
      {name:workbookName,content:book,sheet:sheets[0],stages:1},
    )
  }
  if (run === 'small') {
    const water = [
      'Дата;Зона водоснабжения;Объём подачи, м³;Потери, м³;Доля потерь, %',
      '2026-03-03;Верхняя;1000;40;4', '2026-03-03;Нижняя;1200;60;5',
      '2026-03-04;Верхняя;1000;50;5', '2026-03-04;Нижняя;1200;60;5',
      '2026-03-05;Верхняя;1000;160;16', '2026-03-05;Нижняя;1200;60;5',
    ].join('\n')
    checks.push({name:'water-network.csv',content:water,stages:1})
  } else {
    const days = Array.from({length:300}, (_, i) => {
      const date = new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10)
      return [date, 'Участок А', i === 149 ? 918 : 80 + i % 4, 'Синтетический контроль измерения стабильной партии'].join(';')
    })
    const csv = ['Дата;Участок;Количество проб;Комментарий', ...days].join('\n')
    checks.push({name:'lab.csv',content:csv,stages:2})
    checks.push({name:'lab.csv',content:csv,stages:1,question:'В какой день количество проб было максимальным?'})
  }
  const totals = {calls:0,inputTokens:0,outputTokens:0,estimatedNeurons:0}
  const countCloudCall = () => {
    if (run === 'small' && (totals.calls >= 7 || totals.estimatedNeurons >= 420))
      throw new ReportError('live_budget', 'Остановлена живая проверка по лимиту теста.', 503)
    totals.calls++
  }
  async function send({name,content,sheet,question}: Check, reportContext?: string) {
    const form = new FormData()
    form.append('file', new Blob([content]), name)
    if (sheet) form.append('sheet', sheet)
    if (question) {
      form.append('question', question)
      if (reportContext) form.append('reportContext', reportContext)
    }
    let stages = 0
    const callsBefore = totals.calls
    const outputs: unknown[] = []
    const adapter: Choose = async (instructions,data,options) => {
      countCloudCall()
      stages++
      const output = await cloudflare(instructions, data, {
        ...options,
        onRetry: () => {
          countCloudCall()
          options?.onRetry?.()
        },
        onUsage: usage => {
          totals.inputTokens += usage.inputTokens
          totals.outputTokens += usage.outputTokens
          totals.estimatedNeurons += usage.estimatedNeurons
          options?.onUsage?.(usage)
        },
      })
      outputs.push(output)
      return output
    }
    const response = await handle(new Request('http://localhost/api', {method:'POST',body:form}), question ? 'chat' : 'analyze', adapter)
    const result = await response.json()
    // Print dashboard summaries only for the synthetic fixtures in this opt-in run.
    console.info(JSON.stringify({fixture:name, question:!!question, status:response.status, code:result.code, calls:totals.calls - callsBefore, stages,
      hero:result.narrative, answer:result.text, chartCount:result.charts?.length, facts:result.facts?.map((fact: {value:number}) => fact.value)}))
    if (response.status !== 200 || process.env.LIVE_ANALYST_DIAGNOSTICS === '1') console.info(JSON.stringify({outputShapes:outputs.map(shape)}))
    if (process.env.LIVE_ANALYST_DIAGNOSTICS === '1') console.info(JSON.stringify({planStructure:outputs.map(planStructure)}))
    expect.soft(response.status).toBe(200)
    return {result,stages,ok:response.ok}
  }
  const successes = new Map<string,{check:Check; context?:string}>()
  let reportContext: string | undefined
  for (const check of checks) {
    const {name,sheet,stages:expectedStages,question} = check
    if (process.env.ANALYST_ACCEPTANCE_FILE && process.env.ANALYST_ACCEPTANCE_FILE !== name) continue
    const {result,stages,ok} = await send(check, reportContext)
    reportContext = result.reportContext
    if (expectedStages === 1 && !question) expect.soft(stages).toBeLessThanOrEqual(2)
    else expect.soft(stages).toBe(expectedStages)
    if (question) expect.soft(result.text ?? '').toContain('918')
    else {
      expect.soft(result.facts?.length ?? 0).toBeGreaterThan(0)
      if (ok && result.facts?.length) successes.set(name,{check,context:reportContext})
      if (!sheet && name === 'lab.csv') expect.soft(result.narrative ?? '').toContain('918')
    }
  }
  if (run === 'small' && (!process.env.ANALYST_ACCEPTANCE_FILE || process.env.ANALYST_ACCEPTANCE_FILE === 'water-network.csv')) {
    const questions = [
      ['water-network.csv','Какое максимальное значение доли потерь воды?','16%'],
      ['test_margin_anomaly.csv','Какое максимальное значение маржи в отчёте?','70%'],
      ['test_resource_imbalance.xlsx','Какова сумма затрат отдела Поддержка Legacy?','4 500 000'],
    ]
    const chosen = questions.find(([name]) => successes.has(name))
    expect.soft(chosen).toBeDefined()
    if (chosen) {
      const [name,question,expected] = chosen
      const report = successes.get(name)!
      const {result,stages} = await send({...report.check,stages:1,question},report.context)
      expect.soft(stages).toBe(1)
      expect.soft(result.text ?? '').toContain(expected)
      expect.soft(result.basis).toBeTruthy()
    }
    expect.soft(totals.estimatedNeurons).toBeLessThanOrEqual(500)
  }
  console.info(JSON.stringify({liveTotals:totals}))
}, 180000)

function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shape)
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shape(item)]))
  return value === null ? null : typeof value
}

function planStructure(value: unknown) {
  if (!value || typeof value !== 'object') return undefined
  const id = (input: unknown) => typeof input === 'string' && /^c\d{1,2}$/.test(input) ? input : undefined
  const key = (input: unknown) => input && typeof input === 'object' && 'plan' in input && Number.isInteger(input.plan) ? input.plan : undefined
  const operations = 'plans' in value && Array.isArray(value.plans) ? value.plans.slice(0,8) : 'plan' in value ? [value.plan] : []
  const plans = operations.map(plan => {
    const op = tableOperationSchema.shape.op.safeParse(plan?.op)
    return {op:op.success ? op.data : 'invalid',column:id(plan?.column),denominator:id(plan?.denominator),groupBy:id(plan?.groupBy)}
  })
  const claims = 'claims' in value && Array.isArray(value.claims) ? value.claims.slice(0,2).map(claim => ({left:key(claim?.left),right:key(claim?.right)})) : undefined
  return {plans,claims}
}
