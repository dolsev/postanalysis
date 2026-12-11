import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { profileCSV, profileTable } from '../lib/profile'
import { analyze } from '../lib/analysis'
import { workbook } from '../lib/workbook'
import { demos } from '../lib/demos'

const profile = () => profileCSV(readFileSync('public/demo/logistics.csv'))

it('строит разные разрезы по всем строкам с общей суммой 1000', () => {
  const p = profile()
  expect(p.series).toHaveLength(3)
  expect(p.series.find(s=>s.dimension==='Регион')?.points.map(p=>p.value)).toEqual([300,450,250])
  expect(p.series.find(s=>s.dimension==='Дата')?.points).toEqual([{label:'2026-01-01',value:480},{label:'2026-02-01',value:520}])
  const status = p.series.find(s=>s.dimension==='Статус')!
  expect(status.points.map(p=>p.value)).toEqual([690,100,210])
  expect(status.denominator).toBe(1000)
  expect(status.allowedTypes).toContain('donut')
})

it('валидирует три выбранных моделью графика разных типов', async () => {
  const p = profile()
  const result = await analyze(p, async()=>({
    factId:'sum-1',
    charts:[
      {seriesId:'bar-1',type:'bar'},
      {seriesId:'series-1-2',type:'line'},
      {seriesId:'series-1-3',type:'donut'},
    ],
  }))
  expect(result.charts?.map(c=>c.type)).toEqual(['bar','line','donut'])
  expect(result.chart?.id).toBe('bar-1')
})

it('отклоняет повторы и семантически неверный тип', async () => {
  const p = profile()
  await expect(analyze(p,async()=>({factId:'sum-1',charts:[{seriesId:'bar-1',type:'line'}]}))).rejects.toMatchObject({code:'model_output'})
  await expect(analyze(p,async()=>({factId:'sum-1',charts:[{seriesId:'bar-1',type:'bar'},{seriesId:'bar-1',type:'pie'}]}))).rejects.toMatchObject({code:'model_output'})
})

it('запрещает круговые графики с отрицательными значениями и пропусками', () => {
  const p = profileCSV(readFileSync('public/demo/edge-cases.csv'))
  expect(p.facts.find(f=>f.column)?.value).toBe(29.5)
  expect(p.series).toHaveLength(2)
  expect(p.series.every(s=>!s.allowedTypes?.includes('pie'))).toBe(true)
  const missing = profileTable([['Группа','Сумма'],['А','10'],['Б','20'],['Б','']])
  expect(missing.series[0].allowedTypes).toEqual(['bar'])
})

it('сортирует даты и объединяет длинный ежедневный ряд по месяцам без потерь', () => {
  const data = [['Дата','Сумма']]
  for (let day=35;day>=1;day--) {
    const date = new Date(Date.UTC(2026,0,day)).toISOString().slice(0,10)
    data.push([date,'1'])
  }
  const p = profileTable(data)
  expect(p.series[0].points).toEqual([{label:'2026-01',value:31},{label:'2026-02',value:4}])
  expect(p.series[0].basis).toContain('месяцам')
})

it('оставляет пустой каталог для единственного значения', () => {
  expect(profileTable([['Количество'],['4']]).series).toEqual([])
})

it('содержит пять доступных демо и независимо проверенные итоги книги', async () => {
  expect(demos).toHaveLength(5)
  for (const demo of demos) expect(readFileSync('public/demo/'+demo.file).length).toBeGreaterThan(0)
  const bytes = readFileSync('public/demo/branches.xlsx')
  const north = await workbook(bytes,'Север')
  const south = await workbook(bytes,'Юг')
  expect(profileTable(north.data!).facts.find(f=>f.column==='Обращения')?.value).toBe(160)
  expect(profileTable(south.data!).facts.find(f=>f.column==='Обращения')?.value).toBe(240)
})
