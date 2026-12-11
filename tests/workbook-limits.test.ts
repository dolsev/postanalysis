import { it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { strToU8, strFromU8, unzipSync, zipSync } from 'fflate'
import { workbook } from '../lib/workbook'
import { XLSX_EXPANDED_LIMIT } from '../lib/contracts'

const original = unzipSync(readFileSync('public/demo/regions.xlsx'))
const sheetPath = Object.keys(original).find(key=>key.startsWith('xl/worksheets/') && key.endsWith('.xml'))!
function modified(path: string, value: Uint8Array) {
  return Buffer.from(zipSync({...original,[path]:value}))
}
it('отклоняет сжатую книгу с чрезмерной распаковкой', async () => {
  const bytes = modified('xl/bomb.xml', new Uint8Array(XLSX_EXPANDED_LIMIT + 1))
  expect(bytes.length).toBeLessThan(1048576)
  await expect(workbook(bytes)).rejects.toMatchObject({code:'xlsx'})
})
it('ограничивает разреженную матрицу до выделения памяти', async () => {
  const xml = strFromU8(original[sheetPath]).replace('r="A2"','r="A9999999"')
  await expect(workbook(modified(sheetPath,strToU8(xml)))).rejects.toMatchObject({code:'xlsx'})
})
it('отклоняет внешние XML-сущности', async () => {
  const xml = '<!DOCTYPE x [<!ENTITY x SYSTEM "file:///test">]>' + strFromU8(original[sheetPath])
  await expect(workbook(modified(sheetPath,strToU8(xml)))).rejects.toMatchObject({code:'xlsx'})
})
it('использует сохранённое значение формулы с предупреждением', async () => {
  const xml = strFromU8(original[sheetPath]).replace('<v>4</v>','<f>2+2</f><v>4</v>')
  expect(xml).toContain('<f>')
  const result = await workbook(modified(sheetPath,strToU8(xml)), 'Север')
  expect(result.data?.[1][0]).toBe('4')
  expect(result.warnings[0]).toContain('не пересчитывались')
})
it('отклоняет формулу без сохранённого результата', async () => {
  const xml = strFromU8(original[sheetPath]).replace('<v>4</v>','<f>2+2</f>')
  await expect(workbook(modified(sheetPath,strToU8(xml)))).rejects.toMatchObject({code:'xlsx'})
})
