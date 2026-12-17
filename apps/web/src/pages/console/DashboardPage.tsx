import { useIdentity } from '../../components/SessionGate'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Cpu, ChartColumn, Send, Database, FileStack, HardDrive, ListChecks, RefreshCw } from 'lucide-react'
import { api } from '../../lib/api'
import { analysisSummary, presetTitles } from '../../lib/clinicalPresentation'
import { Badge, Button, Card, EmptyState, ErrorNotice, Spinner, StatCard } from '../../components/ui'
import type { AdminOverview, Capabilities } from '../../components/console/types'
import { formatBytes, formatCount, isForbidden } from '../../components/console/utils'
// localized-interface-v1
import { t, useI18n } from '../../lib/i18n'

const STATE_META: Record<string, { label: string; bar: string }> = {
  waiting_resources: { label: '等待磁盘空间', bar: 'bg-amber-400' },
  queued: { label: '排队中', bar: 'bg-sand-400' },
  running: { label: '运行中', bar: 'bg-pine-500' },
  cancel_requested: { label: '取消中', bar: 'bg-amber-400' },
  starting: { label: '启动中', bar: 'bg-amber-400' },
  succeeded: { label: '已完成', bar: 'bg-pine-700' },
  result_deleted: { label: '结果已删除', bar: 'bg-ink-300' },
  result_deleting: { label: '清理中', bar: 'bg-amber-400' },
  failed: { label: '失败', bar: 'bg-coral-500' },
  canceled: { label: '已取消', bar: 'bg-ink-300' },
}

const STATE_ORDER = [
  'waiting_resources',
  'queued',
  'running',
  'cancel_requested',
  'starting',
  'succeeded',
  'failed',
  'canceled',
]

function stateMeta(state: string): { label: string; bar: string } {
  return STATE_META[state] ?? { label: state, bar: 'bg-ink-300' }
}

const workflows = [
  {
    title: '切片分析',
    entries: [
      { to: '/console/slides', label: '切片与分析', description: '查看项目切片和分析结果', icon: FileStack },
      { to: '/console/jobs', label: '查看任务', description: '查看任务进度和结果', icon: ListChecks },
    ],
  },
  {
    title: '训练与发布',
    adminOnly: true,
    entries: [
      { to: '/console/data-center', label: '准备数据', description: '上传并校验训练样本', icon: Database },
      { to: '/console/training/new', label: '新建训练', description: '选择模型、数据集和参数', icon: Cpu },
      { to: '/console/evaluations', label: '评估模型', description: '比较微调前后的表现', icon: ChartColumn },
      { to: '/console/releases', label: '模型上架', description: '审核版本，切换演示模型', icon: Send },
    ],
  },
]

function DistributionCard({
  title,
  description,
  states,
}: {
  title: string
  description: string
  states: Record<string, number>
}) {
  useI18n()
  const entries = useMemo(() => {
    const known = STATE_ORDER.filter((state) => states[state] !== undefined).map(
      (state) => [state, states[state]] as [string, number],
    )
    const extra = Object.entries(states)
      .filter(([state]) => !STATE_ORDER.includes(state))
      .sort((a, b) => a[0].localeCompare(b[0]))
    return [...known, ...extra]
  }, [states])
  const total = entries.reduce((sum, [, count]) => sum + count, 0)

  return (
    <Card className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink">{t(title)}</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-400">{t(description)}</p>
        </div>
        <span className="shrink-0 text-xs tabular-nums text-ink-400">
          {t('共')}
          {t(formatCount(total))}
        </span>
      </div>

      {t(
        total === 0 ? (
          <EmptyState title={t('暂无记录')} description={t('当前还没有产生任何状态记录。')} />
        ) : (
          <>
            <div className="flex h-3 w-full overflow-hidden rounded-full bg-sand-200">
              {t(
                entries.map(([state, count]) =>
                  count > 0 ? (
                    <div
                      key={state}
                      className={stateMeta(state).bar}
                      style={{ width: `${(count / total) * 100}%` }}
                      title={t(`${stateMeta(state).label}：${count}`)}
                    />
                  ) : null,
                ),
              )}
            </div>
            <ul className="grid gap-2 sm:grid-cols-2">
              {t(
                entries.map(([state, count]) => (
                  <li key={state} className="flex items-center justify-between gap-2 text-sm">
                    <span className="flex items-center gap-2 text-ink-500">
                      <span className={`h-2.5 w-2.5 rounded-full ${stateMeta(state).bar}`} />
                      {t(stateMeta(state).label)}
                    </span>
                    <span className="tabular-nums text-ink">
                      {t(formatCount(count))}
                      <span className="ml-1 text-xs text-ink-400">{t(Math.round((count / total) * 100))}%</span>
                    </span>
                  </li>
                )),
              )}
            </ul>
          </>
        ),
      )}
    </Card>
  )
}

