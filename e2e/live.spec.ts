import { test, expect } from '@playwright/test'

test('живой XLSX и чат в браузере', async ({page}) => {
  test.skip(process.env.LIVE_BROWSER !== '1', 'Явный запуск с расходом облачной квоты')
  await page.goto('/')
  await expect(page.locator('input[type=file]')).toBeEnabled()
  await page.locator('input[type=file]').setInputFiles('public/demo/regions.xlsx')
  await page.getByLabel('Лист книги').selectOption('Север')
  await expect(page.getByRole('heading', { name:'Количество — 4' })).toBeVisible({timeout:40000})
  await page.getByLabel('Лист книги').selectOption('Юг')
  await expect(page.getByRole('heading', { name:'Количество — 8' })).toBeVisible({timeout:40000})
  await page.getByLabel('Ваш вопрос').fill('Сколько всего?')
  await page.getByRole('button',{name:'Спросить',exact:true}).click()
  await expect(page.locator('article')).toContainText('8',{timeout:40000})
  await page.screenshot({path:'test-results/live-xlsx.png',fullPage:true})
  await page.getByRole('button',{name:'Заменить отчёт'}).click()
  await expect(page.locator('article')).toHaveCount(0)
})
