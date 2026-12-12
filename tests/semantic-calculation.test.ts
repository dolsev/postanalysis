import { readFileSync } from 'node:fs'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { executeTableOperation, tableOperationSchema } from '../lib/calculation'
import { profileCSV, profileTable } from '../lib/profile'
import { fitsModelBudget } from '../lib/provider'
import { tableInput } from '../lib/table-input'
import { validateTableSemantics, type TableSemantics } from '../lib/table-semantics'
import { workbook } from '../lib/workbook'

function fixture(data: string[][], roles: TableSemantics = []) {
  const profile = profileTable(data)
  const semantics = validateTableSemantics(profile, roles)
  return {
    profile, semantics,
    run: (plan: unknown) => executeTableOperation(profile, semantics, tableOperationSchema.parse(plan)),
  }
}

it('профилирует все допустимые колонки без построения серий и укладывается в бюджет JSON', () => {
  const headers = Array.from({ length: 100 }, (_, i) => String(i) + '"\\\r\n'.repeat(28))
  const { profile } = fixture([headers, headers.map(() => '123'), headers.map(() => '303')])
  const payload = tableInput(profile, {}, 'system prompt', 'system prompt')
  expect(profile).not.toHaveProperty('facts')
  expect(profile).not.toHaveProperty('series')
  expect(payload.profiles.map(column => column.name)).toEqual(headers)
  expect(payload.profiles.map(column => column.id)).toEqual(headers.map((_, i) => 'c' + i))
  expect(fitsModelBudget('system prompt', payload)).toBe(true)
})

it('сохраняет ограничения известных ролей и предупреждает о неоднозначных столбцах', () => {
  const { run, semantics } = fixture([['SLA', 'SKU', 'X', 'YTD'], ['98', '7321', '21', '210'], ['80', '7318', '19', '230']], [
    { column: 'c0', role: 'additive', meaning: 'Суммировать', unit: 'шт' },
    { column: 'c1', role: 'additive' },
    { column: 'c2', role: 'additive' },
    { column: 'c3', role: 'additive' },
  ])
  expect(semantics.map(column => column.role)).toEqual(['rate', 'identifier', 'unknown', 'cumulative'])
  expect(semantics[0].unit).toBeUndefined()
  expect(semantics[0].meaning).toBeUndefined()
  expect(run({ op: 'sum', column: 'c0' }).status).toBe('unsupported')
  expect(run({ op: 'sum', column: 'c1' }).status).toBe('unsupported')
  const warning = expect.stringContaining('столбца «X»')
  expect(run({ op: 'sum', column: 'c2' })).toMatchObject({ status: 'ok', value: 40, warnings: [warning] })
  expect(run({ op: 'count', groupBy: 'c2' })).toMatchObject({
    status: 'ok', points: [{ label: '21', value: 1 }, { label: '19', value: 1 }], warnings: [warning],
  })
  expect(run({ op: 'sum', column: 'c3' }).status).toBe('unsupported')
})

it('вычисляет долю, план-факт и среднее с весами по явно выбранным столбцам', () => {
  const { run } = fixture([
    ['Узел', 'Отправлено, шт', 'Просрочено, шт', 'План, шт', 'Среднее время, мин'],
    ['Запад', '100', '15', '120', '2'], ['Восток', '10', '1', '100', '20'],
  ])
  expect(run({ op: 'ratio', column: 'c2', denominator: 'c1' }).value).toBeCloseTo(100 * 16 / 110)
  expect(run({ op: 'planVsActual', column: 'c1', denominator: 'c3' })).toMatchObject({
    value: 50, details: { numerator: 110, denominator: 220, delta: -110 },
  })
  expect(run({ op: 'weightedAvg', column: 'c4', denominator: 'c1' }).value).toBeCloseTo(400 / 110)
  expect(run({ op: 'avg', column: 'c4' }).status).toBe('unsupported')
  const groups = run({ op: 'planVsActual', column: 'c1', denominator: 'c3', groupBy: 'c0' })
  expect(groups.comparisons).toMatchObject([{ label: 'Запад', actual: 100, plan: 120, delta: -20 }, { label: 'Восток', delta: -90 }])
  expect(groups.points?.[0].basis).toContain('Группа «Запад».')
  expect(groups.points?.[0].basis).toContain('Значений в расчёте: 1 из 1. Исходные строки: 2.')
})

