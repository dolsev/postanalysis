import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { NO_INFORMATION, OFF_TOPIC, ReportError } from '../lib/contracts'
import { MODEL_CONTEXT_LIMIT } from '../lib/provider'
import { textContextSchema, textReport } from '../lib/text'

const actual = { semantics: 'amount', modality: 'actual' }
const prose = 'В понедельник обработано 1200 отправлений, во вторник — 1500, из которых 200 доставлены с опозданием.'
const observations = [
  { ...actual, id: 'n0', metric: 'обработано', unit: 'отправлений', period: 'В понедельник' },
  { ...actual, id: 'n1', inheritFrom: 'n0', period: 'во вторник' },
  { ...actual, id: 'n2', metric: 'доставлены с опозданием', subsetOf: 'n1' },
]
const sum = { kind: 'aggregate', op: 'sum', anchorId: 'n0', scope: 'report' }

it('проверяет категории, перечисленные в вопросе об одном периоде', async () => {
  const places = ['Севере', 'Юге', 'Западе']
  const source = places.map((place, index) => `На ${place} за январь обработано ${20 + index * 10} заказов.`).join(' ')
  const rows = places.map((place, index) => ({
    ...actual, id: 'n' + index, metric: 'обработано', unit: 'заказов', category: 'На ' + place, period: 'январь',
  }))
  const result = await textReport(source, 'Сколько заказов обработано за январь на Севере и Юге вместе?', async () => ({
    ...sum, scope: 'periods', periodIds: ['n0', 'n1'], observations: rows,
  }))
  expect(result).toMatchObject({ status: 'answer', text: 'Сумма — 50 заказов.' })
  expect(result.basis).not.toContain('Западе')
})

it('не создаёт категорию из повторённой единицы измерения', async () => {
  const raw = observations.slice(0, 2).map(item => ({ ...item, category: 'отправлений' }))
  const { textContext } = await textReport(prose, null, async () => ({ quoteIds: ['s0'], observations: raw.slice(0, 1) }))
  const result = await textReport(prose, 'Сколько отправлений обработано за понедельник и вторник вместе?', async () => ({
    ...sum, scope: 'period', periodIds: ['n0', 'n1'], observations: raw,
  }), [], { context: textContext })
  expect(result).toMatchObject({ status: 'limited', text: expect.stringContaining('2 700 отправлений') })
})

it('восстанавливает точное название меры из ответа, где модель включила единицу в название', async () => {
  const source = 'На Севере за январь обработано 20 заказов. На Юге за январь обработано 30 заказов.'
  const rows = ['На Севере', 'На Юге'].map((category, index) => ({
    ...actual, id: 'n' + index, metric: 'заказов обработано', unit: 'заказов', period: 'январь', category,
  }))
  const result = await textReport(source, 'Сколько заказов обработано за январь?', async () => ({ ...sum, observations: rows }))
  expect(result).toMatchObject({ status: 'answer', text: 'Сумма — 50 заказов.' })
})

it('проверяет разные числовые упоминания, наследует показатель, строит график с дословными основаниями', async () => {
  const choose = vi.fn(async (_prompt: string, data: unknown) => {
    expect(data).toMatchObject({
      source: { s0: prose },
      mentions: { n0: ['s0', '1200', 25], n1: ['s0', '1500', 56], n2: ['s0', '200', 73] },
    })
    return { quoteIds: ['s0'], observations }
  })
  const result = await textReport(prose, null, choose)
  expect(choose).toHaveBeenCalledTimes(1)
  expect(result.narrative).toContain('1 500 отправлений (во вторник).')
  expect(result.facts[0].basis).toBe(prose)
  expect(result.chart?.points).toEqual([
    { label: 'В понедельник', value: 1200, basis: prose },
    { label: 'во вторник', value: 1500, basis: prose },
  ])
  expect(textContextSchema.safeParse(result.textContext).success).toBe(true)
  expect(result.textContext.observations[2]).toMatchObject({ scope: 'part', subsetOf: 'n1' })
  expect(JSON.stringify(result.textContext)).not.toContain('отправлений')
})

