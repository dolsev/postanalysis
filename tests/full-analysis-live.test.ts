import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { handle } from '../lib/http'
import { cloudflare, type Choose, type ModelUsage } from '../lib/provider'

it.skipIf(process.env.LIVE_FULL !== '1')('проверяет один небольшой CSV с двумя облачными вызовами максимум', async () => {
  process.loadEnvFile('.env.local')
  const form = new FormData()
  form.append('file', new Blob([readFileSync('tests/fixtures/acceptance-library.csv')]), 'acceptance-library.csv')
  const calls: {role: string; usage?: ModelUsage}[] = []
  const choose: Choose = async (instructions, data, options) => {
    if (calls.length >= 2) throw new Error('Исчерпан лимит облачной проверки')
    const call: (typeof calls)[number] = {role: options?.format === 'text' ? 'analyst' : 'specialist'}
    calls.push(call)
    return cloudflare(instructions, data, {...options,onUsage:usage => {
      call.usage = usage
      options?.onUsage?.(usage)
    }})
  }
  const response = await handle(new Request('http://localhost/api/analyze', {method:'POST',body:form}), 'analyze', choose)
  const result = await response.json()
  // Output only the published result of this synthetic fixture and usage metadata.
  console.info(JSON.stringify({
    status:response.status, calls, error:response.ok ? undefined : result.error,
    title:result.title, narrative:result.narrative, facts:result.facts?.length,
    charts:result.charts?.map((chart: { title: string; points: unknown[] }) => ({
      title:chart.title, points:chart.points.length,
    })),
  }))
  expect(response.status).toBe(200)
  expect(calls.map(call => call.role)).toEqual(['analyst','specialist'])
  expect(result.facts.length).toBeGreaterThan(0)
  expect(result.charts.length).toBeGreaterThan(0)
}, 60_000)
