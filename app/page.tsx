'use client'
import { useRef, useState } from 'react'
import { BarChart, Bar, XAxis, YAxis, ResponsiveContainer, Tooltip, CartesianGrid } from 'recharts'
import { type Dashboard, FILE_LIMIT, HISTORY_LIMIT, QUESTION_LIMIT, TEXT_LIMIT, formatRows } from '../lib/contracts'

type Message = { question: string; text: string; basis: string | null }

async function submit<T>(endpoint: string, file: File, signal: AbortSignal, question?: string, sheet?: string, history: string[] = []): Promise<T> {
  const form = new FormData()
  form.append('file', file)
  if(sheet) form.append('sheet',sheet)
  if (question) form.append('question', question)
  if (history.length) form.append('history', JSON.stringify(history))
  const response = await fetch('/api/' + endpoint, { method: 'POST', body: form, signal })
  if (response.status === 429) throw new Error('Слишком много запросов. Попробуйте через 10 минут.')
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) throw new Error(result?.message || 'Сервис временно недоступен.')
  return result
}

export default function Page() {
  const input = useRef<HTMLInputElement>(null)
  const active = useRef<AbortController | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [sheet,setSheet] = useState('')
  const [sheets,setSheets] = useState<string[]>([])
  const [draft,setDraft] = useState('')
  const [report, setReport] = useState<Dashboard | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [drag, setDrag] = useState(false)
  const [question, setQuestion] = useState('')
  const [history, setHistory] = useState<Message[]>([])

  function reset() {
    active.current?.abort()
    active.current = null
    setSheets([]); setSheet(''); setBusy(''); setError(''); setReport(null); setFile(null); setHistory([]); setQuestion('')
  }
  async function load(source?: File, selected?: string) {
    const availableSheets = sheets
    reset()
    if (selected) setSheets(availableSheets)
    const job = new AbortController()
    active.current = job
    setBusy('Загружаем отчёт…')
    try {
      if (!source) {
        const response = await fetch('/demo/logistics.csv', { signal: job.signal })
        if (!response.ok) throw new Error('Не удалось загрузить пример.')
        source = new File([await response.blob()], 'Логистика.csv', { type: 'text/csv' })
      }
      if (!/\.(xlsx|csv|txt)$/i.test(source.name)) throw new Error('Выберите файл CSV или XLSX.')
      if (source.size > FILE_LIMIT) throw new Error('Размер файла превышает 1 МБ.')
      setFile(source); setBusy('Анализируем отчёт…')
      const data = await submit<Dashboard | {sheets:string[]}>('analyze', source, job.signal, undefined, selected)
      if (!job.signal.aborted) { if ('sheets' in data) setSheets(data.sheets); else { setSheet(selected || ''); setReport(data) } }
    } catch (e) { if (!job.signal.aborted) setError(e instanceof Error ? e.message : 'Ошибка загрузки.') }
    finally { if (!job.signal.aborted) setBusy('') }
  }
  async function ask() {
    if (!file || busy || !question.trim()) return
    const job = new AbortController()
    active.current = job
    const q = question.trim()
    setBusy('Готовим ответ…'); setError('')
    try {
      const result = await submit<Omit<Message, 'question'>>('chat', file, job.signal, q, sheet, history.slice(-HISTORY_LIMIT).map(m => m.question))
      if (!job.signal.aborted) { setHistory(h => [...h.slice(-7), { question: q, ...result }]); setQuestion('') }
    } catch (e) { if (!job.signal.aborted) setError(e instanceof Error ? e.message : 'Ошибка запроса.') }
    finally { if (!job.signal.aborted) setBusy('') }
  }
  return <><header><div className="shell brand"><span className="mark" aria-hidden="true">▥</span> Сводка</div></header>
    <main className="shell"><input ref={input} type="file" accept=".csv,.xlsx" hidden onChange={e => { const f=e.target.files?.[0]; e.target.value=''; if(f) void load(f) }} />
    {!report ? <><section className="intro"><h1>О чём говорят<br/><em>ваши данные?</em></h1><p>Загрузите отчёт, чтобы увидеть главный вывод, проверить его основание и задать вопрос по таблице.</p></section>
      <section className={'upload '+(drag?'drag':'')} onDragOver={e=>{e.preventDefault();setDrag(true)}} onDragLeave={()=>setDrag(false)} onDrop={e=>{e.preventDefault();setDrag(false);const f=e.dataTransfer.files[0];if(f)void load(f)}}>
      <span className="arrow" aria-hidden="true">↑</span><h2>Перетащите CSV или XLSX сюда</h2><p>До 1 МБ · кодировка UTF-8</p><button disabled={!!busy} onClick={()=>input.current?.click()}>Выбрать файл</button></section>
      {sheets.length>0 && <label>Лист книги <select disabled={!!busy} value={sheet} onChange={e=>file && void load(file,e.target.value)}><option value="" disabled>Выберите лист</option>{sheets.map(s=><option key={s}>{s}</option>)}</select></label>}
      <details className="panel"><summary>Вставить текст отчёта</summary><textarea aria-label="Текст отчёта" className="w-full border p-3" rows={6} maxLength={TEXT_LIMIT} value={draft} onChange={e=>setDraft(e.target.value)}/><p>{draft.length.toLocaleString('ru-RU')} / 12 000 символов</p><button disabled={!!busy || !draft.trim()} onClick={()=>void load(new File([draft],"Отчёт.txt"))}>Анализировать текст</button></details><p className="notice">Данные для AI-анализа передаются облачной модели. Для публичного демо используйте обезличенные отчёты.</p>
      <section className="demo"><div><h2>Логистика по регионам</h2><p>Демонстрационный CSV · 6 строк</p></div><div className="actions"><a href="/demo/logistics.csv" download>Скачать CSV</a><button className="secondary" disabled={!!busy} onClick={()=>void load()}>Открыть пример</button></div></section>
      <div className="actions"><a href="/demo/regions.xlsx" download>Книга с двумя листами</a><a href="/demo/expenses.csv" download>Расходы по месяцам</a><a href="/demo/week.txt" download>Недельный текстовый отчёт</a></div></>
      : <><div className="source"><span>{file?.name} {sheet && ' · '+sheet} {report.rows>0 && ' · '+formatRows(report.rows)}</span><button className="secondary" onClick={reset}>Заменить отчёт</button></div>
      {sheets.length > 0 && <label>Лист книги <select disabled={!!busy} value={sheet} onChange={e => file && void load(file, e.target.value)}>{sheets.map(s => <option key={s}>{s}</option>)}</select></label>}
      <section className="hero"><p>Главный вывод</p><h1>{report.title}</h1><p>{report.narrative}</p><details><summary>Основание вывода</summary>{report.facts[0].basis}</details></section>
      {report.warnings?.map(w => <p className="notice" key={w}>{w}</p>)}
      {report.chart && <section className="panel"><h2>{report.chart.title}</h2><div className="chart"><ResponsiveContainer width="100%" height="100%"><BarChart data={report.chart.points} margin={{top:12,right:16,left:0,bottom:8}}><CartesianGrid vertical={false} stroke="#dce6ee"/><XAxis dataKey="label" tickFormatter={v=>String(v).slice(0,18)}/><YAxis/><Tooltip/><Bar dataKey="value" name={report.chart.title} fill="#0055a5" radius={[4,4,0,0]} isAnimationActive={false}/></BarChart></ResponsiveContainer></div></section>}
      <section className="panel"><h2>Вопросы к отчёту</h2>{history.map((m,i)=><article key={i}><strong>{m.question}</strong><p>{m.text}</p>{m.basis && <small>{m.basis}</small>}</article>)}<form onSubmit={e=>{e.preventDefault();void ask()}}><label htmlFor="question">Ваш вопрос</label><input id="question" value={question} maxLength={QUESTION_LIMIT} onChange={e=>setQuestion(e.target.value)} placeholder="Спроси что-нибудь про эти данные"/><button disabled={!!busy || !question.trim()}>Спросить</button></form></section></>}
      <div role="status">{busy && <p className="status">{busy}</p>}</div>{error && <p role="alert">{error}</p>}
    </main></>
}