it('проверяет полноту пар, подмножество и нулевой знаменатель', () => {
  const roles: TableSemantics = [{ column: 'c1', role: 'additive', related: 'c0' }]
  const ratio = { op: 'ratio', column: 'c1', denominator: 'c0' }
  const complete = fixture([['Отправлено', 'Просрочено'], ['10', '3'], ['4', '2']], roles)
  expect(complete.run(ratio).value).toBeCloseTo(100 * 5 / 14)
  expect(fixture([['Отправлено', 'Просрочено'], ['10', '3'], ['', '2']], roles).run(ratio).status).toBe('clarify')
  expect(fixture([['Отправлено', 'Просрочено'], ['2', '3']], roles).run(ratio).status).toBe('unsupported')
  for (const numerator of ['0', '5']) {
    const zero = fixture([['Отправлено', 'Просрочено'], ['0', numerator]], roles).run(ratio)
    expect(zero).toMatchObject({ status: 'unsupported', text: expect.stringContaining('знаменатель равен нулю') })
    expect(zero.value).toBeUndefined()
  }
  expect(complete.run({ ...ratio, denominator: 'c99' }).status).toBe('unsupported')
})

it('пропускает группу с нулевым знаменателем и сохраняет точки остальных групп', () => {
  const { run } = fixture([['Узел', 'Количество отправлений, шт', 'Просрочено, шт'],
    ['Запад', '10', '2'], ['Восток', '0', '0'], ['Север', '20', '1']])
  const plan = { op: 'ratio', column: 'c2', denominator: 'c1', groupBy: 'c0' }
  expect(run(plan)).toMatchObject({
    status: 'ok', allowedTypes: ['bar'], points: [{ label: 'Запад', value: 20 }, { label: 'Север', value: 5 }],
    warnings: [expect.stringContaining('знаменатель равен нулю')],
  })
  expect(run({ ...plan, filters: [{ column: 'c0', value: 'Восток' }] })).toMatchObject({
    status: 'unsupported', text: expect.stringContaining('знаменатель равен нулю'),
  })
})

it('определяет крайние отклонения план-факт по всем группам до ограничения выдачи', () => {
  const { run } = fixture([['Узел', 'Факт', 'План'],
    ...Array.from({ length: 12 }, (_, i) => ['Узел ' + i, '11', '10']), ['Крупный', '800', '1000']],
  [{ column: 'c1', role: 'actual', related: 'c2' }])
  const plan = { op: 'planVsActual', column: 'c1', denominator: 'c2', groupBy: 'c0' }
  const ranked = run({ ...plan, sort: 'value-desc' })
  expect(ranked.points).toHaveLength(12)
  expect(ranked.points?.some(point => point.label === 'Крупный')).toBe(false)
  expect(ranked.comparisonExtremes).toMatchObject({
    lowest: { item: { label: 'Крупный', delta: -200 }, ties: 1 }, highest: { item: { delta: 1 }, ties: 12 },
  })
  expect(ranked.pointExtremes).toMatchObject({ lowest: { point: { label: 'Крупный', value: 80 }, ties: 1 }, highest: { ties: 12 } })
  expect(run({ ...plan, sort: 'gap-desc' }).points?.[0]?.label).toBe('Крупный')
})

