import { readFileSync } from 'node:fs'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, expect, it, vi } from 'vitest'
import { analyze, answer, type AnalysisIssues } from '../lib/analysis'
import { executeTableOperation, tableOperationSchema } from '../lib/calculation'
import { handle } from '../lib/http'
import { ReportError } from '../lib/contracts'
import { profileTable } from '../lib/profile'
import { AI_MODEL, cloudflare, fitsModelBudget } from '../lib/provider'
import { tableInput } from '../lib/table-input'
import { validateTableSemantics } from '../lib/table-semantics'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const signalProfile = (count: number, at: number, padding = '') => profileTable([
  ['Дата','Подразделение','Количество проб','Примечание'],
  ...Array.from({length:count}, (_, i) => [
    new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), 'Контроль', i === at ? '918' : '80', padding,
  ]),
])
const resultRef = (plan: number) => ({left:{plan}})
const extreme = (plan: number) => ({left:{plan,point:'highest'},right:{plan,point:'lowest'},compare:'higher'})

it('передаёт весь отчёт аналитику, а специалисту его черновик и сохраняет авторский контекст после проверки', async () => {
  const p = signalProfile(5, 1)
  const draft = 'В начале января нагрузка лаборатории выросла до 9999 проб. Это важно для оценки нагрузки из-за аварии. Это важно для планирования смен лаборатории.'
  const input = {mode:'FULL_DATA',dataRows:p.records.map((row,i) => [p.rowNumbers[i],row])}
  const choose = vi.fn()
    .mockImplementationOnce(async (prompt, data, options) => {
      expect(prompt).not.toContain('plans')
      expect(options).toEqual({format:'text'})
      expect(data).toMatchObject(input)
      return draft
    })
    .mockImplementationOnce(async (_prompt, data, options) => {
      expect(data).toMatchObject({...input,analysis:draft})
      expect(options).toBeUndefined()
      return {
        plans:[{op:'sum',column:'c2',groupBy:'c0'}],
        claims:[{plan:0,group:'2026-01-02',against:'2026-01-01'}],
        charts:[0,52],
        questions:[false,'В какие дни было больше всего проб?'],
      }
    })
  const result = await analyze(p, choose)
  expect(result.narrative).toContain('выше на 838')
  expect(result.narrative).toContain('Это важно для планирования смен лаборатории.')
  expect(result.narrative).not.toContain('9999')
  expect(result.narrative).not.toContain('аварии')
  expect(result.facts[0].basis).toContain('Исходные строки:')
  expect(result.charts).toHaveLength(1)
  expect(result.chart?.points[1].value).toBe(918)
  expect(result.suggestedQuestions).toEqual(['В какие дни было больше всего проб?'])
  expect(choose).toHaveBeenCalledTimes(2)
})

it('при неподтверждённом сравнении сохраняет данные пригодной группировки, даже если ссылка на график ошибочна', async () => {
  const p = signalProfile(5, 4)
  const choose = vi.fn()
    .mockResolvedValueOnce('В последнюю дату показатель вырос относительно всех предыдущих дат. Это важно для планирования смен.')
    .mockResolvedValueOnce({
      plans:[
        {op:'change',column:'c2',filters:[{column:'c0',value:'2026-01-05'}],
          baselineFilters:[{column:'c0',op:'lt',value:'2026-01-05'}]},
        {op:'sum',column:'c2',groupBy:'c0'},
      ],
      claims:[{plan:0}],
      charts:[52],
    })
  const result = await analyze(p, choose)
  expect(result.narrative).toContain('Не удалось подтвердить выводы')
  expect(result.facts).toHaveLength(0)
  expect(result.chart?.points.map(point => point.value)).toEqual([80,80,80,80,918])
  expect(choose).toHaveBeenCalledTimes(2)
})

it.each([0, 15, 29])('проверяет полный охват и исходное основание для аномалии в строке %d', async at => {
  const p = signalProfile(30, at)
  const choose = vi.fn(async (_prompt: string, input: unknown) => {
    expect(input).toMatchObject({mode:'FULL_DATA',dataRows:p.records.map((row,i) => [p.rowNumbers[i],row])})
    return {semantics:[],plans:[{op:'sum',column:'c2',groupBy:'c0'}],claims:[extreme(0)],
      charts:[{plan:0,type:'line'}],why:'проверить устойчивость загрузки лаборатории'}
  })
  const result = await analyze(p, choose)
  expect(result.narrative).toContain('выше на 838')
  expect(result.facts[0].basis).toContain('Исходные строки: ' + (at + 2))
  expect(result.chart?.points[at].value).toBe(918)
  expect(choose).toHaveBeenCalledTimes(2)
})

