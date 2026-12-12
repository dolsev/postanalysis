import { analyze, answer, tableContextSchema, tableReferentSchema, type AnalysisIssues } from './analysis'
import {
  BODY_LIMIT, FILE_LIMIT, HISTORY_LIMIT, QUESTION_LIMIT, TEXT_LIMIT, ReportError, type ChatHistoryEntry,
} from './contracts'
import { z } from 'zod'
import { workbook } from './workbook'
import { textReport, textContextSchema, textReferentSchema } from './text'
import { profileCSV, profileTable } from './profile'
import { cloudflare, type Choose, type ModelUsage } from './provider'
import { readContext, reportBinding, signContext } from './report-context'

const historyQuestion = z.string().trim().min(1).max(QUESTION_LIMIT)
const chatHistory = z.array(z.union([
  historyQuestion.transform(question => ({ question })),
  z.object({ question: historyQuestion, answer: z.string().max(TEXT_LIMIT).optional() }).strict(),
])).max(HISTORY_LIMIT)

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
  let modelCalls = 0
  let modelDuration = 0
  let tableMode: 'FULL_DATA' | 'SAMPLED_DATA' | undefined
  let tokenUsage: ModelUsage | undefined
  const analysisIssues: AnalysisIssues = {}
  const headers = { 'Cache-Control': 'no-store', 'X-Request-ID': id }
  let code = 'ok'
  const model: Choose = async (instructions, data, options) => {
    const before = performance.now()
    if (data && typeof data === 'object' && 'mode' in data && (data.mode === 'FULL_DATA' || data.mode === 'SAMPLED_DATA'))
      tableMode = data.mode
    modelCalls++
    try {
      return await choose(instructions, data, { ...options, signal: req.signal, onRetry: () => { modelCalls++ }, onUsage: usage => {
        tokenUsage ??= { inputTokens: 0, outputTokens: 0, estimatedNeurons: 0 }
        tokenUsage.inputTokens += usage.inputTokens
        tokenUsage.outputTokens += usage.outputTokens
        tokenUsage.estimatedNeurons += usage.estimatedNeurons
        if (usage.reasoningTokens !== undefined)
          tokenUsage.reasoningTokens = (tokenUsage.reasoningTokens ?? 0) + usage.reasoningTokens
      } })
    } finally { modelDuration += performance.now() - before }
  }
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
    const userContext = form.get('context')
    if (userContext !== null && (typeof userContext !== 'string' || userContext.length > QUESTION_LIMIT))
      throw new ReportError('context', 'Введите описание отчёта длиной до 500 символов.')
    let history: ChatHistoryEntry[] = []
    if (form.has('history')) {
      try {
        history = chatHistory.parse(JSON.parse(String(form.get('history'))))
      } catch { throw new ReportError('history', 'История вопросов превышает допустимый размер или повреждена.') }
    }
    const before = performance.now()
    const bytes = Buffer.from(await source.arrayBuffer())
    const question = action === 'chat' ? String(q).trim() : null
    if (/\.txt$/i.test(source.name)) {
      let text: string
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
      catch { throw new ReportError('encoding', 'Сохраните текст в кодировке UTF-8.') }
      if (text.length > TEXT_LIMIT) throw new ReportError('text', 'Введите до 12 000 символов.', 413)
      const binding = reportBinding(bytes, 'txt')
      parseMs = Math.round(performance.now() - before)
      const result = await textReport(text, question, model, history, {
        context: readContext(form.get('reportContext'), 'text-report', binding, textContextSchema),
        referent: readContext(form.get('chatContext'), 'text-chat', binding, textReferentSchema),
      })
      if ('title' in result) {
        const { textContext, ...dashboard } = result
        return Response.json({ ...dashboard, reportContext: signContext(textContext, 'text-report', binding) }, { headers })
      }
      const { referent, ...reply } = result
      return Response.json({ ...reply, chatContext: signContext(referent, 'text-chat', binding) }, { headers })
    }
    let profile
    let binding
    if (/\.xlsx$/i.test(source.name)) {
      const sheet = form.get('sheet')
      if (sheet !== null && (typeof sheet !== 'string' || !sheet)) throw new ReportError('sheet', 'Выберите лист книги.')
      if (!sheet && action === 'chat') throw new ReportError('sheet', 'Выберите лист книги.')
      const book = await workbook(bytes, sheet ?? undefined)
      if (!book.data) {
        parseMs = Math.round(performance.now() - before)
        return Response.json({ sheets: book.sheets }, { headers })
      }
      profile = profileTable(book.data, undefined, { percentColumns: book.percentColumns })
      profile.warnings.push(...book.warnings)
      binding = reportBinding(bytes, 'xlsx', sheet ?? undefined)
    } else {
      profile = profileCSV(bytes)
      binding = reportBinding(bytes, 'csv')
    }
    parseMs = Math.round(performance.now() - before)
    if (question === null) {
      const { semantics, domain, ...dashboard } = await analyze(profile, model, userContext?.trim() || undefined, analysisIssues)
      const context = { domain, semantics: semantics.map(({ column, role, uncertain, related }) => ({ column, role, uncertain, related })) }
      return Response.json({ ...dashboard, reportContext: signContext(context, 'table-report', binding) }, { headers })
    }
    const { referent, ...reply } = await answer(profile, question, model, history, {
      ...readContext(form.get('reportContext'), 'table-report', binding, tableContextSchema),
      referent: readContext(form.get('chatContext'), 'table-chat', binding, tableReferentSchema),
    })
    return Response.json({ ...reply, chatContext: signContext(referent, 'table-chat', binding) }, { headers })
  } catch (error) {
    const e = error instanceof ReportError ? error : new ReportError('internal', 'Не удалось обработать запрос.', 500)
    code = e.code
    return Response.json({ code, message: e.message }, { status: e.status, headers })
  } finally {
    console.info(JSON.stringify({ id, action, code, size, parseMs, tableMode, modelCalls, modelMs: Math.round(modelDuration), ...tokenUsage,
      analysisIssues:Object.keys(analysisIssues).length ? analysisIssues : undefined, totalMs: Math.round(performance.now() - start) }))
  }
}

