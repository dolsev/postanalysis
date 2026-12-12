import { expect, it } from 'vitest'
import { executeTableOperation, tableOperationSchema } from '../lib/calculation'
import { profileCSV, profileTable } from '../lib/profile'
import { validateTableSemantics } from '../lib/table-semantics'
import type { Profile } from '../lib/contracts'
import { textReport } from '../lib/text'
import { workbook } from '../lib/workbook'
import { readFileSync } from 'node:fs'
import { handle } from '../lib/http'

const p = profileTable([
  ['Дата', 'Регион', 'Расходы, руб.', 'Код'],
  ['2026-01-01', 'Юг', '20', '001'],
  ['2026-01-02', 'Север', '60', '002'],
  ['2026-02-01', 'Юг', '40', '003'],
  ['2026-02-02', 'Север', '80', '004'],
  ['2026-02-03', 'Юг', '', '005'],
])
const calc = (plan: unknown, profile: Profile = p) => executeTableOperation(profile,
  validateTableSemantics(profile, []), tableOperationSchema.parse(plan))
it('сохраняет номера строк CSV после пустых и многострочных записей', () => {
  const data = profileCSV(new TextEncoder().encode('Регион;Количество\n\n"Юг\nрайон";5\nСевер;6'))
  expect(data.rowNumbers).toEqual([4,5])
})
it('считает новый показатель по полной таблице за выбранный период', () => {
  const result = calc({op:'sum',column:'c2',filters:[{column:'c0',op:'gte',value:'2026-02-01'}]})
  expect(result).toMatchObject({value:120,unit:'RUB'})
  expect(result.basis).toContain('Значений в расчёте: 2')
})
it('показывает группы, ноль не смешивается с пропуском', () => {
  expect(calc({op:'sum',column:'c2',groupBy:'c1'}).points).toMatchObject([{label:'Юг',value:60},{label:'Север',value:140}])
  const zeros = profileTable([['Количество','Группа'],['0','А'],['','Б']])
  const result = calc({op:'avg',column:'c0'},zeros)
  expect(result.value).toBe(0)
  expect(result.basis).toContain('1 из 2')
})
it('проверяет знаменатель и считает долю по всем строкам', () => {
  expect(calc({op:'share',column:'c2',filters:[{column:'c1',value:'Юг'}],baselineFilters:[]}).value).toBe(30)
  expect(calc({op:'share',column:'c2',baselineFilters:[{column:'c1',value:'Юг'}]}).status).toBe('unsupported')
})
it('вычисляет изменение между непересекающимися периодами', () => {
  expect(calc({op:'change',column:'c2',filters:[{column:'c0',op:'gte',value:'2026-02-01'}],baselineFilters:[{column:'c0',op:'lt',value:'2026-02-01'}]}).value).toBe(50)
})
it('проверяет охват наблюдаемых дат при сравнении итогов', () => {
  const shipments = profileTable([
    ['Дата','Количество отправлений'],
    ['2026-02-01','10'], ['2026-02-08','20'], ['2026-02-15','80'],
  ])
  for (const op of ['change', 'difference']) {
    expect(calc({op,column:'c1',filters:[{column:'c0',value:'2026-02-15'}],
      baselineFilters:[{column:'c0',op:'lt',value:'2026-02-15'}]}, shipments))
      .toMatchObject({status:'clarify',text:expect.stringContaining('разное число наблюдаемых периодов')})
  }
})
it('не усредняет коды и отклоняет несуществующий столбец', () => {
  expect(calc({op:'avg',column:'c3'}).status).toBe('unsupported')
  expect(calc({op:'sum',column:'c99'}).status).toBe('unsupported')
})
it('нормализует русские даты и считает ноль совпавших строк', () => {
  const dates = profileTable([['Дата','Расход'],['01.02.2026','5'],['01.01.2026','100']])
  expect(calc({op:'sum',column:'c1',filters:[{column:'c0',op:'gte',value:'2026-02-01'}]},dates).value).toBe(5)
  expect(calc({op:'count',filters:[{column:'c1',value:'Запад'}]}).text).toBe('Число строк — 0.')
})
it('не суммирует разные единицы одного числового столбца', () => {
  const mixed = profileTable([['Затраты','Единица'],['10','руб.'],['20','USD']])
  expect(calc({op:'sum',column:'c0'},mixed).text).toContain('разные меры')
})
it('читает оба реальных листа и сохраняет их изоляцию', async () => {
  const bytes = readFileSync('public/demo/regions.xlsx')
  const catalog = await workbook(bytes)
  expect(catalog.sheets).toEqual(['Север','Юг'])
  expect(catalog.data).toBeNull()
  const north = await workbook(bytes, 'Север')
  const south = await workbook(bytes, 'Юг')
  expect(north.data).not.toEqual(south.data)
  await expect(workbook(bytes,'Запад')).rejects.toMatchObject({code:'sheet'})
  for (const sheet of catalog.sheets) {
    const form = new FormData()
    form.append('file',new Blob([bytes]),'report.xlsx')
    form.append('sheet',sheet)
    const response = await handle(new Request('http://localhost/api/analyze',{method:'POST',body:form}), 'analyze', async()=>({
      semantics: [{ column: 'c0', role: 'additive' }], plans: [{ op: 'sum', column: 'c0' }],
    }))
    expect(response.status).toBe(200)
    expect((await response.json()).facts[0].value).toBe(sheet === 'Север' ? 4 : 8)
  }
})
it('отклоняет текст с неверной кодировкой', async () => {
  const form = new FormData()
  form.append('file',new Blob([new Uint8Array([0xff])]),'report.txt')
  const response = await handle(new Request('http://localhost/api/analyze',{method:'POST',body:form}), 'analyze')
  expect(response.status).toBe(400)
  expect((await response.json()).code).toBe('encoding')
})
it('ограничивает клиентскую историю на сервере', async () => {
  const form = new FormData()
  form.append('file',new Blob(['Количество\n1']),'report.csv')
  form.append('question','Сколько?')
  form.append('history',JSON.stringify(Array(5).fill('Сколько?')))
  const response = await handle(new Request('http://localhost/api/chat',{method:'POST',body:form}), 'chat')
  expect(response.status).toBe(400)
  expect((await response.json()).code).toBe('history')
})
const source = 'На Севере за январь обработано 20 заказов. На Юге за январь обработано 30 заказов. План на Западе за январь — 90 заказов.'
const observations = [
  {id:'n0',metric:'заказов',unit:'заказов',category:'Севере',period:'январь',semantics:'amount',modality:'actual'},
  {id:'n1',metric:'заказов',unit:'заказов',category:'Юге',period:'январь',semantics:'amount',modality:'actual'},
  {id:'n2',metric:'заказов',unit:'заказов',category:'Западе',period:'январь',semantics:'amount',modality:'plan'},
]
it('не включает прогноз в график фактов', async () => {
  const result = await textReport(source,null, async()=>({quoteIds:['s0'],observations}))
  expect(result.chart?.points.map(p=>p.value)).toEqual([20,30])
})
it('проверяет ID числа, показатель и дословную цитату', async () => {
  const result = await textReport(source,null,async()=>({
    quoteIds:['s0'],observations:[{...observations[0],id:'n200'},{...observations[1],metric:'доход'}],
  }))
  expect(result.textContext.observations).toEqual([])
  expect(result.narrative).toBe('На Севере за январь обработано 20 заказов. На Юге за январь обработано 30 заказов.')
})
it('считает по всем подходящим наблюдениям и цитирует основание', async () => {
  const result = await textReport(source,'Всего обработано?',async()=>({
    observations, reply:{kind:'aggregate',op:'sum',scope:'report',anchorId:'n0'},
  }))
  expect(result).toMatchObject({status:'answer',text:'Сумма — 50 заказов.'})
  expect(result.basis).toContain('На Юге за январь обработано 30 заказов.')
})
