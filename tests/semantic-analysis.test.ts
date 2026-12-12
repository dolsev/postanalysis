import { expect, it, vi } from 'vitest'
import { analyze, answer } from '../lib/analysis'
import { NO_INFORMATION } from '../lib/contracts'
import { profileTable } from '../lib/profile'
import { fitsModelBudget } from '../lib/provider'

const logistics = () => profileTable([
  ['Узел', 'План отправлений, шт.', 'Факт отправлений, шт.', 'Просрочено, шт.'],
  ['Восток', '100', '90', '12'],
  ['Запад', '200', '150', '3'],
])

it('вычисляет после семантического плана и связывает Hero с результатами и графиком', async () => {
  const choose = vi.fn(async () => ({
    domain:'logistics',
    semantics:[{column:'c2',role:'actual',related:'c1'},{column:'c3',role:'additive',related:'c2'}],
    plans:[
      {op:'planVsActual',column:'c2',denominator:'c1',meaning:'непроверенный комментарий модели'},
      {op:'ratio',column:'c3',denominator:'c2'},
      {op:'ratio',column:'c3',denominator:'c2',groupBy:'c0'},
    ],
    claims:[{plan:0},{plan:1}], hero:'{{1}} {{2}} Разберите нагрузку узлов, чтобы уточнить причину отставания.',
    charts:[{plan:2,type:'pie'},{plan:2,type:'bar'}],
  }))
  const dashboard = await analyze(logistics(), choose, 'Данные двух сортировочных узлов')
  expect(choose).toHaveBeenCalledTimes(2)
  expect(choose).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    profiles:expect.any(Array),userContext:'Данные двух сортировочных узлов',
    mode:'FULL_DATA',dataRows:[[2,['Восток','100','90','12']],[3,['Запад','200','150','3']]],
  }))
  expect(dashboard.domain).toBe('logistics')
  expect(dashboard.title).toContain('80%')
  expect(dashboard.narrative).toContain('Разберите нагрузку узлов')
  expect(dashboard.narrative).toContain('6,25%')
  expect(JSON.stringify(dashboard)).not.toContain('непроверенный комментарий модели')
  expect(dashboard.facts[0].basis).toContain('Числитель — 240, знаменатель — 300')
  expect(dashboard.facts[1].basis).toContain('Числитель — 15, знаменатель — 240')
  expect(dashboard.charts?.map(chart => chart.type)).toEqual(['bar'])
  expect(dashboard.charts?.[0].points.map(({label,value}) => ({label,value}))).toEqual([
    {label:'Восток',value:12/90*100},{label:'Запад',value:3/150*100},
  ])
})

it('передаёт в чат проверенный референт лидирующей группы и не ограничивает мерами Hero', async () => {
  const profile = logistics()
  const dashboard = await analyze(profile, async () => ({semantics:[],plans:[{op:'sum',column:'c2'}]}))
  const first = await answer(profile, 'Где фактических отправлений больше всего?', async () => ({
    plan:{op:'sum',column:'c2',groupBy:'c0'},focus:'highest',
  }), [], {semantics:dashboard.semantics})
  expect(first).toMatchObject({status:'answer',text:'Запад — 150 шт.',referent:{filters:[{column:'c0',op:'eq',value:'Запад'}]}})
  const choose = vi.fn(async () => ({plan:{op:'sum',column:'c3',filters:[{column:'c0',op:'eq',value:'Запад'}]}}))
  const second = await answer(profile, 'А сколько у них просрочено?', choose, ['Где фактических отправлений больше всего?'], {
    semantics:dashboard.semantics,referent:first.referent,
  })
  expect(second).toMatchObject({status:'answer',text:expect.stringContaining('— 3 шт.')})
  expect(choose).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({priorPlan:first.referent}))
  const ratio = await answer(profile, 'Какой процент просрочки у них?', async () => ({
    plan:{op:'ratio',column:'c3',denominator:'c2',filters:[{column:'c0',op:'eq',value:'Запад'}]},
    semantics:[{column:'c3',role:'additive',related:'c2'}],
  }), [], {semantics:dashboard.semantics,referent:first.referent})
  expect(ratio).toMatchObject({status:'answer',text:expect.stringContaining('— 2%')})
})

