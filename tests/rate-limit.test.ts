import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { POST as analyze } from '../app/api/analyze/route'
import { POST as chat } from '../app/api/chat/route'

const schema = readFileSync(new URL('../ops/ai-rate-limit.sql', import.meta.url), 'utf8')
const epoch = 1_800_000_000
let db: DatabaseSync | undefined

afterEach(() => {
  db?.close()
  db = undefined
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function configure() {
  vi.stubEnv('VERCEL', '1')
  vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'a'.repeat(32))
  vi.stubEnv('REPORT_CONTEXT_SECRET', 'local-test-key')
  vi.stubEnv('AI_RATE_LIMIT_D1_DATABASE_ID', 'b0000000-0000-0000-0000-000000000000')
  vi.stubEnv('AI_RATE_LIMIT_D1_API_TOKEN', 'local-test-token')
  vi.stubEnv('AI_TRUSTED_IPS', '2001:0db8:0::2, 192.0.2.2, 198.51.100.0/24')
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const database = new DatabaseSync(':memory:')
  db = database
  let time = epoch
  database.function('unixepoch', () => time)
  database.exec(schema)
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const { sql, params: [key, minute, tenMinutes] } = JSON.parse(String(init.body))
    const results = database.prepare(sql).all({ 1: key, 2: minute, 3: tenMinutes })
    return Response.json({ success: true, result: [{ success: true, results }] })
  })
  vi.stubGlobal('fetch', fetch)
  return { database, fetch, setTime: (seconds: number) => { time = epoch + seconds } }
}

function send(index: number, ip = '192.0.2.1') {
  const route = index % 2 ? chat : analyze
  return route(new Request('https://example.test/api/' + (index % 2 ? 'chat' : 'analyze'), {
    method: 'POST',
    headers: {
      'x-vercel-forwarded-for': ip,
      'x-forwarded-for': '192.0.2.2',
      'cf-connecting-ip': '192.0.2.2',
    },
  }))
}

it.each([
  ['192.0.2.1', 5, 20],
  ['::ffff:192.0.2.2', 30, 100],
  ['2001:db8::2', 30, 100],
  ['198.51.100.4', 5, 20],
] as const)('shares sliding windows across both routes for %s', async (ip, minute, tenMinutes) => {
  const { database, fetch, setTime } = configure()
  let accepted = 0
  while (accepted < tenMinutes) {
    setTime(Math.floor(accepted / minute) * 60)
    const count = Math.min(minute, tenMinutes - accepted)
    const batch = await Promise.all(Array.from({ length: count }, (_, i) => send(i, ip)))
    expect(batch.every(response => response.status === 415)).toBe(true)
    accepted += count
    const rejected = await send(1, ip)
    expect(rejected.status).toBe(429)
    expect(await rejected.json()).toMatchObject({ code: 'rate_limit' })
  }
  setTime(599)
  expect((await send(0, ip)).status).toBe(429)
  setTime(600)
  expect((await send(1, ip)).status).toBe(415)
  expect(database.prepare('SELECT count(*) AS total FROM ai_api_requests WHERE occurred_at = ?').get(epoch)?.total).toBe(0)
  expect(fetch.mock.calls[0][1].body).not.toContain(ip)
})

it('fails closed on absent trusted ingress, invalid IP headers and storage errors', async () => {
  const { fetch } = configure()
  expect((await send(0, '192.0.2.1, 192.0.2.2')).status).toBe(503)
  vi.stubEnv('VERCEL', '')
  expect((await send(1)).status).toBe(503)
  expect(fetch).not.toHaveBeenCalled()
  vi.stubEnv('VERCEL', '1')
  fetch.mockResolvedValueOnce(Response.json({ success: false }, { status: 403 }))
  expect((await send(0)).status).toBe(503)
})
