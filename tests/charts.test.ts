import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { profileCSV, profileTable } from '../lib/profile'
import { analyze } from '../lib/analysis'
import { executeTableOperation, type TableOperation } from '../lib/calculation'
import type { Profile } from '../lib/contracts'
import { validateTableSemantics, type TableSemantics } from '../lib/table-semantics'
import { workbook } from '../lib/workbook'
import { demos } from '../lib/demos'

const profile = () => profileCSV(readFileSync('public/demo/logistics.csv'))
const run = (p: Profile, plan: TableOperation, roles: TableSemantics = []) =>
  executeTableOperation(p, validateTableSemantics(p, roles), plan)

it('строит разные разрезы по всем строкам с общей суммой 1000', () => {
  const p = profile()
  const plan = {op:'sum',column:'c1'} as const
  expect(run(p, {...plan,groupBy:'c0'}).points?.map(point=>point.value)).toEqual([300,450,250])
  expect(run(p, {...plan,groupBy:'c2'}).points).toMatchObject([{label:'2026-01-01',value:480},{label:'2026-02-01',value:520}])
  const status = run(p, {...plan,groupBy:'c3'})
  expect(status.points?.map(point=>point.value)).toEqual([690,100,210])
  expect(status.denominator).toBe(1000)
  expect(status.allowedTypes).toContain('donut')
})

it('валидирует три выбранных моделью графика разных типов', async () => {
  const p = profile()
  const result = await analyze(p, async()=>({
    semantics:[],
    plans:[
      {op:'sum',column:'c1'},
      {op:'sum',column:'c1',groupBy:'c0'},
      {op:'sum',column:'c1',groupBy:'c2'},
      {op:'sum',column:'c1',groupBy:'c3'},
    ],
    claims:[{plan:0,point:'highest'}],
    charts:[
      {plan:1,type:'bar'},
      {plan:2,type:'line'},
      {plan:3,type:'donut'},
    ],
  }))
  expect(result.charts?.map(c=>c.type)).toEqual(['bar','line','donut'])
  expect(result.chart?.id).toBe('planned-1')
  expect(result.facts[0].value).toBe(1000)
})

it('показывает один допустимый график при повторах или несовместимых типах', async () => {
  const p = profileTable([['Регион','Отправления'],['Север','300'],['Юг','250']])
  const result = await analyze(p, async()=>({semantics:[],plans:[{op:'sum',column:'c1',groupBy:'c0'}],charts:[
    {plan:0,type:'line'}, {plan:0,type:'bar'}, {plan:0,type:'pie'},
  ]}))
  expect(result.charts?.map(c=>c.type)).toEqual(['bar'])
})

it('добавляет к выбору модели отдельный разрез из плана и ещё один из таблицы', async () => {
  const result = await analyze(profile(), async () => ({
    plans:[
      {op:'sum',column:'c1',groupBy:'c0'},
      {op:'sum',column:'c1',groupBy:['c0'],sort:'value-desc',top:2},
      {op:'sum',column:'c1',groupBy:'c2'},
    ],
    charts:[{plan:0,type:'donut'},{plan:1,type:'bar'},{plan:2,type:'pie'}],
  }))
  expect(result.charts?.map(({id,type,dimension}) => ({id,type,dimension}))).toEqual([
    {id:'planned-0',type:'donut',dimension:'Регион'},
    {id:'planned-2',type:'line',dimension:'Дата'},
    {id:'fallback-0',type:'bar',dimension:'Статус'},
  ])
  expect(result.chart).toBe(result.charts?.[0])
  expect(result.charts?.[2].points.map(point => point.value)).toEqual([690,100,210])
})

it('не повторяет отдельной карточкой метрики, совмещённые в одном графике', async () => {
  const p = profileTable([['Филиал','Продажи, руб.','Затраты, руб.','Заявки, шт.'],
    ['А','30','10','5'],['Б','50','30','6']])
  const result = await analyze(p, async () => ({
    plans:[1,2,3].map(column => ({op:'sum',column:'c' + column,groupBy:'c0'})),
    charts:[{plan:0,series:[1]},{plan:1,type:'donut'}],
  }))
  expect(result.chart?.metrics).toEqual(['Продажи, руб.','Затраты, руб.'])
  expect(result.charts?.map(chart => chart.id)).toEqual(['planned-0','planned-2'])
})

it('запрещает круговые графики с отрицательными значениями и пропусками', () => {
  const p = profileCSV(readFileSync('public/demo/edge-cases.csv'))
  const roles: TableSemantics = [{column:'c2',role:'additive'}]
  const plan = {op:'sum',column:'c2'} as const
  expect(run(p,plan,roles).value).toBe(29.5)
  expect(run(p,{...plan,groupBy:'c1'},roles).allowedTypes).toEqual(['bar'])
  expect(run(p,{...plan,groupBy:'c3'},roles).allowedTypes).toEqual(['line'])
  const missing = profileTable([['Группа','Сумма'],['А','10'],['Б','20'],['Б','']])
  expect(run(missing,{op:'sum',column:'c1',groupBy:'c0'}).allowedTypes).toEqual(['bar'])
})

it('сортирует дневной ряд и агрегирует дни при явно выбранных месяцах', () => {
  const data = [['Дата','Сумма']]
  for (let day=35;day>=1;day--) {
    const date = new Date(Date.UTC(2026,0,day)).toISOString().slice(0,10)
    data.push([date,'1'])
  }
  const p = profileTable(data)
  const grouped = {op:'sum',column:'c1',groupBy:'c0'} as const
  const daily = run(p,grouped)
  expect(daily.points).toHaveLength(35)
  expect(daily.points?.[0].label).toBe('2026-01-01')
  const monthly = run(p,{...grouped,grain:'month'})
  expect(monthly.points).toMatchObject([{label:'2026-01',value:31},{label:'2026-02',value:4}])
  expect(monthly.timeGrain).toBe('month')
})

it('не разрешает график для единственной группы', () => {
  const profile = profileTable([['Группа','Количество'],['Юг','4']])
  expect(run(profile,{op:'sum',column:'c1',groupBy:'c0'}).allowedTypes).toEqual([])
})

it('содержит пять доступных демо и независимо проверенные итоги книги', async () => {
  expect(demos).toHaveLength(5)
  for (const demo of demos) expect(readFileSync('public/demo/'+demo.file).length).toBeGreaterThan(0)
  const bytes = readFileSync('public/demo/branches.xlsx')
  const north = await workbook(bytes,'Север')
  const south = await workbook(bytes,'Юг')
  const northProfile = profileTable(north.data!)
  const southProfile = profileTable(south.data!)
  expect(run(northProfile,{op:'sum',column:'c'+northProfile.headers.indexOf('Обращения')}).value).toBe(160)
  expect(run(southProfile,{op:'sum',column:'c'+southProfile.headers.indexOf('Обращения')}).value).toBe(240)
})
