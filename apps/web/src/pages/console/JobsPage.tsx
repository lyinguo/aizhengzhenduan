import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ChartColumn, ChevronLeft, ChevronRight, Cpu, Download, FileStack, RefreshCw, Search, X } from 'lucide-react'
import { useIdentity } from '../../components/SessionGate'
import { Badge, Button, EmptyState, ErrorNotice, Spinner, pushToast } from '../../components/ui'
import { ConsolePageHeader } from '../../components/console/ConsolePageHeader'
import { JobResultModal } from '../../components/console/JobResultModal'
import { downloadWithAuth, errorMessage, formatDateTime, jobElapsed } from '../../components/console/utils'
import { api, apiFetch } from '../../lib/api'
import { modelLabel, slideLabel, type ModelIdentity } from '../../lib/clinicalPresentation'
import { t, useI18n } from '../../lib/i18n'
import { refreshTaskNotifications, TASKS_CHANGED } from '../../lib/taskNotifications'

const groups = { slide: '切片分析', training: '模型训练', evaluation: '模型评估' }
type Group = keyof typeof groups
type Task = {
  memory_wait?: { available_bytes: number; required_bytes: number }
  id: string; category: Group; kind: string; title?: string; subtitle?: string; tags?: string[]
  model_identity?: ModelIdentity; dataset_version?: string; viewer_url?: string; project_id?: string
  state: string; phase?: string; error_message?: string; can_manage?: boolean; can_retry?: boolean; lease_expired?: boolean
  progress?: number; progress_percent?: number; done_units?: number; total_units?: number; requested_device?: string
  actual_device?: { workers?: string[]; backend?: string }
  created_at: string; started_at: string | null; finished_at: string | null
}
type Page = { items: Task[]; total: number; counts: Partial<Record<Group, number>> }
const limit = 20
const statusOptions: Record<string, string> = {
  active: '进行中', completed: '已完成', failed: '失败或未通过', paused: '已暂停', canceled: '已取消',
}
const states: Record<string, string> = {
  waiting_resources: '等待磁盘空间', pending_queue: '等待入队', queued: '排队中', cancel_requested: '取消中',
  result_deleted: '结果已删除', result_deleting: '清理中', succeeded: '已完成', failed: '失败', canceled: '已取消', paused: '已暂停', completed: '评估完成', passed: '评估完成', rejected: '评估完成',
}
const waiting: Record<string, string> = {
  cpu_busy: '等待 CPU 空闲', memory_busy: '等待可用内存', gpu_busy: '等待可用显存', worker_busy: '等待前序任务完成',
}
const running = { slide: '分析中', training: '训练中', evaluation: '评估中' }

function TaskStatus({ row }: { row: Task }) {
  const bad = row.state === 'failed'
  const done = ['succeeded', 'completed', 'passed', 'rejected'].includes(row.state)
  const active = row.state === 'running' && !row.lease_expired
  const stage = row.category === 'slide' && (row.phase === 'pyramid' ? '正在生成图层' : row.phase === 'assemble' ? '正在拼接结果' : null)
  const label = row.lease_expired ? '任务心跳已过期' : active ? stage || running[row.category]
    : (row.state === 'queued' && (row.memory_wait ? '等待主机内存' : waiting[row.phase || ''])) || states[row.state] || row.state
  const total = row.total_units || 0
  const finished = row.done_units || 0
  const value = row.category === 'training' ? row.progress : total ? finished / total : undefined
  const percent = row.progress_percent ?? (value == null ? null : Math.min(100, Math.max(0, Math.round(100 * value))))
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
        <Badge tone={bad ? 'coral' : row.lease_expired ? 'warn' : active || done ? 'pine' : 'neutral'}>
          {active && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-pine-600" />}
          {t(label)}
        </Badge>
        {percent !== null && <span>{percent}%</span>}
      </div>
      {active && percent !== null && <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-sand-200">
        <div className="h-full rounded-full bg-pine-600" style={{ width: percent + '%' }} />
      </div>}
      {row.category === 'training' && total > 0 && <div className="mt-1 text-xs text-ink-500">
        {t('训练轮次')} {finished}/{total}
      </div>}
    </div>
  )
}

