/**
 * 共享 UI 基础组件。视觉语言：浅灰蓝底、深蓝灰正文、蓝色主操作、红色错误提示。
 * 所有组件都要求响应式可用，并保证键盘可聚焦。
 */
import React, { useEffect, useState } from 'react'
import { Loader2, X } from 'lucide-react'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'accent'
type ButtonSize = 'sm' | 'md' | 'lg'

const variantClass: Record<ButtonVariant, string> = {
  primary: 'bg-pine-600 text-white hover:bg-pine-700 disabled:bg-pine-600/50',
  secondary: 'border border-sand-300 bg-white text-ink hover:border-pine-600 hover:text-pine-700',
  ghost: 'text-ink-500 hover:bg-sand-200/70 hover:text-ink',
  danger: 'bg-coral-500 text-white hover:bg-coral-600 disabled:bg-coral-500/50',
  accent: 'bg-coral-100 text-coral-600 hover:bg-coral-500 hover:text-white',
}

const sizeClass: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-xs',
  md: 'h-10 px-4 text-sm',
  lg: 'h-12 px-6 text-base',
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
  icon?: React.ReactNode
}

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  icon,
  children,
  className = '',
  disabled,
  ...rest
}: ButtonProps) {
  useI18n()
  return (
    <button
      className={`inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-colors disabled:cursor-not-allowed ${variantClass[variant]} ${sizeClass[size]} ${className}`}
      disabled={disabled || loading}
      {...rest}
    >
      {t(loading ? <Loader2 className="h-4 w-4 animate-spin" /> : icon)}
      {t(children)}
    </button>
  )
}

export function Card({
  children,
  className = '',
  ...rest
}: React.HTMLAttributes<HTMLDivElement>) {
  useI18n()
  return (
    <div className={`lamina-card p-5 ${className}`} {...rest}>
      {t(children)}
    </div>
  )
}

export function SectionTitle({
  eyebrow,
  title,
  description,
  align = 'left',
}: {
  eyebrow?: string
  title: string
  description?: string | null
  align?: 'left' | 'center'
}) {
  useI18n()
  const alignClass = align === 'center' ? 'text-center mx-auto max-w-2xl' : 'max-w-2xl'
  return (
    <div className={alignClass}>
      {t(eyebrow ? (
        <p className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-pine-600">{t(eyebrow)}</p>
      ) : null)}
      <h2 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">{t(title)}</h2>
      {t(description ? <p className="mt-3 text-sm leading-relaxed text-ink-500 sm:text-base">{t(description)}</p> : null)}
    </div>
  )
}

