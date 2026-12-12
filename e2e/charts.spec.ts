import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { profileCSV } from '../lib/profile'
import { analyze } from '../lib/analysis'
import { demos } from '../lib/demos'

test('три графика, точные таблицы, tooltip, переключение круга и мобильная вёрстка', async ({page}) => {
  const browserErrors: string[] = []
  page.on('pageerror',error=>browserErrors.push(error.message))
  page.on('console',message=>{if(message.type()==='error') browserErrors.push(message.text())})
  const profile = profileCSV(readFileSync('public/demo/logistics.csv'))
  const dashboard = await analyze(profile,async()=>({
    semantics:[],
    plans:[{op:'sum',column:'c1'},{op:'sum',column:'c1',groupBy:'c0'},{op:'sum',column:'c1',groupBy:'c2'},{op:'sum',column:'c1',groupBy:'c3'}],
    claims:[{plan:0}],
    charts:[{plan:1,type:'bar'}, {plan:2,type:'line'}, {plan:3,type:'donut'}],
  }))
  await page.route('**/api/analyze',route=>route.fulfill({json:dashboard}))
  for (const width of [390,768,1440]) {
    await page.setViewportSize({width,height:1000})
    await page.goto('/')
    await expect(page.locator('input[type=file]')).toBeEnabled()
    await page.screenshot({path:'test-results/start-'+width+'.png',fullPage:true})
    await page.locator('input[type=file]').setInputFiles('public/demo/logistics.csv')
    await expect(page.locator('.chart-card')).toHaveCount(3)
    await expect(page.locator('.recharts-surface')).toHaveCount(3)
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.screenshot({path:'test-results/dashboard-'+width+'.png',fullPage:true})
    expect(browserErrors).toEqual([])
    await page.getByRole('button',{name:'Показать круг',exact:true}).click()
    await expect(page.getByRole('button',{name:'Показать кольцо',exact:true})).toBeVisible()
    const region = page.getByRole('region',{name:'Отправления · Регион',exact:true})
    await region.getByText('Данные и расчёт',{exact:true}).click()
    await expect(region.getByRole('table')).toContainText('300')
    await expect(region.getByRole('table')).toContainText('450')
    await expect(region.getByRole('table')).toContainText('250')
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  await page.locator('.recharts-bar-rectangle').first().hover()
  await expect(page.locator('.recharts-tooltip-wrapper').first()).toContainText('300')
})

test('все пять файлов скачиваются с текущего сервера', async ({request}) => {
  for (const demo of demos) {
    const response = await request.get('/demo/'+demo.file)
    expect(response.status()).toBe(200)
    expect((await response.body()).length).toBeGreaterThan(0)
  }
})

test('reduced motion отключает анимацию ожидания и клавиатура открывает источники', async ({page}) => {
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.route('**/api/analyze', async route => {
    await new Promise(resolve=>setTimeout(resolve,1500))
    await route.fulfill({json:{title:'Проверяемый вывод',narrative:'Вывод по данным.',rows:1,facts:[{basis:'Строка 2.'}],chart:null}})
  })
  await page.goto('/')
  await expect(page.locator('input[type=file]')).toBeEnabled()
  await page.locator('input[type=file]').setInputFiles('public/demo/logistics.csv')
  const progress = page.getByRole('progressbar',{name:'Анализ отчёта'})
  await expect(progress).toBeVisible()
  expect(await progress.locator('span').evaluate(el=>getComputedStyle(el).animationName)).toBe('none')
  await expect(page.getByRole('heading',{name:'Проверяемый вывод',exact:true})).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByText('Основание вывода',{exact:true})).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('.hero-evidence')).toHaveAttribute('open','')
})