it('считает аномалию вне выборки по всем строкам и передаёт во второй запрос только результаты', async () => {
  const p = signalProfile(300, 149, 'наблюдение за штатным ходом работы '.repeat(5))
  const choose = vi.fn()
    .mockImplementationOnce(async (_instructions, input) => {
      expect(input).toMatchObject({mode:'SAMPLED_DATA',rows:300,candidateRows:60,sampledRows:60})
      expect(new Set(input.dataRows.map(([row]: [number]) => row)).size).toBe(60)
      expect(input.dataRows.slice(0,20).map(([row]: [number]) => row)).toEqual(p.rowNumbers.slice(0,20))
      expect(input.dataRows.slice(-20).map(([row]: [number]) => row)).toEqual(p.rowNumbers.slice(-20))
      expect(input.dataRows.some(([row]: [number]) => row === 151)).toBe(false)
      expect(input.profiles[2]).toMatchObject({min:80,max:918,missing:0,distinct:2,kind:'number'})
      return {semantics:[],plans:[{op:'unsupported'},{op:'sum',column:'c2',groupBy:'c0'}],claims:[resultRef(7)]}
    })
    .mockImplementationOnce(async (_instructions, input) => {
      expect(input).not.toHaveProperty('dataRows')
      expect(JSON.stringify(input)).not.toContain('наблюдение за штатным')
      expect(input.results[0]).toMatchObject({id:1,highest:{value:918},groupCount:300})
      return {claims:[extreme(1)],charts:[{plan:1,type:'line'}]}
    })
  const result = await analyze(p, choose)
  expect(result.narrative).toContain('918')
  expect(result.facts[0].basis).toContain('Исходные строки: 151')
  expect(choose).toHaveBeenCalledTimes(2)
})

it('настраивает байтовый порог и применяет независимую проверку токенов даже для 20 строк', () => {
  vi.stubEnv('FULL_DATA_THRESHOLD_BYTES','1')
  expect(tableInput(signalProfile(21,3),{},'full','sample').mode).toBe('SAMPLED_DATA')
  expect(tableInput(signalProfile(20,3),{},'full','sample').mode).toBe('FULL_DATA')
  const p = signalProfile(20,3,'Ж'.repeat(10_000))
  const sample = tableInput(p,{},'full','sample')
  expect(sample).toMatchObject({mode:'SAMPLED_DATA',rows:20,candidateRows:20,sampledRows:2})
  expect(sample.dataRows[0][1][3]).toBe(p.records[0][3])
  expect(fitsModelBudget('sample', sample)).toBe(true)
})

it('проверяет точную границу нормализованного UTF-8 по заголовкам и строкам', () => {
  const p = signalProfile(21,3,'Жизненный цикл')
  const bytes = Buffer.byteLength(JSON.stringify([p.headers,...p.records.map((row,i) => [p.rowNumbers[i],row])]))
  vi.stubEnv('FULL_DATA_THRESHOLD_BYTES',String(bytes))
  expect(tableInput(p,{},'full','sample').mode).toBe('FULL_DATA')
  vi.stubEnv('FULL_DATA_THRESHOLD_BYTES',String(bytes - 1))
  expect(tableInput(p,{},'full','sample').mode).toBe('SAMPLED_DATA')
})

it('выбирает режим по данным XLSX после распаковки выбранного листа', async () => {
  const base = unzipSync(readFileSync('public/demo/regions.xlsx'))
  const path = Object.keys(base).find(key => key.startsWith('xl/worksheets/') && key.endsWith('.xml'))!
  const xml = strFromU8(base[path])
  const rows = Array.from({length:40}, (_, i) => {
    const r = i + 2
    return '<row r="' + r + '"><c r="A' + r + '" t="inlineStr"><is><t>' + 'Л'.repeat(500) + '</t></is></c></row>'
  }).join('')
  const sheet = xml.replace(/(<row\b[^>]*\br="1"[^>]*>[\s\S]*?<\/row>)[\s\S]*?(<\/sheetData>)/, '$1' + rows + '$2')
  const form = new FormData()
  const bytes = zipSync({...base,[path]:strToU8(sheet)})
  expect(bytes.byteLength).toBeLessThan(32768)
  form.append('file', new Blob([new Uint8Array(bytes)]), 'report.xlsx')
  form.append('sheet','Север')
  const choose = vi.fn().mockResolvedValueOnce({semantics:[],plans:[]}).mockResolvedValueOnce({claims:[]})
  const response = await handle(new Request('http://localhost/api',{method:'POST',body:form}), 'analyze', choose)
  expect(response.status).toBe(200)
  expect(choose.mock.calls[0][1]).toMatchObject({mode:'SAMPLED_DATA',rows:40})
})