export function Badge({
  children,
  tone = 'neutral',
  className = '',
}: {
  children: React.ReactNode
  tone?: 'neutral' | 'pine' | 'coral' | 'teal' | 'warn'
  className?: string
}) {
  useI18n()
  const tones: Record<string, string> = {
    neutral: 'bg-sand-200 text-ink-500',
    pine: 'bg-pine-100 text-pine-700',
    coral: 'bg-coral-100 text-coral-600',
    teal: 'bg-teal/15 text-pine-700',
    warn: 'bg-amber-100 text-amber-800',
  }
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${tones[tone]} ${className}`}
    >
      {t(children)}
    </span>
  )
}

export function Spinner({ label = '加载中' }: { label?: string }) {
  useI18n()
  return (
    <div className="flex items-center justify-center gap-2 py-8 text-sm text-ink-400">
      <Loader2 className="h-4 w-4 animate-spin" />
      <span>{t(label)}</span>
    </div>
  )
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string
  description?: string
  action?: React.ReactNode
}) {
  useI18n()
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-sand-300 px-6 py-12 text-center">
      <p className="text-sm font-medium text-ink">{t(title)}</p>
      {t(description ? <p className="max-w-md text-xs leading-relaxed text-ink-400">{t(description)}</p> : null)}
      {t(action)}
    </div>
  )
}

export function ErrorNotice({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  useI18n()
  const message = error instanceof Error ? error.message : String(error ?? '未知错误')
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-coral-500/30 bg-coral-100/60 px-4 py-3 text-sm text-coral-600">
      <span>{t(message)}</span>
      {t(onRetry ? (
        <Button size="sm" variant="accent" onClick={onRetry}>
          {t("重试")}</Button>
      ) : null)}
    </div>
  )
}

export function Field({
  label,
  hint,
  children,
  required,
}: {
  label: string
  hint?: string
  children: React.ReactNode
  required?: boolean
}) {
  useI18n()
  return (
    <label className="block">
      <span className="lamina-label">
        {t(label)}
        {t(required ? <span className="ml-1 text-coral-500">*</span> : null)}
      </span>
      {t(children)}
      {t(hint ? <span className="mt-1 block text-xs text-ink-300">{t(hint)}</span> : null)}
    </label>
  )
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  useI18n()
  const { className = '', ...rest } = props
  return <input className={`lamina-input ${className}`} {...rest} />
}

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  useI18n()
  const { className = '', ...rest } = props
  return <textarea className={`lamina-input min-h-[96px] ${className}`} {...rest} />
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  useI18n()
  const { className = '', children, ...rest } = props
  return (
    <select className={`lamina-input ${className}`} {...rest}>
      {t(children)}
    </select>
  )
}

export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  size = 'md',
}: {
  open: boolean
  title: string
  onClose: () => void
  children: React.ReactNode
  footer?: React.ReactNode
  size?: 'sm' | 'md' | 'lg' | 'xl'
}) {
  useI18n()
  useEffect(() => {
    if (!open) return
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [open, onClose])

  if (!open) return null
  const widths = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-3xl', xl: 'max-w-5xl' }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        className={`w-full ${widths[size]} max-h-[90vh] overflow-hidden rounded-2xl bg-sand-50 shadow-panel`}
      >
        <div className="flex items-center justify-between border-b border-sand-300/70 px-5 py-4">
          <h3 className="text-base font-semibold text-ink">{t(title)}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("关闭")}
            className="rounded-lg p-1 text-ink-400 hover:bg-sand-200 hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="lamina-scroll max-h-[70vh] overflow-y-auto px-5 py-4">{t(children)}</div>
        {t(footer ? (
          <div className="flex items-center justify-end gap-2 border-t border-sand-300/70 px-5 py-3">{t(footer)}</div>
        ) : null)}
      </div>
    </div>
  )
}

export interface TabItem {
  key: string
  label: string
  badge?: string | number
  icon?: React.ReactNode
}

export function Tabs({
  items,
  value,
  onChange,
  className = '',
}: {
  items: TabItem[]
  value: string
  onChange: (key: string) => void
  className?: string
}) {
  useI18n()
  return (
    <div role="tablist" className={`flex flex-wrap gap-1 ${className}`}>
      {t(items.map((item) => {
        const active = item.key === value
        return (
          <button
            key={item.key}
            role="tab"
            aria-selected={active}
            type="button"
            onClick={() => onChange(item.key)}
            className={`inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium transition-colors ${
              active ? 'bg-pine-600 text-white' : 'text-ink-500 hover:bg-sand-200 hover:text-ink'
            }`}
          >
            {t(item.icon)}
            {t(item.label)}
            {t(item.badge !== undefined ? (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                  active ? 'bg-white/20 text-white' : 'bg-sand-200 text-ink-500'
                }`}
              >
                {t(item.badge)}
              </span>
            ) : null)}
          </button>
        )
      }))}
    </div>
  )
}

/** 轻量 Toast：模块级订阅，无需 Provider */
type ToastTone = 'info' | 'success' | 'error'
interface ToastMessage {
  id: number
  text: string
  tone: ToastTone
}

const listeners = new Set<(items: ToastMessage[]) => void>()
let toasts: ToastMessage[] = []
let nextId = 1

export function pushToast(text: string, tone: ToastTone = 'info') {
  const item: ToastMessage = { id: nextId++, text, tone }
  toasts = [...toasts, item]
  listeners.forEach((fn) => fn(toasts))
  setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== item.id)
    listeners.forEach((fn) => fn(toasts))
  }, 4200)
}

export function ToastHost() {
  useI18n()
  const [items, setItems] = useState<ToastMessage[]>([])
  useEffect(() => {
    listeners.add(setItems)
    return () => {
      listeners.delete(setItems)
    }
  }, [])
  if (!items.length) return null
  const tones: Record<ToastTone, string> = {
    info: 'border-sand-300 bg-white text-ink',
    success: 'border-pine-500/40 bg-pine-50 text-pine-700',
    error: 'border-coral-500/40 bg-coral-100 text-coral-600',
  }
  return (
    <div className="fixed bottom-5 right-5 z-[60] flex flex-col gap-2">
      {t(items.map((item) => (
        <div
          key={item.id}
          className={`max-w-sm rounded-xl border px-4 py-3 text-sm shadow-panel ${tones[item.tone]}`}
        >
          {t(item.text)}
        </div>
      )))}
    </div>
  )
}

export function StatCard({
  label,
  value,
  unit,
  note,
}: {
  label: string
  value: string
  unit?: string | null
  note?: string | null
}) {
  useI18n()
  return (
    <div className="lamina-card p-5">
      <p className="text-xs font-medium uppercase tracking-wide text-ink-400">{t(label)}</p>
      <p className="mt-2 flex items-baseline gap-1">
        <span className="text-3xl font-semibold tabular-nums text-ink">{t(value)}</span>
        {t(unit ? <span className="text-sm text-ink-400">{t(unit)}</span> : null)}
      </p>
      {t(note ? <p className="mt-2 text-xs text-ink-400">{t(note)}</p> : null)}
    </div>
  )
}