export default function JobsPage() {
  useI18n()
  const admin = useIdentity()?.is_superuser === true
  const [params, setParams] = useSearchParams()
  const pinned = params.get('job_id')
  const project = params.get('project')
  const scoped = !!(pinned || project)
  const category = !scoped && admin && Object.prototype.hasOwnProperty.call(groups, params.get('category') || '') ? params.get('category') || '' : ''
  const state = !scoped && Object.prototype.hasOwnProperty.call(statusOptions, params.get('state') || '') ? params.get('state') || '' : ''
  const offset = pinned ? 0 : Math.max(0, Number.parseInt(params.get('offset') || '0', 10) || 0)
  const keyword = scoped ? '' : params.get('q') || ''
  const [text, setText] = useState(keyword)
  const [result, setResult] = useState<{ url: string; data: Page }>()
  const [error, setError] = useState<unknown>(null)
  const [modal, setModal] = useState<Task | null>(null)
  const [busy, setBusy] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(false)
  const current = useRef('')
  const query = new URLSearchParams({ limit: String(limit), offset: String(offset) })
  if (category) query.set('category', category)
  if (state) query.set('state', state)
  if (keyword) query.set('q', keyword)
  if (project) query.set('project', project)
  if (pinned) query.set('job_id', pinned)
  const url = '/notifications/tasks?' + query
  const data = result?.url === url ? result.data : api.recent?.<Page>(url)
  const counts = data?.counts || {}
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0)
  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    next.delete('offset')
    if (key === 'category' && state === 'paused' && value && value !== 'training') next.delete('state')
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
  }
  useEffect(() => { setText(keyword) }, [keyword])
  useEffect(() => {
    if (scoped || text.trim() === keyword) return
    const timer = window.setTimeout(() => update('q', text.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [text, keyword, scoped, params])
  useEffect(() => {
    current.current = url
    const controller = new AbortController()
    let pending = false
    const read = async () => {
      if (pending || document.hidden) return
      pending = true
      setLoading(true)
      try {
        const page = await apiFetch<Page>(url, { signal: controller.signal })
        if (!controller.signal.aborted) {
          setResult({ url, data: page })
          setError(null)
        }
      } catch (err) {
        if (!controller.signal.aborted) setError(err)
      } finally {
        pending = false
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    setError(null)
    void read()
    const timer = window.setInterval(read, 5000)
    document.addEventListener('visibilitychange', read)
    window.addEventListener(TASKS_CHANGED, read)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', read)
      window.removeEventListener(TASKS_CHANGED, read)
    }
  }, [url, refresh])

  const act = async (row: Task, action: 'cancel' | 'retry' | 'export' | 'cleanup') => {
    if (!row.project_id || busy) return
    const path = '/projects/' + encodeURIComponent(row.project_id) + '/jobs/' + encodeURIComponent(row.id) + '/' + action
    setBusy(row.id)
    try {
      if (action === 'cleanup') {
        await api.removeResult(row.project_id, row.id)
        pushToast(t('结果已删除'), 'success')
        return
      }
      if (action === 'export') {
        await downloadWithAuth(path, 'lamina-job-' + row.id.slice(0, 8) + '.zip')
        return
      }
      const updated = await api.post<{ id: string }>(path)
      refreshTaskNotifications()
      pushToast(t(action === 'retry' ? '已重新提交任务' : '已请求取消任务'), 'success')
      if (action === 'retry' && updated.id && url === current.current) {
        setParams({ project: row.project_id, job_id: updated.id })
      }
    } catch (err) {
      pushToast(errorMessage(err), 'error')
    } finally { setBusy('') }
  }

  const reset = () => { setText(''); setParams({}, { replace: true }) }
  const tabs = (Object.keys(groups) as Group[]).filter(group => admin || group === 'slide')
  const link = 'inline-flex items-center justify-center rounded-lg border border-sand-300 bg-white px-3 py-2 text-xs font-medium text-pine-700 hover:bg-pine-50'
  const placeholder = admin ? '搜索切片、训练任务或数据集' : '搜索切片或项目'
  return <div className="mx-auto min-w-0 max-w-7xl space-y-5">
    <ConsolePageHeader title={t('任务中心')}>
      <Button size="sm" variant="secondary" disabled={loading} onClick={() => setRefresh(v => v + 1)}
        icon={<RefreshCw className={'h-4 w-4 ' + (loading ? 'animate-spin' : '')} />}>
        {t('刷新')}
      </Button>
    </ConsolePageHeader>
    <section className="lamina-card min-w-0 overflow-hidden">
      {scoped ? <div className="flex items-center justify-between gap-2 border-b border-sand-200 p-4 text-sm">
        <span>{t(pinned ? '当前任务' : '当前项目的切片分析')}</span>
        <button className="font-medium text-pine-700" onClick={reset}>{t('查看全部任务')} →</button>
      </div> : <>
        {admin && <div className="flex flex-wrap items-center gap-x-3 border-b border-sand-200 px-4 sm:gap-x-7 sm:px-6">
          {['', ...tabs].map(key => <button key={key} aria-pressed={category === key}
            onClick={() => update('category', key)}
            className={'flex items-center gap-1 border-b-2 py-4 text-sm ' +
              (category === key ? 'border-pine-600 font-semibold text-pine-700' : 'border-transparent text-ink-500 hover:text-pine-700')}>
            {t(key ? groups[key as Group] : '全部')}
            {data && <span className="hidden text-xs tabular-nums sm:inline">{key ? counts[key as Group] || 0 : total}</span>}
          </button>)}
        </div>}
        <div className="flex flex-wrap items-center gap-3 p-4 sm:px-6">
          <label className="flex min-w-0 flex-1 basis-56 items-center gap-2 rounded-lg border border-sand-300 bg-white px-3 py-2 text-sm focus-within:border-pine-600 sm:max-w-md">
            <Search size={16} className="shrink-0 text-ink-400" />
            <input value={text} onChange={e => setText(e.target.value)} type="search" maxLength={128}
              className="min-w-0 flex-1 bg-transparent outline-none" aria-label={t(placeholder)} placeholder={t(placeholder)} />
          </label>
          <select aria-label={t('状态')} className="rounded-lg border border-sand-300 bg-white px-3 py-2 text-sm"
            value={state} onChange={e => update('state', e.target.value)}>
            <option value="">{t('全部状态')}</option>
            {Object.entries(statusOptions).map(([key, value]) => (key !== 'paused' || (admin && (!category || category === 'training'))) &&
              <option key={key} value={key}>{t(value)}</option>)}
          </select>
          {(state || keyword) && <button onClick={reset} className="flex items-center gap-1 text-sm text-pine-700">
            <X size={15} />{t('清空筛选')}
          </button>}
        </div>
      </>}
      {error ? <ErrorNotice error={error} onRetry={() => setRefresh(v => v + 1)} /> : null}
      {!data && !error && <div className="p-6"><Spinner label={t('正在加载任务列表')} /></div>}
      {data && !data.items.length && <EmptyState title={t(pinned ? '未找到指定任务' : '暂无任务')}
        description={t(pinned ? '任务不存在或无访问权限' : category || state || keyword ? '当前筛选条件下没有任务。' : '还没有可查看的任务。')} />}
      {data && data.items.length > 0 && <>
        <div className="hidden grid-cols-[minmax(0,1.9fr)_minmax(0,1.3fr)_8rem_9rem_11rem] gap-5 bg-sand-100 px-6 py-3 text-xs font-medium text-ink-500 xl:grid">
          <span>{t('任务名称')}</span><span>{t('模型版本')}</span><span>{t('状态与进度')}</span>
          <span>{t('提交时间')}</span><span className="text-right">{t('操作')}</span>
        </div>
        <ul className="divide-y divide-sand-200">
          {data.items.map(row => {
            const slide = row.category === 'slide'
            const title = slide && row.title ? slideLabel(row.title, row.tags) : row.title
            const model = row.kind ? modelLabel(row.kind, row.model_identity, t) : t('历史训练版本')
            const target = slide ? row.viewer_url : '/console/' + (row.category === 'training' ? 'training/' : 'evaluations/') + row.id
            const Icon = slide ? FileStack : row.category === 'training' ? Cpu : ChartColumn
            const device = row.requested_device === 'cuda' ? 'GPU' : row.requested_device === 'cpu' ? 'CPU' : ''
            const workers = row.actual_device?.workers?.length || 0
            const caption = [row.subtitle, row.dataset_version].filter(Boolean).join(' · ')
            return <li key={row.category + row.id} className="px-4 py-4 hover:bg-sand-100/50 sm:px-6">
              <div className="grid min-w-0 grid-cols-1 items-center gap-3 text-sm sm:grid-cols-2 xl:grid-cols-[minmax(0,1.9fr)_minmax(0,1.3fr)_8rem_9rem_11rem] xl:gap-5">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="rounded-lg bg-pine-50 p-2 text-pine-700"><Icon size={18} /></span>
                  <div className="min-w-0">
                    <div className="mb-1 text-xs font-medium text-ink-500">{t(groups[row.category])}</div>
                    <div className="break-words font-semibold text-ink" translate="no">
                      {target ? <Link className="hover:underline" to={target}>{title || model}</Link> : title || model}
                    </div>
                    {caption && <div className="mt-1 break-words text-xs text-ink-500" translate="no">{caption}</div>}
                  </div>
                </div>
                <div className="min-w-0 break-words text-ink-500">
                  <div translate="no">{model}</div>
                  {device && <div className="mt-1 text-xs">{device}{workers > 1 && ' × ' + workers}</div>}
                </div>
                <TaskStatus row={row} />
                <div className="text-xs tabular-nums text-ink-500">
                  <time dateTime={row.created_at}>{formatDateTime(row.created_at)}</time>
                  {row.started_at && !row.lease_expired && row.state !== 'paused' &&
                    <div className="mt-1">{t('耗时')} {jobElapsed(row)}</div>}
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:col-span-2 xl:col-span-1 xl:justify-end">
                  {target && <Link className={link} to={target}>{t(slide ? '打开切片' : row.category === 'training' ? '训练详情' : '评估详情')}</Link>}
                  {slide && row.can_manage && ['queued','running','waiting_resources'].includes(row.state) &&
                    <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void act(row,'cancel')}>{t('取消')}</Button>}
                  {slide && row.can_manage && row.can_retry !== false && ['failed','canceled'].includes(row.state) &&
                    <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void act(row,'retry')}>{t('重试')}</Button>}
                  {slide && row.can_manage && row.state === 'result_deleting' &&
                    <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void act(row,'cleanup')}>{t('重试清理')}</Button>}
                  {slide && row.state === 'succeeded' && <>
                    <button onClick={() => setModal(row)} className="py-2 text-xs font-medium text-pine-700 hover:underline">{t('查看结果')}</button>
                    <button className="p-1 text-ink-500 hover:text-pine-700" title={t('导出')} aria-label={t('导出')}
                      disabled={!!busy} onClick={() => void act(row,'export')}><Download size={16} /></button>
                  </>}
                </div>
              </div>
              {row.error_message && <p className="mt-2 break-words rounded-lg bg-coral-50 px-3 py-2 text-xs text-coral-600">{row.error_message}</p>}
            </li>
          })}
        </ul>
      </>}
      {data && !pinned && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-sand-200 p-4 text-xs sm:px-6">
        <span>{t('共')} {data.total} {t('个任务')}</span>
        {(data.total > limit || offset > 0) && <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" disabled={!offset} onClick={() => update('offset', String(Math.max(0,offset-limit)))}>
            <ChevronLeft size={14} />{t('上一页')}</Button>
          <span>{Math.floor(offset/limit)+1} / {Math.max(1,Math.ceil(data.total/limit))}</span>
          <Button size="sm" variant="secondary" disabled={offset+limit >= data.total} onClick={() => update('offset',String(offset+limit))}>
            {t('下一页')}<ChevronRight size={14} /></Button>
        </div>}
      </div>}
    </section>
    <JobResultModal projectId={modal?.project_id || ''} job={modal} onClose={() => setModal(null)} />
  </div>
}