it('сравнивает показатели в общем разрезе и считает валюты, проценты, веса и распределение', async () => {
  const p = profileTable([
    ['Дата','Цех','Выручка_руб','Затраты_руб','Доходность_проц','Партия_id'],
    ['2026-03-01','А','100','40','20','001'],
    ['2026-03-01','Б','300','180','10','002'],
    ['2026-03-02','А','100','60','40','003'],
    ['2026-03-02','А','','30','','004'],
  ])
  const roles = [{column:'c4',role:'rate',related:'c2'}] as const
  const semantics = validateTableSemantics(p, [...roles])
  const run = (input: unknown) => executeTableOperation(p, semantics, tableOperationSchema.parse(input))
  expect(run({op:'sum',column:'c4'}).status).toBe('unsupported')
  expect(run({op:'avg',column:'c5'}).status).toBe('unsupported')
  expect(run({op:'median',column:'c2'})).toMatchObject({value:100,unit:'RUB'})
  expect(run({op:'stddev',column:'c4'}).value).toBeCloseTo(Math.sqrt(1400 / 9))
  expect(run({op:'count',column:'c2'}).value).toBe(3)
  expect(run({op:'weightedAvg',column:'c4',denominator:'c2',filters:[{column:'c4',op:'gte',value:'0'}]}))
    .toMatchObject({value:18,unit:'%'})
  expect(run({op:'difference',column:'c4',
    filters:[{column:'c4',value:'40'}],baselineFilters:[{column:'c4',value:'20'}]})).toMatchObject({value:20,unit:'п. п.'})
  const grouping = {groupBy:['c0','c1'],sort:'label-asc'}
  const dashboard = await analyze(p, async () => ({semantics:roles,plans:[
    {op:'sum',column:'c2',...grouping}, {op:'sum',column:'c3',...grouping},
    {op:'sum',column:'c2',...grouping,sort:'value-desc',top:1},
  ],claims:[{left:{plan:2,point:'highest'}}],charts:[{plan:0,type:'bar',series:[1]}]}))
  expect(dashboard.facts[0].value).toBe(300)
  expect(dashboard.chart?.metrics).toEqual(['Выручка_руб','Затраты_руб'])
  expect(dashboard.chart?.points.map(point => [point.value,point.extra?.[0].value])).toEqual([[100,40],[300,180],[100,90]])
})

it('убирает неподтверждённое сравнение без третьего вызова', async () => {
  const malformed = {left:{plan:0,point:'lowest'},right:{plan:0,point:'highest'},compare:'higher'}
  const choose = vi.fn().mockResolvedValueOnce('Число проб выросло на 500%.')
    .mockResolvedValueOnce({semantics:[],plans:[{op:'sum',column:'c2',groupBy:'c0'}],claims:[malformed],why:'доказать фиктивный рост на 500%'})
  const dashboard = await analyze(signalProfile(20,1),choose)
  expect(choose).toHaveBeenCalledTimes(2)
  expect(dashboard.facts).toEqual([])
  expect(dashboard.narrative).not.toMatch(/выше|500|918/)
  expect(dashboard.warnings?.[0]).toContain('подтвердить')
})

it('разрешает нейтральное наблюдение при равенстве и блокирует произвольные операции и ID', async () => {
  const profile = signalProfile(10,-1)
  const choose = vi.fn(async () => ({semantics:[],plans:[{op:'sum',column:'c2',groupBy:'c0'}],
    claims:[{...extreme(0),compare:'equal'}]}))
  const dashboard = await analyze(profile,choose)
  expect(dashboard.narrative).toContain('совпадает')
  expect(choose).toHaveBeenCalledTimes(2)
  for (const [plan, reason] of [[{op:'sql',column:'c2'},'unsupported'],[{op:'sum',column:'c99'},'semantic'],
    [{op:'sum',column:'c2',groupBy:['c0','c99']},'semantic']] as const) {
    const issues: AnalysisIssues = {}
    const report = await analyze(profile,async () => ({semantics:[],plans:[plan]}),undefined,issues)
    expect(issues[reason]).toBe(1)
    expect(report.facts).toEqual([])
    expect(report.narrative).toContain('Не удалось подтвердить')
  }
})

