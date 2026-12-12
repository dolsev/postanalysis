import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { ReportError } from '../lib/contracts'
import { handle } from '../lib/http'
import { cloudflare, type Choose, type ModelUsage } from '../lib/provider'

it.skipIf(process.env.LIVE_FULL !== '1')('проверяет один небольшой CSV с двумя облачными вызовами максимум', async () => {
  process.loadEnvFile('.env.local')
  const form = new FormData()
  form.append('file', new Blob([readFileSync('tests/fixtures/acceptance-library.csv')]), 'acceptance-library.csv')
  type CloudCall = {role: string; usage?: ModelUsage}
  const calls: CloudCall[] = []
  const stages: string[] = []
  const startCloudCall = (role: string) => {
    if (calls.length >= 2) throw new ReportError('live_budget', 'Исчерпан лимит облачной проверки.', 503)
    const call: CloudCall = {role}
    calls.push(call)
    return call
  }
  const choose: Choose = async (instructions, data, options) => {
    const role = options?.format === 'text' ? 'analyst' : 'specialist'
    let call = startCloudCall(role)
    stages.push(role)
    return cloudflare(instructions, data, {
      ...options,
      onRetry: () => {
        call = startCloudCall(role)
        options?.onRetry?.()
      },
      onUsage: usage => {
        call.usage = usage
        options?.onUsage?.(usage)
      },
    })
  }
  const response = await handle(new Request('http://localhost/api/analyze', {method:'POST',body:form}), 'analyze', choose)
  const result = await response.json()
  // Output only the published result of this synthetic fixture and usage metadata.
  console.info(JSON.stringify({
    status:response.status, calls, stages, error:response.ok ? undefined : result.error,
    title:result.title, narrative:result.narrative, facts:result.facts?.length,
    charts:result.charts?.map((chart: { title: string; points: unknown[] }) => ({
      title:chart.title, points:chart.points.length,
    })),
  }))
  expect(response.status).toBe(200)
  expect(stages).toEqual(['analyst','specialist'])
  expect(result.facts.length).toBeGreaterThan(0)
  expect(result.charts.length).toBeGreaterThan(0)
}, 60_000)