type Binding = {
  kind: string
  current: { weights_sha256?: string | null } | null
}

export function TaskWeights({ items }: { items: Binding[] }) {
  useI18n()
  const tasks = Object.entries(presetTitles).map(([kind, title]) => {
    const binding = items.find(item => item.kind === kind)
    const hash = binding?.current?.weights_sha256
    const configured = typeof hash === 'string' && /^[a-f0-9]{64}$/i.test(hash)
    return { kind, title, configured, unbound: binding?.current === null }
  })
  return <>
    <p className="text-xs text-ink-500">
      {tasks.length} {t('类任务')}
    </p>
    <ul className="divide-y divide-sand-200 rounded-xl border border-sand-300/70 bg-white/70 px-3">
      {tasks.map(task => (
        <li key={task.kind} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 py-2.5">
          <span className="text-sm font-medium text-ink">{t(task.title)}</span>
          <Badge tone={task.configured ? 'neutral' : 'warn'}>
            {t(task.configured ? '已配置' : task.unbound ? '未绑定' : '权重待核实')}
          </Badge>
          <p className="w-full text-xs leading-5 text-ink-500">{t(analysisSummary(task.kind))}</p>
        </li>
      ))}
    </ul>
  </>
}

function WorkbenchWeights({ revision }: { revision: number }) {
  useI18n()
  const [items, setItems] = useState<Binding[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    setError(null)
    setItems(null)
    // Fetch independently so checking weights never delays the overview or device information.
    api.get<{ items: Binding[] }>('/lifecycle/portal-models', { environment: 'production' })
      .then(data => { if (active) setItems(data.items) })
      .catch(err => { if (active) setError(err) })
    return () => { active = false }
  }, [revision, attempt])
  return <section aria-label={t('工作台默认权重')} className="space-y-2 lg:col-start-2 lg:row-start-1 lg:row-span-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold text-ink">{t('工作台默认权重')}</h3>
      <Link to="/console/catalog" className="inline-flex items-center gap-1 text-xs text-pine-700 hover:underline">
        {t('预置模型库')}<ArrowRight size={14} aria-hidden />
      </Link>
    </div>
    {error ? <ErrorNotice error={error} onRetry={() => setAttempt(n => n + 1)} />
      : items ? <TaskWeights items={items} /> : <Spinner label={t('正在读取模型版本…')} />}
  </section>
}

function CapabilitiesCard({
  revision,
  caps,
  error,
  loading,
  onRetry,
}: {
  revision: number
  caps: Capabilities | null
  error: unknown
  loading: boolean
  onRetry: () => void
}) {
  useI18n()
  return (
    <Card className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink">{t('系统能力')}</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-400">{t('分析设备可用性、模型权重与上传限制。')}</p>
        </div>
        {t(
          caps ? (
            <Badge tone="neutral">
              {t(caps.app.name)} · {t(caps.app.version)}
            </Badge>
          ) : null,
        )}
      </div>

      {t(
        error ? (
          <ErrorNotice error={error} onRetry={onRetry} />
        ) : loading && !caps ? (
          <Spinner label={t('正在加载系统能力')} />
        ) : caps ? (
          <div className="grid gap-5 lg:grid-cols-2">
            <section className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-400">{t('分析设备')}</h3>
              <ul className="space-y-2">
                {t(
                  caps.devices.filter((device) => device.device === 'cuda').map((device) => (
                    <li
                      key={device.device}
                      className="flex items-center justify-between gap-3 rounded-xl border border-sand-300/70 bg-white/70 px-3 py-2.5"
                    >
                      <div>
                        <p className="text-sm font-medium uppercase text-ink">GPU</p>
                        <p className="text-xs text-ink-400">
                          {t('在线识别进程数 ')}
                          {t(formatCount(device.workers))}
                        </p>
                      </div>
                      <Badge tone={device.available ? 'pine' : 'coral'}>
                        {t(device.available ? '在线' : '离线，任务将排队')}
                      </Badge>
                    </li>
                  )),
                )}
              </ul>
            </section>

            <WorkbenchWeights revision={revision} />

            <section className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-400">{t('上传限制')}</h3>
              <dl className="grid gap-2 sm:grid-cols-2">
                {t(
                  [
                    ['单文件上传上限', formatBytes(caps.limits.max_upload_bytes)],
                    ['分片大小', formatBytes(caps.limits.upload_chunk_bytes)],
                    ['切片最大边长', `${formatCount(caps.limits.max_slide_edge)} px`],
                    ['瓦片尺寸', `${caps.limits.dzi_tile_size} px`],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-xl border border-sand-300/70 bg-white/70 px-3 py-2.5">
                      <dt className="text-xs text-ink-400">{t(label)}</dt>
                      <dd className="mt-0.5 text-sm tabular-nums text-ink">{t(value)}</dd>
                    </div>
                  )),
                )}
              </dl>
            </section>
          </div>
        ) : (
          <EmptyState title={t('暂无系统能力信息')} description={t('请稍后重试。')} />
        ),
      )}
    </Card>
  )
}