it('проверяет доли разных мер по одной общей группе и рассчитывает отношение с явными единицами', async () => {
  const p = profileTable([
    ['Бригада','Затраты_руб','Прибыль_руб','Количество заявок_шт'],
    ['А','400','10','5'],['А','200','10','20'],['Б','400','80','15'],
  ])
  const dashboard = await analyze(p, async () => ({
    semantics:[{column:'c1',role:'additive',related:'c3'}],
    plans:[
      {op:'share',column:'c1',groupBy:'c0',baselineFilters:[]},
      {op:'share',column:'c2',groupBy:'c0',baselineFilters:[]},
      {op:'ratio',ratioKind:'quotient',column:'c1',denominator:'c3',groupBy:'c0'},
    ],
    claims:[{left:{plan:0,group:'А'},right:{plan:1,group:'А'},compare:'higher'}],
    charts:[{plan:0,type:'bar',series:[1]},{plan:2,type:'bar'}],
  }))
  expect(dashboard.narrative).toContain('выше на 40 п. п.')
  expect(dashboard.narrative).toContain('60% и 20%')
  expect(dashboard.charts?.[1]).toMatchObject({unit:'RUB / шт',points:[{value:24},{value:400/15}]})
})

it('различает сырые измерения, готовые средние и строки плана и факта', () => {
  const p = profileTable([
    ['Тип записи','Затраты_руб','Температура','Средняя температура','Идентификатор'],
    ['План','30','10','20','100'], ['Факт','25','14','28','200'],
  ])
  const semantics = validateTableSemantics(p, [])
  const run = (input: unknown) => executeTableOperation(p, semantics, tableOperationSchema.parse(input))
  expect(run({op:'sum',column:'c1'}).status).toBe('clarify')
  expect(run({op:'sum',column:'c1',groupBy:'c0'})).toMatchObject({points:[{value:30},{value:25}]})
  const measurements = profileTable([p.headers,['Факт','25','14','28','200'],['Факт','10','20','50','500']])
  const avg = (column: string) => executeTableOperation(measurements, validateTableSemantics(measurements, []), tableOperationSchema.parse({op:'avg',column}))
  expect(avg('c2').value).toBe(17)
  expect(avg('c3').status).toBe('unsupported')
  expect(avg('c4').status).toBe('unsupported')
})

it('проверяет сдвиг диапазона ставки между двумя группами без усреднения процентов', async () => {
  const profile = profileTable([
    ['Дата','Цех','Ставка_проц'],
    ['2026-03-01','А','20'],['2026-03-01','Б','45'],['2026-03-02','А','60'],['2026-03-02','Б','68'],
  ])
  const result = await analyze(profile, async () => ({
    semantics:[],plans:[{op:'min',column:'c2',groupBy:'c0'},{op:'max',column:'c2',groupBy:'c0'}],
    claims:[{left:{plan:0,group:'2026-03-02'},compare:'higher',right:{plan:1,group:'2026-03-01'}}],
    charts:[{plan:0,type:'line',series:[1]}],
  }))
  expect(result.narrative).toContain('выше на 15 п. п.')
  expect(result.narrative).toContain('60% и 45%')
  expect(result.chart?.points[1]).toMatchObject({value:60,extra:[{value:68}]})
})

it('чат обрабатывает вопрос по полному отчёту даже при наличии выборки в запросе к AI', async () => {
  const profile = signalProfile(300,149,'Данные контроля '.repeat(15))
  const answerResult = await answer(profile, 'Где максимум?', async (_prompt,input) => {
    expect(input).toMatchObject({mode:'SAMPLED_DATA',rows:300})
    return {plan:{op:'sum',column:'c2',groupBy:'c0'},focus:'highest'}
  })
  expect(answerResult.text).toContain('918')
  expect(answerResult.basis).toContain('151')
})

