'use client'

import { CircleAlert, RefreshCw } from 'lucide-react'

export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <main className="shell grid place-items-center py-8">
      <section className="start-screen input-panel text-center" aria-labelledby="error-heading">
        <div className="grid justify-items-center gap-5 px-3 py-8 sm:px-8 sm:py-12">
          <span className="icon-tile"><CircleAlert size={24} aria-hidden="true" /></span>
          <div className="grid justify-items-center gap-2" role="alert">
            <h1 id="error-heading" className="text-2xl font-bold tracking-tight">Не удалось открыть страницу</h1>
            <p className="max-w-sm text-sm leading-relaxed text-[color:var(--muted)]">
              Возможно, после повторной попытки потребуется загрузить отчёт снова.
            </p>
          </div>
          <button type="button" onClick={retry}>
            <RefreshCw size={16} aria-hidden="true" /> Попробовать снова
          </button>
        </div>
      </section>
    </main>
  )
}