it('показывает авторский вывод и строит график при неполном описании наблюдений', async () => {
  const first = 'В филиале Север 12.02.2026 обработано 40 заявок.'
  const second = '13.02.2026 обработано 70 заявок.'
  const hero = {
    title: 'Нагрузка выросла за сутки',
    narrative: 'За сутки объём вырос с 40 до 70 заявок. Вероятно, потребуется проверить график дежурств. Где возникла очередь?',
  }
  const result = await textReport(first + ' ' + second, null, async () => ({
    hero: { ...hero, narrative: hero.narrative + ' Посмотрим журнал обращений.' },
    quoteIds: ['s0', 's1'], observations: [
      { ...actual, id: 'n0', metric: 'обработано', unit: 'заявок', period: '12.02.2026', category: 'Север' },
      { id: 'n1', metric: 'обработано', unit: 'заявок', period: '13.02.2026', modality: 'actual' },
    ],
  }))
  expect(result).toMatchObject(hero)
  expect(result.facts[0].basis).toBe(first + '\n' + second)
  expect(result.charts?.[0]).toMatchObject({
    type: 'line', points: [
      { label: '2026-02-12', value: 40, basis: first },
      { label: '2026-02-13', value: 70, basis: second },
    ],
  })
})

it('при поломанном ответе модели собирает Hero и основание из исходного текста', async () => {
  const source = 'Новый график снизил ожидание в офисе. Команда расширит проверку на соседние офисы.'
  const result = await textReport(source, null, async () => { throw new ReportError('model_json', 'Тест.', 502) })
  expect(result).toMatchObject({
    narrative: source,
    facts: [{ basis: 'Новый график снизил ожидание в офисе.\nКоманда расширит проверку на соседние офисы.' }],
  })
})

it('восстанавливает график из однозначных наблюдений без извлечения модели', async () => {
  const observatory = readFileSync(new URL('./fixtures/acceptance-observatory.txt', import.meta.url), 'utf8')
  const choose = async () => 'Невалидная форма ответа.'
  const result = await textReport(observatory, null, choose)
  expect(result.chart?.points.map(({ value }) => value)).toEqual([120, 160, 240])
  expect(result.narrative).toContain('240 снимков')
  expect(result.facts[0].basis).toContain('В среду проверено 240 снимков.')
  expect(result.facts[0].basis).not.toContain('300')

  const followup = await textReport(prose, null, choose)
  expect(followup.chart?.points.map(({ value }) => value)).toEqual([1200, 1500])
})

it.each([2, 8])('показывает три независимых ряда с дословными основаниями при %d наблюдениях модели', async count => {
  const series = [
    {metric:'обработано',unit:'заявок',values:[40,70]},
    {metric:'выдано',unit:'справок',values:[15,20]},
    {metric:'принято',unit:'жалоб',values:[5,9]},
    {metric:'подписано',unit:'договоров',values:[3,7]},
  ]
  const rows = series.flatMap(({metric,unit,values}) => values.map((value, i) => {
    const period = i ? '13.02.2026' : '12.02.2026'
    return {text:`${period} ${metric} ${value} ${unit}.`, metric, unit, period}
  }))
  const result = await textReport(rows.map(row => row.text).join('\n'), null, async () => ({
    observations:rows.slice(0, count).map(({metric,unit,period}, i) => ({...actual,id:'n' + i,metric,unit,period})),
  }))
  expect(result.chart).toBe(result.charts?.[0])
  expect(new Set(result.charts?.map(chart => chart.id)).size).toBe(3)
  expect(result.charts?.map(({title,type,points}) => ({title,type,points}))).toEqual(series.slice(0, 3).map(({metric,values}, i) => ({
    title:metric, type:'line', points:values.map((value, j) => ({label:j ? '2026-02-13' : '2026-02-12',value,basis:rows[2*i+j].text})),
  })))
})

