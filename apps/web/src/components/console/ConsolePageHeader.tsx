import type { ReactNode } from 'react'

export function ConsolePageHeader({ title, children }: { title: string; children: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold tracking-tight text-ink">{title}</h1>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </header>
  )
}
