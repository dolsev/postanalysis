# Сводка

Русскоязычный прототип аналитического дашборда. Первый этап поддерживает CSV до 1 048 576 байт, интерактивный столбчатый график, проверяемую сводку и вопросы о доступных фактах. Демо содержит синтетические данные. Публичный URL появится после проверки облачного деплоя.

## Запуск

![Стартовый экран локальной production-сборки](docs/start-screen.png)

Установите Node.js 22 и npm. Выполните `npm ci`, скопируйте `.env.example` в `.env.local` и заполните серверные переменные. Запустите `npm run dev` и откройте http://localhost:3000. Для production используйте `npm run build` и `npm start`. Команды проверки — `npm test` и `npm run typecheck`.

## Облачное демо

1. Создайте личный GitHub-репозиторий и отправьте в него проверенный коммит. Исключения Git закрывают локальные env-файлы.
2. В Cloudflare Dashboard выберите аккаунт и убедитесь, что Workers использует Free. Откройте Workers AI → Use REST API → Create a Workers AI API Token, проверьте аккаунт и предустановленные разрешения, создайте токен и скопируйте Account ID. Используйте шаблон из [инструкции REST API](https://developers.cloudflare.com/workers-ai/get-started/rest-api/).
3. В Vercel Hobby выберите Add New → Project, импортируйте репозиторий, выберите Next.js и Node 22.x. В Environment Variables укажите `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `AI_MODEL` из примера. Добавьте их для Production и выбранного доверенного Preview. Не выдавайте секреты внешним PR.
4. Перед открытием демо настройте Firewall → Configure → Rate Limiting. Общее правило для POST на /api/analyze и /api/chat, ключ IP, fixed window 10 минут, порог 12, действие rate limit. Проверьте также доступные URL предпросмотра и варианты пути. [Правила Vercel WAF](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting)
5. Выполните Deploy. В чистом браузере откройте публичный домен, выберите пример, сверьте сумму, график и ответ. В панели Cloudflare проверьте изменение usage. Для диагностики найдите X-Request-ID в ответе и соответствующую запись в серверном логе.
6. После смены переменных выполните Redeploy. После коммита в production-ветку проверьте новый deployment и повторите маршрут. Не включайте платные планы или автоматическую покупку кредитов.

Файлы находятся в памяти вкладки и передаются серверу повторно для вопросов. Провайдер получает компактный каталог фактов и вопрос. Workers Free предоставляет 10 000 Neurons в сутки. Реальный расход и доступ конкретного аккаунта проверяются отдельно. [Квоты Cloudflare](https://developers.cloudflare.com/workers-ai/platform/pricing/)

См. [архитектуру](docs/ARCHITECTURE.md), [ручные проверки](docs/MANUAL_TESTING.md) и [фактический статус](docs/PROJECT_STATUS.md).
