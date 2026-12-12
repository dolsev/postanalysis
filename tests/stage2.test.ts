import { it, expect, vi } from 'vitest'
import { textReport } from '../lib/text'
import { answer } from '../lib/analysis'
import { profileTable } from '../lib/profile'
import { handle } from '../lib/http'
import { cloudflare } from '../lib/provider'
import { BODY_LIMIT, NO_INFORMATION } from '../lib/contracts'

function upload(data: Uint8Array | string, name = 'report.csv') {
 const content: BlobPart=typeof data==='string'?data:data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength) as ArrayBuffer
 const form=new FormData(); form.append('file',new Blob([content]),name)
 return new Request('http://localhost/api/analyze',{method:'POST',body:form})
}
it('рассчитывает среднее по выбранной группе полного отчёта', async()=>{
 const p=profileTable([['Регион','Количество'],['Юг','2'],['Север','100'],['Юг','6']])
 const result=await answer(p,'Среднее на юге?',async()=>({plan:{op:'avg',column:'c1',filters:[{column:'c0',op:'eq',value:'Юг'}]}}))
 expect(result.text).toContain('— 4.')
})
it('проверяет предложение полностью, сохраняя отрицание',async()=>{
 const source='Продажи не выросли. Планируем рост.'
 expect(await textReport(source,null,async()=>({quoteIds:['s99']})))
  .toMatchObject({facts:[{basis:'Продажи не выросли.\nПланируем рост.'}],chart:null,narrative:source})
 expect(await textReport(source,'Выросли ли продажи?',async()=>({reply:{kind:'quote',quoteIds:['s0']}})))
  .toMatchObject({status:'answer',text:'Продажи не выросли.',basis:'Продажи не выросли.'})
 expect(await textReport(source,'Что планируется?',async()=>({reply:{kind:'quote',quoteIds:['s1']}})))
  .toMatchObject({status:'answer',text:'Планируем рост.',basis:'Планируем рост.'})
})

it('сохраняет подтверждённую цитату TXT при ошибках других компонентов', async () => {
 const choose = vi.fn(async () => ({quoteIds:[false,'s99','s0'],observations:{invalid:true},extra:'ignored'}))
 const response = await handle(upload('Дежурный телескоп недоступен. Причина в отчёте не указана.', 'report.txt'), 'analyze', choose)
 expect(response.status).toBe(200)
 expect(await response.json()).toMatchObject({
  narrative:'Дежурный телескоп недоступен. Причина в отчёте не указана.',
  facts:[{basis:'Дежурный телескоп недоступен.\nПричина в отчёте не указана.'}], chart:null,
 })
 expect(choose).toHaveBeenCalledTimes(1)
})

it('возвращает понятную ошибку для CSV с невалидным UTF-8 и не вызывает AI',async()=>{
 const choose=vi.fn()
 const response=await handle(upload(new Uint8Array([0x66,0x6f,0x80,0x6f])), 'analyze', choose)
 expect(response.status).toBe(400)
 expect((await response.json()).code).toBe('encoding')
 expect(choose).not.toHaveBeenCalled()
})

it('отклоняет повреждённый XLSX до вызова AI',async()=>{
 const response=await handle(upload('не zip-книга','bad.xlsx'),'analyze',vi.fn())
 expect(response.status).toBe(422)
 expect((await response.json()).code).toBe('xlsx')
})

it('ограничивает размер всего multipart тела до разбора формы',async()=>{
 const body='x'.repeat(BODY_LIMIT+1)
 const req=new Request('http://localhost/api/analyze',{method:'POST',headers:{'content-type':'multipart/form-data; boundary=x','content-length':String(body.length)},body})
 const choose=vi.fn()
 const response=await handle(req,'analyze',choose)
 expect(response.status).toBe(413)
 expect((await response.json()).code).toBe('size')
 expect(choose).not.toHaveBeenCalled()
})

it('превращает зависший облачный запрос в контролируемую ошибку доступности',async()=>{
 vi.stubEnv('CLOUDFLARE_ACCOUNT_ID','test-account')
 vi.stubEnv('CLOUDFLARE_API_TOKEN','test-token')
 vi.stubGlobal('fetch',vi.fn(async()=>{throw new Error('simulated timeout')}))
 try {
  await expect(cloudflare('instructions',{facts:[]})).rejects.toMatchObject({code:'unavailable',status:503})
 } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs() }
})

