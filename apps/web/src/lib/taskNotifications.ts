export interface TaskNotice {
  model_identity?: import('./clinicalPresentation').ModelIdentity | null
  id: string
  project_id: string
  slide_id: string | null
  kind: string
  state: string
  requested_device?: string
  memory_wait?: { available_bytes: number; required_bytes: number }
  actual_device?: string | null
  phase?: string | null
  remaining_seconds?: number | null
  done_units: number
  total_units: number
  progress_unit?: 'partition' | 'batch'
  progress_percent?: number
  error_code?: string | null
  error_message?: string | null
  created_at?: string
  finished_at: string | null
  read_at: string | null
  viewer_url: string | null
  tasks_url: string
}

export interface TaskFeed {
  user_id: string
  server_time: string
  active_count: number
  gpu_worker_limit?: number
  running_count?: number
  queued_count?: number
  unread_count: number
  total: number
  active: TaskNotice[]
  interrupted?: (TaskNotice & {attempt: number; lease_until: string})[]
  items: TaskNotice[]
}

export const TASKS_CHANGED = 'lamina-tasks-changed'
export function refreshTaskNotifications() { window.dispatchEvent(new Event(TASKS_CHANGED)) }

// Only toast delivery is cached locally. Unread state lives in the database.
export function notificationDelta(feed: TaskFeed, previouslySeen: string[] | null) {
  const seen = new Set(previouslySeen || [])
  const fresh = feed.items.filter(item => !item.read_at && !seen.has(item.id))
  return {
    fresh,
    initial: previouslySeen === null,
    seen: [...new Set([...feed.items.map(item => item.id), ...(previouslySeen || [])])].slice(0, 500),
  }
}

export function taskDestination(item: TaskNotice) { return item.viewer_url || item.tasks_url }
export function formatRemaining(seconds: number, locale: string) {
  const en = locale === 'en'
  if (seconds < 60) return en ? 'under 1 min' : '不到 1 分钟'
  const minutes = Math.ceil(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return [hours && `${hours} ${en ? 'h' : '小时'}`, rest && `${rest} ${en ? 'min' : '分钟'}`].filter(Boolean).join(' ')
}

export function taskStateLabel(state: string, device?: string, memoryWait?: TaskNotice['memory_wait']) {
  if (state === 'queued' && memoryWait) return '等待主机内存'
  if (device === 'cuda' && state === 'queued') return 'GPU 排队中'
  if (device === 'cpu' && state === 'running') return 'CPU 识别中'
  if (device === 'cuda' && state === 'running') return 'GPU 识别中'
  return ({ succeeded: '分析完成', failed: '分析失败', canceled: '分析已取消',
    running: '识别中', queued: '排队中', waiting_resources: '等待磁盘空间', cancel_requested: '取消中' } as Record<string, string>)[state] || state
}

export function startTaskPolling(options: {
  fetchFeed: (signal: AbortSignal) => Promise<TaskFeed>
  authorized: () => boolean
  seen: (user: string) => string[] | null
  remember: (user: string, ids: string[]) => void
  onFeed: (feed: TaskFeed) => void
  onError: () => void
  onNotice: (item: TaskNotice) => void
  onSummary: (count: number, initial: boolean) => void
}) {
  let alive = true, busy = false, pending = false
  let request: AbortController | null = null
  let memorySeen: string[] | null = null
  const refresh = async () => {
    if (!alive) return
    if (busy) { pending = true; return }
    busy = true
    // Bound only the inbox read. Never abort an analysis or a submission.
    request = new AbortController()
    const timeout = window.setTimeout(() => request?.abort(), 8000)
    try {
      const feed = await options.fetchFeed(request.signal)
      if (!alive || !options.authorized()) return
      const delta = notificationDelta(feed, options.seen(feed.user_id) || memorySeen)
      if (delta.initial && feed.unread_count) options.onSummary(feed.unread_count, true)
      else if (delta.fresh.length > 3) options.onSummary(delta.fresh.length, false)
      else delta.fresh.forEach(options.onNotice)
      memorySeen = delta.seen
      options.remember(feed.user_id, delta.seen)
      options.onFeed(feed)
    } catch { if (alive && options.authorized()) options.onError() }
    finally {
      window.clearTimeout(timeout)
      request = null
      busy = false
      if (pending && alive && options.authorized()) {
        pending = false
        void refresh()
      }
    }
  }
  return {refresh, stop: () => { alive = false; request?.abort() }}
}
