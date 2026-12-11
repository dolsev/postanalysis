import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

const VERSION = 1
const MAX_LENGTH = 16_384
const LIFETIME_MS = 2 * 60 * 60 * 1000
const envelope = z.object({ version: z.literal(VERSION), expires: z.number().int(), value: z.unknown() }).strict()
type Purpose = 'table-report' | 'text-report' | 'table-chat' | 'text-chat'

export function reportBinding(bytes: Uint8Array, format: string, sheet?: string) {
  return createHash('sha256').update(JSON.stringify([format, sheet ?? null])).update('\0').update(bytes).digest('base64url')
}

function signature(secret: string, purpose: Purpose, binding: string, encoded: string) {
  return createHmac('sha256', secret).update(`svodka:${purpose}:${binding}:${encoded}`).digest('base64url')
}

export function signContext(value: unknown, purpose: Purpose, binding: string) {
  const secret = process.env.REPORT_CONTEXT_SECRET
  if (!secret || secret.length < 32 || value === undefined) return undefined
  const encoded = Buffer.from(JSON.stringify({ version: VERSION, expires: Date.now() + LIFETIME_MS, value })).toString('base64url')
  const token = `${encoded}.${signature(secret, purpose, binding, encoded)}`
  return token.length <= MAX_LENGTH ? token : undefined
}

export function readContext<T>(input: FormDataEntryValue | null, purpose: Purpose, binding: string, schema: z.ZodType<T>): T | undefined {
  const secret = process.env.REPORT_CONTEXT_SECRET
  if (!secret || secret.length < 32 || typeof input !== 'string' || input.length > MAX_LENGTH) return undefined
  const [encoded, supplied, extra] = input.split('.')
  if (extra !== undefined || !/^[\w-]+$/.test(encoded) || !supplied || !/^[\w-]{43}$/.test(supplied)) return undefined
  const expected = signature(secret, purpose, binding, encoded)
  if (!timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) return undefined
  try {
    const parsed = envelope.safeParse(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')))
    if (!parsed.success || parsed.data.expires <= Date.now()) return undefined
    const value = schema.safeParse(parsed.data.value)
    if (value.success) return value.data
  } catch { /* An unreadable context is treated as absent. */ }
  return undefined
}
