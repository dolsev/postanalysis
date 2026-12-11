import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { handle } from '../lib/http'
import { demos } from '../lib/demos'
import { cloudflare } from '../lib/provider'

it.skipIf(process.env.LIVE_CHARTS !== '1')('пять демо проходят реальный семантический анализ', async () => {
  if (!process.env.SMOKE_URL) process.loadEnvFile('.env.local')
  for (const demo of demos) {
    const form = new FormData()
    form.append('file',new Blob([readFileSync('public/demo/'+demo.file)]),demo.file)
    if (demo.format === 'XLSX') form.append('sheet','Север')
    let syntheticOutput: unknown
    const response = process.env.SMOKE_URL
      ? await fetch(process.env.SMOKE_URL+'/api/analyze',{method:'POST',body:form,signal:AbortSignal.timeout(60000)})
      : await handle(new Request('http://localhost/api/analyze',{method:'POST',body:form}),'analyze', async (instructions,data,options) => {
        syntheticOutput = await cloudflare(instructions,data,options)
        return syntheticOutput
      })
    const data = await response.json()
    console.info(JSON.stringify({demo:demo.file,status:response.status,title:data.title,charts:data.charts?.map((c:{type:string})=>c.type),code:data.code}))
    if (response.status !== 200 && syntheticOutput) console.info('Synthetic fixture model output', JSON.stringify(syntheticOutput))
    expect(response.status).toBe(200)
    const represents = (total: number) => data.facts.some((fact: { value?: number }) => fact.value === total)
      || data.charts.some((chart: { points: { value: number }[] }) => chart.points.reduce((sum, point) => sum + point.value, 0) === total)
    if (demo.file==='logistics.csv') {
      expect(data.charts.length).toBeGreaterThan(0)
      expect(data.charts.length).toBeLessThanOrEqual(3)
      expect(represents(1000)).toBe(true)
    }
    if (demo.file==='branches.xlsx') expect(represents(160)).toBe(true)
    if (demo.file==='expenses.csv') expect(represents(200)).toBe(true)
    if (demo.file==='edge-cases.csv') expect(represents(29.5)).toBe(true)
  }
},180000)