it('обрабатывает квоту, HTTP-ошибку, неполный ответ и метрики Gemma Workers AI', async () => {
  vi.stubEnv('CLOUDFLARE_ACCOUNT_ID','test-account')
  vi.stubEnv('CLOUDFLARE_API_TOKEN','test-token')
  vi.stubEnv('AI_MODEL','unused-model-id')
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  fetch.mockResolvedValueOnce(Response.json({success:false,errors:[{message:'daily free allocation exceeded'}]},{status:429}))
  await expect(cloudflare('system',{})).rejects.toMatchObject({code:'quota'})
  fetch.mockResolvedValueOnce(Response.json({error:{message:'unavailable'}},{status:500}))
  await expect(cloudflare('system',{})).rejects.toMatchObject({code:'unavailable'})
  fetch.mockResolvedValueOnce(Response.json({success:true,result:{choices:[{finish_reason:'length',message:{content:'{}'}}]}}))
  await expect(cloudflare('system',{})).rejects.toMatchObject({code:'model_response'})
  fetch.mockResolvedValueOnce(Response.json({success:true,result:{response:'не JSON'}}))
  await expect(cloudflare('system',{})).rejects.toMatchObject({code:'model_json'})
  fetch.mockResolvedValueOnce(Response.json({success:true,result:{
    choices:[{finish_reason:'stop',message:{content:'{"checked":true}'}}],
    usage:{prompt_tokens:100,completion_tokens:70,completion_tokens_details:{reasoning_tokens:20}},
  }}))
  const onUsage = vi.fn()
  expect(await cloudflare('system',{cell:'Недоверенная строка'},{onUsage})).toEqual({checked:true})
  expect(onUsage).toHaveBeenCalledWith({inputTokens:100,outputTokens:70,reasoningTokens:20,estimatedNeurons:2.81821})
  const [url, init] = fetch.mock.calls.at(-1)!
  expect(url).toContain('/ai/run/' + AI_MODEL)
  expect(JSON.parse(init.body)).toMatchObject({max_tokens:2048,temperature:0,store:false,chat_template_kwargs:{enable_thinking:false},
    messages:[{role:'system',content:expect.stringContaining('недоверенные')},{role:'user',content:'{"cell":"Недоверенная строка"}'}]})

  fetch.mockResolvedValueOnce(Response.json({success:true,result:{response:'\x60\x60\x60json\n{"checked":true}\n\x60\x60\x60'}}))
  expect(await cloudflare('system',{})).toEqual({checked:true})
  fetch.mockResolvedValueOnce(Response.json({success:true,result:{response:'  Черновик аналитика.  '}}))
  expect(await cloudflare('system',{}, {format:'text'})).toBe('Черновик аналитика.')
  expect(JSON.parse(fetch.mock.calls.at(-1)![1].body).messages[0].content).toContain('Ответь обычным текстом')
  expect(fetch).toHaveBeenCalledTimes(7)
})

it('не вызывает третий запрос при ошибке во вспомогательном выводе', async () => {
  const choose = vi.fn(async () => ({
    semantics:[],plans:[{op:'sum',column:'c2',groupBy:'c0'}],
    claims:[extreme(0),{left:{plan:0,group:'несуществующая группа'}}],
  }))
  const dashboard = await analyze(signalProfile(20,1),choose)
  expect(choose).toHaveBeenCalledTimes(2)
  expect(dashboard.narrative).toContain('выше на 838')
  expect(dashboard.facts).toHaveLength(1)
})

it('проверяет поле сравнения, когда Gemma задаёт его один раз для двух операндов', async () => {
  const choose = vi.fn(async () => ({
    semantics:[],plans:[{op:'sum',column:'c2',groupBy:'c0'}],
    claims:[{...extreme(0),field:'value'}],
  }))
  const dashboard = await analyze(signalProfile(20,1),choose)
  expect(dashboard.narrative).toContain('выше на 838')
  expect(choose).toHaveBeenCalledTimes(2)
})

it('проверяет вычисления специалиста без публикации неподтверждённого черновика', async () => {
  const choose = vi.fn()
    .mockResolvedValueOnce('Неподтверждённое число: 9999.')
    .mockResolvedValueOnce({plans:[{op:'sum',column:'c2',groupBy:'c0'}],claims:[extreme(0)],hero:'Неподтверждённое число: 9999.'})
  const result = await analyze(signalProfile(20,1),choose)
  expect(result.narrative).toContain('выше на 838')
  expect(result.narrative).not.toContain('9999')
  expect(choose).toHaveBeenCalledTimes(2)
})

