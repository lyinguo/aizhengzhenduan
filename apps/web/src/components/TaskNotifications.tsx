import { modelLabel } from '../lib/clinicalPresentation'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Bell, CheckCheck, ExternalLink, RefreshCw, X } from 'lucide-react'
import { api, apiFetch, tokenStore } from '../lib/api'
import { t, useI18n } from '../lib/i18n'
import { pushToast } from './ui'
import { formatRemaining, startTaskPolling, refreshTaskNotifications, TASKS_CHANGED, taskDestination, taskStateLabel, type TaskFeed, type TaskNotice } from '../lib/taskNotifications'

const Context = createContext<{feed: TaskFeed | null; error: boolean; authenticated: boolean}>({feed: null, error: false, authenticated: false})

export function useTaskFeed() {
  const { feed, error } = useContext(Context)
  return error ? null : feed
}

function storedSeen(user: string): string[] | null {
  try {
    const data = JSON.parse(localStorage.getItem('lamina_task_notified:' + user) || 'null')
    return Array.isArray(data) ? data.filter(item => typeof item === 'string').slice(0, 500) : null
  } catch { return null }
}

// A slide keeps the same identifier across models and repeat analyses.
function notificationTitle(item: TaskNotice) {
  const model = modelLabel(item.kind, item.model_identity, t)
  return item.slide_id ? `${model} · ${t('切片')} ${item.slide_id.slice(0, 8)}` : model
}

function announce(item: TaskNotice) {
  const state = t(taskStateLabel(item.state, item.requested_device))
  const name = notificationTitle(item)
  const message = `${state} · ${name}`
  pushToast(message, item.state === 'succeeded' ? 'success' : item.state === 'failed' ? 'error' : 'info')
  if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      const notice = new Notification(state, {body: name, tag: 'lamina-job-' + item.id})
      notice.onclick = () => { window.focus(); window.location.assign(taskDestination(item)); notice.close() }
    } catch { /* The persistent inbox remains available if desktop delivery fails. */ }
  }
}

/** Mounted above Routes: navigating away never stops the queue or its notification poll. */
export function TaskNotificationProvider({children}: {children: ReactNode}) {
  const [token, setToken] = useState(tokenStore.get())
  const [feed, setFeed] = useState<TaskFeed | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    const changed = () => { setFeed(null); setError(false); setToken(tokenStore.get()) }
    window.addEventListener('lamina-auth-changed', changed)
    const storage = (event: StorageEvent) => { if (event.key === 'lamina_token') changed() }
    window.addEventListener('storage', storage)
    return () => { window.removeEventListener('lamina-auth-changed', changed); window.removeEventListener('storage', storage) }
  }, [])
  useEffect(() => {
    if (!token) return
    const controller = startTaskPolling({
      fetchFeed: signal => apiFetch<TaskFeed>('/notifications/jobs', {signal, cache: 'no-store'}),
      authorized: () => tokenStore.get() === token,
      seen: storedSeen,
      remember: (user, ids) => { try { localStorage.setItem('lamina_task_notified:' + user, JSON.stringify(ids)) } catch { /* Private storage is optional. */ } },
      onFeed: next => { setFeed(next); setError(false) }, onError: () => setError(true), onNotice: announce,
      onSummary: (count, initial) => pushToast(`${t(initial ? '未读任务通知' : '新的任务结果通知')}：${count}`, 'info'),
    })
    void controller.refresh()
    const timer = window.setInterval(() => { void controller.refresh() }, 5000)
    const resume = () => { void controller.refresh() }
    window.addEventListener(TASKS_CHANGED, resume)
    window.addEventListener('focus', resume)
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      controller.stop(); window.clearInterval(timer)
      window.removeEventListener(TASKS_CHANGED, resume); window.removeEventListener('focus', resume)
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [token])
  return <Context.Provider value={{feed, error, authenticated: Boolean(token)}}>{children}</Context.Provider>
}

function finishingStage(item: TaskNotice) {
  if (item.state !== 'running') return null
  return item.phase === 'assemble' ? t('正在拼接结果')
    : item.phase === 'pyramid' ? t('正在生成图层')
    : item.total_units > 0 && item.done_units >= item.total_units ? t('正在整理结果')
    : null
}

