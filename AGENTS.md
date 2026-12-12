# Работа над «Сводкой»

Начните с docs/PROJECT_STATUS.md и docs/REQUIREMENTS.md. Контракты описаны в docs/ARCHITECTURE.md, порядок работы в docs/IMPLEMENTATION_PLAN.md. Сохраняйте имеющиеся пользовательские изменения.

Считайте показатели на сервере, проверяйте идентификаторы модели, храните секреты только в серверном окружении. Для фикстур передавайте тестовый адаптер непосредственно обработчику. Публичного переключателя mock быть не должно. Не сохраняйте исходники отчётов и не логируйте содержимое.

Запуск и настройка описаны в README. Перед завершением этапа выполните npm test, npm run typecheck и npm run build, обновите статус и журнал реального использования AI, проверьте staged diff и сделайте логический коммит.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
