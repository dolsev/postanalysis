'use client'

import { MotionConfig, motion, useReducedMotion } from 'framer-motion'
import { ArrowRight, ArrowUpRight, ChartNoAxesColumn, ChartNoAxesCombined, CircleAlert, ClipboardPaste, FileSpreadsheet, FileText, Info, MessageSquare, RefreshCw, Send, ShieldCheck, Sparkles, Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { type Chart, type ChatHistoryEntry, type ChatReply, type Dashboard, FILE_LIMIT, HISTORY_LIMIT, QUESTION_LIMIT, TEXT_LIMIT, format, formatRows } from '../lib/contracts'
import AnalysisLoading from './analysis-loading'
import ReportChart from './report-chart'

type Message = { id: number; question: string; text: string; basis: string | null }

const appear = { opacity: 1, y: 0 }
const reveal = { duration: .32, ease: 'easeOut' as const }

async function submit<T>(endpoint: string, file: File, signal: AbortSignal, options: {
  question?: string
  sheet?: string
  history?: ChatHistoryEntry[]
  reportContext?: string
  chatContext?: string
} = {}): Promise<T> {
  const form = new FormData()
  form.append('file', file)
  const { question, sheet, history, reportContext, chatContext } = options
  if (sheet) form.append('sheet', sheet)
  if (question) form.append('question', question)
  if (history?.length) form.append('history', JSON.stringify(history))
  if (reportContext) form.append('reportContext', reportContext)
  if (chatContext) form.append('chatContext', chatContext)
  const response = await fetch('/api/' + endpoint, { method:'POST', body:form, signal })
  if (response.status === 429) throw new Error('Слишком много запросов. Попробуйте через 10 минут.')
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) throw new Error(result?.message || 'Сервис временно недоступен.')
  return result
}

