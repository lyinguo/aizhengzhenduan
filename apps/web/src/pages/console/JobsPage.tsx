import { useCallback, useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, Eye, RefreshCw, RotateCcw, XCircle } from 'lucide-react'
import { api } from '../../lib/api'
import { useSearchParams } from 'react-router-dom'
import { refreshTaskNotifications } from '../../lib/taskNotifications'
import { Badge, Button, Card, EmptyState, ErrorNotice, Field, Select, Spinner, pushToast } from '../../components/ui'
import { DataTable } from '../../components/console/DataTable'
import { JobResultModal } from '../../components/console/JobResultModal'
import type { JobBrief, JobKindItem, JobListResponse, ProjectItem } from '../../components/console/types'
import { downloadWithAuth, errorMessage, formatDateTime, jobElapsed, shortId } from '../../components/console/utils'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


const PAGE_SIZE = 25
const POLL_MS = 5000

const STATE_OPTIONS = [
  { value: 'waiting_resources', label: '等待磁盘空间' },
  { value: 'queued', label: '排队中' },
  { value: 'running', label: '运行中' },
  { value: 'cancel_requested', label: '取消中' },
  { value: 'succeeded', label: '已完成' },
  { value: 'failed', label: '失败' },
  { value: 'canceled', label: '已取消' },
]

const ROLE_LABELS: Record<string, string> = {
  admin: '管理员',
  researcher: '研究员',
  observer: '观察者',
}

