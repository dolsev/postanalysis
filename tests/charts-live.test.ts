import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { handle } from '../lib/http'
import { demos } from '../lib/demos'

it.skipIf(process.env.LIVE_CHARTS !== '1')('пять демо проходят реальный анализ, логистика даёт три разных графика', async () => {
  if (!process.env.SMOKE_URL) process.loadEnvFile('.env.local')
  for (const demo of demos) {
    const form = new FormData()
    form.append('file',new Blob([readFileSync('public/demo/'+demo.file)]),demo.file)
    if (demo.format === 'XLSX') form.append('sheet','Север')
    const response = process.env.SMOKE_URL
      ? await fetch(process.env.SMOKE_URL+'/api/analyze',{method:'POST',body:form,signal:AbortSignal.timeout(60000)})
      : await handle(new Request('http://localhost/api/analyze',{method:'POST',body:form}),'analyze')
    const data = await response.json()
    console.info(JSON.stringify({demo:demo.file,status:response.status,title:data.title,charts:data.charts?.map((c:{type:string})=>c.type),code:data.code}))
    expect(response.status).toBe(200)
    if (demo.file==='logistics.csv') {
      expect(data.charts).toHaveLength(3)
      expect(new Set(data.charts.map((c:{type:string})=>c.type)).size).toBe(3)
      expect(data.facts[0].value).toBe(1000)
    }
    if (demo.file==='branches.xlsx') expect(data.facts[0].value).toBe(160)
    if (demo.file==='edge-cases.csv') expect(data.facts[0].value).toBe(29.5)
  }
},180000)
