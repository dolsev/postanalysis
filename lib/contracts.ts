export const FILE_LIMIT = 1_048_576
export const BODY_LIMIT = 1_310_720
export const QUESTION_LIMIT = 500
export const NO_INFORMATION = 'В этом отчете нет такой информации'

export class ReportError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message) }
}
export type Fact = { id: string; label: string; value: number; basis: string; column?: string }
export type Series = { id: string; title: string; points: { label: string; value: number }[] }
export type Profile = { headers: string[]; records: string[][]; rows: number; facts: Fact[]; series: Series[] }
export type Dashboard = { title: string; narrative: string; facts: Fact[]; chart: Series | null; rows: number }
export const format = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 6 })
