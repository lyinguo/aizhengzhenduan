import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Cpu, Database, FileStack, ListChecks, RefreshCw } from 'lucide-react'
import { api } from '../../lib/api'
import { Badge, Button, Card, EmptyState, ErrorNotice, Spinner, StatCard } from '../../components/ui'
import type { AdminOverview, Capabilities } from '../../components/console/types'
import { formatBytes, formatCount, isForbidden } from '../../components/console/utils'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


const STATE_META: Record<string, { label: string; bar: string }> = {
  waiting_resources: { label: '等待磁盘空间', bar: 'bg-amber-400' },
  queued: { label: '排队中', bar: 'bg-sand-400' },
  running: { label: '运行中', bar: 'bg-pine-500' },
  cancel_requested: { label: '取消中', bar: 'bg-amber-400' },
  starting: { label: '启动中', bar: 'bg-amber-400' },
  succeeded: { label: '已完成', bar: 'bg-pine-700' },
  failed: { label: '失败', bar: 'bg-coral-500' },
  canceled: { label: '已取消', bar: 'bg-ink-300' },
}

const STATE_ORDER = ['waiting_resources', 'queued', 'running', 'cancel_requested', 'starting', 'succeeded', 'failed', 'canceled']

function stateMeta(state: string): { label: string; bar: string } {
  return STATE_META[state] ?? { label: state, bar: 'bg-ink-300' }
}

const QUICK_ENTRIES = [
  { to: '/console/slides', label: '切片与分析', description: '上传切片、选择模型并发起分析', icon: FileStack },
  { to: '/console/data-center', label: '数据集管理', description: '上传、校验与管理训练数据', icon: Database },
  { to: '/console/catalog', label: '预置模型库', description: '选择模型，查看版本与训练能力', icon: Cpu },
  { to: '/console/jobs', label: '任务中心', description: '分析任务排队、取消、重试与导出', icon: ListChecks },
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
        <span className="shrink-0 text-xs tabular-nums text-ink-400">{t("共")}{t(formatCount(total))}</span>
      </div>

      {t(total === 0 ? (
        <EmptyState title={t("暂无记录")} description={t("当前还没有产生任何状态记录。")} />
      ) : (
        <>
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-sand-200">
            {t(entries.map(([state, count]) =>
              count > 0 ? (
                <div
                  key={state}
                  className={stateMeta(state).bar}
                  style={{ width: `${(count / total) * 100}%` }}
                  title={t(`${stateMeta(state).label}：${count}`)}
                />
              ) : null,
            ))}
          </div>
          <ul className="grid gap-2 sm:grid-cols-2">
            {t(entries.map(([state, count]) => (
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
            )))}
          </ul>
        </>
      ))}
    </Card>
  )
}

function CapabilitiesCard({
  caps,
  error,
  loading,
  onRetry,
}: {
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
          <h2 className="text-base font-semibold text-ink">{t("系统能力")}</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-400">{t("分析设备可用性、模型权重与上传限制。")}</p>
        </div>
        {t(caps ? (
          <Badge tone="neutral">
            {t(caps.app.name)} · {t(caps.app.version)}
          </Badge>
        ) : null)}
      </div>

      {t(error ? (
        <ErrorNotice error={error} onRetry={onRetry} />
      ) : loading && !caps ? (
        <Spinner label={t("正在加载系统能力")} />
      ) : caps ? (
        <div className="grid gap-5 lg:grid-cols-2">
          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-400">{t("分析设备")}</h3>
            <ul className="space-y-2">
              {t(caps.devices.map((device) => (
                <li
                  key={device.device}
                  className="flex items-center justify-between gap-3 rounded-xl border border-sand-300/70 bg-white/70 px-3 py-2.5"
                >
                  <div>
                    <p className="text-sm font-medium uppercase text-ink">{t(device.device)}</p>
                    <p className="text-xs text-ink-400">
                      {t("在线 worker")}{t(formatCount(device.workers))}
                      {t(device.device === caps.default_device ? ' · 默认设备' : '')}
                    </p>
                  </div>
                  <Badge tone={device.available ? 'pine' : 'coral'}>{t(device.available ? '可用' : '不可用')}</Badge>
                </li>
              )))}
            </ul>
          </section>

          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-400">{t("模型权重")}</h3>
            <ul className="space-y-2">
              {t(Object.entries(caps.models).map(([key, model]) => (
                <li key={key} className="rounded-xl border border-sand-300/70 bg-white/70 px-3 py-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink">{t(model.name)}</p>
                      <p className="text-xs text-ink-400">
                        {t(model.license)}
                        {t(model.size_mb ? ` · ${model.size_mb} MB` : '')}
                      </p>
                    </div>
                    <Badge tone={model.available ? 'pine' : 'warn'}>{t(model.available ? '已下载' : '未下载')}</Badge>
                  </div>
                  <p className="mt-1.5 truncate font-mono text-[11px] text-ink-300" title={t(model.path)}>
                    {t(model.path)}
                  </p>
                </li>
              )))}
            </ul>
          </section>

          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-400">{t("上传限制")}</h3>
            <dl className="grid gap-2 sm:grid-cols-2">
              {t([
                ['单文件上传上限', formatBytes(caps.limits.max_upload_bytes)],
                ['分片大小', formatBytes(caps.limits.upload_chunk_bytes)],
                ['切片最大边长', `${formatCount(caps.limits.max_slide_edge)} px`],
                ['瓦片尺寸', `${caps.limits.dzi_tile_size} px`],
              ].map(([label, value]) => (
                <div key={label} className="rounded-xl border border-sand-300/70 bg-white/70 px-3 py-2.5">
                  <dt className="text-xs text-ink-400">{t(label)}</dt>
                  <dd className="mt-0.5 text-sm tabular-nums text-ink">{t(value)}</dd>
                </div>
              )))}
            </dl>
            {t(caps.storage?.data_root ? (
              <p className="truncate font-mono text-[11px] text-ink-300" title={t(caps.storage.data_root)}>
                {t("数据目录：")}{t(caps.storage.data_root)}
              </p>
            ) : null)}
          </section>

          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-400">{t("可用分析类型")}</h3>
            <div className="flex flex-wrap gap-1.5">
              {t(caps.kinds.map((item) => (
                <Badge key={item.kind} tone="teal">
                  {t(item.label)}
                </Badge>
              )))}
            </div>
          </section>
        </div>
      ) : (
        <EmptyState title={t("暂无系统能力信息")} description={t("未能读取 /capabilities。")} />
      ))}
    </Card>
  )
}

