import { expect, it, vi } from 'vitest'
import { NO_INFORMATION } from '../lib/contracts'
import { handle } from '../lib/http'

const csv = [
  'Регион;Количество заявок Q1, шт;Количество заявок Q2, шт',
  'Север;100;140',
  'Юг;80;65',
  'Запад;20;',
  'Итого;200;205',
].join('\n')

const north = { row: 2, columns: ['c0', 'c1', 'c2'] }
const growth = {
  text: 'На Севере число заявок выросло со 100 в Q1 до 140 в Q2. Причину этого роста можно только предположить.',
  sources: [north],
}

function request(question: string, report = csv) {
  const form = new FormData()
  form.append('file', new Blob([report]), 'requests.csv')
  form.append('question', question)
  return new Request('http://localhost/api/chat', { method: 'POST', body: form })
}

it('сопоставляет кварталы из разных столбцов и показывает исходные ячейки', async () => {
  const choose = vi.fn(async () => ({ status: 'analytical', ...growth }))
  const response = await handle(request('Что изменилось на Севере от Q1 к Q2 и почему?'), 'chat', choose)
  expect(response.status).toBe(200)
  const reply = await response.json()
  expect(reply).toMatchObject({ status: 'answer', text: growth.text })
  for (const cell of ['Север', 'Количество заявок Q1, шт', '100', 'Количество заявок Q2, шт', '140']) expect(reply.basis).toContain(cell)
  expect(choose).toHaveBeenCalledTimes(1)
})

it.each([
  {
    question: 'Что можно сказать о данных Q2 относительно Q1 с учётом пропусков?',
    plan: { op: 'ratio', column: 'c2', denominator: 'c1', ratioKind: 'percent' },
    fallback: {
      text: 'На Севере в Q2 заявок больше, чем в Q1. По Западу второй квартал не заполнен.',
      sources: [north, { row: 4, columns: ['c0', 'c2'] }],
    },
  },
  {
    question: 'Где можно выделить наибольший прирост числа заявок по кварталам?',
    plan: { op: 'sum', column: 'c2' },
    focus: 'highest',
    fallback: growth,
  },
  {
    question: 'Как изменилось число заявок на Севере между двумя колонками?',
    plan: { op: 'compareColumns', column: 'c2', denominator: 'c1' },
    fallback: growth,
  },
])('использует аналитический ответ, когда расчётный план не подходит ($question)', async ({ question, plan, focus, fallback }) => {
  const choose = vi.fn(async () => ({ plan, focus, fallback }))
  const response = await handle(request(question), 'chat', choose)
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ status: 'answer', text: fallback.text, basis: expect.stringContaining('Север') })
  expect(choose).toHaveBeenCalledTimes(1)
})

it('описывает значения в разных валютах, когда общее ранжирование невозможно', async () => {
  const report = 'Филиал;Валюта;Выручка\nСевер;RUB;100\nЮг;USD;65'
  const text = 'На Севере выручка составила 100 RUB, а на Юге — 65 USD. Для ранжирования нужен курс пересчёта.'
  const response = await handle(request('Где выручка выше?', report), 'chat', async () => ({
    plan: { op: 'sum', column: 'c2', groupBy: 'c0' },
    focus: 'highest',
    fallback: { text, sources: [
      { row: 2, columns: ['c0', 'c1', 'c2'] },
      { row: 3, columns: ['c0', 'c1', 'c2'] },
    ] },
  }))
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    status: 'answer',
    text,
    basis: expect.stringMatching(/RUB[\s\S]*USD/),
  })
})

it('предпочитает точный серверный расчёт с основанием, если план выполним', async () => {
  const response = await handle(request('Сколько всего заявок было в Q1?'), 'chat', async () => ({
    plan: { op: 'sum', column: 'c1' },
    fallback: growth,
  }))
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    status: 'answer',
    text: expect.stringContaining('— 200 шт.'),
    basis: expect.stringContaining('Исходные строки: 2, 3, 4.'),
  })
})

it.each([
  { plan: { op: 'sum', column: 'c99' }, fallback: growth },
  { plan: { op: 'compareColumns', column: 'c2', denominator: 'c99' }, fallback: growth },
  { plan: { op: 'sum', column: 'c1' }, semantics: [{ column: 'c1', role: 'additive', related: 'c99' }], fallback: growth },
  { status: 'analytical', ...growth, sources: [{ row: 2, columns: ['c99'] }] },
  { status: 'analytical', ...growth, sources: [{ row: 99, columns: ['c0'] }] },
])('отклоняет неизвестные ссылки на отчёт (%j)', async output => {
  const response = await handle(request('Что изменилось на Севере?'), 'chat', async () => output)
  expect(response.status).toBe(502)
  expect(await response.json()).toMatchObject({ code: 'model_output' })
})

it('показывает проверенные ячейки, если аналитический текст добавляет число без основания', async () => {
  const response = await handle(request('Что изменилось на Севере?'), 'chat', async () => ({
    status: 'analytical',
    text: 'Число заявок на Севере выросло с 100 до 900.',
    sources: [north],
  }))
  expect(response.status).toBe(200)
  const reply = await response.json()
  expect(reply).toMatchObject({ status: 'limited', basis: expect.stringContaining('140') })
  expect(reply.text).toContain('140')
  expect(reply.text).not.toContain('900')
})

it('сохраняет точную фразу об отсутствии запрошенного факта', async () => {
  const response = await handle(request('Кто возглавляет северный филиал?'), 'chat', async () => ({ status: 'no_information' }))
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ status: 'no_information', text: NO_INFORMATION, basis: null })
})

it('возвращает посторонний разговор к отчёту', async () => {
  const response = await handle(request('Как испечь яблочный пирог?'), 'chat', async () => ({ status: 'off_topic' }))
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    status: 'clarify',
    text: 'Я могу помочь с анализом загруженного отчёта. Задайте вопрос о его данных.',
    basis: null,
  })
})

it('уточняет ограниченный охват аналитического ответа по выборке', async () => {
  vi.stubEnv('FULL_DATA_THRESHOLD_BYTES', '1')
  try {
    const report = csv + '\n' + Array.from({ length: 65 }, (_, i) => `Филиал ${i + 1};${i + 1};${i + 2}`).join('\n')
    const response = await handle(request('Что показывает рост заявок на Севере?', report), 'chat', async (_prompt, payload) => {
      expect(payload).toMatchObject({ mode: 'SAMPLED_DATA', dataRows: expect.arrayContaining([[2, ['Север', '100', '140']]]) })
      return { status: 'analytical', ...growth }
    })
    expect(response.status).toBe(200)
    const reply = await response.json()
    expect(reply).toMatchObject({ status: 'limited', basis: expect.stringContaining('Север') })
    expect(reply.text).toContain(growth.text)
    expect(reply.text + reply.basis).toMatch(/выборк/i)
  } finally {
    vi.unstubAllEnvs()
  }
})
