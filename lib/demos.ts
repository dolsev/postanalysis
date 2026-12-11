export const demos = [
  { file: 'logistics.csv', title: 'Почтовая логистика', format: 'CSV', description: 'Регионы, динамика и статусы отправлений' },
  { file: 'branches.xlsx', title: 'Работа отделений', format: 'XLSX', description: 'Обращения и время обслуживания по листам' },
  { file: 'expenses.csv', title: 'Расходы по месяцам', format: 'CSV', description: 'Доли, изменения и пропущенные значения' },
  { file: 'week.txt', title: 'Недельный отчёт', format: 'TXT', description: 'Факты, планы и дословные основания' },
  { file: 'edge-cases.csv', title: 'Данные с особенностями', format: 'CSV', description: 'Нули, отрицательные значения и дубликаты' },
] as const