function StateBadge({ state }: { state: string }) {
  useI18n()
  const meta: Record<
    string,
    { label: string; tone: 'neutral' | 'pine' | 'coral' | 'warn'; className?: string }
  > = {
    waiting_resources: { label: '等待磁盘空间', tone: 'warn' },
    queued: { label: '排队中', tone: 'neutral' },
    interrupted: { label: '任务心跳已过期', tone: 'warn' },
    running: { label: '运行中', tone: 'pine' },
    cancel_requested: { label: '取消中', tone: 'warn' },
    succeeded: { label: '已完成', tone: 'pine', className: '!bg-pine-600 !text-white' },
    failed: { label: '失败', tone: 'coral' },
    canceled: { label: '已取消', tone: 'coral' },
  }
  const item = meta[state] ?? { label: state, tone: 'neutral' as const }
  return (
    <Badge tone={item.tone} className={item.className}>
      {t(state === 'running' ? <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-pine-600" /> : null)}
      {t(item.label)}
    </Badge>
  )
}

function ProgressBar({ job }: { job: JobBrief }) {
  useI18n()
  const total = job.total_units ?? 0
  const done = job.done_units ?? 0
  if (!total) return <span className="text-xs text-ink-300">—</span>
  const percent = Math.min(100, Math.round((done / total) * 100))
  const failed = job.state === 'failed' || job.state === 'canceled'
  return (
    <div className="min-w-[120px]">
      <div className="h-2 w-full overflow-hidden rounded-full bg-sand-200">
        <div
          className={`h-full rounded-full ${failed ? 'bg-coral-500' : 'bg-pine-600'}`}
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="mt-1 text-[11px] tabular-nums text-ink-400">
        {t(done)}/{t(total)} · {t(percent)}%
      </p>
    </div>
  )
}

export default function JobsPage() {
  const [params] = useSearchParams()
  return <JobList key={params.get('job_id') || ''} />
}

function JobList() {
  useI18n()
  const [searchParams, setSearchParams] = useSearchParams()
  const pinnedJob = searchParams.get('job_id')
  const [projects, setProjects] = useState<ProjectItem[]>([])
  const [projectId, setProjectId] = useState(searchParams.get('project') || '')
  const [kinds, setKinds] = useState<JobKindItem[]>([])
  const [kind, setKind] = useState('')
  const [state, setState] = useState('')
  const [offset, setOffset] = useState(0)
  const [jobs, setJobs] = useState<JobBrief[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [resultJob, setResultJob] = useState<JobBrief | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const requestedProject = searchParams.get('project')
  useEffect(() => {
    if (requestedProject && projects.some(item => item.id === requestedProject)) {
      setProjectId(requestedProject); setOffset(0)
    }
  }, [requestedProject, projects])

  useEffect(() => {
    let active = true
    api
      .get<{ items: ProjectItem[] }>('/projects')
      .then((data) => {
        if (!active) return
        const items = data.items ?? []
        setProjects(items)
        if (!pinnedJob) setProjectId((prev) => items.some(item => item.id === prev) ? prev : items[0]?.id || '')
        if (!items.length) setLoading(false)
      })
      .catch((err) => {
        if (!active) return
        setError(err)
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [pinnedJob])

  useEffect(() => {
    if (!projectId || pinnedJob) return
    let active = true
    api
      .get<{ items: JobKindItem[] }>(`/projects/${projectId}/kinds`)
      .then((data) => {
        if (active) setKinds(data.items ?? [])
      })
      .catch(() => {
        if (active) setKinds([])
      })
    return () => {
      active = false
    }
  }, [projectId, pinnedJob])

  const fetchJobs = useCallback(
    async (silent = false) => {
      if (!projectId) {
        if (pinnedJob) {
          setError(new Error(t('未找到指定任务')))
          setLoading(false)
        }
        return
      }
      if (!silent) setLoading(true)
      try {
        const url = `/projects/${encodeURIComponent(projectId)}/jobs`
        const data = pinnedJob
          ? { items: [await api.get<JobBrief>(`${url}/${encodeURIComponent(pinnedJob)}`)], total: 1 }
          : await api.get<JobListResponse>(url, {
              kind: kind || undefined,
              state: state || undefined,
              limit: PAGE_SIZE,
              offset,
            })
        setJobs(data.items ?? [])
        setTotal(data.total ?? 0)
        setError(null)
      } catch (err) {
        setError(err)
      } finally {
        setLoading(false)
      }
    },
    [kind, offset, projectId, state, pinnedJob],
  )

  useEffect(() => {
    void fetchJobs()
  }, [fetchJobs])

  useEffect(() => {
    if (!projectId) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void fetchJobs(true)
    }, POLL_MS)
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') void fetchJobs(true)
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [fetchJobs, projectId])

  const runAction = async (job: JobBrief, action: 'cancel' | 'retry') => {
    setBusyId(job.id)
    try {
      const updated = await api.post<JobBrief>(`/projects/${projectId}/jobs/${job.id}/${action}`)
      refreshTaskNotifications()
      pushToast(action === 'cancel' ? '已请求取消任务' : '已重新提交任务', 'success')
      if (pinnedJob && action === 'retry' && updated?.id) {
        setSearchParams({project: projectId, job_id: updated.id})
      } else await fetchJobs(true)
    } catch (err) {
      pushToast(errorMessage(err), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const handleExport = async (job: JobBrief) => {
    setBusyId(job.id)
    try {
      await downloadWithAuth(`/projects/${projectId}/jobs/${job.id}/export`, `lamina-job-${job.id.slice(0, 8)}.zip`)
      pushToast('已开始下载结果包', 'success')
    } catch (err) {
      pushToast(errorMessage(err), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const resetFilters = () => {
    setKind('')
    setState('')
    setOffset(0)
  }

  const rangeStart = total === 0 ? 0 : offset + 1
  const rangeEnd = Math.min(offset + PAGE_SIZE, total)

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-pine-600">{t("任务中心")}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-ink">{t("分析任务")}</h1>
          <p className="mt-1 text-sm text-ink-400">{t("查看项目内分析任务的进度、结果与导出包。")}</p>
        </div>
        <div className="flex items-center gap-2">
          {t(projectId ? <span className="text-xs text-ink-400">{t("每 5 秒自动刷新")}</span> : null)}
          <Button
            variant="secondary"
            size="sm"
            loading={loading}
            icon={<RefreshCw className="h-4 w-4" />}
            onClick={() => void fetchJobs(true)}
          >
            {t("刷新")}</Button>
        </div>
      </header>

      <Card className="space-y-4">
        {pinnedJob ? (
          <Button variant="ghost" onClick={() => setSearchParams({project: projectId}, {replace: true})}>
            {t('查看全部任务')}
          </Button>
        ) : <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label={t("项目")}>
            <Select
              value={projectId}
              onChange={(event) => {
                setProjectId(event.target.value)
                setKind('')
                setState('')
                setOffset(0)
              }}
            >
              {t(projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {t(project.name)}（{t(ROLE_LABELS[project.role] ?? project.role)}）
                </option>
              )))}
            </Select>
          </Field>
          <Field label={t("任务类型")}>
            <Select
              value={kind}
              onChange={(event) => {
                setKind(event.target.value)
                setOffset(0)
              }}
            >
              <option value="">{t("全部类型")}</option>
              {t(kinds.map((item) => (
                <option key={item.kind} value={item.kind}>
                  {t(item.label)}
                </option>
              )))}
            </Select>
          </Field>
          <Field label={t("状态")}>
            <Select
              value={state}
              onChange={(event) => {
                setState(event.target.value)
                setOffset(0)
              }}
            >
              <option value="">{t("全部状态")}</option>
              {t(STATE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(option.label)}
                </option>
              )))}
            </Select>
          </Field>
          <div className="flex items-end gap-2">
            <Button variant="ghost" size="md" onClick={resetFilters} disabled={!kind && !state}>
              {t("重置筛选")}</Button>
          </div>
        </div>}

        {t(error ? <ErrorNotice error={error} onRetry={() => void fetchJobs()} /> : null)}

        {t(!projects.length && !loading && !error ? (
          <EmptyState title={t("暂无项目")} description={t("当前账号没有可访问的项目，无法查看任务。")} />
        ) : loading && !jobs.length ? (
          <Spinner label={t("正在加载任务列表")} />
        ) : (
          <>
            <DataTable
              columns={[
                {
                  key: 'kind',
                  label: '类型',
                  render: (row) => (
                    <div>
                      <p className="font-medium text-ink">{t(row.kind_label ?? row.kind)}</p>
                      <p className="font-mono text-[11px] text-ink-300">
                        {t(shortId(row.id))} · {t(row.kind)}
                      </p>
                    </div>
                  ),
                },
                {
                  key: 'state',
                  label: '状态',
                  className: 'w-36',
                  render: (row) => (
                    <div className="space-y-1">
                      <StateBadge state={row.state === 'running' && row.lease_expired ? 'interrupted' : row.state} />
                      {row.state === 'queued' && row.requested_device === 'cuda' &&
                        <p role="status" className="text-xs text-ink-500">{t('等待 GPU 空闲后自动开始')}</p>}
                      {t(row.error_message ? (
                        <p className="max-w-[220px] text-xs leading-relaxed text-coral-600">{t(row.error_message)}</p>
                      ) : null)}
                    </div>
                  ),
                },
                {
                  key: 'progress',
                  label: '进度',
                  className: 'w-40',
                  render: (row) => <ProgressBar job={row} />,
                },
                {
                  key: 'device',
                  label: '设备',
                  className: 'w-24',
                  render: (row) => (
                    <span className="font-mono text-xs uppercase text-ink-500">
                      {row.actual_device?.backend==='rocm' ? 'AMD GPU' : row.requested_device==='cuda' ? 'GPU' : 'CPU'}
                      {row.actual_device?.workers && row.actual_device.workers.length > 1 ? ` × ${row.actual_device.workers.length}` : ''}
                    </span>
                  ),
                },
                {
                  key: 'algorithm',
                  label: '算法版本',
                  className: 'w-28',
                  render: (row) => <span className="font-mono text-xs text-ink-400">{row.algorithm_version || '—'}</span>,
                },
                {
                  key: 'created_at',
                  label: '创建时间',
                  className: 'w-40',
                  render: (row) => (
                    <span className="font-mono text-xs text-ink-400">{t(formatDateTime(row.created_at))}</span>
                  ),
                },
                {
                  key: 'elapsed',
                  label: '耗时',
                  className: 'w-32',
                  render: (row) => <span className="tabular-nums text-xs text-ink-500">{t(jobElapsed(row))}</span>,
                },
              ]}
              rows={jobs}
              getRowKey={(row) => row.id}
              empty={
                <EmptyState
                  title={t("暂无任务")}
                  description={t(kind || state ? '当前筛选条件下没有任务。' : '该项目还没有提交过分析任务。')}
                />
              }
              actions={(row) => {
                const busy = busyId === row.id
                const canCancel = row.state === 'waiting_resources' || row.state === 'queued' || row.state === 'running'
                const canRetry = row.state === 'failed' || row.state === 'canceled'
                const succeeded = row.state === 'succeeded'
                if (!canCancel && !canRetry && !succeeded) {
                  return <span className="text-xs text-ink-300">—</span>
                }
                return (
                  <div className="flex flex-wrap items-center justify-end gap-1">
                    {t(canCancel ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={busy}
                        icon={<XCircle className="h-3.5 w-3.5" />}
                        onClick={() => void runAction(row, 'cancel')}
                      >
                        {t("取消")}</Button>
                    ) : null)}
                    {t(canRetry ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={busy}
                        icon={<RotateCcw className="h-3.5 w-3.5" />}
                        onClick={() => void runAction(row, 'retry')}
                      >
                        {t("重试")}</Button>
                    ) : null)}
                    {t(succeeded ? (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Eye className="h-3.5 w-3.5" />}
                          onClick={() => setResultJob(row)}
                        >
                          {t("查看结果")}</Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={busy}
                          icon={<Download className="h-3.5 w-3.5" />}
                          onClick={() => void handleExport(row)}
                        >
                          {t("导出")}</Button>
                      </>
                    ) : null)}
                  </div>
                )
              }}
            />

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-sand-200 pt-3">
              <p className="text-xs tabular-nums text-ink-400">
                {t("共")}{t(total)} {t("个任务 · 当前")}{t(rangeStart)}-{t(rangeEnd)}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={offset === 0}
                  icon={<ChevronLeft className="h-4 w-4" />}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                >
                  {t("上一页")}</Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={offset + PAGE_SIZE >= total}
                  icon={<ChevronRight className="h-4 w-4" />}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                >
                  {t("下一页")}</Button>
              </div>
            </div>
          </>
        ))}
      </Card>

      <JobResultModal projectId={projectId} job={resultJob} onClose={() => setResultJob(null)} />
    </div>
  )
}