it('не создаёт второй график из одной фактической точки и плана', async () => {
  const source = '12.02.2026 обработано 40 заявок.\n13.02.2026 обработано 70 заявок.\n'
    + '12.02.2026 выдано 15 справок.\n13.02.2026 планируется выдать 20 справок.'
  const rows = ['обработано','обработано','выдано','планируется выдать'].map((metric, i) => ({
    ...actual,id:'n' + i,metric,unit:i < 2 ? 'заявок' : 'справок',period:i % 2 ? '13.02.2026' : '12.02.2026',
  }))
  const result = await textReport(source, null, async () => ({observations:rows}))
  expect(result.charts?.map(chart => chart.title)).toEqual(['обработано'])
})

it('вычисляет долю только относительно проверенного целого и повторно использует снимок в чате', async () => {
  const { textContext } = await textReport(prose, null, async () => ({ quoteIds: ['s0'], observations }))
  const ask = vi.fn(async (_prompt: string, data: unknown) => {
    expect(data).toMatchObject({ observations: [{ id: 'n0' }, { id: 'n1' }, { id: 'n2', subsetOf: 'n1' }] })
    expect(data).not.toHaveProperty('mentions')
    return { reply: { kind: 'share', partId: 'n2' } }
  })
  const reply = await textReport(prose, 'Какой процент вторничных отправлений опоздал?', ask, [], { context: textContext })
  expect(ask).toHaveBeenCalledTimes(1)
  expect(reply).toMatchObject({ status: 'answer', text: 'Доля — 13,333333%.' })
  expect(reply.basis).toBe(prose + '\nРасчёт: 200 / 1 500 × 100%.')
  expect(reply.referent?.observationIds).toEqual(['n1', 'n2'])
  const badRelation = observations.map(item => item.id === 'n2' ? { ...item, subsetOf: 'n0' } : item)
  expect(await textReport(prose, 'Какова доля?', async () =>
    ({ observations: badRelation, reply: { kind: 'share', partId: 'n2' } }))).toMatchObject({ status: 'unsupported' })
})

it('восстанавливает меру, когда перед тире есть только явный новый период', async () => {
  const implicit = { ...actual, id:'n1', period:'во вторник' }
  const result = await textReport(prose, 'Сколько отправлений обработано за понедельник и вторник?', async () => ({
    ...sum, scope:'periods', periodIds:['n0','n1'], observations:[observations[0], implicit, observations[2]],
  }))
  expect(result).toMatchObject({status:'answer',text:'Сумма — 2 700 отправлений.'})
})

it('дополняет частичный снимок в том же вызове и принимает точное повторение унаследованной единицы', async () => {
  const { textContext } = await textReport(prose, null, async () => ({ quoteIds: ['s0'], observations: observations.slice(0, 2) }))
  const choose = vi.fn(async (_prompt: string, data: unknown) => {
    expect(data).toMatchObject({ observations: [{ id: 'n0' }, { id: 'n1' }], mentions: { n2: ['s0', '200', 73] } })
    expect(data).not.toHaveProperty('mentions.n0')
    return {
      reply: { kind: 'share', partId: 'n2' },
      observations: [{ ...observations[2], unit: 'отправлений', period: 'во вторник' }],
    }
  })
  expect(await textReport(prose, 'Какой процент вторничных отправлений опоздал?', choose, [], { context: textContext }))
    .toMatchObject({ status: 'answer', text: 'Доля — 13,333333%.' })
  expect(choose).toHaveBeenCalledTimes(1)
})

