import { handle } from '../../../lib/http'
export const runtime = 'nodejs'
export const maxDuration = 60
export const POST = (request: Request) => handle(request, 'analyze')