function RemainingTime({item}: {item: TaskNotice}) {
  const {locale} = useI18n()
  if (item.state !== 'running' || finishingStage(item)) return null
  const seconds = item.remaining_seconds
  const label = seconds && seconds > 0 ? `${t('预计识别还需')} ${formatRemaining(seconds, locale)}`
    : t('正在估算剩余时间')
  return <p className="mt-1 font-medium tabular-nums text-pine-700">{label}</p>
}

export default function TaskNotifications() {
  useI18n()
  const {feed, error, authenticated} = useContext(Context)
  const container = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [permission, setPermission] = useState(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission)
  const desktopAvailable = typeof window !== 'undefined' && window.isSecureContext && typeof Notification !== 'undefined'
  useEffect(() => {
    if (!open) return
    const closeOutside = (event: MouseEvent) => {
      if (container.current && !event.composedPath().includes(container.current)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('click', closeOutside, true)
    window.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('click', closeOutside, true)
      window.removeEventListener('keydown', escape)
    }
  }, [open])
  if (!authenticated) return null
  const unread = feed?.unread_count || 0, active = error ? 0 : feed?.active_count || 0
  const running = error ? 0 : feed?.running_count ?? feed?.active.filter(item => item.state === 'running').length ?? 0
  const interrupted = error ? [] : feed?.interrupted || []
  const openTask = () => { setOpen(false); refreshTaskNotifications() }
  async function readInterruption(item: (typeof interrupted)[number]) {
    setOpen(false)
    try {
      await api.post(`/notifications/jobs/${item.id}/interruption/read`, {
        attempt: item.attempt, lease_until: item.lease_until,
      })
      refreshTaskNotifications()
    } catch { pushToast(t('通知已读状态保存失败'), 'error') }
  }
  async function read(item: TaskNotice) {
    setOpen(false)
    if (item.read_at || !['succeeded','failed','canceled'].includes(item.state)) return
    try { await api.post(`/notifications/jobs/${item.id}/read`); refreshTaskNotifications() }
    catch { pushToast(t('通知已读状态保存失败'), 'error') }
  }
  async function readAll() {
    if (!feed || busy) return
    setBusy(true)
    try { await api.post('/notifications/jobs/read-all', {through: feed.server_time}); refreshTaskNotifications() }
    catch { pushToast(t('通知已读状态保存失败'), 'error') }
    finally { setBusy(false) }
  }
  async function desktop() {
    if (!desktopAvailable) return
    const result = await Notification.requestPermission()
    setPermission(result)
    if (result !== 'granted') pushToast(t('未开启桌面提醒，站内通知仍可使用'), 'info')
  }
  return <div ref={container} className="relative shrink-0">
    <button type="button" onClick={() => { setOpen(!open); refreshTaskNotifications() }} aria-label={t('任务与通知')}
      aria-expanded={open} className="flex items-center gap-1.5 rounded-xl border border-sand-300 bg-white px-3 py-2 text-xs text-ink-500 hover:bg-sand-100">
      <Bell className="h-4 w-4" /><span className="hidden sm:inline">{t('任务与通知')}</span>
      {active > 0 && <span className="flex items-center gap-1 text-pine-700">
        {running > 0 && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-pine-600" />}
        {t('未结束')} {active}
      </span>}
      {interrupted.length > 0 && <span className="text-amber-700" aria-label={t('任务心跳已过期')}>!</span>}
      {unread > 0 ? <span aria-label={t('未读任务通知')} className="rounded-full bg-coral-600 px-1.5 py-0.5 text-white">{unread > 99 ? '99+' : unread}</span> : null}
    </button>
    {open ? (
      <section aria-label={t('任务通知列表')} className="fixed right-3 top-[4.5rem] z-[70] max-h-[calc(100dvh-6rem)] w-[min(25rem,calc(100vw-1.5rem))] overflow-y-auto rounded-2xl border border-sand-300 bg-white p-4 shadow-panel sm:absolute sm:right-0 sm:top-full sm:mt-2">
        <div className="flex items-center justify-between gap-3"><h2 className="font-semibold">{t('任务与通知')}</h2><button aria-label={t('关闭任务通知')} onClick={() => setOpen(false)}><X className="h-4 w-4" /></button></div>
        <div className="my-3 flex flex-wrap items-center gap-3 text-xs text-pine-700">
          <Link to="/console/jobs" onClick={() => setOpen(false)}>{t('打开后台任务中心')} <ExternalLink className="inline h-3 w-3" /></Link>
          <button onClick={refreshTaskNotifications} aria-label={t('刷新任务通知')}><RefreshCw className="h-3.5 w-3.5" /></button>
          {unread > 0 ? <button onClick={() => void readAll()} disabled={busy} className="ml-auto flex items-center gap-1"><CheckCheck className="h-3.5 w-3.5" />{t('全部标为已读')}</button> : null}
        </div>
        {error ? <p role="status" className="mb-3 text-xs text-coral-600">{t('暂时无法确认任务状态，正在重试。')}</p> : null}
        {!feed && !error ? <p className="text-xs text-ink-400">{t('正在加载任务通知')}</p> : null}
        {!error && feed && feed.gpu_worker_limit != null && (
          <div className="mb-3 space-y-1 text-xs tabular-nums text-ink-600">
            <p>{t('全机 GPU 并发上限')} {feed.gpu_worker_limit}</p>
            <p>{t('我的任务')} · {t('识别中')} {running} · {t('排队中')} {feed.queued_count ?? 0}</p>
          </div>
        )}
        {!error && (feed?.active || []).map(item => <Link key={item.id} to={taskDestination(item)} onClick={openTask} className="mb-2 block rounded-xl bg-pine-50 p-3 text-xs">
          <div className="flex items-start justify-between gap-2">
            <span className="font-medium">{notificationTitle(item)}</span>
            <span className="shrink-0">{finishingStage(item) || t(taskStateLabel(item.state, item.state === 'running' ? item.actual_device ?? undefined : item.requested_device))}</span>
          </div>
          {item.total_units > 0 ? <p className="mt-1 tabular-nums">{item.done_units}/{item.total_units} · {Math.min(100, Math.floor(item.done_units/item.total_units*100))}%</p> : null}
          {item.created_at && <p className="mt-1 text-ink-400">{t('提交时间')} · {new Date(item.created_at).toLocaleString()}</p>}
          <RemainingTime item={item} />
        </Link>)}
        {interrupted.length > 0 && <h3 className="my-2 text-xs font-semibold text-amber-700">{t('任务心跳已过期')}</h3>}
        {interrupted.map(item => <Link key={item.id} to={taskDestination(item)} onClick={() => void readInterruption(item)}
          className="mb-2 block rounded-xl bg-amber-50 p-3 text-xs text-amber-800">
          <span className="font-medium">{notificationTitle(item)}</span>
          {item.created_at && <p className="mt-1">{t('提交时间')} · {new Date(item.created_at).toLocaleString()}</p>}
          <p className="mt-1">{t('进度已停止更新，点击查看任务。')}</p>
        </Link>)}
        <h3 className="my-2 text-xs font-semibold">{t('最近任务结果')}</h3>
        {(feed?.items || []).map(item => <Link key={item.id} to={taskDestination(item)} onClick={() => void read(item)} className={`mb-2 block rounded-xl border p-3 text-xs ${item.read_at ? 'border-sand-200' : 'border-pine-600/30 bg-sand-50'}`}>
          <div className="flex items-start justify-between gap-2">
            <span className="font-medium">{notificationTitle(item)}</span>
            <span className={item.state === 'failed' ? 'shrink-0 text-coral-600' : 'shrink-0 text-pine-700'}>{t(taskStateLabel(item.state, item.requested_device))}</span>
          </div>
          {item.error_message ? <p className="mt-1 break-words text-coral-600">{t(item.error_message)}</p> : null}
          <p className="mt-1 text-ink-400">{item.finished_at ? new Date(item.finished_at).toLocaleString() : ''}{!item.read_at ? ' · '+t('未读') : ''}</p>
        </Link>)}
        {feed && !error && !feed.items.length && !active && !interrupted.length ? <p className="py-3 text-xs text-ink-400">{t('暂无任务通知')}</p> : null}
        {feed && feed.total > feed.items.length ? <Link to="/console/jobs" onClick={() => setOpen(false)} className="text-xs text-pine-700 underline">{t('查看全部历史任务')}</Link> : null}
        <div className="mt-3 border-t border-sand-200 pt-3 text-[11px] text-ink-400">
          <button onClick={() => void desktop()} disabled={!desktopAvailable || permission==='granted' || permission==='denied'} className="text-pine-700 disabled:text-ink-400">{t(permission==='granted' ? '桌面提醒已开启' : '开启桌面提醒')}</button>
          <p className="mt-1">{t('桌面提醒需要 HTTPS 和浏览器授权，且本站仍有页面打开；完全关闭浏览器后，重新打开查看未读通知。')}</p>
        </div>
      </section>
    ) : null}
  </div>
}