it('включает все прямо названные периоды и исключает факты за другие дни', async () => {
  const source = prose + ' В пятницу обработано 900 отправлений.'
  const rows = [...observations, { ...actual, id: 'n3', metric: 'обработано', unit: 'отправлений', period: 'В пятницу' }]
  const question = 'Сколько отправлений обработано за понедельник и вторник вместе?'
  const calculate = async (plan: object) => textReport(source, question, async () => ({ observations: rows, reply: plan }))
  for (const plan of [
    { ...sum, scope: 'periods', periodIds: ['n0', 'n1'] },
    { ...sum, scope: 'period' },
  ]) {
    const result = await calculate(plan)
    expect(result).toMatchObject({ status: 'answer', text: 'Сумма — 2 700 отправлений.' })
    expect(result.referent?.observationIds).toEqual(['n0', 'n1'])
    expect(result.basis).not.toContain('900')
  }
  const direct = await textReport(source, question, async () => ({
    ...sum, scope: 'report', periodIds: ['n0', 'n1'], observations: rows,
  }))
  expect(direct).toMatchObject({ status: 'answer', text: 'Сумма — 2 700 отправлений.' })
  await expect(textReport(source, question, async () => ({ ...sum, anchorId: 's0' })))
    .resolves.toMatchObject({ status: 'no_information', text: NO_INFORMATION, basis: null })
})

it('считает в одном вызове без снимка, сохраняет историю вопросов и ответов', async () => {
  const choose = vi.fn(async (_prompt: string, data: unknown) => {
    expect(data).toMatchObject({
      history: [
        { question: 'Готов ли отчёт?' },
        { question: 'Что произошло во вторник?', answer: 'Обработано 1 500 отправлений.' },
      ],
      question: 'А насколько больше?',
    })
    return { observations, reply: { kind: 'compare', op: 'difference', baseId: 'n0', currentId: 'n1' } }
  })
  const result = await textReport(prose, 'А насколько больше?', choose, [
    'Готов ли отчёт?',
    { question: 'Что произошло во вторник?', answer: 'Обработано 1 500 отправлений.' },
  ])
  expect(result).toMatchObject({ status: 'answer', text: 'Разность — 300 отправлений.' })
  expect(choose).toHaveBeenCalledTimes(1)
})

it('отличает дату от числа показателя и сохраняет полную цитату с сокращением', async () => {
  const source = 'На участке Север 12.02.2026 обработано 130 заявок. Узел Запад обработал 65 шт. за утреннюю смену.'
  const result = await textReport(source, null, async (_prompt, payload) => {
    expect(payload).toHaveProperty('mentions.n0.1', '130')
    expect(payload).toHaveProperty('mentions.n1.1', '65')
    expect(payload).not.toHaveProperty('mentions.n2')
    return {
      quoteIds: ['s1'],
      observations: [
        { ...actual, id: 'n0', metric: 'обработано', period: '12.02.2026', unit: 'заявок' },
        { ...actual, id: 'n1', metric: 'обработал', unit: 'шт.' },
      ],
    }
  })
  expect(result.textContext.complete).toBe(true)
  expect(result.narrative).toBe(source)
  expect(result.facts[0].basis).toContain('Узел Запад обработал 65 шт. за утреннюю смену.')
})

it('отбрасывает конфликтующие привязки одного числа, сохраняя другое подтверждённое наблюдение', async () => {
  const source = 'На складе Север через док Восток обработано 100 отправлений. На складе Запад обработано 40 отправлений.'
  const first = { ...actual, id: 'n0', metric: 'обработано', unit: 'отправлений', category: 'Север' }
  const duplicates = [first, { ...first, category: 'Восток' }, { ...first, id: 'n1', category: 'Запад' }]
  const result = await textReport(source, 'Сколько всего отправлений?', async () =>
    ({ observations: duplicates, reply: { ...sum, anchorId: 'n1' } }))
  expect(result).toMatchObject({ status: 'limited', text: 'По подтверждённым наблюдениям сумма — 40 отправлений.' })
  expect(result.referent?.observationIds).toEqual(['n1'])
})