function diskSize(bytes: number) {
  if (bytes > 0 && bytes < 1024 ** 2) return '< 1 MiB'
  if (bytes > 0 && bytes < 1024 ** 3) return Math.floor(bytes / 1024 ** 2) + ' MiB'
  return (bytes / 1024 ** 3).toFixed(1) + ' GiB'
}

export function ResultsDisk({ disk }: { disk: AdminOverview['results_disk'] }) {
  useI18n()
  if (!disk) return <p role="status" className="text-sm text-ink-500">{t('无法读取磁盘占用')}</p>
  const low = disk.free_bytes < disk.total_bytes * 0.1 || disk.free_bytes <= disk.safety_reserve_bytes
  const segments = [
    { label: t('已用'), bytes: disk.used_bytes, color: low ? 'bg-amber-500' : 'bg-pine-600' },
    { label: t('系统保留'), bytes: disk.system_reserved_bytes, color: 'bg-ink-300' },
    { label: t('可用空间'), bytes: disk.free_bytes, color: 'bg-sand-200' },
  ]
  return <Card className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-base font-semibold text-ink">
        <HardDrive aria-hidden="true" className="h-5 w-5 text-pine-600"/>{t('识别结果所在磁盘')}
      </h2>
      {low && <Badge tone="warn">{t('可用空间偏低')}</Badge>}
    </div>
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {[{ label: t('总容量'), bytes: disk.total_bytes, color: '' }, ...segments].map(item =>
        <div key={item.label}>
          <dt className="flex items-center gap-1.5 text-xs text-ink-500">
            {item.color && <span className={`h-2.5 w-2.5 rounded-full ${item.color}`}/>}
            {item.label}
          </dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums text-ink">{diskSize(item.bytes)}</dd>
        </div>)}
    </dl>
    <div className="flex h-2.5 overflow-hidden rounded-full" aria-hidden="true">
      {segments.map(item => <span key={item.label} className={item.color}
        style={{ width: `${item.bytes * 100 / disk.total_bytes}%` }}/>)}
    </div>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-5 text-ink-500">
      {disk.safety_reserve_bytes > 0 && <span>{t('整片识别需在可用空间中保留')} {diskSize(disk.safety_reserve_bytes)}</span>}
      {low && <span>{t('清理结果请进入切片的「历史与导出」。')}</span>}
      <Link className="ml-auto inline-flex items-center gap-1 font-medium text-pine-700 hover:underline" to="/console/slides">
        {t('切片库')}<ArrowRight className="h-3.5 w-3.5"/>
      </Link>
    </div>
  </Card>
}

