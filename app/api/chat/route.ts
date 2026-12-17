import { handle } from '../../../lib/http'
export const runtime = 'nodejs'
export const maxDuration = 30
export const POST = (request: Request) => handle(request, 'chat')