it.each([
  ['Узел Север: доставка 98%. Узел Юг: доставка 80%.', 'доставка', '%', 'sum'],
  ['Узел Север: среднее время — 2 минуты. Узел Юг: среднее время — 10 минуты.', 'среднее время', 'минуты', 'avg'],
  ['Узел Север: остаток 40 заявок. Узел Юг: остаток 70 заявок.', 'остаток', 'заявок', 'sum'],
])('ограничивает неаддитивные показатели: %s', async (source, metric, unit, op) => {
  const rows = ['Север', 'Юг'].map((category, i) => ({ ...actual, id: 'n' + i, metric, unit, category }))
  const result = await textReport(source, 'Каков общий показатель?', async () => ({ observations: rows, reply: { ...sum, op } }))
  expect(result.status).toBe('unsupported')
  expect(result.basis).toBeNull()
})

it('проверяет модальность независимо от маркировки модели, включая два упоминания в одной строке', async () => {
  const source = 'План охвата 80 и факт охвата 70. Прогноз охвата 95. Пункт не обработал 25 заявок. Пункт обработал около 95 заявок. Если узел закроется, пункт обработает 85 заявок. Узел обработал на 10 заявок меньше. Пункт может обработать 55 заявок.'
  const metrics = ['охвата', 'охвата', 'охвата', 'обработал', 'обработал', 'обработает', 'обработал', 'обработать']
  const result = await textReport(source, null, async () => ({
    quoteIds: ['s0'], observations: metrics.map((metric, i) => ({ ...actual, id: 'n' + i, metric })),
  }))
  expect(result.textContext.observations.map(item => item.modality)).toEqual([
    'plan', 'actual', 'forecast', 'negated', 'approximate', 'conditional', 'comparison', 'conditional',
  ])
})

it('не складывает периоды с возможным перекрытием и одноимённые показатели в разных единицах', async () => {
  const overlapping = 'За январь обработано 40 заявок. За первый квартал обработано 70 заявок.'
  const periodData = ['январь', 'первый квартал'].map((period, i) =>
    ({ ...actual, id: 'n' + i, metric: 'обработано', unit: 'заявок', period }))
  const mixed = 'Север: оборот 40 USD. Юг: оборот 70 руб.'
  const mixedData = [{ category: 'Север', unit: 'USD' }, { category: 'Юг', unit: 'руб.' }].map((fields, i) =>
    ({ ...actual, ...fields, id: 'n' + i, metric: 'оборот' }))
  for (const [source, rows] of [[overlapping, periodData], [mixed, mixedData]] as const) {
    expect(await textReport(source, 'Каков общий итог?', async () => ({ observations: rows, reply: sum })))
      .toMatchObject({ status: 'unsupported' })
  }
})

it('учитывает масштаб единицы, даже если модель скопировала только валюту', async () => {
  const source = 'Север: оборот 40 тыс. руб. Юг: оборот 70 руб.'
  const rows = ['Север', 'Юг'].map((category, i) => ({ ...actual, id: 'n' + i, metric: 'оборот', unit: 'руб.', category }))
  const dashboard = await textReport(source, null, async () => ({ quoteIds: ['s0'], observations: rows }))
  const unit = dashboard.textContext.observations[0].unit
  expect(unit && source.slice(unit[0], unit[0] + unit[1])).toBe('тыс. руб.')
  expect(await textReport(source, 'Каков общий оборот?', async () =>
    ({ reply: sum }), [], { context: dashboard.textContext })).toMatchObject({ status: 'unsupported' })
})

it('не заимствует единицу у соседнего числа', async () => {
  const source = 'Узел обработал 40 заявок и открыл 3 позиции.'
  const result = await textReport(source, null, async () => ({
    quoteIds: ['s0'],
    observations: [
      { ...actual, id: 'n0', metric: 'обработал', unit: 'позиции' },
      { ...actual, id: 'n1', metric: 'открыл', unit: 'позиции' },
    ],
  }))
  expect(result.textContext.observations.map(item => item.id)).toEqual(['n1'])
  expect(result.narrative).toBe(source)
})

