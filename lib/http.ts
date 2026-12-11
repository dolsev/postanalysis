import { analyze, answer } from './analysis'
import { BODY_LIMIT, FILE_LIMIT, HISTORY_LIMIT, QUESTION_LIMIT, TEXT_LIMIT, ReportError } from './contracts'
import { z } from 'zod'
import { workbook } from './workbook'
import { textReport } from './text'
import { profileCSV, profileTable } from './profile'
import { cloudflare, type Choose } from './provider'

async function readForm(req: Request) {
  const type = req.headers.get('content-type') ?? ''
  if (!type.toLowerCase().startsWith('multipart/form-data')) throw new ReportError('format', 'Отправьте CSV через форму загрузки.', 415)
  const large = () => new ReportError('size', 'Размер запроса превышает лимит.', 413)
  if (Number(req.headers.get('content-length')) > BODY_LIMIT) throw large()
  const reader = req.body?.getReader()
  if (!reader) throw new ReportError('empty', 'Выберите файл.')
  const chunks: Buffer[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > BODY_LIMIT) { await reader.cancel(); throw large() }
      chunks.push(Buffer.from(value))
    }
  } finally { reader.releaseLock() }
  try { return await new Response(new Uint8Array(Buffer.concat(chunks)), { headers: { 'content-type': type } }).formData() }
  catch { throw new ReportError('form', 'Не удалось прочитать форму загрузки.') }
}

export async function handle(req: Request, action: 'analyze' | 'chat', choose: Choose = cloudflare) {
  const id = crypto.randomUUID()
  const start = performance.now()
  let parseMs = 0
  let size = 0
  const headers = { 'Cache-Control': 'no-store', 'X-Request-ID': id }
  let code = 'ok'
  try {
    const form = await readForm(req)
    const source = form.get('file')
    if (!source || typeof source === 'string' || !/\.(csv|xlsx|txt)$/i.test(source.name))
      throw new ReportError('format', 'Выберите CSV, XLSX или вставьте текст.', 415)
    size = source.size
    if (size > FILE_LIMIT) throw new ReportError('size', 'Размер файла превышает 1 МБ.', 413)
    const q = form.get('question')
    if (action === 'chat' && (typeof q !== 'string' || !q.trim() || q.length > QUESTION_LIMIT))
      throw new ReportError('question', 'Введите вопрос длиной до 500 символов.')
    let history: string[] = []
    if (form.has('history')) {
      try {
        history = z.array(z.string().min(1).max(QUESTION_LIMIT)).max(HISTORY_LIMIT).parse(JSON.parse(String(form.get('history'))))
      } catch { throw new ReportError('history', 'История вопросов превышает допустимый размер или повреждена.') }
    }
    const before = performance.now()
    const bytes = Buffer.from(await source.arrayBuffer())
    if (/\.txt$/i.test(source.name)) {
      let text: string
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
      catch { throw new ReportError('encoding', 'Сохраните текст в кодировке UTF-8.') }
      if (text.length > TEXT_LIMIT) throw new ReportError('text', 'Введите до 12 000 символов.', 413)
      return Response.json(await textReport(text, action === 'chat' ? String(q) : null, choose, history), { headers })
    }
    let profile
    if (/\.xlsx$/i.test(source.name)) {
      const sheet = form.get('sheet')
      if (sheet !== null && (typeof sheet !== 'string' || !sheet)) throw new ReportError('sheet', 'Выберите лист книги.')
      if (!sheet && action === 'chat') throw new ReportError('sheet', 'Выберите лист книги.')
      const book = await workbook(bytes, sheet ?? undefined)
      if (!book.data) return Response.json({ sheets: book.sheets }, { headers })
      profile = profileTable(book.data)
      profile.warnings.push(...book.warnings)
    } else profile = profileCSV(bytes)
    parseMs = Math.round(performance.now() - before)
    const result = action === 'analyze' ? await analyze(profile, choose) : await answer(profile, String(q).trim(), choose, history)
    return Response.json(result, { headers })
  } catch (error) {
    const e = error instanceof ReportError ? error : new ReportError('internal', 'Не удалось обработать запрос.', 500)
    code = e.code
    return Response.json({ code, message: e.message }, { status: e.status, headers })
  } finally {
    console.info(JSON.stringify({ id, action, code, size, parseMs, totalMs: Math.round(performance.now() - start) }))
  }
}

