'use client'

import { useEffect, useRef, useState } from 'react'
import { type Chart, type ChatHistoryEntry, type ChatReply, type Dashboard, FILE_LIMIT, HISTORY_LIMIT, QUESTION_LIMIT, TEXT_LIMIT, format, formatRows } from '../lib/contracts'
import { demos } from '../lib/demos'
import ReportChart from './report-chart'

type Message = { question: string; text: string; basis: string | null }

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
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [drag, setDrag] = useState(false)
  const [question, setQuestion] = useState('')
  const [history, setHistory] = useState<Message[]>([])

  useEffect(() => { if (report) heading.current?.focus() }, [report])
  useEffect(() => { setReady(true) }, [])
  useEffect(() => () => active.current?.abort(), [])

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
  }

  async function load(source?: File, selected?: string, demoFile = 'logistics.csv') {
    const availableSheets = sheets
    reset()
    if (selected) {
      setSheets(availableSheets)
      pendingSheet.current = selected
    }
    const job = new AbortController()
    active.current = job
    setBusy('Загружаем отчёт…')
    try {
      if (!source) {
        const response = await fetch('/demo/' + demoFile, { signal:job.signal })
        if (!response.ok) throw new Error('Не удалось загрузить пример.')
        source = new File([await response.blob()], demoFile)
      }
      if (!/\.(xlsx|csv|txt)$/i.test(source.name)) throw new Error('Выберите файл CSV, XLSX или TXT.')
      if (source.size > FILE_LIMIT) throw new Error('Размер файла превышает 1 МБ.')
      setFile(source)
      setBusy('Проверяем данные и готовим выводы…')
      const data = await submit<Dashboard | {sheets:string[]}>('analyze', source, job.signal, { sheet: selected })
      if (!job.signal.aborted) {
        if ('sheets' in data) {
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
    setBusy('Готовим ответ…')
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
        setHistory(h => [...h.slice(-7), { question: q, text, basis }])
        setQuestion('')
      }
    } catch (e) {
      if (!job.signal.aborted) setError(e instanceof Error ? e.message : 'Ошибка запроса.')
    } finally {
      if (!job.signal.aborted) setBusy('')
    }
  }

  const charts: Chart[] = report?.charts ?? (report?.chart ? [{...report.chart,type:'bar'}] : [])
  const sheetSelector = sheets.length > 0 && <label className="sheet-picker">Лист книги
    <select disabled={!!busy} value={sheet} onChange={e => file && void load(file, e.target.value)}>
      {!report && <option value="" disabled>Выберите лист</option>}
      {sheets.map(s => <option key={s}>{s}</option>)}
    </select>
  </label>

  return <>
    <a className="skip-link" href="#main">Перейти к содержимому</a>
    <header className="site-header"><div className="shell header-inner">
      <button className="brand" onClick={reset} aria-label="Сводка — новый отчёт"><span className="brand-mark" aria-hidden="true"><i/><i/><i/></span>Сводка<span className="brand-dot" aria-hidden="true">.</span></button>
      <span className="header-note">Аналитика с проверяемыми выводами</span>
    </div></header>
    <main id="main" className="shell">
      <input ref={input} type="file" accept=".csv,.xlsx,.txt" disabled={!ready} hidden onChange={e => {
        const source = e.target.files?.[0]
        e.target.value = ''
        if (source) void load(source)
      }} />
      {!report ? <>
        <section className="intro">
          <h1>О чём говорят<br/><em>ваши данные?</em></h1>
          <p>Загрузите отчёт. Получите главный вывод, наглядные графики и ответы с опорой на ваши данные.</p>
        </section>
        <div className="start-grid">
          <section className="input-panel" aria-label="Загрузка отчёта">
            <div className="input-tabs">
              <button className={tab === 'file' ? 'active' : ''} aria-pressed={tab === 'file'} onClick={() => setTab('file')}>Загрузить файл</button>
              <button className={tab === 'text' ? 'active' : ''} aria-pressed={tab === 'text'} onClick={() => setTab('text')}>Вставить текст отчёта</button>
            </div>
            {tab === 'file' ? <>
              <div className={'upload ' + (drag ? 'drag' : '')}
                onDragOver={e => {e.preventDefault();setDrag(true)}}
                onDragLeave={() => setDrag(false)}
                onDrop={e => {e.preventDefault();setDrag(false);const source=e.dataTransfer.files[0];if(source) void load(source)}}>
                <span className="upload-symbol" aria-hidden="true">↑</span>
                <h2>Перетащите отчёт сюда</h2>
                <p>CSV или Excel · до 1 МБ</p>
                <button disabled={!ready || !!busy} onClick={() => input.current?.click()}>Выбрать файл</button>
                <span className="upload-hint">Для CSV используйте кодировку UTF-8</span>
              </div>
              {sheetSelector && <div className="sheet-box"><p>{file?.name}</p>{sheetSelector}</div>}
            </> : <div className="text-input">
              <label htmlFor="report-text">Текст отчёта</label>
              <textarea id="report-text" rows={8} maxLength={TEXT_LIMIT} value={draft} onChange={e => setDraft(e.target.value)}
                placeholder="Вставьте недельный отчёт, заметки о продажах или описание результатов…" />
              <div className="text-actions"><small>{format(draft.length)} / 12 000 символов</small>
                <button disabled={!ready || !!busy || !draft.trim()} onClick={() => void load(new File([draft], 'Отчёт.txt'))}>Анализировать текст</button></div>
            </div>}
            <p className="privacy-note">Данные для AI-анализа передаются облачной модели. Для публичного демо используйте обезличенные отчёты.</p>
          </section>
          <section className="examples" aria-labelledby="demo-heading">
            <h2 id="demo-heading">Попробуйте на примере</h2>
            <p className="section-description">Пять синтетических отчётов для знакомства с сервисом.</p>
            <div className="demo-list">{demos.map(demo => <div className="demo-row" key={demo.file}>
              <span className={'file-type ' + demo.format.toLowerCase()}>{demo.format}</span>
              <div className="demo-copy"><h3>{demo.title}</h3><p>{demo.description}</p><a href={'/demo/' + demo.file} download aria-label={'Скачать ' + demo.title}>Скачать</a></div>
              <button className="demo-open" disabled={!ready || !!busy} aria-label={'Открыть пример «' + demo.title + '»'} onClick={() => void load(undefined, undefined, demo.file)}>Открыть <span aria-hidden="true">↗</span></button>
            </div>)}</div>
          </section>
        </div>
      </> : <>
        <div className="source-bar"><div className="source-copy"><p className="eyebrow">Ваш отчёт</p><p className="source-name">{file?.name}</p><p className="source-meta">{report.rows > 0 ? formatRows(report.rows) : 'Текстовый отчёт'}{sheet && ' · ' + sheet}</p></div>
          <div className="source-actions">{sheetSelector}<button className="secondary" onClick={reset}>Заменить отчёт</button></div>
        </div>
        <section className="hero">
          <div className="hero-copy"><p className="eyebrow">{report.facts.length ? 'Главный вывод' : 'Ограниченный анализ'}</p><h1 ref={heading} tabIndex={-1}>{report.title}</h1><p className="hero-narrative">{report.narrative}</p>
            {report.facts[0]?.basis && <details className="hero-evidence"><summary>Основание вывода</summary>{report.facts[0].basis}</details>}
          </div>
          {report.facts.length > 1 && <div className="supporting-facts">
            {report.facts.slice(1).map((fact,i) => <div key={fact.id || i}><p>{fact.label}</p><strong>{fact.value === undefined ? '—' : format(fact.value)}</strong><details><summary>Расчёт</summary>{fact.basis}</details></div>)}
          </div>}
        </section>
        {report.warnings?.length ? <div className="report-notes">{report.warnings.map(w => <p key={w}>{w}</p>)}</div> : null}
        {charts.length > 0 && <div className="charts-grid">{charts.map(chart => <ReportChart key={chart.id} chart={chart} />)}</div>}
        <section className="chat-panel" aria-labelledby="chat-heading">
          <div className="chat-intro"><p className="eyebrow">Разберём подробнее</p><h2 id="chat-heading">Спросите у отчёта</h2><p>Уточните показатель, сравните группы или проверьте расчёт.</p></div>
          <div className="chat-body">
            {!history.length && report.suggestedQuestions?.length ? <div className="question-suggestions">
              {report.suggestedQuestions.map(q => <button className="suggestion" key={q} onClick={() => {setQuestion(q);questionInput.current?.focus()}}>{q}</button>)}
            </div> : null}
            <div className="messages" aria-live="polite">{history.map((message,i) => <article key={i}>
              <p className="user-question">{message.question}</p><div className="answer"><p>{message.text}</p>
                {message.basis && <details><summary>Основание ответа</summary><p>{message.basis}</p></details>}</div>
            </article>)}</div>
            <form onSubmit={e => {e.preventDefault();void ask()}}>
              <label htmlFor="question">Ваш вопрос</label>
              <div className="question-field"><input ref={questionInput} id="question" value={question} maxLength={QUESTION_LIMIT} onChange={e => setQuestion(e.target.value)} placeholder="Спроси что-нибудь про эти данные"/><button disabled={!!busy || !question.trim()}>Спросить</button></div>
            </form>
            <p className="chat-hint">Ответы относятся к текущему отчёту. При смене файла или листа история очищается.</p>
          </div>
        </section>
      </>}
      <div role="status" aria-live="polite">{busy && <div className="loading-state"><span className="spinner" aria-hidden="true"/><p>{busy}</p><button className="text-button" onClick={() => {active.current?.abort();setBusy('')}}>Отменить</button></div>}</div>
      {busy && !report && <div className="skeletons" aria-hidden="true"><div/><div/><div/></div>}
      {error && <div className="error-state" role="alert"><strong>Не удалось завершить действие</strong><p>{error}</p>{file && <button className="secondary" disabled={!!busy} onClick={() => report ? void ask() : void load(file, pendingSheet.current)}>Повторить</button>}</div>}
    </main>
    <footer className="shell footer"><span>Сводка · учебный проект</span><span>Проверяйте важные выводы по исходным данным</span></footer>
  </>
}
