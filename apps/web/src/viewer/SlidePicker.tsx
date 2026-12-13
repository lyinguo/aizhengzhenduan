import { useEffect, useState } from 'react'
import { slideLabel } from '../lib/clinicalPresentation'
import { SHOWCASE_KINDS } from './types'
import { api } from '../lib/api'
import { Button, ErrorNotice, Spinner } from '../components/ui'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


interface CatalogItem { id: string; title: string; name: string; organ_code: string; width: number; height: number; kinds: string[] }

export default function SlidePicker({ onSelect }: { onSelect: (id: string) => void }) {
  useI18n()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [organ, setOrgan] = useState('')
  const [data, setData] = useState<{ items: CatalogItem[]; organs: string[] }>({ items: [], organs: [] })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<unknown>(null)
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true); setError(null)
    const timer = window.setTimeout(() => {
      api.get<typeof data>('/portal/demo/slides', { q: query, organ })
        .then((value) => { if (!cancelled) setData({...value, items: value.items.filter(item => item.kinds.some(kind => SHOWCASE_KINDS.includes(kind)))}) })
        .catch((err) => { if (!cancelled) setError(err) })
        .finally(() => { if (!cancelled) setLoading(false) })
    }, 180)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [open, query, organ])
  useEffect(() => {
    if (!open) return
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [open])
  return <>
    <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>{t("搜索切片")}</Button>
    {t(open ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4" role="dialog" aria-modal="true" aria-label={t("预置演示切片")} onClick={() => setOpen(false)}>
      <section className="max-h-[80vh] w-full max-w-2xl space-y-3 overflow-auto rounded-2xl bg-sand-50 p-5" onClick={(event) => event.stopPropagation()}>
        <div className="flex justify-between"><h2 className="font-semibold">{t("预置演示切片")}</h2><Button size="sm" onClick={() => setOpen(false)}>{t("关闭")}</Button></div>
        <input autoFocus aria-label={t("搜索演示切片")} placeholder={t("搜索切片名称、编号或器官")} value={query} onChange={(event) => setQuery(event.target.value)} className="w-full rounded-lg border border-sand-300 p-2 text-sm" />
        <label className="text-xs">{t("按器官筛选")}<select aria-label={t("按器官筛选")} value={organ} onChange={(event) => setOrgan(event.target.value)} className="rounded-lg border p-2">
          <option value="">{t("全部器官")}</option>{t(data.organs.map((item) => <option key={item} value={item}>{t(item)}</option>))}
        </select></label>
        {t(loading ? <Spinner label={t("正在搜索…")} /> : error ? <ErrorNotice error={error} /> : data.items.length ?
          data.items.map((item) => <button type="button" key={item.id} className="block w-full rounded-xl border border-sand-300 p-3 text-left hover:border-pine-600" onClick={() => { setOpen(false); onSelect(item.id) }}>
            <strong className="text-sm">{t(slideLabel(item.title || item.name))}</strong><p className="text-xs">{t(item.organ_code)} · {t(item.width)} × {t(item.height)} px</p>
            <p className="text-xs text-ink-500">{item.kinds.length + t('类已有结果')}</p>
          </button>) : <p className="text-sm">{t("没有匹配的演示切片")}</p>)}
      </section>
    </div> : null)}
  </>
}