export default function DashboardPage() {
  useI18n()
  const [overview, setOverview] = useState<AdminOverview | null>(null)
  const [overviewError, setOverviewError] = useState<unknown>(null)
  const [forbidden, setForbidden] = useState(false)
  const [caps, setCaps] = useState<Capabilities | null>(null)
  const [capsError, setCapsError] = useState<unknown>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    const [overviewResult, capsResult] = await Promise.allSettled([
      api.get<AdminOverview>('/admin/overview'),
      api.get<Capabilities>('/capabilities'),
    ])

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

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-pine-600">{t("总览")}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-ink">{t("平台运行总览")}</h1>
          <p className="mt-1 text-sm text-ink-400">{t("用户、项目、切片、任务与模型资产的实时统计。")}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          loading={loading}
          icon={<RefreshCw className="h-4 w-4" />}
          onClick={() => void load()}
        >
          {t("刷新")}</Button>
      </header>

      {t(forbidden ? (
        <Card className="border-coral-500/30 bg-coral-100/40">
          <p className="text-sm font-medium text-coral-600">{t("需要管理员权限")}</p>
          <p className="mt-1 text-xs leading-relaxed text-ink-500">
            {t("当前账号无法读取平台统计（/admin/overview 返回 403）。你仍可使用下方快捷入口访问有权限的模块。")}</p>
        </Card>
      ) : overviewError ? (
        <ErrorNotice error={overviewError} onRetry={() => void load()} />
      ) : loading && !overview ? (
        <Spinner label={t("正在加载平台统计")} />
      ) : overview ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label={t("用户")} value={formatCount(overview.users)} unit="人" />
            <StatCard label={t("项目")} value={formatCount(overview.projects)} unit="个" />
            <StatCard
              label={t("切片")}
              value={formatCount(overview.slides)}
              unit="张"
              note={`就绪 ${formatCount(overview.slides_ready)} 张`}
            />
            <StatCard label={t("分析任务")} value={formatCount(overview.jobs)} unit="个" />
            <StatCard label={t("数据集")} value={formatCount(overview.datasets)} unit="个" />
            <StatCard
              label={t("模型")}
              value={formatCount(overview.models)}
              unit="个"
              note={`版本 ${formatCount(overview.model_versions)} 个`}
            />
            <StatCard label={t("在线部署")} value={formatCount(overview.deployments)} unit="个" />
            <StatCard label={t("训练运行")} value={formatCount(overview.training_runs)} unit="次" />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <DistributionCard
              title={t("任务状态分布")}
              description={t("全平台分析任务在各状态下的数量占比。")}
              states={overview.job_states ?? {}}
            />
            <DistributionCard
              title={t("训练状态分布")}
              description={t("训练台运行在各状态下的数量占比。")}
              states={overview.training_states ?? {}}
            />
          </div>
        </>
      ) : null)}

      <Card className="space-y-4">
        <div>
          <h2 className="text-base font-semibold text-ink">{t("快捷入口")}</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-400">{t("常用管理模块的直达链接。")}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {t(QUICK_ENTRIES.map((entry) => {
            const Icon = entry.icon
            return (
              <Link
                key={entry.to}
                to={entry.to}
                className="group flex items-start gap-3 rounded-xl border border-sand-300/70 bg-white/70 p-4 transition-colors hover:border-pine-600"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-pine-50 text-pine-700">
                  <Icon className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1 text-sm font-medium text-ink group-hover:text-pine-700">
                    {t(entry.label)}
                    <ArrowRight className="h-3.5 w-3.5 opacity-0 transition-opacity group-hover:opacity-100" />
                  </span>
                  <span className="mt-1 block text-xs leading-relaxed text-ink-400">{t(entry.description)}</span>
                </span>
              </Link>
            )
          }))}
        </div>
      </Card>

      <details className="rounded-xl border border-sand-300 bg-white p-4">
        <summary className="cursor-pointer text-sm text-ink-500">{t('系统运行信息')}</summary>
        <div className="mt-3"><CapabilitiesCard caps={caps} error={capsError} loading={loading} onRetry={() => void load()} /></div>
      </details>
    </div>
  )
}