it('не принимает неизвестный идентификатор столбца от модели',async()=>{
 const p=profileTable([['Регион','Количество'],['Север','1']])
 await expect(answer(p,'Каков итог?',async()=>({plan:{op:'sum',column:'c99'}}))).rejects.toThrow('основание')
})

it('считает выборочную сумму только по точному фильтру, пропуская пустые значения',async()=>{
 const p=profileTable([['Регион','Количество'],['Юг','2'],['Север','100'],['Юг',''],['Юг','6']])
 const result=await answer(p,'Сколько на юге?',async()=>({plan:{op:'sum',column:'c1',filters:[{column:'c0',op:'eq',value:'Юг'}]}}))
 expect(result.text).toContain('— 8.')
 expect(result.basis).toContain('Исходные строки: 2, 5')
 expect(result.basis).toContain('Значений в расчёте: 2')
})

it('возвращает пустой ответ, когда точный фильтр не находит строк',async()=>{
 const p=profileTable([['Регион','Количество'],['Юг','2'],['Север','3']])
 const result=await answer(p,'На западе?',async()=>({plan:{op:'avg',column:'c1',filters:[{column:'c0',op:'eq',value:'Запад'}]}}))
 expect(result.text).toBe('В этом отчете нет такой информации')
 expect(result.basis).toBeNull()
})

it.each([
  [['Где больше отправлений?'], [{question:'Где больше отправлений?'}]],
  [[{question:'Где больше отправлений?',answer:'На Юге.'}], [{question:'Где больше отправлений?',answer:'На Юге.'}]],
])('принимает оба формата истории и возвращает NO_INFORMATION для отсутствующего показателя (%j)', async (history, expected) => {
  const form = new FormData()
  form.append('file', new Blob(['Регион;Количество\nЮг;12']), 'report.csv')
  form.append('question', 'А кто там руководитель?')
  form.append('history', JSON.stringify(history))
  const choose = vi.fn(async () => ({status:'no_information'}))
  const response = await handle(new Request('http://localhost/api/chat', {method:'POST',body:form}), 'chat', choose)
  expect(response.status).toBe(200)
  expect(choose).toHaveBeenCalledWith(expect.stringContaining('строго верни {"status":"no_information"}'),
    expect.objectContaining({history:expected}), expect.any(Object))
  expect(await response.json()).toMatchObject({status:'no_information',text:NO_INFORMATION,basis:null})
})

it('пишет в серверный журнал метаданные без содержимого отчёта, вопроса и подписанного контекста', async () => {
  const cell = 'ПРОВЕРКА_СОДЕРЖИМОГО_ЯЧЕЙКИ'
  const question = 'ПРОВЕРКА_СОДЕРЖИМОГО_ВОПРОСА'
  const secret = 'fixture-context-signing-key-not-a-production-secret'
  const log = vi.spyOn(console,'info').mockImplementation(() => {})
  vi.stubEnv('REPORT_CONTEXT_SECRET',secret)
  try {
    const form = new FormData()
    form.append('file',new Blob(['Группа;Количество\n' + cell + ';12']),'synthetic-private-report.csv')
    form.append('question',question)
    const response = await handle(new Request('http://localhost/api/chat',{method:'POST',body:form}), 'chat',
      async () => ({plan:{op:'sum',column:'c1',filters:[{column:'c0',op:'eq',value:cell}]}}))
    const reply = await response.json()
    expect(reply).toMatchObject({status:'answer',chatContext:expect.any(String),basis:expect.stringContaining(cell)})
    const entry = String(log.mock.calls[0][0])
    expect(JSON.parse(entry)).toMatchObject({action:'chat',code:'ok',modelCalls:1})
    for (const text of [cell,question,secret,reply.chatContext,'synthetic-private-report.csv']) expect(entry).not.toContain(text)
  } finally {
    log.mockRestore()
    vi.unstubAllEnvs()
  }
})