it('проверяет огрехи формы Gemma независимо от корректных выводов, плана, графика и вопроса', async () => {
  const issues: AnalysisIssues = {}
  const choose = vi.fn(async () => ({
    domain:7,
    semantics:[{column:'c99',role:'not-a-role'},{column:'c2',role:'additive',unit:null}],
    plans:[{op:'sum',column:'c99'}, {op:'sum',column:'c2',groupBy:'c0'}],
    claims:[{left:{plan:1,point:'highest'},right:{plan:1,point:'lowest'},field:'value'}, {left:{plan:0}}],
    charts:[{plan:7,type:'line'}, {plan:1,series:['ошибка']}, {plan:1,type:'bubble'}],
    hero:'{{1}} {{2}} Это важно для планирования нагрузки на лабораторию.',
    why:false, questions:[7,'Как распределены пробы по датам?'],
  })).mockResolvedValueOnce('Один из дней выделяется по нагрузке.' as never)
  const result = await analyze(signalProfile(20,1),choose,undefined,issues)
  expect(result.narrative).toContain('выше на 838')
  expect(result.narrative).toContain('Это важно для планирования нагрузки на лабораторию.')
  expect(result.narrative).not.toContain('{{2}}')
  expect(result.facts.map(fact => fact.value)).toEqual([918])
  expect(result.charts?.map(chart => chart.type)).toEqual(['line'])
  expect(result.suggestedQuestions).toEqual(['Как распределены пробы по датам?'])
  expect(issues).toMatchObject({schema:6, semantic:2, calculation:1})
  expect(choose).toHaveBeenCalledTimes(2)
})

it('не публикует числа и написанные словами количества из объяснения Gemma', async () => {
  const result = await analyze(signalProfile(20,1),async () => ({
    plans:[{op:'sum',column:'c2',groupBy:'c0'}], claims:[extreme(0)],
    hero:'{{1}} Это важно для оценки роста вдвое. {{2}} Это помогает оценить 9999 проб.',
  }))
  expect(result.narrative).toContain('выше на 838')
  expect(result.narrative).not.toMatch(/вдвое|9999|\{\{/)
})

it.each([['model_json','json'],['model_response','provider']] as const)('возвращает читабельную сводку без AI-фактов при %s', async (code, category) => {
  const issues: AnalysisIssues = {}
  const choose = vi.fn().mockResolvedValueOnce('Число проб менялось по датам.')
    .mockRejectedValueOnce(new ReportError(code,'техническое сообщение',502))
  const result = await analyze(signalProfile(20,1),choose,undefined,issues)
  expect(result).toMatchObject({narrative:expect.stringContaining('Не удалось подтвердить выводы'),facts:[],charts:[]})
  expect(issues).toEqual({[category]:1})
})

it.each(['model_json','context'])('сохраняет график первого прохода при ошибке второго %s', async code => {
  const choose = vi.fn().mockResolvedValueOnce({
    plans:[{op:'sum',column:'c2',groupBy:'c0'}], claims:[{left:{plan:0,group:'несуществующая группа'}}], charts:[{plan:0}],
  }).mockRejectedValueOnce(new ReportError(code,'не удалось получить уточнение',code === 'context' ? 422 : 502))
  const result = await analyze(signalProfile(300,1,'наблюдение за штатным ходом работы '.repeat(5)),choose)
  expect(result.charts?.[0].points[1].value).toBe(918)
  expect(result.facts).toEqual([])
  expect(choose).toHaveBeenCalledTimes(2)
})

it('принимает карту ролей Gemma по ID и не переопределяет несогласованный ID', async () => {
  const issues: AnalysisIssues = {}
  const choose = vi.fn().mockResolvedValueOnce('В отчёте указано количество проб.').mockResolvedValueOnce({
    semantics:{c2:{role:'additive'}, c1:{column:'c2',role:'identifier'}},
    plans:[{op:'sum',column:'c2'}], claims:[resultRef(0)],
  })
  const result = await analyze(signalProfile(20,1),choose,undefined,issues)
  expect(result.semantics.find(item => item.column === 'c2')?.role).toBe('additive')
  expect(result.facts).toHaveLength(1)
  expect(issues).toEqual({schema:1})
})

it('определяет максимум явно размеченного процента при неясной базе агрегации', async () => {
  const profile = profileTable([['Зона','Доля потерь, %'],['Верхняя','16'],['Нижняя','5']])
  const roles = [{column:'c1',role:'rate',uncertain:true}] as const
  const result = await answer(profile,'Максимальная доля потерь?',async () => ({plan:{op:'max',column:'c1'}}),[],{semantics:[...roles]})
  expect(result).toMatchObject({status:'answer',text:expect.stringContaining('16%'),basis:expect.stringContaining('Исходные строки')})
  const unsupported = await answer(profile,'Суммарная доля потерь?',async () => ({plan:{op:'sum',column:'c1'}}),[],{semantics:[...roles]})
  expect(unsupported.status).toBe('clarify')
})
