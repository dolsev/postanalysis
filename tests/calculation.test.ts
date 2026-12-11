import { expect, it } from 'vitest'
import { calculate, calculationSchema } from '../lib/calculation'
import { profileCSV, profileTable } from '../lib/profile'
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
const calc = (plan: unknown) => calculate(p, calculationSchema.parse(plan))
it('сохраняет номера строк CSV после пустых и многострочных записей', () => {
  const data = profileCSV(new TextEncoder().encode('Регион;Количество\n\n"Юг\nрайон";5\nСевер;6'))
  expect(data.rowNumbers).toEqual([4,5])
})
it('считает новый показатель по полной таблице за выбранный период', () => {
  const result = calc({op:'sum',column:'Расходы, руб.',filters:[{column:'Дата',op:'gte',value:'2026-02-01'}]})
  expect(result.text).toBe('Сумма — 120.')
  expect(result.basis).toContain('Значений в расчёте: 2')
})
it('показывает группы, ноль не смешивается с пропуском', () => {
  expect(calc({op:'sum',column:'Расходы, руб.',groupBy:'Регион'}).text).toBe('Юг — 60\nСевер — 140')
  const zeros = profileTable([['Значение'],['0'],['']])
  expect(calculate(zeros,calculationSchema.parse({op:'avg',column:'Значение'})).text).toBe('Среднее — 0.')
})
it('проверяет знаменатель и считает долю по всем строкам', () => {
  expect(calc({op:'share',column:'Расходы, руб.',filters:[{column:'Регион',value:'Юг'}],baselineFilters:[]}).text).toBe('Доля — 30%.')
  expect(() => calc({op:'share',column:'Расходы, руб.',filters:[],baselineFilters:[{column:'Регион',value:'Юг'}]})).toThrow()
})
it('вычисляет изменение между непересекающимися периодами', () => {
  expect(calc({op:'change',column:'Расходы, руб.',filters:[{column:'Дата',op:'gte',value:'2026-02-01'}],baselineFilters:[{column:'Дата',op:'lt',value:'2026-02-01'}]}).text).toBe('Изменение — 50%.')
})
it('не усредняет коды и отклоняет несуществующий столбец', () => {
  expect(calc({op:'avg',column:'Код'}).text).toBe('В этом отчете нет такой информации')
  expect(() => calc({op:'sum',column:'Вымышленный'})).toThrow()
})
it('нормализует русские даты и считает ноль совпавших строк', () => {
  const dates = profileTable([['Дата','Расход'],['01.02.2026','5'],['01.01.2026','100']])
  const result = calculate(dates,calculationSchema.parse({op:'sum',column:'Расход',filters:[{column:'Дата',op:'gte',value:'2026-02-01'}]}))
  expect(result.text).toBe('Сумма — 5.')
  expect(calc({op:'count',column:'Регион',filters:[{column:'Регион',value:'Запад'}]}).text).toBe('Число строк — 0.')
})
it('не суммирует разные единицы одного числового столбца', () => {
  const mixed = profileTable([['Значение','Единица'],['10','руб.'],['20','USD']])
  expect(mixed.facts).toHaveLength(1)
  expect(calculate(mixed,calculationSchema.parse({op:'sum',column:'Значение'})).text).toContain('разные меры')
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
    const response = await handle(new Request('http://localhost/api/analyze',{method:'POST',body:form}), 'analyze', async()=>({factId:'sum-0',chartId:null}))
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
  {quote:'На Севере за январь обработано 20 заказов.',metric:'заказов',value:20,unit:'заказов',category:'Севере',period:'январь'},
  {quote:'На Юге за январь обработано 30 заказов.',metric:'заказов',value:30,unit:'заказов',category:'Юге',period:'январь'},
  {quote:'План на Западе за январь — 90 заказов.',metric:'заказов',value:90,unit:'заказов',category:'Западе',period:'январь'},
]
it('не включает прогноз в график фактов', async () => {
  const result = await textReport(source,null, async()=>({quotes:[observations[0].quote],observations}))
  expect('chart' in result && result.chart?.points.map(p=>p.value)).toEqual([20,30])
})
it('проверяет число, показатель и дословную цитату', async () => {
  await expect(textReport(source,null,async()=>({quotes:[observations[0].quote],observations:[{...observations[0],value:200}]}))).rejects.toThrow()
  await expect(textReport(source,null,async()=>({quotes:[observations[0].quote],observations:[{...observations[0],metric:'доход'}]}))).rejects.toThrow()
})
it('считает по выбранным наблюдениям и цитирует основание', async () => {
  let calls = 0
  const result = await textReport(source,'Всего обработано?',async()=>++calls===1
    ? {quotes:[observations[0].quote],observations}
    : {op:'sum',observationIds:['observation-0','observation-1']})
  expect('text' in result && result.text).toBe('Сумма — 50 заказов.')
})
