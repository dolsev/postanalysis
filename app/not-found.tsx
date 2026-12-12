import { ArrowRight, FileQuestionMark } from 'lucide-react'
import Link from 'next/link'

export default function NotFound() {
  return (
    <main className="shell grid place-items-center py-8">
      <section className="start-screen input-panel text-center" aria-labelledby="not-found-heading">
        <div className="grid justify-items-center gap-5 px-3 py-8 sm:px-8 sm:py-12">
          <span className="icon-tile"><FileQuestionMark size={24} aria-hidden="true" /></span>
          <div className="grid justify-items-center gap-2">
            <h1 id="not-found-heading" className="text-2xl font-bold tracking-tight">Страница не найдена</h1>
            <p className="max-w-sm text-sm leading-relaxed text-[color:var(--muted)]">
              Проверьте адрес или вернитесь к загрузке отчёта.
            </p>
          </div>
          <Link href="/" className="secondary inline-flex min-h-11 items-center gap-2 rounded-xl border py-2.5 text-sm font-semibold">
            Загрузить новый отчёт <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </div>
      </section>
    </main>
  )
}
