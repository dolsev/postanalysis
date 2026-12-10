import { handle } from '../../../lib/http'
export const runtime = 'nodejs'
export const POST = (request: Request) => handle(request, 'analyze')