it('отличает отсутствие данных, неопределённость, неподдерживаемый расчёт и недействительную операцию', async () => {
  const profile = logistics()
  expect(await answer(profile, 'Кто руководит узлами?', async () => ({status:'no_information'}))).toMatchObject({status:'no_information',text:NO_INFORMATION})
  expect(await answer(profile, 'Какой итог?', async () => ({status:'clarify',about:'metric'}))).toMatchObject({status:'limited',text:expect.stringContaining('Факт отправлений')})
  const text = 'Гипотеза: меньший объём работы мог упростить выполнение плана.'
  expect(await answer(profile, 'Почему Восток ближе к плану?', async () => ({text}))).toMatchObject({status:'answer',text})
  expect(await answer(profile, 'Какие есть причины?', async () => ({status:'unsupported'}))).toMatchObject({status:'limited'})
  await expect(answer(profile, 'Какой итог?', async () => ({plan:{op:'sum',column:'c99'}}))).rejects.toMatchObject({code:'model_output',status:502})
})

it('показывает предупреждение, когда модель явно предложила расчёт по столбцу с непрозрачным названием', async () => {
  const profile = profileTable([['Точка','X'],['А','3'],['Б','4']])
  const dashboard = await analyze(profile, async () => ({
    semantics:[{column:'c1',role:'additive',meaning:'Число заявок'}],
    plans:[{op:'sum',column:'c1'}],
  }))
  expect(dashboard.title).toBe('X — 7')
  expect(dashboard.warnings).toContain('Смысл или единица столбца «X» требуют уточнения.')
  expect(dashboard.semantics[1]).toMatchObject({role:'unknown',uncertain:true})
})

it('сохраняет ID всех колонок в безопасном контексте для широкого отчёта', async () => {
  const headers = Array.from({length:100}, (_, i) => `Operational report field ${i + 1}`)
  const rows = Array.from({length:8}, (_, r) => headers.map((_, c) => `Category ${r + 1} with descriptive name and code ${c + 1}`))
  const choose = vi.fn(async (_prompt: string, payload: unknown) => {
    expect(fitsModelBudget(_prompt, payload)).toBe(true)
    expect(payload).toMatchObject({profiles:expect.arrayContaining([expect.objectContaining({id:'c99',name:headers[99],kind:'category',hint:'category'})])})
    return {plan:{op:'count'}}
  })
  const result = await answer(profileTable([headers,...rows]), 'Сколько строк?', choose)
  expect(result).toMatchObject({status:'answer',text:'Число строк — 8.'})
  expect(choose).toHaveBeenCalledTimes(1)
})

it('передаёт модели редкие категории небольшого справочника', async () => {
  const profile = profileTable([['Статус', 'Отправления'], ['Доставлено', '700'], ['Задержано', '100'], ['Доставлено', '200']])
  await answer(profile, 'Сколько отправлений задержано?', async (_prompt, payload) => {
    expect(payload).toMatchObject({ mode:'FULL_DATA', dataRows:expect.arrayContaining([[3,['Задержано','100']]]) })
    return { plan: { op: 'sum', column: 'c1', filters: [{ column: 'c0', op: 'eq', value: 'Задержано' }] } }
  })
})

it('сохраняет дневной пик в серии длиннее месяца', async () => {
  const rows = Array.from({length:40}, (_, i) => [new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),i === 17 ? '91' : '5'])
  const dashboard = await analyze(profileTable([['Дата','Отправления'],...rows]), async () => ({
    semantics:[],plans:[{op:'sum',column:'c1',groupBy:'c0',grain:'day'}],charts:[{plan:0,type:'line'}],
  }))
  expect(dashboard.chart?.points).toHaveLength(40)
  expect(dashboard.chart?.points[17]).toMatchObject({label:'2026-01-18',value:91})
  expect(dashboard.title).toContain('2026-01-18')
})

it('показывает дневное изменение рядом с месячной серией из длинного отчёта', async () => {
  const rows = Array.from({length:135}, (_, i) => [new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),i === 114 ? '91' : i === 115 ? '10' : '5'])
  const dashboard = await analyze(profileTable([['Дата','Отправления'],...rows]), async () => ({
    plans:[{op:'sum',column:'c1',groupBy:'c0',grain:'day'},{op:'sum',column:'c1',groupBy:'c0',grain:'month'}],
    claims:[{left:{plan:0,point:'changed'},right:{plan:0,point:'previous'}}],
    hero:'{{1}} На месячном графике можно оценить, насколько этот всплеск повлиял на весь период.',
    charts:[{plan:1,type:'line'}],
  }))
  expect(dashboard.chart?.points).toHaveLength(5)
  expect(dashboard.narrative).toContain('«2026-04-25») выше на 86, чем «2026-04-24» (91 и 5)')
  expect(dashboard.facts[0].basis).toContain('116')
})