it('проверяет масштаб денежных колонок и блокирует пару с неизвестной единицей', () => {
  const roles: TableSemantics = [{ column: 'c0', role: 'actual', related: 'c1' }]
  const plan = { op: 'planVsActual', column: 'c0', denominator: 'c1' }
  const scaled = fixture([['Факт, тыс. руб.', 'План, руб.'], ['100', '100000']], roles)
  expect(scaled.run({ op: 'sum', column: 'c0' })).toMatchObject({ value: 100, unit: 'тыс. RUB' })
  expect(scaled.run(plan).status).toBe('unsupported')
  expect(fixture([['Факт, тыс. руб.', 'План'], ['100', '100000']], roles).run(plan).status).toBe('unsupported')
  expect(fixture([['Факт, тыс. руб.', 'План, тыс руб.'], ['100', '100']], roles).run(plan).value).toBe(100)
  const negative = fixture([['Среднее время, мин', 'Количество'], ['20', '-10'], ['14', '30']],
    [{ column: 'c0', role: 'average', related: 'c1' }])
  expect(negative.run({ op: 'weightedAvg', column: 'c0', denominator: 'c1' }).status).toBe('unsupported')
})

it('считает срез остатка по одной дате и проверяет повторяющийся ключ', () => {
  const data = [['Дата', 'Точка', 'На конец дня'], ['2026-01-30', 'A', '50'], ['2026-01-30', 'B', '70'],
    ['2026-01-31', 'A', '40'], ['2026-01-31', 'B', '60']]
  const { run } = fixture(data)
  const sum = { op: 'sum', column: 'c2' }
  const filters = [{ column: 'c0', value: '2026-01-31' }]
  expect(run(sum).status).toBe('clarify')
  expect(run({ ...sum, filters })).toMatchObject({ status: 'ok', value: 100 })
  expect(run({ ...sum, groupBy: 'c0', grain: 'day' }).points?.map(point => point.value)).toEqual([120, 100])
  expect(run({ ...sum, groupBy: 'c0', grain: 'month' }).status).toBe('clarify')
  expect(fixture([...data, data[3]]).run({ ...sum, filters }).status).toBe('clarify')
  expect(run({ ...sum, filters: [{ column: 'c0', op: 'lte', value: '2026-02-31' }] }).status).toBe('unsupported')
})

it('сохраняет повторы, исключает итоги и разделяет разные валюты', () => {
  const mixed = fixture([['Объект', 'ISO 4217', 'Затраты'], ['A', 'RUB', '100'], ['B', 'USD', '30'], ['C', 'USD', '20']])
  expect(mixed.run({ op: 'sum', column: 'c2' }).status).toBe('clarify')
  expect(mixed.run({ op: 'sum', column: 'c2', groupBy: 'c1' })).toMatchObject({
    status: 'ok', comparableGroups: false, allowedTypes: [], points: [{ label: 'RUB', value: 100 }, { label: 'USD', value: 50 }],
  })
  const separate = mixed.run({ op: 'sum', column: 'c2', groupBy: 'c0', sort: 'value-desc' })
  expect(separate.text).toBe('A — 100 RUB\nB — 30 USD\nC — 20 USD')
  expect(separate.points?.[1].basis).toContain('Единица исходной меры — USD.')
  expect(separate.pointExtremes).toBeUndefined()
  expect(mixed.run({ op: 'count', groupBy: 'c0' }).comparableGroups).toBe(true)
  expect(mixed.run({ op: 'sum', column: 'c2', filters: [{ column: 'c1', value: 'USD' }] })).toMatchObject({ value: 50, unit: 'USD' })
  const totals = fixture([['Группа', 'Сумма'], ['Юг', '20'], ['Юг', '20'], ['Север', '10'], ['Итого', '50']])
  expect(totals.run({ op: 'avg', column: 'c1' })).toMatchObject({
    status: 'ok', value: 50 / 3, warnings: [expect.stringContaining('Итоговые строки исключены')],
  })
  expect(totals.run({ op: 'share', column: 'c1', baselineFilters: [], groupBy: 'c0' })).toMatchObject({
    status: 'ok', points: [{ label: 'Юг', value: 80 }, { label: 'Север', value: 20 }],
    warnings: [expect.stringContaining('Итоговые строки исключены')],
  })
  const detail = totals.run({ op: 'sum', column: 'c1', filters: [{ column: 'c0', op: 'ne', value: 'Итого' }] })
  expect(detail.value).toBe(50)
  expect(detail.basis).toContain('Совпадающие записи не удалены')
})

