import { handle } from '../../../lib/http'
import { aiRateLimit } from '../../../lib/rate-limit'
export const runtime = 'nodejs'
export const maxDuration = 30
export const POST = async (request: Request) => await aiRateLimit(request) ?? handle(request, 'chat')
