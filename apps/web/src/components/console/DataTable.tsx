/** 后台列表通用件：响应式表格（桌面表格 / 窄屏卡片）、确认弹窗、开关。 */
import type { ReactNode } from 'react'
import { Button, Modal } from '../ui'

export interface DataColumn<T> {
  key: string
  label: string
  className?: string
  render: (row: T) => ReactNode
}

export function DataTable<T>({
  columns,
  rows,
  getRowKey,
  actions,
  actionsLabel = '操作',
  empty,
}: {
  columns: DataColumn<T>[]
  rows: T[]
  getRowKey: (row: T) => string
  actions?: (row: T) => ReactNode
  actionsLabel?: string
  empty?: ReactNode
}) {
  if (!rows.length) return <>{empty}</>

  return (
    <>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[640px] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-sand-300/70 text-xs uppercase tracking-wide text-ink-400">
              {columns.map((column) => (
                <th key={column.key} scope="col" className={`px-3 py-2.5 font-medium ${column.className ?? ''}`}>
                  {column.label}
                </th>
              ))}
              {actions ? (
                <th scope="col" className="px-3 py-2.5 text-right font-medium">
                  {actionsLabel}
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-sand-200">
            {rows.map((row) => (
              <tr key={getRowKey(row)} className="align-top hover:bg-sand-100/60">
                {columns.map((column) => (
                  <td key={column.key} className={`px-3 py-3 text-ink-500 ${column.className ?? ''}`}>
                    {column.render(row)}
                  </td>
                ))}
                {actions ? <td className="px-3 py-3 text-right">{actions(row)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="space-y-3 md:hidden">
        {rows.map((row) => (
          <div key={getRowKey(row)} className="rounded-xl border border-sand-300/70 bg-white/70 p-4">
            <dl className="space-y-2">
              {columns.map((column) => (
                <div key={column.key} className="flex items-start justify-between gap-3">
                  <dt className="shrink-0 text-xs text-ink-400">{column.label}</dt>
                  <dd className="min-w-0 text-right text-sm text-ink-500">{column.render(row)}</dd>
                </div>
              ))}
            </dl>
            {actions ? (
              <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-sand-200 pt-3">{actions(row)}</div>
            ) : null}
          </div>
        ))}
      </div>
    </>
  )
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = '确认删除',
  loading = false,
  onConfirm,
  onClose,
}: {
  open: boolean
  title: string
  description: ReactNode
  confirmLabel?: string
  loading?: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      size="sm"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose} disabled={loading}>
            取消
          </Button>
          <Button variant="danger" size="sm" loading={loading} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-2 text-sm leading-relaxed text-ink-500">{description}</div>
    </Modal>
  )
}

export function Switch({
  checked,
  onChange,
  disabled = false,
  label,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
        checked ? 'border-pine-600 bg-pine-600' : 'border-sand-300 bg-sand-200'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
          checked ? 'translate-x-5' : 'translate-x-1'
        }`}
      />
    </button>
  )
}