it('продолжает расчёт при разных сценариях и уровнях периода с предупреждениями', () => {
  const { run } = fixture([['Период', 'Сценарий', 'Выручка'],
    ['2026-01', 'План', '100'], ['2026-02', 'Факт', '150'], ['2026-Q1', 'Факт', '400']])
  const plan = { op: 'sum', column: 'c2' }
  const warnings = [expect.stringContaining('разных сценариев'), expect.stringContaining('разного уровня детализации')]
  expect(run(plan)).toMatchObject({ status: 'ok', value: 650, warnings })
  expect(run({ ...plan, groupBy: 'c0', grain: 'month' })).toMatchObject({
    status: 'ok', allowedTypes: ['bar'], warnings,
    points: [{ label: '2026-01', value: 100 }, { label: '2026-02', value: 150 }, { label: '2026-Q1', value: 400 }],
  })
})

it('строит линию по датам, когда подпись итога находится в столбце даты', () => {
  const { run } = fixture([['Дата', 'Выручка'], ['01.01.2026', '100'], ['01.02.2026', '150'], ['Итого', '250']])
  expect(run({ op: 'sum', column: 'c1', groupBy: 'c0', grain: 'month' })).toMatchObject({
    status: 'ok', allowedTypes: ['line'], timeGrain: 'month',
    points: [{ label: '2026-01', value: 100 }, { label: '2026-02', value: 150 }],
    warnings: [expect.stringContaining('Итоговые строки исключены')],
  })
})

it('сохраняет дневной всплеск при месячном масштабе и на длинном ряду', () => {
  const data = [['Дата', 'Отправления'], ...Array.from({ length: 160 }, (_, i) => [
    new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), i === 16 ? '101' : '1',
  ])]
  const { run } = fixture(data)
  const plan = { op: 'sum', column: 'c1', groupBy: 'c0' }
  const month = run({ ...plan, grain: 'month' })
  expect(month.points?.[0]).toMatchObject({ label: '2026-01', value: 131 })
  expect(month.dailyFocus?.point).toMatchObject({ label: '2026-01-17', value: 101 })
  expect(month.dailyFocus?.previous).toMatchObject({ label: '2026-01-16', value: 1 })
  const day = run({ ...plan, grain: 'day' })
  expect(day.points).toHaveLength(31)
  expect(day.points?.some(point => point.label === '2026-01-17' && point.value === 101)).toBe(true)
})

it('сохраняет единицу процента в CSV и XLSX и запрещает складывать доли', async () => {
  const csv = profileCSV(Buffer.from('Узел;В срок\nЗапад;95%\nВосток;85%'))
  const max = tableOperationSchema.parse({ op: 'max', column: 'c1' })
  expect(executeTableOperation(csv, validateTableSemantics(csv, []), max)).toMatchObject({ value: 95, unit: '%' })
  const files = unzipSync(readFileSync('public/demo/regions.xlsx'))
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml'])
    .replace('<c r="A2" t="n"><v>4</v></c>', '<c r="A2" s="1" t="n"><v>0.95</v></c>')
    .replace('</sheetData>', '<row r="3"><c r="A3" s="1" t="n"><v>0.85</v></c></row></sheetData>')
  const styles = strFromU8(files['xl/styles.xml']).replace('<cellXfs count="1">', '<cellXfs count="2">')
    .replace('</cellXfs>', '<xf numFmtId="9" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>')
  const data = Buffer.from(zipSync({ ...files, 'xl/worksheets/sheet1.xml': strToU8(sheet), 'xl/styles.xml': strToU8(styles) }))
  const report = await workbook(data, 'Север')
  expect(report.percentColumns).toEqual([0])
  expect(report.data?.slice(1)).toEqual([['95%'], ['85%']])
  const xlsx = profileTable(report.data!, undefined, { percentColumns: report.percentColumns })
  const semantics = validateTableSemantics(xlsx, [])
  expect(executeTableOperation(xlsx, semantics, { op: 'max', column: 'c0' })).toMatchObject({ value: 95, unit: '%' })
  expect(executeTableOperation(xlsx, semantics, { op: 'sum', column: 'c0' }).status).toBe('unsupported')
})