it('различает отсутствие данных, уточнение, неподдерживаемый расчёт и недоступность модели', async () => {
  const question = 'Кто был директором?'
  expect(await textReport(prose, question, async () => ({ reply: { kind: 'no_information' } })))
    .toMatchObject({ status: 'no_information', text: NO_INFORMATION, basis: null })
  for (const kind of ['clarify', 'unsupported']) {
    expect(await textReport(prose, question, async () => ({ reply: { kind } }))).toMatchObject({ status: kind })
  }
  await expect(textReport(prose, question, async () => ({ reply: { kind: 'quote', quoteIds: ['s99'] } })))
    .resolves.toMatchObject({ status: 'no_information', text: NO_INFORMATION, basis: null })
  await expect(textReport(prose, question, async () => { throw new ReportError('unavailable', 'Тест.', 503) }))
    .rejects.toMatchObject({ code: 'unavailable', status: 503 })
})

it('объясняет изменение по исходным значениям и явно помечает гипотезу', async () => {
  const text = 'Во вторник обработано больше отправлений (1 500 против 1 200). Повышенная нагрузка могла повлиять на задержки, но это гипотеза.'
  const choose = vi.fn(async () => ({ kind: 'analytical', text, quoteIds: ['s0'] }))
  expect(await textReport(prose, 'Что изменилось и чем могут объясняться задержки?', choose))
    .toMatchObject({ status: 'answer', text, basis: prose, referent: { segmentIds: ['s0'], observationIds: [] } })
  expect(choose).toHaveBeenCalledTimes(1)

  const source = 'Во вторник обработано 1500 отправлений, причина роста не указана.'
  const qualified = 'Во вторник обработано 1500 отправлений. Данных для объяснения роста нет.'
  expect(await textReport(source, 'Что известно о росте и его причине?', async () => ({
    kind: 'clarify', fallback: { text: qualified, quoteIds: ['s0'] },
  }))).toMatchObject({ status: 'answer', text: qualified, basis: source })

  const combined = 'В апреле прибыло 400 грузов. В мае прибыло 500 грузов. В отчёте рост связывают с расширением зоны доставки.'
  const trend = 'В мае прибыло 500 грузов против 400 в апреле. По отчёту рост связан с расширением зоны доставки.'
  expect(await textReport(combined, 'Как изменилась доставка и почему?', async () => ({
    kind: 'analytical', text: trend, quoteIds: ['s0', 's1', 's2'],
  }))).toMatchObject({ status: 'answer', text: trend, basis: combined, referent: { segmentIds: ['s0', 's1'] } })
})

it('объясняет смешанные меры при невозможности расчёта и отдаёт приоритет точному результату', async () => {
  const source = 'Север: оборот 40 USD. Юг: оборот 70 руб.'
  const mixed = [{ category: 'Север', unit: 'USD' }, { category: 'Юг', unit: 'руб.' }].map((fields, i) =>
    ({ ...actual, ...fields, id: 'n' + i, metric: 'оборот' }))
  const text = 'На Севере оборот составил 40 USD, на Юге — 70 руб. Для общей суммы нужен курс пересчёта.'
  const choose = vi.fn(async () => ({ ...sum, observations: mixed, fallback: { text, quoteIds: ['s0', 's1'] } }))
  expect(await textReport(source, 'Какой общий оборот?', choose))
    .toMatchObject({ status: 'answer', text, basis: 'Север: оборот 40 USD. Юг: оборот 70 руб.' })
  expect(choose).toHaveBeenCalledTimes(1)
  const exact = await textReport(prose, 'Сколько отправлений обработано?', async () => ({
    reply: sum, observations, fallback: { text: 'Объём вырос во вторник.', quoteIds: ['s0'] },
  }))
  expect(exact).toMatchObject({ status: 'answer', text: 'Сумма — 2 700 отправлений.', basis: expect.stringContaining('Расчёт') })
})

