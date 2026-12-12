import { test, expect } from '@playwright/test'

test('выбор листа, ошибка и повтор, замена отчёта, текст', async ({page}) => {
  let selected = ''
  let failed = false
  await page.route('**/api/analyze', async route => {
    const body = route.request().postData() ?? ''
    if (body.includes('regions.xlsx') && !body.includes('name="sheet"'))
      return route.fulfill({json:{sheets:['Север','Юг']}})
    if (body.includes('name="sheet"')) {
      selected = body.includes('\r\nЮг\r\n') ? 'Юг' : 'Север'
      if (!failed) {
        failed = true
        return route.fulfill({status:503,json:{message:'Облачная модель временно недоступна.'}})
      }
    } else selected = 'Текст'
    return route.fulfill({json:{title:selected,narrative:'Подтверждённое наблюдение.',rows:1,facts:[{basis:'Источник'}],chart:null}})
  })
  await page.route('**/api/chat', route=>route.fulfill({json:{text:selected + ' — 8.',basis:'Строка 2'}}))
  await page.goto('/')
  await expect(page.locator('input[type=file]')).toBeEnabled()
  await page.locator('input[type=file]').setInputFiles('public/demo/regions.xlsx')
  await page.getByLabel('Лист книги').selectOption('Юг')
  await expect(page.getByRole('alert').filter({hasText:'временно недоступна'})).toBeVisible()
  await page.getByRole('button',{name:'Повторить',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Юг',exact:true})).toBeVisible()
  await page.getByLabel('Ваш вопрос').fill('Сколько?')
  await page.getByRole('button',{name:'Спросить',exact:true}).click()
  await expect(page.locator('article')).toContainText('Юг — 8')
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

test('показывает ограничение, если подтверждённого Hero нет', async ({page}) => {
  await page.route('**/api/analyze', route => route.fulfill({ json:{
    title:'Сводка отчёта', narrative:'Не удалось подтвердить выводы по этому отчёту.',
    facts:[], rows:6, chart:null,
  } }))
  await page.goto('/')
  await expect(page.locator('input[type=file]')).toBeEnabled()
  await page.locator('input[type=file]').setInputFiles('public/demo/logistics.csv')
  await expect(page.getByText('Ограниченный анализ', {exact:true})).toBeVisible()
  await expect(page.getByText('Не удалось подтвердить выводы по этому отчёту.', {exact:true})).toBeVisible()
  await expect(page.getByText('Основание вывода', {exact:true})).toHaveCount(0)
})
