export const FILE_LIMIT = 1_048_576
export const BODY_LIMIT = 1_310_720
export const QUESTION_LIMIT = 500
export const TEXT_LIMIT = 12_000
export const HISTORY_LIMIT = 4
export const COLUMN_LIMIT = 100
export const CELL_LIMIT = 250_000
export const XLSX_EXPANDED_LIMIT = 16 * 1024 ** 2
export const ZIP_ENTRY_LIMIT = 512
export const NO_INFORMATION = 'В этом отчете нет такой информации'
export const OFF_TOPIC = 'Я могу помочь с анализом загруженного отчёта. Задайте вопрос о его данных.'
export type ChatStatus = 'answer' | 'clarify' | 'no_information' | 'unsupported' | 'limited'
export type ChatResult = { status: ChatStatus; text: string; basis: string | null }
export type ChatReply = ChatResult & { chatContext?: string }
export type ChatHistoryEntry = { question: string; answer?: string }

export class ReportError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message) }
}
export type Fact = { id: string; label: string; value: number; basis: string; column?: string }
export type ChartType = 'bar' | 'line' | 'pie' | 'donut'
export type Series = {
  id: string
  title: string
  points: { label: string; value: number; basis?: string; extra?: { value: number; basis?: string }[] }[]
  metrics?: string[]
  allowedTypes?: ChartType[]
  dimension?: string
  unit?: string
  basis?: string
  denominator?: number
  timeGrain?: 'day' | 'month' | 'quarter'
}
export type Chart = Series & { type: ChartType }
export type Column = { name: string; kind: 'number' | 'date' | 'category' | 'identifier'; missing: number }
export type Profile = { headers: string[]; records: string[][]; rowNumbers: number[]; columns: Column[]; warnings: string[]; rows: number }
export type Dashboard = {
  title: string
  narrative: string
  facts: (Pick<Fact, 'basis'> & Partial<Fact>)[]
  chart: Series | null
  charts?: Chart[]
  suggestedQuestions?: string[]
  rows: number
  warnings?: string[]
  reportContext?: string
}
export const format = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 6 })
export const formatRows = (n: number) => format(n) + ' ' + ({one:'строка',few:'строки',many:'строк',other:'строки',zero:'строк',two:'строки'}[new Intl.PluralRules('ru').select(n)])
