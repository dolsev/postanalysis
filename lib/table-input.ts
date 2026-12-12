import { FILE_LIMIT, ReportError, type Profile } from './contracts'
import { tableSignals } from './profile'
import { fitsModelBudget, REQUEST_TOKEN_BUDGET } from './provider'

const DEFAULT_THRESHOLD = 32_768
const SMALL_ROW_COUNT = 20

function fullDataThreshold() {
  const setting = process.env.FULL_DATA_THRESHOLD_BYTES
  const value = Number(setting)
  return setting && /^\d+$/.test(setting) && Number.isInteger(value) && value >= 1 && value <= FILE_LIMIT
    ? value : DEFAULT_THRESHOLD
}

export function tableInput(profile: Profile, data: object, fullInstructions: string, sampledInstructions: string, fullReserve = 0) {
  const profiles = tableSignals(profile).columns.map(({ hint, distinct, unit, min, max, grains, examples, scenarioDimension, unitDimension }, i) => ({
    id: 'c' + i, name: profile.headers[i], kind: profile.columns[i].kind, hint, unit, min, max,
    missing: profile.columns[i].missing, distinct, grains: grains.length ? grains : undefined,
    examples: examples.length ? examples : undefined,
    scenarioDimension:scenarioDimension || undefined, unitDimension:unitDimension || undefined,
  }))
  const rowAt = (index: number) => [profile.rowNumbers[index], profile.records[index]] as const
  const base = { ...data, rows: profile.rows, profiles }
  const full = { ...base, mode: 'FULL_DATA' as const, dataRows: [] as ReturnType<typeof rowAt>[] }
  // Avoid serializing a potentially 16 MiB sheet when the rows alone already exceed the threshold.
  const threshold = fullDataThreshold()
  let bytes = 2 + Buffer.byteLength(JSON.stringify(profile.headers))
  for (let i = 0; i < profile.rows && (profile.rows <= SMALL_ROW_COUNT || bytes <= threshold); i++) {
    const row = rowAt(i)
    bytes += 1 + Buffer.byteLength(JSON.stringify(row))
    full.dataRows.push(row)
  }
  if (full.dataRows.length === profile.rows && (profile.rows <= SMALL_ROW_COUNT || bytes <= threshold)) {
    // Examples duplicate values already included in full input.
    const payload = { ...full, profiles: profiles.map(({ examples, ...column }) => column) }
    if (fitsModelBudget(fullInstructions, payload, REQUEST_TOKEN_BUDGET - fullReserve)) return payload
  }

  const sampled = {
    ...base, mode: 'SAMPLED_DATA' as const,
    notice: `Ты получил только часть исходного отчёта. В полном отчёте содержится ${profile.rows} строк. Не делай окончательные количественные выводы на основании этой выборки. Твоя задача — понять структуру данных, выдвинуть аналитические гипотезы и определить, какие вычисления необходимо выполнить по полному набору данных.`,
    candidateRows: 0, sampledRows: 0, dataRows: [] as ReturnType<typeof rowAt>[],
  }
  const edges = Array.from({ length: Math.min(SMALL_ROW_COUNT, profile.rows) }, (_, i) => i)
  const interior = Math.max(0, profile.rows - SMALL_ROW_COUNT * 2)
  const spread = Math.min(SMALL_ROW_COUNT, interior)
  const candidates = new Set<number>()
  for (let i = 0; i < edges.length; i++) {
    candidates.add(i)
    candidates.add(profile.rows - 1 - i)
    if (i < spread) candidates.add(SMALL_ROW_COUNT + Math.floor((i + 0.5) * interior / spread))
  }
  sampled.candidateRows = candidates.size
  // Optional examples are the first metadata to go. Column names and statistics stay intact.
  if (!fitsModelBudget(sampledInstructions, sampled))
    sampled.profiles = profiles.map(column => ({ ...column, examples: undefined }))
  if (!fitsModelBudget(sampledInstructions, sampled))
    throw new ReportError('context', 'Заголовки и профиль таблицы превышают безопасный лимит анализа.', 422)
  for (const index of candidates) {
    if (sampled.sampledRows === profile.rows - 1) break
    sampled.dataRows.push(rowAt(index))
    sampled.sampledRows++
    if (!fitsModelBudget(sampledInstructions, sampled)) {
      sampled.dataRows.pop()
      sampled.sampledRows--
    }
  }
  sampled.dataRows.sort(([a], [b]) => a - b)
  return sampled
}