it('проверяет основания аналитического ответа и точные числовые ссылки', async () => {
  const question = 'Что изменилось во вторник?'
  const reply = { kind: 'analytical', text: 'Во вторник обработано 999 отправлений.', quoteIds: ['s0'] }
  expect(await textReport(prose, question, async () => reply))
    .toMatchObject({ status: 'answer', text: prose, basis: prose })
  expect(await textReport(prose, question, async () => ({ ...reply, text: 'Во вторник нагрузка выросла на 200%.' })))
    .toMatchObject({ status: 'answer', text: prose, basis: prose })
  await expect(textReport(prose, question, async () => ({ ...reply, quoteIds: ['s99'] })))
    .rejects.toMatchObject({ code: 'model_output', status: 502 })
  await expect(textReport(prose, question, async () => ({ ...sum, anchorId: 'n99' })))
    .rejects.toMatchObject({ code: 'model_output', status: 502 })

  const source = '2026-02-12 показатель Q1 снизился на -1.5%.'
  const text = 'На 12.02.2026 для Q1 зафиксировано отрицательное изменение −1,5 %.'
  expect(await textReport(source, 'Что известно о динамике Q1?', async () => ({ ...reply, text })))
    .toMatchObject({ status: 'answer', text, basis: source })
  expect(await textReport(source, 'Что известно о динамике Q2?', async () => ({ ...reply, text: text.replace('Q1', 'Q2') })))
    .toMatchObject({ status: 'answer', text: source, basis: source })
})

it('направляет посторонний запрос обратно к отчёту', async () => {
  expect(await textReport(prose, 'Дай рецепт борща', async () => ({ kind: 'off_topic' })))
    .toMatchObject({ status: 'clarify', text: OFF_TOPIC, basis: null })
})

it('при ошибке формы отвечает прямой цитатой и не принимает историю за источник', async () => {
  const source = 'Руководитель проекта: Анна Соколова.'
  const choose = async () => { throw new ReportError('model_response', 'Тест.', 502) }
  expect(await textReport(source, 'Кто руководитель проекта?', choose))
    .toMatchObject({ status: 'answer', text: source, basis: source })
  expect(await textReport(source, 'Кто директор компании?', choose, [
    { question: 'Кто директор компании?', answer: 'Ольга Громова.' },
  ])).toMatchObject({ status: 'no_information', text: NO_INFORMATION, basis: null })
  expect(await textReport('Руководитель проекта: не указан.', 'Кто руководитель проекта?', choose))
    .toMatchObject({ status: 'no_information', text: NO_INFORMATION, basis: null })
  expect(await textReport('Руководитель проекта не указан.', 'Кто руководитель проекта?', async () =>
    ({ kind: 'quote', quoteIds: ['s0'], unexpected: true })))
    .toMatchObject({ status: 'no_information', text: NO_INFORMATION, basis: null })
})

it('ограничивает сериализованный контекст при длинном тексте и истории до обращения к провайдеру', async () => {
  const long = ('Узел отчитался: ' + '"'.repeat(115) + '\n').repeat(86)
  const history = Array.from({ length: 4 }, () => 'в'.repeat(500))
  const choose = vi.fn(async (_prompt: string, data: unknown) => {
    expect(JSON.stringify(data).length).toBeLessThanOrEqual(MODEL_CONTEXT_LIMIT)
    expect(data).toHaveProperty('truncated', true)
    return { reply: { kind: 'no_information' } }
  })
  expect(await textReport(long, 'Что произошло?', choose, history)).toMatchObject({ status: 'limited' })
  expect(choose).toHaveBeenCalledTimes(1)
  expect(await textReport(long, 'Что произошло?', async () => ({
    kind: 'analytical', text: 'Узел отчитался.', quoteIds: ['s0'],
  }), history)).toMatchObject({ status: 'limited', text: 'Вывод по доступной части отчёта. Узел отчитался.' })
  expect(await textReport(long, 'Что произошло?', async () => ({
    kind: 'analytical', text: 'Узел отчитался 99 раз.', quoteIds: ['s0'],
  }), history)).toMatchObject({ status: 'limited', text: expect.stringContaining('Вывод по доступной части отчёта.') })
})
