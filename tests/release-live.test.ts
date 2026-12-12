import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { ReportError, NO_INFORMATION, type ChatReply, type Dashboard } from '../lib/contracts'
import { handle } from '../lib/http'
import { cloudflare, type Choose } from '../lib/provider'
import { profileCSV } from '../lib/profile'
import { workbook } from '../lib/workbook'

const fixtures = {
  library: 'acceptance-library.csv',
  recycling: 'acceptance-recycling.xlsx',
  observatory: 'acceptance-observatory.txt',
}
const content = (name:string) => readFileSync('tests/fixtures/' + name)

it('проверяет независимые наборы финальной приёмки без вызова модели', async () => {
  const library = profileCSV(content(fixtures.library))
  expect(library.records.reduce((sum,row) => sum + Number(row[2]),0)).toBe(539)
  const book = await workbook(content(fixtures.recycling),'Сортировка')
  expect(book.data?.slice(1).map(row => [row[0], row[2], row[4]])).toEqual([
    ['Север','1200','80'],['Юг','1800','35'],['Запад','900','70'],['Восток','950','60'],
  ])
})

it.skipIf(process.env.LIVE_RELEASE !== '1')('проверяет Gemma перед публикацией в ограниченном бюджете', async () => {
  process.loadEnvFile('.env.local')
  const sampled = Array.from({length:360}, (_, i) => [
    new Date(Date.UTC(2025,0,i + 1)).toISOString().slice(0,10),
    'Зарядный пункт у парка', i === 173 ? 142 : 12 + i % 4,
    'Ежедневный итог по сессиям зарядки по данным сменного журнала',
  ].join(';'))
  const large = Buffer.from(['Дата;Станция;Количество сессий;Источник', ...sampled].join('\n'))
  expect(large.byteLength).toBeGreaterThan(32_768)
  const totals = {calls:0,inputTokens:0,outputTokens:0,estimatedNeurons:0}
  const countCloudCall = () => {
    if (totals.calls >= 10 || totals.estimatedNeurons >= 420)
      throw new ReportError('live_budget','Лимит живой приёмки достигнут.',503)
    totals.calls++
  }

  async function send(name:string, bytes:Buffer, options: {sheet?:string; question?:string; context?:string} = {}) {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(bytes)]), name)
    if (options.sheet) form.append('sheet',options.sheet)
    if (options.question) form.append('question',options.question)
    if (options.context) form.append('reportContext',options.context)
    let stages = 0
    const callsBefore = totals.calls
    let mode: unknown
    const choose: Choose = async (instructions,data,requestOptions) => {
      countCloudCall()
      stages++
      if (data && typeof data === 'object' && 'mode' in data) mode = data.mode
      return cloudflare(instructions, data, {
        ...requestOptions,
        onRetry: () => {
          countCloudCall()
          requestOptions?.onRetry?.()
        },
        onUsage: usage => {
          totals.inputTokens += usage.inputTokens
          totals.outputTokens += usage.outputTokens
          totals.estimatedNeurons += usage.estimatedNeurons
          requestOptions?.onUsage?.(usage)
        },
      })
    }
    const response = await handle(new Request('http://localhost/api',{method:'POST',body:form}),options.question ? 'chat' : 'analyze',choose)
    const result = await response.json() as Partial<Dashboard & ChatReply> & {code?:string}
    const charts = result.charts ?? (result.chart ? [result.chart] : [])
    console.info(JSON.stringify({
      report:name,status:response.status,code:result.code,mode,calls:totals.calls - callsBefore,stages,chat:!!options.question,
      hero:result.narrative,answer:result.text,answerStatus:result.status,answerBasis:!!result.basis,
      factValues:result.facts?.map(fact => fact.value),warningCount:result.warnings?.length,
      charts:charts.map(chart => ({title:chart.title,points:chart.points.length,
        preview:chart.points.slice(0,7).map(({label,value}) => ({label,value}))})),
    }))
    expect.soft(response.status).toBe(200)
    if (options.question) expect.soft(stages).toBe(1)
    else {
      expect.soft(stages).toBeGreaterThan(0)
      expect.soft(stages).toBeLessThanOrEqual(2)
    }
    return {result,mode,stages}
  }

  const name = 'acceptance-charging.csv'
  const charging = await send(name,large)
  expect.soft(charging.mode).toBe('SAMPLED_DATA')
  expect.soft(charging.stages).toBe(2)
  const library = await send(fixtures.library,content(fixtures.library))
  const recycling = await send(fixtures.recycling,content(fixtures.recycling),{sheet:'Сортировка'})
  const observatory = await send(fixtures.observatory,content(fixtures.observatory))
  expect.soft(library.mode).toBe('FULL_DATA')
  expect.soft(recycling.mode).toBe('FULL_DATA')
  for (const report of [charging,library,recycling,observatory]) expect.soft(report.result.facts?.length ?? 0).toBeGreaterThan(0)

  const visits = await send(fixtures.library,content(fixtures.library),{
    question:'Сколько всего посещений за все даты и филиалы?',context:library.result.reportContext,
  })
  expect.soft(visits.result).toMatchObject({status:'answer',text:expect.stringContaining('539'),basis:expect.any(String)})
  const unavailable = await send(fixtures.library,content(fixtures.library),{
    question:'Как зовут заведующего библиотекой?',context:library.result.reportContext,
  })
  expect.soft(unavailable.result).toMatchObject({status:'no_information',text:NO_INFORMATION,basis:null})
  const peak = await send(name,large,{question:'Какое максимальное количество сессий за один день?',context:charging.result.reportContext})
  expect.soft(peak.result).toMatchObject({status:'answer',text:expect.stringContaining('142'),basis:expect.any(String)})
  console.info(JSON.stringify({releaseLiveTotals:totals}))
  expect.soft(totals.estimatedNeurons).toBeLessThanOrEqual(500)
}, 180000)