export default function Page() {
  const input = useRef<HTMLInputElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const questionInput = useRef<HTMLInputElement>(null)
  const uploadButton = useRef<HTMLButtonElement>(null)
  const reportText = useRef<HTMLTextAreaElement>(null)
  const sheetInput = useRef<HTMLSelectElement>(null)
  const focusUploadOnReturn = useRef(false)
  const lastMessageId = useRef(0)
  const active = useRef<AbortController | null>(null)
  const chatContext = useRef<string | undefined>(undefined)
  const pendingSheet = useRef<string | undefined>(undefined)
  const [ready, setReady] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [sheet, setSheet] = useState('')
  const [sheets, setSheets] = useState<string[]>([])
  const [draft, setDraft] = useState('')
  const [tab, setTab] = useState<'file' | 'text'>('file')
  const [report, setReport] = useState<Dashboard | null>(null)
  const [busy, setBusy] = useState<'' | 'sheets' | 'analysis' | 'chat'>('')
  const [error, setError] = useState('')
  const [drag, setDrag] = useState(false)
  const [question, setQuestion] = useState('')
  const [pendingQuestion, setPendingQuestion] = useState('')
  const [history, setHistory] = useState<Message[]>([])
  const reducedMotion = useReducedMotion()
  const enter = reducedMotion ? false : { opacity: 0, y: 10 }

  useEffect(() => { if (report) heading.current?.focus() }, [report])
  useEffect(() => { setReady(true) }, [])
  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    if (busy || !focusUploadOnReturn.current) return
    focusUploadOnReturn.current = false
    const control = tab === 'text' ? reportText.current : sheetInput.current ?? uploadButton.current
    control?.focus()
  }, [busy, tab, report, sheets])

  function reset() {
    active.current?.abort()
    active.current = null
    chatContext.current = undefined
    pendingSheet.current = undefined
    setSheets([])
    setSheet('')
    setBusy('')
    setError('')
    setReport(null)
    setFile(null)
    setHistory([])
    setQuestion('')
    setPendingQuestion('')
    setDrag(false)
  }

  function showUpload() {
    focusUploadOnReturn.current = true
    reset()
  }

  function cancel() {
    active.current?.abort()
    if (busy === 'analysis') focusUploadOnReturn.current = true
    if (busy === 'chat') questionInput.current?.focus()
    setPendingQuestion('')
    setBusy('')
  }

  async function load(source: File, selected?: string) {
    const availableSheets = sheets
    reset()
    if (selected) {
      setSheets(availableSheets)
      pendingSheet.current = selected
    }
    const job = new AbortController()
    active.current = job
    try {
      if (!/\.(xlsx|csv|txt)$/i.test(source.name)) throw new Error('Выберите файл CSV, XLSX или TXT.')
      if (source.size > FILE_LIMIT) throw new Error('Размер файла превышает 1 МБ.')
      setFile(source)
      setBusy(!selected && /\.xlsx$/i.test(source.name) ? 'sheets' : 'analysis')
      const data = await submit<Dashboard | {sheets:string[]}>('analyze', source, job.signal, { sheet: selected })
      if (!job.signal.aborted) {
        if ('sheets' in data) {
          focusUploadOnReturn.current = true
          setTab('file')
          setSheets(data.sheets)
        } else {
          setSheet(selected || '')
          setReport(data)
        }
      }
    } catch (e) {
      if (!job.signal.aborted) setError(e instanceof Error ? e.message : 'Ошибка загрузки.')
    } finally {
      if (!job.signal.aborted) setBusy('')
    }
  }

  async function ask() {
    if (!file || busy || !question.trim()) return
    const job = new AbortController()
    active.current = job
    const q = question.trim()
    setPendingQuestion(q)
    setBusy('chat')
    setError('')
    try {
      const { chatContext: nextContext, text, basis } = await submit<ChatReply>('chat', file, job.signal, {
        question: q,
        sheet,
        history: history.slice(-HISTORY_LIMIT).map(({ question, text }) => ({ question, answer: text })),
        reportContext: report?.reportContext,
        chatContext: chatContext.current,
      })
      if (!job.signal.aborted) {
        if (nextContext) chatContext.current = nextContext
        const message = { id: ++lastMessageId.current, question: q, text, basis }
        setHistory(h => [...h.slice(-7), message])
        setQuestion('')
      }
    } catch (e) {
      if (!job.signal.aborted) setError(e instanceof Error ? e.message : 'Ошибка запроса.')
    } finally {
      if (!job.signal.aborted) {
        setPendingQuestion('')
        setBusy('')
      }
    }
  }

  const charts: Chart[] = report?.charts ?? (report?.chart ? [{ ...report.chart, type: 'bar' }] : [])
  const sheetSelector = sheets.length > 0 && <label className="sheet-picker">Лист книги
    <select ref={sheetInput} disabled={!!busy} value={sheet} onChange={e => file && void load(file, e.target.value)}>
      {!report && <option value="" disabled>Выберите лист</option>}
      {sheets.map(s => <option key={s}>{s}</option>)}
    </select>
  </label>

  const errorCard = error && <div className="error-state">
    <span className="icon-tile error-icon"><CircleAlert aria-hidden="true" /></span>
    <div className="error-copy">
      <div role="alert">
        <h2>{report ? 'Не удалось получить ответ' : 'Не удалось проанализировать отчёт'}</h2>
        <p>{error}</p>
      </div>
      <div className="error-actions">
        {file && <button className="secondary" onClick={() => report ? void ask() : void load(file, pendingSheet.current)}>
          <RefreshCw size={15} aria-hidden="true" /> Повторить
        </button>}
        <button className="text-button" onClick={() => { showUpload(); setTab('file'); input.current?.click() }}>
          Загрузить другой отчёт <ArrowRight size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  </div>

  return <MotionConfig reducedMotion="user">
    <a className="skip-link" href="#main">Перейти к содержимому</a>
    <header className="site-header">
      <div className="shell header-inner">
        <button className="brand" onClick={showUpload} aria-label="Сводка — новый отчёт">
          <span className="brand-mark"><ChartNoAxesColumn size={21} strokeWidth={2.6} aria-hidden="true" /></span>
          <span>Сводка<span className="brand-dot" aria-hidden="true">.</span></span>
        </button>
        <span className="header-note">Аналитика с проверяемыми выводами</span>
      </div>
    </header>
    <main id="main" className="shell">
      <input ref={input} type="file" accept=".csv,.xlsx,.txt" disabled={!ready} hidden onChange={e => {
        const source = e.target.files?.[0]
        e.target.value = ''
        if (source) void load(source)
      }} />
      {busy === 'analysis' ? <AnalysisLoading onCancel={cancel} /> : !report ? (
        <motion.div key="start" className="start-screen" initial={enter} animate={appear} transition={reveal}>
          <section className="intro">
            <h1>О чём говорят<br /><em>ваши данные?</em></h1>
            <p>Загрузите отчёт. Получите главный вывод, наглядные графики и ответы с опорой на ваши данные.</p>
          </section>
          {errorCard}
          <section className="input-panel" aria-label="Загрузка отчёта">
            <div className="input-tabs" role="group" aria-label="Способ загрузки">
              <button className={tab === 'file' ? 'active' : ''} aria-pressed={tab === 'file'} onClick={() => setTab('file')}>
                {tab === 'file' && <motion.span className="tab-selection" layoutId={reducedMotion ? undefined : 'upload-tab'} transition={reveal} />}
                <FileText size={17} aria-hidden="true" /> <span>Загрузить файл</span>
              </button>
              <button className={tab === 'text' ? 'active' : ''} aria-pressed={tab === 'text'} onClick={() => setTab('text')}>
                {tab === 'text' && <motion.span className="tab-selection" layoutId={reducedMotion ? undefined : 'upload-tab'} transition={reveal} />}
                <ClipboardPaste size={17} aria-hidden="true" /> <span>Вставить текст отчёта</span>
              </button>
            </div>
            <motion.div key={tab} className="input-tab-content" initial={enter} animate={appear} transition={reveal}>
              {tab === 'file' ? <>
                <div className={'upload' + (drag ? ' drag' : '')}
                  onDragOver={e => { e.preventDefault(); setDrag(true) }}
                  onDragLeave={e => {
                    if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDrag(false)
                  }}
                  onDrop={e => {
                    e.preventDefault()
                    setDrag(false)
                    const source = e.dataTransfer.files[0]
                    if (source && ready) void load(source)
                  }}>
                  <span className="upload-symbol"><Upload size={27} strokeWidth={1.8} aria-hidden="true" /></span>
                  <h2>Перетащите отчёт сюда</h2>
                  <p>CSV, XLSX или TXT <span aria-hidden="true">·</span> до 1 МБ</p>
                  <button ref={uploadButton} disabled={!ready} onClick={() => input.current?.click()}>
                    Выбрать файл <ArrowRight size={17} aria-hidden="true" />
                  </button>
                  <span className="upload-hint">Для CSV используйте кодировку UTF-8</span>
                </div>
                {sheetSelector && <div className="sheet-box">
                  <p><FileSpreadsheet size={16} aria-hidden="true" /> <span>{file?.name}</span></p>
                  {sheetSelector}
                </div>}
              </> : <div className="text-input">
                <label htmlFor="report-text">Текст отчёта</label>
                <textarea ref={reportText} id="report-text" rows={7} maxLength={TEXT_LIMIT} value={draft} onChange={e => setDraft(e.target.value)}
                  placeholder="Вставьте недельный отчёт, заметки о продажах или описание результатов…" />
                <div className="text-actions">
                  <small>{format(draft.length)} / {format(TEXT_LIMIT)} символов</small>
                  <button disabled={!ready || !draft.trim()} onClick={() => void load(new File([draft], 'Отчёт.txt'))}>
                    Анализировать текст <ArrowRight size={17} aria-hidden="true" />
                  </button>
                </div>
              </div>}
            </motion.div>
            <p className="privacy-note">
              <ShieldCheck size={17} aria-hidden="true" />
              <span>Данные для AI-анализа передаются облачной модели. Используйте обезличенные отчёты.</span>
            </p>
          </section>
        </motion.div>
      ) : (
        <motion.div key="report" className="dashboard" initial={enter} animate={appear} transition={reveal}>
          <div className="source-bar">
            <div className="source-copy">
              <span className="icon-tile source-icon"><FileText size={21} aria-hidden="true" /></span>
              <div>
                <p className="source-name">{file?.name}</p>
                <p className="source-meta">{report.rows > 0 ? formatRows(report.rows) : 'Текстовый отчёт'}{sheet && ' · ' + sheet}</p>
              </div>
            </div>
            <div className="source-actions">
              {sheetSelector}
              <button className="secondary" onClick={showUpload}><Upload size={15} aria-hidden="true" /> Заменить отчёт</button>
            </div>
          </div>
          <motion.section className="hero" aria-labelledby="report-heading" initial={enter} animate={appear} transition={reveal}>
            <div className="hero-copy">
              <p className="eyebrow hero-label"><Sparkles size={16} aria-hidden="true" /> {report.facts.length ? 'Главный вывод' : 'Ограниченный анализ'}</p>
              <h1 id="report-heading" ref={heading} tabIndex={-1}>{report.title}</h1>
              <p className="hero-narrative">{report.narrative}</p>
              {report.facts[0]?.basis && <details className="hero-evidence">
                <summary>Основание вывода</summary><p>{report.facts[0].basis}</p>
              </details>}
            </div>
            {report.facts.length > 1 && <div className="supporting-facts">
              {report.facts.slice(1).map((fact, i) => <motion.div className="kpi-card" key={fact.id || i}
                initial={enter} animate={appear} transition={{ ...reveal, delay: reducedMotion ? 0 : .05 + i * .06 }}>
                <p>{fact.label}</p>
                <strong>{fact.value === undefined ? '—' : format(fact.value)}</strong>
                <details><summary>Расчёт</summary><p>{fact.basis}</p></details>
              </motion.div>)}
            </div>}
          </motion.section>
          {report.warnings?.length ? <aside className="report-notes" aria-label="Примечания к отчёту">
            <Info size={17} aria-hidden="true" /><div>{report.warnings.map(w => <p key={w}>{w}</p>)}</div>
          </aside> : null}
          <section className="report-charts" aria-labelledby="charts-heading">
            <h2 id="charts-heading">Графики</h2>
            {charts.length > 0 ? <div className="charts-grid">{charts.map(chart => <ReportChart key={chart.id} chart={chart} />)}</div> : (
              <div className="empty-charts">
                <span className="icon-tile"><ChartNoAxesCombined size={23} aria-hidden="true" /></span>
                <div><h3>Графиков пока нет</h3><p>В отчёте не нашлось сопоставимых значений для графика. Задайте вопрос о данных ниже.</p></div>
              </div>
            )}
          </section>
          <section className="chat-panel" aria-labelledby="chat-heading">
            <div className="chat-intro">
              <span className="icon-tile"><MessageSquare size={22} aria-hidden="true" /></span>
              <div><h2 id="chat-heading">Спросите у отчёта</h2><p>Уточните показатель, сравните группы или проверьте расчёт.</p></div>
            </div>
            {!history.length && report.suggestedQuestions?.length ? <div className="question-suggestions">
              {report.suggestedQuestions.map(q => <button className="suggestion" key={q} onClick={() => { setQuestion(q); questionInput.current?.focus() }}>
                {q}<ArrowUpRight size={14} aria-hidden="true" />
              </button>)}
            </div> : null}
            <div className="messages" role="log" aria-label="Диалог">
              {history.map(message => <motion.article key={message.id} initial={enter} animate={appear} transition={reveal}>
                <p className="user-question">{message.question}</p>
                <div className="answer-row">
                  <span className="answer-icon"><Sparkles size={17} aria-hidden="true" /></span>
                  <div className="answer"><p>{message.text}</p>
                    {message.basis && <details><summary>Основание ответа</summary><p>{message.basis}</p></details>}
                  </div>
                </div>
              </motion.article>)}
              {busy === 'chat' && <motion.article key="pending" initial={enter} animate={appear} transition={reveal}>
                <p className="user-question">{pendingQuestion}</p>
                <div className="answer-row">
                  <span className="answer-icon"><Sparkles size={17} aria-hidden="true" /></span>
                  <div className="answer pending-answer">
                    <span className="typing-dots" aria-hidden="true"><i /><i /><i /></span>
                    <span>Готовим ответ…</span>
                    <button className="text-button" onClick={cancel}>Отменить</button>
                  </div>
                </div>
              </motion.article>}
            </div>
            {errorCard}
            <form className="question-form" onSubmit={e => { e.preventDefault(); void ask() }}>
              <label className="sr-only" htmlFor="question">Ваш вопрос</label>
              <div className="question-field">
                <input ref={questionInput} id="question" value={question} maxLength={QUESTION_LIMIT}
                  onChange={e => setQuestion(e.target.value)} placeholder="Спроси что-нибудь про эти данные" />
                <button aria-label="Спросить" disabled={!!busy || !question.trim()}>
                  <span>Спросить</span> <Send size={17} aria-hidden="true" />
                </button>
              </div>
            </form>
            <p className="chat-hint">При смене файла или листа история очищается.</p>
          </section>
        </motion.div>
      )}
    </main>
    <footer className="shell footer"><span>Сводка</span><span>Проверяйте важные выводы по исходным данным</span></footer>
  </MotionConfig>
}
