import { createHmac } from 'node:crypto'
import { isIP, SocketAddress } from 'node:net'

// D1 executes the two checks and the insert as a single atomic write.
const consume = `
  INSERT INTO ai_api_requests (ip_key, occurred_at)
  SELECT ?1, unixepoch()
  WHERE (SELECT count(*) FROM ai_api_requests WHERE ip_key = ?1 AND occurred_at > unixepoch() - 60) < ?2
    AND (SELECT count(*) FROM ai_api_requests WHERE ip_key = ?1 AND occurred_at > unixepoch() - 600) < ?3
  RETURNING 1 AS accepted
`

function normalizeIp(value: string) {
  const ip = value.trim()
  if (isIP(ip) === 4) return ip
  if (isIP(ip) !== 6 || ip.includes('%')) return undefined
  return new SocketAddress({ address: ip, family: 'ipv6' }).address.replace(/^::ffff:(?=\d+\.)/, '')
}

export async function aiRateLimit(request: Request) {
  const database = process.env.AI_RATE_LIMIT_D1_DATABASE_ID
  const token = process.env.AI_RATE_LIMIT_D1_API_TOKEN
  if (!database && !token) return // Deployments with only Vercel WAF use its existing distributed limit.

  const account = process.env.CLOUDFLARE_ACCOUNT_ID
  const secret = process.env.REPORT_CONTEXT_SECRET
  const ip = process.env.VERCEL === '1' ? normalizeIp(request.headers.get('x-vercel-forwarded-for') ?? '') : undefined
  const unavailable = () => Response.json({
    code: 'rate_limit_unavailable',
    message: 'Защита API временно недоступна. Попробуйте позже.',
  }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  if (!token || !account || !/^[\da-f]{32}$/i.test(account) || !secret || !ip ||
      !database || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(database)) return unavailable()

  const trusted = (process.env.AI_TRUSTED_IPS ?? '').split(',').some(entry => normalizeIp(entry) === ip)
  const key = createHmac('sha256', secret).update('ai-rate-limit:v1:').update(ip).digest('hex')
  try {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${database}/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql: consume, params: [key, trusted ? 30 : 5, trusted ? 100 : 20] }),
      cache: 'no-store',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(2500)]),
    })
    if (!response.ok) return unavailable()
    const data = await response.json()
    const result = Array.isArray(data?.result) && data.result[0]
    if (data?.success !== true || result?.success !== true || !Array.isArray(result.results)) return unavailable()
    if (result.results[0]?.accepted === 1) return
    if (result.results.length !== 0) return unavailable()
    return Response.json({
      code: 'rate_limit',
      message: 'Слишком много запросов. Попробуйте позже.',
    }, { status: 429, headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return unavailable()
  }
}
