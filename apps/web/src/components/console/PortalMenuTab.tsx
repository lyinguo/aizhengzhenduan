import { useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import { api } from '../../lib/api'
import { t, useI18n } from '../../lib/i18n'
import { Button, Card, Input, pushToast } from '../ui'
import { errorMessage } from './utils'

const destinations = [
  ['#models', '预置模型库'], ['#coverage', '数据概况'], ['#annotations', '标注统计'],
  ['#workspace', '功能演示'], ['/console', '后台工作台'], ['/', '门户首页'],
]
type Row = { label: string; href: string; visible: boolean }
const known = (href: string) => destinations.some(([target]) => target === href)

export function PortalMenuTab({ initial, onChanged }: {
  initial: Row[]
  onChanged: () => Promise<void>
}) {
  useI18n()
  const [rows, setRows] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dirty = JSON.stringify(rows) !== JSON.stringify(initial)
  const visible = rows.filter(row => row.visible)
  function update(next: Row[]) {
    setError('')
    setRows(next)
  }
  function edit(index: number, change: Partial<Row>) {
    update(rows.map((row, i) => i === index ? { ...row, ...change } : row))
  }
  function move(index: number, offset: number) {
    const next = [...rows]
    const [row] = next.splice(index, 1)
    next.splice(index + offset, 0, row)
    update(next)
  }
  function add() {
    const [href, label] = destinations.find(([target]) => !rows.some(r => r.href === target)) || ['', '']
    update([...rows, { label, href, visible: true }])
  }
  async function publish() {
    if (!visible.length && !window.confirm(t('发布后将隐藏全部导航菜单，继续吗？'))) return
    setBusy(true)
    setError('')
    try {
      const saved = await api.put<{value: Row[]}>('/admin/portal/settings/nav', { value: rows })
      setRows(saved.value)
      try { localStorage.setItem('portal-menu-updated', String(Date.now())) } catch { /* Private browsing. */ }
      pushToast('导航菜单已发布', 'success')
      await onChanged()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return <Card className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-semibold">{t('导航菜单')}</h2>
      <a className="text-sm text-pine-700 hover:underline" href="/" target="_blank" rel="noreferrer">{t('查看门户')} ↗</a>
    </div>
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl bg-sand-50 px-4 py-3 text-sm">
      <span className="text-xs text-ink-400">{t('菜单预览')}</span>
      {visible.map((row, i) => <span key={i} className="break-all font-medium">{row.label || '—'}</span>)}
      {!visible.length && <span className="text-ink-500">{t('无可见菜单')}</span>}
    </div>
    <fieldset disabled={busy} className="min-w-0">
      {rows.map((row, i) => {
        const suffix = ' ' + (i + 1)
        const internal = known(row.href)
        const legacy = !internal && initial.some(r => r.href === row.href) && /^[#/]/.test(row.href)
        return <div key={i} className="grid items-start gap-3 border-b border-sand-200 py-4 md:grid-cols-[1fr_1.3fr_auto]">
          <label className="grid min-w-0 gap-1 text-xs text-ink-500">
            {t('菜单名称')}
            <Input aria-label={t('菜单名称') + suffix} value={row.label} maxLength={32}
              onChange={event => edit(i, {label: event.target.value})} />
          </label>
          <div className="grid min-w-0 gap-2">
            <label className="grid gap-1 text-xs text-ink-500">
              {t('跳转位置')}
              <select className="h-10 w-full min-w-0 rounded-xl border border-sand-300 bg-white px-3 text-sm text-ink"
                aria-label={t('跳转位置') + suffix} value={internal || legacy ? row.href : ''}
                onChange={event => edit(i, {href: event.target.value})}>
                {destinations.map(([value, title]) =>
                  <option key={value} value={value}>{t(title)}</option>)}
                {legacy && <option value={row.href}>{row.href}</option>}
                <option value="">{t('外部网址')}</option>
              </select>
            </label>
            {!internal && !legacy && <Input type="url" aria-label={t('外部网址') + suffix}
              value={row.href} placeholder="https://" onChange={event => edit(i, {href: event.target.value})} />}
          </div>
          <div className="flex h-10 items-center gap-1 md:mt-5">
            <label className="mr-2 inline-flex items-center gap-2 text-sm">
              <input type="checkbox" className="accent-pine-600" aria-label={t('显示') + suffix}
                checked={row.visible} onChange={event => edit(i, {visible: event.target.checked})} />
              {t('显示')}
            </label>
            <Button variant="ghost" size="sm" disabled={!i} aria-label={t('上移') + suffix} title={t('上移')}
              onClick={() => move(i, -1)}><ArrowUp size={16}/></Button>
            <Button variant="ghost" size="sm" disabled={i === rows.length - 1} aria-label={t('下移') + suffix} title={t('下移')}
              onClick={() => move(i, 1)}><ArrowDown size={16}/></Button>
            <Button variant="ghost" size="sm" aria-label={t('删除') + suffix} title={t('删除')}
              onClick={() => update(rows.filter((_, j) => j !== i))}><Trash2 size={16}/></Button>
          </div>
        </div>
      })}
      {error && <p className="mt-4 text-sm text-coral-600" role="alert">{error}</p>}
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Button variant="secondary" icon={<Plus size={16}/>} onClick={add}>{t('添加菜单')}</Button>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="ghost" disabled={!dirty} onClick={() => update(initial)}>{t('撤销修改')}</Button>
          <Button disabled={!dirty} loading={busy} onClick={() => void publish()}>{t('发布菜单')}</Button>
        </div>
      </div>
    </fieldset>
  </Card>
}