export default function DashboardPage() {
  useI18n()
  const admin = useIdentity()?.is_superuser === true
  const [overview, setOverview] = useState<AdminOverview | null>(null)
  const [overviewError, setOverviewError] = useState<unknown>(null)
  const [forbidden, setForbidden] = useState(false)
  const [caps, setCaps] = useState<Capabilities | null>(null)
  const [capsError, setCapsError] = useState<unknown>(null)
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const request = useRef(0)

  const load = useCallback(async () => {
    const current = ++request.current
    setLoading(true)
    setRevision(n => n + 1)
    const [overviewResult, capsResult] = await Promise.allSettled([
      api.get<AdminOverview>('/admin/overview'),
      api.get<Capabilities>('/capabilities'),
    ])

    if (current !== request.current) return
    if (overviewResult.status === 'fulfilled') {
      setOverview(overviewResult.value)
      setOverviewError(null)
      setForbidden(false)
    } else {
      setOverview(null)
      if (isForbidden(overviewResult.reason)) {
        setForbidden(true)
        setOverviewError(null)
      } else {
        setForbidden(false)
        setOverviewError(overviewResult.reason)
      }
    }

    if (capsResult.status === 'fulfilled') {
      setCaps(capsResult.value)
      setCapsError(null)
    } else {
      setCaps(null)
      setCapsError(capsResult.reason)
    }
    setLoading(false)
  }, [])

  const [opened, setOpened] = useState(false)
  useEffect(() => {
    if (!admin || !opened) return
    const refresh = () => void load()
    refresh()
    window.addEventListener('lamina-result-removed', refresh)
    return () => window.removeEventListener('lamina-result-removed', refresh)
  }, [admin, opened, load])
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {workflows.filter(group => admin || !group.adminOnly).map(({ title, entries }) => (
        <section key={title}>
          <h2 className="mb-3 text-lg font-semibold text-ink">{t(title)}</h2>
          <div
            className={
              entries.length === 2 ? 'grid gap-3 sm:grid-cols-2' : 'grid gap-3 sm:grid-cols-2 xl:grid-cols-4'
            }
          >
            {entries.map((entry, index) => {
              const Icon = entry.icon
              return (
                <Link
                  key={entry.to}
                  to={entry.to}
                  className="group bg-white flex items-start gap-3 rounded-xl border border-sand-300/70 bg-white/70 p-4 transition-colors hover:border-pine-600"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-pine-50 text-pine-700">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1 text-sm font-medium text-ink group-hover:text-pine-700">
                      {entries.length > 2 && <span className="mr-1 text-pine-600">{index + 1}.</span>}
                      {t(entry.label)}
                      <ArrowRight className="h-3.5 w-3.5 text-ink-400 group-hover:text-pine-600" />
                    </span>
                    <span className="mt-1 block text-xs leading-relaxed text-ink-400">{t(entry.description)}</span>
                  </span>
                </Link>
              )
            })}
          </div>
        </section>
      ))}
      {admin && <details
        className="rounded-xl border border-sand-300 bg-white p-4"
        onToggle={event => setOpened(event.currentTarget.open)}
      >
        <summary className="cursor-pointer text-sm text-ink-500">{t('平台统计与运行信息')}</summary>
        {opened && (
          <div className="mt-4 space-y-4">
            <div className="flex justify-end">
              <Button
                variant="secondary"
                size="sm"
                loading={loading}
                icon={<RefreshCw className="h-4 w-4" />}
                onClick={() => void load()}
              >
                {t('刷新')}
              </Button>
            </div>
            {t(
              forbidden ? (
                <Card className="border-coral-500/30 bg-coral-100/40">
                  <p className="text-sm font-medium text-coral-600">{t('需要管理员权限')}</p>
                  <p className="mt-1 text-xs leading-relaxed text-ink-500">
                    {t('当前账号暂时无法查看平台统计。')}
                  </p>
                </Card>
              ) : overviewError ? (
                <ErrorNotice error={overviewError} onRetry={() => void load()} />
              ) : loading && !overview ? (
                <Spinner label={t('正在加载平台统计')} />
              ) : overview ? (
                <>
                  <ResultsDisk disk={overview.results_disk} />
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <StatCard label={t('用户')} value={formatCount(overview.users)} unit="人" />
                    <StatCard label={t('项目')} value={formatCount(overview.projects)} unit="个" />
                    <StatCard
                      label={t('切片')}
                      value={formatCount(overview.slides)}
                      unit="张"
                      note={`就绪 ${formatCount(overview.slides_ready)} 张`}
                    />
                    <StatCard label={t('分析任务')} value={formatCount(overview.jobs)} unit="个" />
                    <StatCard label={t('数据集')} value={formatCount(overview.datasets)} unit="个" />
                    <StatCard
                      label={t('已登记模型')}
                      value={formatCount(overview.models)}
                      unit="个"
                      note={`版本 ${formatCount(overview.model_versions)} 个`}
                    />
                    <StatCard label={t('在线部署')} value={formatCount(overview.deployments)} unit="个" />
                    <StatCard label={t('训练运行')} value={formatCount(overview.training_runs)} unit="次" />
                  </div>

                  <div className="grid gap-4 lg:grid-cols-2">
                    <DistributionCard
                      title={t('任务状态分布')}
                      description={t('全平台分析任务在各状态下的数量占比。')}
                      states={overview.job_states ?? {}}
                    />
                    <DistributionCard
                      title={t('训练状态分布')}
                      description={t('各状态下的训练任务数量和占比。')}
                      states={overview.training_states ?? {}}
                    />
                  </div>
                </>
              ) : null,
            )}
            <div className="mt-3">
              <CapabilitiesCard revision={revision} caps={caps} error={capsError} loading={loading} onRetry={() => void load()} />
            </div>
          </div>
        )}
      </details>}
    </div>
  )
}