it('ищет максимум по всем исходным датам, включая дни вне окна визуализации', async () => {
  const rows = Array.from({length:135}, (_, i) => [new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),String(i < 50 ? 451 + i : i < 100 ? 549 - i : 0)])
  const profile = profileTable([['Дата','Отправления'],...rows])
  const plan = {op:'sum',column:'c1',groupBy:'c0',grain:'day'}
  const dashboard = await analyze(profile, async () => ({semantics:[],plans:[plan],charts:[{plan:0,type:'line'}]}))
  expect(dashboard.chart?.points.map(point => point.label)).not.toContain('2026-02-19')
  expect(dashboard.title).toContain('2026-02-19')
  const result = await answer(profile,'В какой день отправлений было больше всего?',async () => ({plan,focus:'highest'}))
  expect(result).toMatchObject({status:'answer',text:'2026-02-19 — 500.',referent:{filters:[{column:'c0',op:'eq',value:'2026-02-19'}]}})
  expect(result.basis).toContain('Исходные строки: 51')
})

it('разрешает отдельные итоги по валютам и не ранжирует несопоставимые группы', async () => {
  const profile = profileTable([['Узел','ISO 4217','Выручка'],['А','RUB','100'],['Б','USD','50']])
  const plan = {op:'sum',column:'c2',groupBy:'c0'}
  const dashboard = await analyze(profile, async () => ({semantics:[],plans:[plan],charts:[{plan:0,type:'bar'}]}))
  expect(dashboard.chart?.title).toContain('Число строк')
  expect(dashboard.chart?.points.map(point => point.value)).toEqual([1,1])
  const grouped = await answer(profile,'Покажи выручку по узлам',async () => ({plan}))
  expect(grouped.status).toBe('answer')
  expect(grouped.text).toContain('А — 100 RUB')
  expect(grouped.text).toContain('Б — 50 USD')
  const focused = await answer(profile,'В каком узле выручка выше?',async () => ({plan,focus:'highest'}))
  expect(focused).toMatchObject({status:'limited',text:expect.stringContaining('Сравнение ограничено')})
  expect(focused.text).toContain('А — 100 RUB')
  expect(focused.text).toContain('Б — 50 USD')
  expect(focused.referent).toBeUndefined()
})

it('сравнивает на столбчатом графике подписанное отклонение от плана в исходных единицах', async () => {
  const dashboard = await analyze(logistics(), async () => ({
    semantics:[{column:'c2',role:'actual',related:'c1'}],
    plans:[{op:'planVsActual',column:'c2',denominator:'c1'}, {op:'planVsActual',column:'c2',denominator:'c1',groupBy:'c0'}],
    claims:[{plan:0},{plan:1,point:'lowest',field:'delta'}],
    hero:'{{1}} {{2}} Начните разбор отклонения с Запада.',
    charts:[{plan:1,type:'bar'}],
  }))
  expect(dashboard.chart).toMatchObject({title:'Отклонение от плана · Узел',unit:'шт',points:[{label:'Восток',value:-10},{label:'Запад',value:-50}]})
  expect(dashboard.narrative).toContain('80%')
  expect(dashboard.narrative).toContain('(«Запад») — -50 шт')
  expect(dashboard.facts[1].basis).toContain('Числитель — 150, знаменатель — 200')
})

it('показывает допустимую сумму единственной аддитивной меры при пустом плане', async () => {
  const choose = vi.fn(async () => ({ semantics: [], plans: [] }))
  const report = profileTable([['Точка', 'Расходы, руб.'], ['А', '20'], ['Б', '180'], ['А', '']])
  const dashboard = await analyze(report, choose)
  expect(dashboard.facts[0]).toMatchObject({ value: 200, basis: expect.stringContaining('2 из 3') })
  expect(choose).toHaveBeenCalledTimes(2)
})

it('проверяет предложенную долю из двух явно типизированных колонок по каждой строке', async () => {
  const choose = async () => ({ plan: { op: 'ratio', column: 'c2', denominator: 'c1' },
    semantics: [{ column: 'c1', role: 'additive' }, { column: 'c2', role: 'additive' }] })
  const report = (inTime: string) => profileTable([['Точка', 'Отправлено', 'В срок'], ['А', '20', inTime], ['Б', '80', '60']])
  expect(await answer(report('20'), 'Доля доставленных в срок?', choose)).toMatchObject({ status: 'answer', text: expect.stringContaining('80%') })
  expect(await answer(report('21'), 'Доля доставленных в срок?', choose)).toMatchObject({
    status:'limited', text:expect.stringContaining('Максимум · В срок — 60.'), basis:expect.stringContaining('Исходные строки'),
  })
  const incomplete = profileTable([['Точка', 'Отправлено, шт.', 'В срок'], ['А', '20', '10'], ['Б', '80', '']])
  expect(await answer(incomplete, 'Доля доставленных в срок?', choose)).toMatchObject({
    status:'answer', text:expect.stringContaining('50%'), basis:expect.stringContaining('Расчёт выполнен только по строкам с заполненными парами'),
  })
})
