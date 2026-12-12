import { z } from 'zod'
import type { Profile } from './contracts'
import { tableSignals } from './profile'

export const columnIdSchema = z.string().regex(/^c(?:0|[1-9]\d?)$/)
export const tableRoleSchema = z.enum([
  'identifier', 'category', 'date', 'additive', 'rate', 'average', 'measurement', 'snapshot', 'cumulative', 'plan', 'actual', 'unknown',
])
export const tableSemanticSchema = z.object({
  column: columnIdSchema,
  role: tableRoleSchema,
  meaning: z.string().min(1).max(100).optional(),
  unit: z.string().min(1).max(24).optional(),
  uncertain: z.boolean().optional(),
  related: columnIdSchema.optional(),
}).strict()
export const tableSemanticsSchema = z.array(tableSemanticSchema).max(100)
export type TableSemantic = z.infer<typeof tableSemanticSchema>
export type TableSemantics = z.infer<typeof tableSemanticsSchema>
export type TableRole = z.infer<typeof tableRoleSchema>

export function columnIndex(id: string) {
  return Number(id.slice(1))
}

const protectedRoles: readonly TableRole[] = ['identifier', 'category', 'date', 'rate', 'average', 'measurement', 'snapshot', 'cumulative', 'plan', 'actual']

export function validateTableSemantics(p: Profile, candidates: TableSemantics): TableSemantics {
  const found = new Map<string, TableSemantic>()
  const repeated = new Set<string>()
  for (const candidate of candidates) {
    if (columnIndex(candidate.column) >= p.columns.length) continue
    if (found.has(candidate.column)) repeated.add(candidate.column)
    else found.set(candidate.column, candidate)
  }
  return tableSignals(p).columns.map(({ hint, unit }, i) => {
    const column = 'c' + i
    const candidate = repeated.has(column) ? undefined : found.get(column)
    const opaque = hint === 'unknown' && /^(?:[a-zа-яё]\d{0,3}|(?:column|field|колонка|столбец)[ _-]*\d*)$/i.test(p.headers[i].trim())
    // Measured types and indicators of a non-additive quantity cannot be overridden by the model.
    const role = protectedRoles.includes(hint) || candidate?.uncertain || opaque
      ? hint
      : candidate?.role ?? hint
    const related = candidate?.related
    return {
      column,
      role,
      unit,
      uncertain: candidate?.uncertain || repeated.has(column) || role === 'unknown' || undefined,
      related: related && related !== column && columnIndex(related) < p.columns.length ? related : undefined,
    }
  })
}
