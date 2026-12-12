/** 训练台：新建训练、训练列表、训练详情（曲线/指标/混淆矩阵/日志）与取消、删除、部署。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  FlaskConical,
  Plus,
  RefreshCw,
  Rocket,
  Square,
  Trash2,
} from 'lucide-react'
import { api } from '../../lib/api'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Modal,
  Select,
  Spinner,
  pushToast,
} from '../ui'
import { errorText, formatDateTime, formatMetric } from './data-format'
import StateBadge from './data-StateBadge'
import { ConfusionMatrix, LineChart, PerClassTable } from './model-TrainingCharts'
import {
  ARCH_OPTIONS,
  RUN_STATES,
  type EvalMetrics,
  type ModelItem,
  type TrainingRunDetail,
  type TrainingRunItem,
} from './model-types'
import type { DatasetSummary, Paged } from './data-types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


const LIMIT = 10

const RUN_STATE_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '运行中',
  succeeded: '已完成',
  failed: '失败',
  canceled: '已取消',
}

interface TrainForm {
  name: string
  dataset_id: string
  model_id: string
  arch: string
  epochs: number
  batch_size: number
  learning_rate: number
  weight_decay: number
  input_size: number
  pretrained: boolean
  freeze_backbone: boolean
  augment: boolean
  device: 'cpu' | 'cuda'
}

const DEFAULT_FORM: TrainForm = {
  name: '',
  dataset_id: '',
  model_id: '',
  arch: 'resnet18',
  epochs: 8,
  batch_size: 16,
  learning_rate: 0.0003,
  weight_decay: 0.0001,
  input_size: 224,
  pretrained: true,
  freeze_backbone: false,
  augment: true,
  device: 'cpu',
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string
  hint?: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  useI18n()
  return (
    <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-sand-300/70 bg-white px-3 py-2">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 h-4 w-4 accent-pine-600"
      />
      <span>
        <span className="block text-sm text-ink">{t(label)}</span>
        {t(hint ? <span className="block text-xs text-ink-400">{t(hint)}</span> : null)}
      </span>
    </label>
  )
}

function MetricBox({ label, value }: { label: string; value: string }) {
  useI18n()
  return (
    <div className="rounded-xl border border-sand-300/70 bg-white/80 px-3 py-2">
      <p className="text-[11px] uppercase tracking-wide text-ink-400">{t(label)}</p>
      <p className="mt-1 font-mono text-sm tabular-nums text-ink">{t(value)}</p>
    </div>
  )
}

function ScopeMetrics({ title, metrics }: { title: string; metrics?: EvalMetrics }) {
  useI18n()
  if (!metrics || metrics.accuracy === undefined) return null
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-ink-500">
        {t(title)}
        {t(metrics.samples !== undefined ? (
          <span className="ml-2 font-mono text-[11px] text-ink-400">
            {t("样本")}{t(metrics.samples)}
          </span>
        ) : null)}
      </p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <MetricBox label={t("准确率")} value={formatMetric(metrics.accuracy)} />
        <MetricBox label={t("宏精确率")} value={formatMetric(metrics.macro_precision)} />
        <MetricBox label={t("宏召回率")} value={formatMetric(metrics.macro_recall)} />
        <MetricBox label={t("宏 F1")} value={formatMetric(metrics.macro_f1)} />
        <MetricBox label="AUC" value={formatMetric(metrics.auc)} />
      </div>
    </div>
  )
}

export default function TrainingBench({ onDeployed }: { onDeployed?: () => void }) {
  useI18n()
  const [cudaAvailable, setCudaAvailable] = useState(false)
  useEffect(() => { api.get<{devices: Array<{device: string; available: boolean}>}>('/capabilities').then(data => setCudaAvailable(Boolean(data.devices.find(d => d.device === 'cuda')?.available))).catch(() => setCudaAvailable(false)) }, [])
  const [datasets, setDatasets] = useState<DatasetSummary[]>([])
  const [models, setModels] = useState<ModelItem[]>([])
  const [runs, setRuns] = useState<Paged<TrainingRunItem> | null>(null)
  const [stateFilter, setStateFilter] = useState('')
  const [offset, setOffset] = useState(0)
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState<unknown>(null)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<TrainingRunDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<unknown>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [form, setForm] = useState<TrainForm>(DEFAULT_FORM)
  const [creating, setCreating] = useState(false)

  const [cancelTarget, setCancelTarget] = useState<TrainingRunDetail | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<TrainingRunDetail | null>(null)
  const [deployTarget, setDeployTarget] = useState<TrainingRunDetail | null>(null)
  const [deployName, setDeployName] = useState('')
  const [deployDevice, setDeployDevice] = useState<'cpu' | 'cuda'>('cpu')
  const [busy, setBusy] = useState(false)

  const logRef = useRef<HTMLPreElement | null>(null)

  useEffect(() => {
    api
      .get<{ items: DatasetSummary[] }>('/datasets')
      .then((res) => setDatasets(res.items))
      .catch(() => setDatasets([]))
    api
      .get<{ items: ModelItem[] }>('/models')
      .then((res) => setModels(res.items.filter((model) => model.trainable)))
      .catch(() => setModels([]))
  }, [])

  const loadRuns = useCallback(
    async (silent = false) => {
      if (!silent) {
        setListLoading(true)
        setListError(null)
      }
      try {
        const res = await api.get<Paged<TrainingRunItem>>('/models/training-runs', {
          state: stateFilter || undefined,
          limit: LIMIT,
          offset,
        })
        setRuns(res)
      } catch (err) {
        if (!silent) setListError(err)
      } finally {
        if (!silent) setListLoading(false)
      }
    },
    [stateFilter, offset],
  )

  useEffect(() => {
    void loadRuns()
  }, [loadRuns])

  const loadDetail = useCallback(async (runId: string, silent = false) => {
    if (!silent) {
      setDetailLoading(true)
      setDetailError(null)
    }
    try {
      const res = await api.get<TrainingRunDetail>(`/models/training-runs/${runId}`)
      setDetail(res)
    } catch (err) {
      if (!silent) setDetailError(err)
    } finally {
      if (!silent) setDetailLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      return
    }
    void loadDetail(selectedId)
  }, [selectedId, loadDetail])

  const hasActive = useMemo(
    () =>
      (runs?.items ?? []).some(
        (run) => run.state === 'queued' || run.state === 'running',
      ),
    [runs],
  )
  const detailActive = Boolean(
    detail && (detail.state === 'queued' || detail.state === 'running'),
  )

  // 运行中每 3 秒轮询列表与详情
  useEffect(() => {
    if (!hasActive && !detailActive) return
    const timer = window.setInterval(() => {
      void loadRuns(true)
      if (selectedId) void loadDetail(selectedId, true)
    }, 3000)
    return () => window.clearInterval(timer)
  }, [hasActive, detailActive, loadRuns, loadDetail, selectedId])

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
  }, [detail?.logs?.length])

  const selectedDataset = datasets.find((dataset) => dataset.id === form.dataset_id)

  const submitCreate = async () => {
    if (!form.dataset_id) {
      pushToast('请选择数据集', 'error')
      return
    }
    if (!form.model_id) {
      pushToast('请选择可训练的模型', 'error')
      return
    }
    if (form.epochs < 1 || form.epochs > 200) {
      pushToast('训练轮数需在 1–200 之间', 'error')
      return
    }
    if (form.batch_size < 1 || form.batch_size > 128) {
      pushToast('批大小需在 1–128 之间', 'error')
      return
    }
    if (form.learning_rate < 1e-6 || form.learning_rate > 1) {
      pushToast('学习率需在 1e-6–1 之间', 'error')
      return
    }
    const name =
      form.name.trim() ||
      `${selectedDataset?.name ?? '数据集'} · ${
        ARCH_OPTIONS.find((item) => item.value === form.arch)?.label ?? form.arch
      }`
    setCreating(true)
    try {
      const res = await api.post<TrainingRunItem>('/models/training-runs', {
        name,
        dataset_id: form.dataset_id,
        model_id: form.model_id,
        config: {
          arch: form.arch,
          epochs: form.epochs,
          batch_size: form.batch_size,
          learning_rate: form.learning_rate,
          weight_decay: form.weight_decay,
          input_size: form.input_size,
          pretrained: form.pretrained,
          freeze_backbone: form.freeze_backbone,
          augment: form.augment,
          device: form.device,
        },
      })
      pushToast('训练任务已提交', 'success')
      setCreateOpen(false)
      setForm(DEFAULT_FORM)
      setOffset(0)
      await loadRuns(true)
      setSelectedId(res.id)
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setCreating(false)
    }
  }

  const confirmCancel = async () => {
    if (!cancelTarget) return
    setBusy(true)
    try {
      await api.post(`/models/training-runs/${cancelTarget.id}/cancel`)
      pushToast('已请求取消训练', 'success')
      setCancelTarget(null)
      await Promise.all([loadRuns(true), loadDetail(cancelTarget.id, true)])
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setBusy(false)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setBusy(true)
    try {
      await api.del(`/models/training-runs/${deleteTarget.id}`)
      pushToast('训练记录已删除', 'success')
      const removedId = deleteTarget.id
      setDeleteTarget(null)
      if (selectedId === removedId) setSelectedId(null)
      await loadRuns(true)
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setBusy(false)
    }
  }

  const confirmDeploy = async () => {
    if (!deployTarget?.model_version_id) return
    setBusy(true)
    try {
      await api.post('/models/deployments', {
        model_version_id: deployTarget.model_version_id,
        name: deployName.trim() || undefined,
        device: deployDevice,
      })
      pushToast('已部署为推理服务', 'success')
      setDeployTarget(null)
      await loadDetail(deployTarget.id, true)
      onDeployed?.()
    } catch (err) {
      pushToast(errorText(err), 'error')
    } finally {
      setBusy(false)
    }
  }

  const total = runs?.total ?? 0
  const page = Math.floor(offset / LIMIT) + 1
  const pageCount = Math.max(1, Math.ceil(total / LIMIT))

  const history = detail?.history ?? []
  const xLabels = history.map((entry) => `E${entry.epoch}`)
  const metrics = detail?.metrics ?? {}
  const evalScope: EvalMetrics | undefined = metrics.test?.accuracy !== undefined ? metrics.test : metrics.val
  const evalLabels = (evalScope?.per_class ?? []).map((row) => row.label)

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-ink">{t("训练台")}</h2>
          <p className="mt-1 text-sm text-ink-500">
            {t("选择数据集与可训练模型，提交训练任务并实时查看曲线、指标与日志。")}</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Field label={t("状态")}>
            <Select
              value={stateFilter}
              onChange={(event) => {
                setStateFilter(event.target.value)
                setOffset(0)
              }}
            >
              <option value="">{t("全部状态")}</option>
              {t(RUN_STATES.map((state) => (
                <option key={state} value={state}>
                  {t(RUN_STATE_LABEL[state] ?? state)}
                </option>
              )))}
            </Select>
          </Field>
          <Button
            variant="secondary"
            icon={<RefreshCw className="h-4 w-4" />}
            onClick={() => void loadRuns()}
          >
            {t("刷新")}</Button>
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>
            {t("新建训练")}</Button>
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-12">
        <Card className="space-y-3 xl:col-span-5">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-ink">{t("训练任务")}</p>
            <span className="font-mono text-xs tabular-nums text-ink-400">{t("共")}{t(total)} {t("条")}</span>
          </div>
          {t(listLoading ? (
            <Spinner label={t("正在加载训练任务…")} />
          ) : listError ? (
            <ErrorNotice error={listError} onRetry={() => void loadRuns()} />
          ) : !runs || runs.items.length === 0 ? (
            <EmptyState
              title={t("还没有训练任务")}
              description={t("点击「新建训练」提交第一个训练任务。")}
            />
          ) : (
            <div className="space-y-2">
              {t(runs.items.map((run) => {
                const selected = run.id === selectedId
                return (
                  <button
                    key={run.id}
                    type="button"
                    onClick={() => setSelectedId(run.id)}
                    className={`w-full rounded-xl border px-3 py-3 text-left transition-colors ${
                      selected
                        ? 'border-pine-600 bg-pine-50'
                        : 'border-sand-300/70 bg-white/80 hover:border-pine-500'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-ink">{t(run.name)}</p>
                        <p className="mt-0.5 truncate text-xs text-ink-400">
                          {t(run.dataset_name ?? '—')} · {t(run.model_name ?? '—')}
                        </p>
                      </div>
                      <StateBadge state={run.state} />
                    </div>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-sand-200">
                      <div
                        className="h-full rounded-full bg-pine-600 transition-all"
                        style={{ width: `${Math.round((run.progress ?? 0) * 100)}%` }}
                      />
                    </div>
                    <div className="mt-2 flex items-center justify-between font-mono text-[11px] tabular-nums text-ink-400">
                      <span>
                        epoch {t(run.epoch)}/{t(run.total_epochs)} ·{t(' ')}
                        {t(Math.round((run.progress ?? 0) * 100))}%
                      </span>
                      <span>{t(formatDateTime(run.created_at))}</span>
                    </div>
                  </button>
                )
              }))}
            </div>
          ))}

          <div className="flex items-center justify-between border-t border-sand-200 pt-3 text-xs text-ink-400">
            <span className="tabular-nums">
              {t("第")}{t(page)}/{t(pageCount)} {t("页")}</span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={offset === 0 || listLoading}
                icon={<ChevronLeft className="h-3.5 w-3.5" />}
                onClick={() => setOffset(Math.max(0, offset - LIMIT))}
              >
                {t("上一页")}</Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={offset + LIMIT >= total || listLoading}
                icon={<ChevronRight className="h-3.5 w-3.5" />}
                onClick={() => setOffset(offset + LIMIT)}
              >
                {t("下一页")}</Button>
            </div>
          </div>
        </Card>

        <Card className="space-y-5 xl:col-span-7">
          {t(!selectedId ? (
            <EmptyState
              title={t("未选择训练任务")}
              description={t("在左侧选择一条任务，查看进度、曲线、指标与日志。")}
            />
          ) : detailLoading && !detail ? (
            <Spinner label={t("正在加载训练详情…")} />
          ) : detailError ? (
            <ErrorNotice error={detailError} onRetry={() => void loadDetail(selectedId)} />
          ) : !detail ? (
            <EmptyState title={t("未找到训练任务")} />
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-semibold text-ink">{t(detail.name)}</h3>
                    <StateBadge state={detail.state} />
                    {t(detail.cancel_requested && detail.state !== 'canceled' ? (
                      <Badge tone="warn">{t("取消中")}</Badge>
                    ) : null)}
                  </div>
                  <p className="mt-1 font-mono text-xs text-ink-400">{t(detail.id)}</p>
                  <p className="mt-1 text-xs text-ink-500">
                    {t("数据集")}{t(detail.dataset_name ?? '—')} {t("· 模型")}{t(detail.model_name ?? '—')}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {t(detail.state === 'queued' || detail.state === 'running' ? (
                    <Button
                      size="sm"
                      variant="accent"
                      icon={<Square className="h-3.5 w-3.5" />}
                      onClick={() => setCancelTarget(detail)}
                    >
                      {t("取消")}</Button>
                  ) : null)}
                  {t(detail.state === 'succeeded' && detail.model_version_id ? (
                    <Button
                      size="sm"
                      icon={<Rocket className="h-3.5 w-3.5" />}
                      onClick={() => {
                        setDeployTarget(detail)
                        setDeployName(`${detail.name} 推理服务`)
                        setDeployDevice('cpu')
                      }}
                    >
                      {t("部署为推理服务")}</Button>
                  ) : null)}
                  {t(detail.state !== 'running' ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-coral-600 hover:text-coral-600"
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                      onClick={() => setDeleteTarget(detail)}
                    >
                      {t("删除")}</Button>
                  ) : null)}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-ink-500">
                  <span>
                    {t("进度 · epoch")}{t(detail.epoch)}/{t(detail.total_epochs)}
                    {t(detail.phase ? ` · ${detail.phase}` : '')}
                  </span>
                  <span className="font-mono tabular-nums">
                    {t(Math.round((detail.progress ?? 0) * 100))}%
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-sand-200">
                  <div
                    className="h-full rounded-full bg-pine-600 transition-all"
                    style={{ width: `${Math.round((detail.progress ?? 0) * 100)}%` }}
                  />
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] tabular-nums text-ink-400">
                  <span>{t("创建")}{t(formatDateTime(detail.created_at))}</span>
                  <span>{t("开始")}{t(formatDateTime(detail.started_at))}</span>
                  <span>{t("结束")}{t(formatDateTime(detail.finished_at))}</span>
                </div>
              </div>

              {t(detail.error_message ? (
                <div className="rounded-xl border border-coral-500/30 bg-coral-100/60 px-4 py-3 text-sm text-coral-600">
                  {t("失败原因：")}{t(detail.error_message)}
                </div>
              ) : null)}

              <div className="flex flex-wrap gap-2">
                {t(Object.entries(detail.config ?? {}).map(([key, value]) => (
                  <Badge key={key} tone="neutral">
                    {t(key)}={t(String(value))}
                  </Badge>
                )))}
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-2xl border border-sand-300/70 bg-white/70 p-4">
                  <p className="mb-2 text-sm font-medium text-ink">{t("训练损失")}</p>
                  <LineChart
                    xLabels={xLabels}
                    yFormat={(value) => value.toFixed(3)}
                    series={[
                      {
                        key: 'train_loss',
                        label: 'train_loss',
                        color: 'var(--lamina-danger)',
                        values: history.map((entry) => entry.train_loss),
                      },
                    ]}
                  />
                </div>
                <div className="rounded-2xl border border-sand-300/70 bg-white/70 p-4">
                  <p className="mb-2 text-sm font-medium text-ink">{t("准确率与宏 F1")}</p>
                  <LineChart
                    xLabels={xLabels}
                    yFormat={(value) => value.toFixed(2)}
                    series={[
                      {
                        key: 'train_accuracy',
                        label: 'train_accuracy',
                        color: 'var(--lamina-primary)',
                        values: history.map((entry) => entry.train_accuracy),
                      },
                      {
                        key: 'val_accuracy',
                        label: 'val_accuracy',
                        color: 'var(--lamina-secondary)',
                        values: history.map((entry) => entry.val_accuracy),
                      },
                      {
                        key: 'val_macro_f1',
                        label: 'val_macro_f1',
                        color: 'var(--lamina-ink)',
                        values: history.map((entry) => entry.val_macro_f1),
                      },
                    ]}
                  />
                </div>
              </div>

              {t(metrics.val || metrics.test ? (
                <div className="space-y-4 rounded-2xl border border-sand-300/70 bg-white/70 p-4">
                  <p className="text-sm font-medium text-ink">{t("评估指标")}</p>
                  <ScopeMetrics title={t("验证集")} metrics={metrics.val} />
                  <ScopeMetrics title={t("测试集")} metrics={metrics.test} />
                  <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] tabular-nums text-ink-400">
                    {t(metrics.best_val_accuracy !== undefined ? (
                      <span>{t("最佳验证准确率")}{t(formatMetric(metrics.best_val_accuracy))}</span>
                    ) : null)}
                    {t(metrics.train_samples !== undefined ? (
                      <span>{t("训练样本")}{t(metrics.train_samples)}</span>
                    ) : null)}
                    {t(metrics.elapsed_seconds !== undefined ? (
                      <span>{t("耗时")}{t(metrics.elapsed_seconds)}s</span>
                    ) : null)}
                  </div>
                </div>
              ) : null)}

              {t(evalScope?.per_class?.length ? (
                <div className="space-y-3 rounded-2xl border border-sand-300/70 bg-white/70 p-4">
                  <p className="text-sm font-medium text-ink">{t("逐类指标")}</p>
                  <PerClassTable rows={evalScope.per_class} />
                </div>
              ) : null)}

              {t(evalScope?.confusion_matrix?.length ? (
                <div className="space-y-3 rounded-2xl border border-sand-300/70 bg-white/70 p-4">
                  <p className="text-sm font-medium text-ink">{t("混淆矩阵")}</p>
                  <ConfusionMatrix
                    matrix={evalScope.confusion_matrix}
                    labels={evalLabels}
                  />
                </div>
              ) : null)}

              <div className="space-y-2">
                <p className="text-sm font-medium text-ink">{t("训练日志")}</p>
                <pre
                  ref={logRef}
                  className="lamina-scroll max-h-64 overflow-auto rounded-xl border border-sand-300/70 bg-ink p-4 font-mono text-xs leading-relaxed text-sand-100"
                >
                  {t(detail.logs?.length ? detail.logs.join('\n') : '暂无日志')}
                </pre>
              </div>
            </>
          ))}
        </Card>
      </div>

      <Modal
        open={createOpen}
        size="lg"
        title={t("新建训练")}
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              {t("取消")}</Button>
            <Button
              loading={creating}
              icon={<FlaskConical className="h-4 w-4" />}
              onClick={submitCreate}
            >
              {t("提交训练")}</Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("数据集")} required hint="需至少两个类别且包含样本">
              <Select
                value={form.dataset_id}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, dataset_id: event.target.value }))
                }
              >
                <option value="">{t("请选择数据集")}</option>
                {t(datasets.map((dataset) => (
                  <option key={dataset.id} value={dataset.id}>
                    {t(dataset.name)}（{t(dataset.item_count)} {t("样本 ·")}{t(dataset.labels?.length ?? 0)} {t("类）")}</option>
                )))}
              </Select>
            </Field>
            <Field label={t("模型")} required hint="仅列出可训练模型">
              <Select
                value={form.model_id}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, model_id: event.target.value }))
                }
              >
                <option value="">{t("请选择模型")}</option>
                {t(models.map((model) => (
                  <option key={model.id} value={model.id}>
                    {t(model.name)}
                  </option>
                )))}
              </Select>
            </Field>
          </div>

          <Field label={t("任务名称")} hint="留空将自动生成">
            <Input
              value={form.name}
              placeholder={t("例如 肺腺癌分类 v1")}
              onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
            />
          </Field>

          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t("骨干网络")}>
              <Select
                value={form.arch}
                onChange={(event) => setForm((prev) => ({ ...prev, arch: event.target.value }))}
              >
                {t(ARCH_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.label)}
                  </option>
                )))}
              </Select>
            </Field>
            <Field label={t("训练轮数")} hint="1–200">
              <Input
                type="number"
                min={1}
                max={200}
                value={form.epochs}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, epochs: Number(event.target.value) || 1 }))
                }
              />
            </Field>
            <Field label={t("批大小")} hint="1–128">
              <Input
                type="number"
                min={1}
                max={128}
                value={form.batch_size}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, batch_size: Number(event.target.value) || 1 }))
                }
              />
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <Field label={t("学习率")}>
              <Input
                type="number"
                step="0.0001"
                min={0.000001}
                max={1}
                value={form.learning_rate}
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    learning_rate: Number(event.target.value) || 0.0003,
                  }))
                }
              />
            </Field>
            <Field label={t("权重衰减")}>
              <Input
                type="number"
                step="0.0001"
                min={0}
                value={form.weight_decay}
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    weight_decay: Number(event.target.value) || 0,
                  }))
                }
              />
            </Field>
            <Field label={t("输入尺寸")}>
              <Input
                type="number"
                min={32}
                max={1024}
                value={form.input_size}
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    input_size: Number(event.target.value) || 224,
                  }))
                }
              />
            </Field>
            <Field label={t("设备")}>
              <Select
                value={form.device}
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    device: event.target.value as 'cpu' | 'cuda',
                  }))
                }
              >
                <option value="cpu">CPU</option>
                <option value="cuda" disabled={!cudaAvailable}>{t(cudaAvailable ? 'CUDA' : 'CUDA（当前不可用）')}</option>
              </Select>
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <Toggle
              label={t("使用预训练权重")}
              hint="ImageNet 初始化"
              checked={form.pretrained}
              onChange={(value) => setForm((prev) => ({ ...prev, pretrained: value }))}
            />
            <Toggle
              label={t("冻结骨干网络")}
              hint="只训练分类头"
              checked={form.freeze_backbone}
              onChange={(value) => setForm((prev) => ({ ...prev, freeze_backbone: value }))}
            />
            <Toggle
              label={t("数据增强")}
              hint="随机翻转"
              checked={form.augment}
              onChange={(value) => setForm((prev) => ({ ...prev, augment: value }))}
            />
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(cancelTarget)}
        title={t("确认取消训练")}
        onClose={() => setCancelTarget(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCancelTarget(null)}>
              {t("返回")}</Button>
            <Button variant="danger" loading={busy} onClick={confirmCancel}>
              {t("确认取消")}</Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-ink-500">
          {t("将请求取消训练任务「")}{t(cancelTarget?.name)}{t("」，当前轮次结束后停止，已产出的权重会被丢弃。")}</p>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        title={t("确认删除训练记录")}
        onClose={() => setDeleteTarget(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              {t("取消")}</Button>
            <Button variant="danger" loading={busy} onClick={confirmDelete}>
              {t("确认删除")}</Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-ink-500">
          {t("将删除训练记录「")}{t(deleteTarget?.name)}{t("」及其历史指标与日志，删除后无法恢复。")}</p>
      </Modal>

      <Modal
        open={Boolean(deployTarget)}
        title={t("部署为推理服务")}
        onClose={() => setDeployTarget(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeployTarget(null)}>
              {t("取消")}</Button>
            <Button
              loading={busy}
              icon={<Rocket className="h-4 w-4" />}
              onClick={confirmDeploy}
            >
              {t("部署")}</Button>
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-ink-500">
            {t("将使用训练产出的模型版本")}<span className="mx-1 font-mono text-ink">
              {t(deployTarget?.model_version?.version ?? '—')}
            </span>
            {t("创建推理服务。")}</p>
          <Field label={t("服务名称")}>
            <Input
              value={deployName}
              onChange={(event) => setDeployName(event.target.value)}
            />
          </Field>
          <Field label={t("设备")}>
            <Select
              value={deployDevice}
              onChange={(event) => setDeployDevice(event.target.value as 'cpu' | 'cuda')}
            >
              <option value="cpu">CPU</option>
              <option value="cuda" disabled={!cudaAvailable}>{t(cudaAvailable ? 'CUDA' : 'CUDA（当前不可用）')}</option>
            </Select>
          </Field>
        </div>
      </Modal>
    </div>
  )
}
