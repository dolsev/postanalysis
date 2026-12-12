import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { analyze } from '../lib/analysis'
import { profileCSV } from '../lib/profile'

test('выбор листа, ошибка и повтор, замена отчёта, текст', async ({page}) => {
  let selected = ''
  let failed = false
  const sheetsResponse = Promise.withResolvers<void>()
  const analysisResponse = Promise.withResolvers<void>()
  await page.route('**/api/analyze', async route => {
    const body = route.request().postData() ?? ''
    if (body.includes('regions.xlsx') && !body.includes('name="sheet"')) {
      await sheetsResponse.promise
      return route.fulfill({json:{sheets:['Север','Юг']}})
    }
    if (body.includes('name="sheet"')) {
      selected = body.includes('\r\nЮг\r\n') ? 'Юг' : 'Север'
      if (!failed) {
        failed = true
        await analysisResponse.promise
        return route.fulfill({status:503,json:{message:'Облачная модель временно недоступна.'}})
      }
    } else selected = 'Текст'
    return route.fulfill({json:{title:selected,narrative:'Подтверждённое наблюдение.',rows:1,facts:[{basis:'Источник'}],chart:null}})
  })
  let questions = 0
  await page.route('**/api/chat', route => {
    if (++questions === 1) return route.fulfill({json:{status:'answer',text:selected + ' — 8.',basis:'Строка 2'}})
    expect(route.request().postData()).toContain(JSON.stringify([{question:'Сколько?',answer:'Юг — 8.'}]))
    return route.fulfill({json:{status:'no_information',text:'В этом отчете нет такой информации',basis:null}})
  })
  await page.goto('/')
  await expect(page.locator('input[type=file]')).toBeEnabled()
  const progress = page.getByRole('progressbar',{name:'Анализ отчёта'})
  try {
    await Promise.all([
      page.waitForRequest('**/api/analyze'),
      page.locator('input[type=file]').setInputFiles('public/demo/regions.xlsx'),
    ])
    await expect(page.getByRole('button',{name:'Выбрать файл',exact:true})).toBeVisible()
    await expect(progress).toHaveCount(0)
  } finally {
    sheetsResponse.resolve()
  }
  const sheet = page.getByLabel('Лист книги')
  await expect(sheet).toBeFocused()
  await expect(progress).toHaveCount(0)
  try {
    await sheet.selectOption('Юг')
    await expect(progress).toBeVisible()
  } finally {
    analysisResponse.resolve()
  }
  await expect(page.getByRole('alert').filter({hasText:'временно недоступна'})).toBeVisible()
  await page.getByRole('button',{name:'Повторить',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Юг',exact:true})).toBeVisible()
  await page.getByLabel('Ваш вопрос').fill('Сколько?')
  await page.getByRole('button',{name:'Спросить',exact:true}).click()
  await expect(page.locator('article')).toContainText('Юг — 8')
  await page.getByLabel('Ваш вопрос').fill('Кто там руководитель?')
  await page.getByRole('button',{name:'Спросить',exact:true}).click()
  await expect(page.locator('article').last()).toContainText('В этом отчете нет такой информации')
  await page.getByRole('button',{name:'Заменить отчёт'}).click()
  await expect(page.locator('article')).toHaveCount(0)
  await page.getByText('Вставить текст отчёта',{exact:true}).click()
  await page.getByRole('textbox',{name:'Текст отчёта'}).fill('За неделю обработано 10 заказов.')
  await page.getByRole('button',{name:'Анализировать текст'}).click()
  await expect(page.getByRole('heading',{name:'Текст',exact:true})).toBeVisible()
})

test('запоздавший ответ не возвращает предыдущий отчёт', async ({page}) => {
  let requests = 0
  await page.route('**/api/analyze', async route => {
    const first = ++requests === 1
    if (first) await new Promise(resolve=>setTimeout(resolve,1000))
    await route.fulfill({json:{title:first?'Старый отчёт':'Новый отчёт',narrative:'Сводка',facts:[{basis:'Источник'}],rows:1,chart:null}}).catch(()=>{})
  })
  await page.goto('/')
  await expect(page.locator('input[type=file]')).toBeEnabled()
  await page.locator('input[type=file]').setInputFiles('public/demo/logistics.csv')
  await expect.poll(()=>requests).toBe(1)
  await page.locator('input[type=file]').setInputFiles('public/demo/logistics.csv')
  await expect(page.getByRole('heading',{name:'Новый отчёт',exact:true})).toBeVisible()
  await page.waitForTimeout(1200)
  await expect(page.getByRole('heading',{name:'Новый отчёт',exact:true})).toBeVisible()
})

test('адаптивный стартовый экран', async ({page}) => {
  for (const width of [390,768,1440]) {
    await page.setViewportSize({width,height:1000})
    await page.goto('/')
    await page.getByText('Вставить текст отчёта',{exact:true}).click()
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
})

test('показывает авторский Hero и запасной график без выбранных моделью утверждений', async ({page}) => {
  const draft = 'Объём отправлений заметно различается по регионам. Проверьте, как распределены смены.'
  const profile = profileCSV(readFileSync('public/demo/logistics.csv'))
  const dashboard = await analyze(profile, async (_instructions, _data, options) => options?.format === 'text' ? draft : {plans:[]})
  await page.route('**/api/analyze', route => route.fulfill({json:dashboard}))
  await page.goto('/')
  await expect(page.locator('input[type=file]')).toBeEnabled()
  await page.locator('input[type=file]').setInputFiles('public/demo/logistics.csv')
  await expect(page.getByText('Главный вывод', {exact:true})).toBeVisible()
  await expect(page.getByText(draft, {exact:true})).toBeVisible()
  await expect(page.getByText('Основание вывода', {exact:true})).toBeVisible()
  await expect(page.getByText('Данные и расчёт', {exact:true}).first()).toBeVisible()
})
