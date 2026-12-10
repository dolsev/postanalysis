import type { Metadata } from 'next'
import './style.css'
export const metadata: Metadata = { title: 'Сводка — анализ отчётов', description: 'Анализ таблиц с проверяемыми выводами и графиками.' }
export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="ru"><body>{children}</body></html>
}
