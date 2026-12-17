import { useEffect, useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { api, ApiError } from '../lib/api'
import { t } from '../lib/i18n'
import { pushToast } from '../components/ui'
import { formatBytes } from '../components/console/data-format'

type Info = { bytes: number; blocked: string | null }

export default function ResultStorage({ project, id, exporting }: {
  project: string; id: string; exporting: boolean
}) {
  const container = useRef<HTMLDivElement>(null)
  const [info, setInfo] = useState<Info>()
  const [confirm, setConfirm] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const lock = useRef(false)

  // Only measure cards actually scrolled into view. Opening a slide never scans its files.
  useEffect(() => {
    const control = new AbortController()
    const load = async () => {
      try {
        const path = '/projects/' + encodeURIComponent(project) + '/jobs/' + encodeURIComponent(id) + '/result-storage'
        const data = await api.get<Info>(path)
        if (!control.signal.aborted) setInfo(data)
      } catch (err) {
        if (!control.signal.aborted) setError(err instanceof ApiError ? err.message : t('无法读取磁盘占用'))
      }
    }
    const watcher = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        watcher.disconnect()
        void load()
      }
    })
    if (container.current) watcher.observe(container.current)
    return () => { control.abort(); watcher.disconnect() }
  }, [project, id, attempt])

  async function remove() {
    if (!info || info.blocked || exporting || lock.current) return
    lock.current = true
    setPending(true)
    setError('')
    try {
      const data = await api.removeResult(project, id)
      pushToast(data.already_deleted ? t('结果已删除') : t('已删除结果，清理空间') + ' ' + formatBytes(data.bytes), 'success')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('请刷新确认删除状态'))
      setConfirm(false)
      setInfo(undefined)
      setPending(false)
      lock.current = false
    }
  }

  return <div ref={container} className="mx-3 border-t border-sand-200 py-2 text-xs">
    <div className="flex items-center justify-between gap-2">
      {info ? <span className="text-ink-500">{t('磁盘占用')} · {formatBytes(info.bytes)}</span>
        : error ? <button className="text-pine-700 underline" onClick={() => { setError(''); setAttempt(n => n+1) }}>{t('重试')}</button>
        : <span className="text-ink-500">{t('正在读取占用…')}</span>}
      {info && !info.blocked && !confirm && <button type="button" disabled={exporting}
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-red-700 hover:bg-red-50 disabled:opacity-50"
        onClick={() => setConfirm(true)}><Trash2 size={14}/>{t('删除结果')}</button>}
    </div>
    {info?.blocked && <p className="mt-1 text-ink-500">{t(info.blocked)}</p>}
    {error && <p className="mt-1 text-red-700" role="alert">{error}</p>}
    {confirm && <div className="mt-2 rounded-lg bg-red-50 p-3" role="group" aria-label={t('确认删除结果')}>
      <p className="leading-5 text-red-900">{t('永久删除这一次的识别结果？原片、数据集和模型权重会保留。')}</p>
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" disabled={pending} className="rounded-lg bg-white px-3 py-2" onClick={() => setConfirm(false)}>{t('取消')}</button>
        <button type="button" disabled={pending || exporting} className="rounded-lg bg-red-700 px-3 py-2 text-white disabled:opacity-50"
          onClick={remove}>{pending ? t('正在删除…') : t('确认删除')}</button>
      </div>
    </div>}
  </div>
}
