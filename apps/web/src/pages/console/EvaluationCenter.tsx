import { latestResults } from '../../lib/releaseSteps'
import { evaluationChoices, evaluationUrl } from '../../lib/evaluationSelection'
import type { Edition } from './VersionHistory'
import { clinicalTask, modelLabel } from '../../lib/clinicalPresentation'
import { formatDateTime } from '../../components/console/data-format'
import EvaluationReport, { EvaluationStatus } from '../../components/console/EvaluationReport'
import { lifecycleState } from '../../lib/lifecycleState'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, apiFetch } from '../../lib/api'
import { Button, Card, ErrorNotice, SectionTitle } from '../../components/ui'
import { t, useI18n } from '../../lib/i18n'
const input = 'w-full rounded-lg border border-sand-300 bg-white p-2 text-sm'
const optionsUrl = '/lifecycle/evaluation-options'
type Version = Edition & { version_id: string }
export default function EvaluationCenter() {
  const [search] = useSearchParams()
  const { evaluationId } = useParams()
  return <EvaluationWorkspace key={evaluationId || search.toString()} search={search} />
}

function EvaluationWorkspace({ search }: { search: URLSearchParams }) {
  useI18n()
  const navigate = useNavigate()
  const { evaluationId } = useParams()
  const kind = search.get('kind') || ''
  const modelId = search.get('model_id') || ''
  const [catalogReady, setCatalogReady] = useState(false)
  const [datasetsReady, setDatasetsReady] = useState(false)
  const [models, setModels] = useState<any[]>([]),
    [datasets, setDatasets] = useState<any[]>([]),
    [rows, setRows] = useState<any[]>(() => evaluationId ? [] : api.recent?.('/lifecycle/evaluations?compact=true')?.items ?? []),
    [error, setError] = useState<unknown>(null),
    [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string>()
  const [selectedRevision, setSelectedRevision] = useState<string>()
  const [policy, setPolicy] = useState<any>({
    psnr: 20,
    max_mae: 0.15,
    typed_pixel_accuracy: 0.5,
    accuracy: 0.7,
    macro_f1: 0.6,
    mean_iou: 0.5,
    mean_dice: 0.6,
    min_samples: 30,
    min_class_support: 1,
    max_regression: 0.05,
  })
  const [deviceChoice, setDeviceChoice] = useState('')
  const [devices, setDevices] = useState<Record<string, {available:boolean}>>({})
  const device = deviceChoice || (devices.cuda?.available ? 'cuda' : devices.cpu?.available ? 'cpu' : '')
  const load = async () => setRows((await api.get<any>('/lifecycle/evaluations?compact=true')).items)
  const [creating, setCreating] = useState(false)
  const [loaded, setLoaded] = useState(() => !evaluationId && !!api.recent?.('/lifecycle/evaluations?compact=true'))
  const [editions, setEditions] = useState<Version[]>(() =>
    api.recent?.('/lifecycle/version-history?compact=true')?.items.filter((v:Edition) => v.version_id) ?? [])
  const [activeVersions, setActiveVersions] = useState<string[]>([])
  const [refreshing, setRefreshing] = useState(false)
  const [retry, setRetry] = useState(0)
  const form = !evaluationId && (creating || !!search.get('version') || !!kind || !!modelId)
  const loadEditions = async () => {
    const { items } = await api.get<{ items: Edition[] }>('/lifecycle/version-history?compact=true')
    setEditions(items.filter((item): item is Version => !!item.version_id))
  }
  useEffect(() => {
    if (!evaluationId && !form) void loadEditions().catch(setError)
  }, [evaluationId, form])
  useEffect(() => {
    if (!form) return
    let live = true
    let timer: number | undefined
    const show = (data: any) => {
      setModels(data.models)
      setDatasets(data.datasets)
      setDevices(data.devices)
      setActiveVersions(data.active_versions)
      setCatalogReady(true)
      setDatasetsReady(true)
    }
    const cached = api.trainingSnapshot(optionsUrl)
    if (cached) show(cached)
    setError(null)
    setRefreshing(true)
    const refresh = async () => {
      try {
        const data = await api.trainingRead(optionsUrl)
        if (!live) return
        show(data)
        setRefreshing(false)
        if (data.active_versions.length) timer = window.setTimeout(refresh, 3000)
      } catch (e) {
        if (live) {
          setError(e)
          setRefreshing(true)
        }
      }
    }
    void refresh()
    return () => { live = false; window.clearTimeout(timer) }
  }, [form, retry])
  useEffect(() => {
    if (form) return
    if (evaluationId) {
      let stopped = false
      let timer: number | undefined
      const poll = async () => {
        let retry = true
        try {
          const row = await api.get<any>('/lifecycle/evaluations/' + encodeURIComponent(evaluationId))
          if (stopped) return
          setRows([row])
          setLoaded(true)
          setError(null)
          retry = ['queued','running'].includes(row.state)
        } catch (e) {
          if (!stopped) setError(e)
          retry = ![401,403,404].includes((e as any)?.status)
        }
        if (!stopped && retry) timer = window.setTimeout(poll, 2500)
      }
      void poll()
      return () => { stopped = true; window.clearTimeout(timer) }
    }
    void load()
      .catch(setError)
      .finally(() => setLoaded(true))
  }, [evaluationId, form])
  useEffect(() => {
    if (form || evaluationId || !rows.some((r) => ['running', 'queued'].includes(r.state))) return
    const id = setTimeout(
      () =>
        void load().catch((e) => {
          setError(e)
          setRows((prev) => [...prev])
        }),
      3000,
    )
    return () => clearTimeout(id)
  }, [rows,evaluationId,form])
  const latest = latestResults(rows)
  // A task name is a display label. Only the immutable version ID links it to an evaluation.
  const labels = new Map<string, string>()
  for (const model of models) {
    for (const v of model.versions) labels.set(v.id, modelLabel(v.params?.lifecycle_kind || model.kind, v, t))
  }
  for (const item of form ? [] : editions) {
    const taskKind = kind && item.preset_kinds?.includes(kind) ? kind : item.kind
    labels.set(item.version_id, modelLabel(taskKind || '', item, t))
  }
  const nameFor = (id: string) => labels.get(id) || t('模型版本未登记')
  const pending = editions.filter(item => item.status === 'pending_evaluation' && item.revision_id &&
    !item.evaluation && !latest.has(item.version_id))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
  const { choices: versions, initial, reason } = evaluationChoices(models, search)
  const version = selected ?? initial?.id ?? ''
  const unavailable = catalogReady && selected === undefined && reason
  const target = versions.find((v) => v.id === version),
    detail = rows.find((r) => r.id === evaluationId)
  const requestedRevision = selected === undefined ? search.get('dataset_revision_id') : null
  const revision = selectedRevision ?? (requestedRevision || target?.params?.dataset_revision_id || '')
  const revisions = datasets.flatMap((d) =>
    ['archived', 'deleted'].includes(d.state)
      ? []
      : d.revisions
          .filter(
            (r: any) =>
              r.state === 'ready' &&
              r.validation?.state === 'ready' &&
              !r.validation.contains_wsi &&
              !r.validation.errors?.length &&
              (r.validation.task !== 'classification' ||
                !target?.params?.labels?.length ||
                (r.validation.split_labels?.test || Object.keys(r.validation.labels || {}))
                  .every((label: string) => target.params.labels.includes(label))) &&
              r.kind === (target?.params?.lifecycle_kind || target?.model.kind) &&
              r.preprocess?.input_size === target?.model.contract.input_size &&
              r.preprocess?.normalization === target?.model.contract.normalization,
          )
          .map((r: any) => ({ ...r, dataset_name: d.name })),
  )
  const pair = ['shg_generator', 'bci_generator'].includes(target?.model.adapter)
  const cells = target?.model.adapter === 'hovernext'
  const thresholds = pair
    ? ['psnr', 'max_mae']
    : cells
      ? ['mean_iou', 'mean_dice', 'typed_pixel_accuracy']
      : target?.model.adapter === 'lung_unet'
        ? ['mean_iou', 'mean_dice']
        : ['accuracy', 'macro_f1']
  const captions: Record<string, string> = {
    psnr: '最低峰值信噪比 (dB)',
    max_mae: '最大平均绝对误差',
    mean_iou: '最低 IoU',
    mean_dice: '最低 Dice',
    typed_pixel_accuracy: '最低分型像素准确率',
    min_samples: '最低测试样本数',
    min_class_support: '每类最低样本或像素数',
    max_regression: pair ? '允许信噪比下降 (dB)' : '允许主指标下降',
    accuracy: '最低准确率',
    macro_f1: '最低宏平均 F1',
  }
  const action = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }
  const download = async () => {
    const response = await apiFetch<Response>('/lifecycle/evaluations/' + detail.id + '/export', { raw: true })
    const url = URL.createObjectURL(await response.blob())
    const a = document.createElement('a')
    a.href = url
    a.download = 'evaluation-' + detail.id + '.json'
    a.click()
    URL.revokeObjectURL(url)
  }
  const current = detail && detail.latest_id === detail.id
  const nextStep = (row: any) => {
    if ((row.latest_id || latest.get(row.model_version_id)?.id) !== row.id) return null
    const passed = row.state === 'passed'
    if (!passed && !['failed', 'rejected'].includes(row.state)) return null
    return (
      <Link
        className={passed
          ? 'shrink-0 rounded-lg bg-pine-600 px-3 py-2 text-sm text-white hover:bg-pine-700'
          : 'shrink-0 text-sm text-pine-700'}
        to={passed
          ? '/console/releases?version=' + encodeURIComponent(row.model_version_id)
          : evaluationUrl({ version: row.model_version_id, revision: row.dataset_revision_id })}
      >
        {t(passed ? '申请上架' : '重新评估')} →
      </Link>
    )
  }
  const evaluating = activeVersions.includes(version)
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle title={t(evaluationId ? (detail && ['passed','rejected'].includes(detail.state) ? '评估结果' : '评估详情') : form ? '新建评估' : '模型评估')} />
        {evaluationId || form ? (
          <Link className="text-sm text-pine-700" onClick={() => setCreating(false)} to="/console/evaluations">
            ‹ {t('全部评估记录')}
          </Link>
        ) : (
          <Button onClick={() => { setSelected(undefined); setSelectedRevision(undefined); setCreating(true) }}>{t('新建评估')}</Button>
        )}
      </div>
      {error ? <ErrorNotice error={error} onRetry={form && refreshing ? () => setRetry(n => n + 1) : undefined} /> : null}
      {form ? (
        <Card className="space-y-4">
          <label className="block">
            {t('模型版本')}{kind && ' · ' + clinicalTask(kind, t)}
            <select
              aria-label={t('模型版本')}
              className={input}
              disabled={!catalogReady || busy}
              value={version}
              onChange={(e) => {
                setSelected(e.target.value)
                setSelectedRevision(undefined)
              }}
            >
              <option value="">{t(catalogReady ? '选择待评估的版本' : '正在读取模型版本…')}</option>
              {unavailable && initial && <option value={initial.id} disabled>{nameFor(initial.id)}</option>}
              {versions.map((v) => (
                <option key={v.id} value={v.id} translate="no">
                  {nameFor(v.id)} · {t(lifecycleState(v.status))}
                </option>
              ))}
            </select>
          </label>
          {unavailable && <p role="status" className="text-sm text-ink-500">{t(unavailable)}</p>}
          {catalogReady && !unavailable && !versions.length && <p role="status" className="text-sm">{t('暂无可评估的模型版本。')}</p>}
          <label className="block">
            {t('测试数据版本')}
            <select
              aria-label={t('测试数据版本')}
              className={input}
              disabled={!target || !datasetsReady || busy}
              value={revisions.some((r) => r.id === revision) ? revision : ''}
              onChange={(e) => setSelectedRevision(e.target.value)}
            >
              <option value="">{t(datasetsReady ? '选择数据版本' : '正在读取测试数据…')}</option>
              {revisions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.dataset_name} · {r.version}
                </option>
              ))}
            </select>
          </label>
          {target && datasetsReady && !revisions.length && (
            <p className="text-sm">
              {t('暂无匹配的测试数据。')}{' '}
              <Link className="text-pine-700" to="/console/data-center">
                {t('查看数据集')}
              </Link>
            </p>
          )}
          {evaluating && <p role="status">{t('该版本正在评估，请查看评估记录。')}</p>}
          {target && (
            <details className="rounded-xl bg-sand-50 p-3 text-sm">
              <summary className="mb-2 cursor-pointer">
                {t('评估标准')} · {thresholds.map((k) => t(captions[k]) + ' ' + policy[k]).join(' · ')}
              </summary>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                {thresholds
                  .concat(
                    pair
                      ? ['min_samples', 'max_regression']
                      : ['min_samples', 'min_class_support', 'max_regression'],
                  )
                  .map((key) => (
                    <label key={key}>
                      {t(captions[key])}
                      <input
                        className={input}
                        aria-label={key}
                        type="number"
                        step="any"
                        value={policy[key]}
                        onChange={(e) => setPolicy((p: any) => ({ ...p, [key]: Number(e.target.value) }))}
                      />
                    </label>
                  ))}
              </div>
            </details>
          )}
          <label className="block">
            {t('评估设备')}
            <select aria-label={t('评估设备')} className={input} disabled={busy || !Object.keys(devices).length}
              value={device} onChange={event => setDeviceChoice(event.target.value)}>
              {!device && <option value="">{t(Object.keys(devices).length ? '暂无在线评估设备' : '正在读取设备…')}</option>}
              <option value="cuda" disabled={!devices.cuda?.available}>GPU</option>
              <option value="cpu" disabled={!devices.cpu?.available}>CPU</option>
            </select>
          </label>
          <p className="text-sm">{t('测试集不得参与训练；本次评估不构成临床有效性证明。')}</p>
          <Button
            disabled={busy || refreshing || !devices[device]?.available || evaluating || !target || !revisions.some((r) => r.id === revision)}
            onClick={() =>
              void action(async () => {
                const row = await api.post<any>('/lifecycle/evaluations', {
                  ...policy,
                  model_version_id: version,
                  dataset_revision_id: revision,
                  device,
                })
                api.invalidateTraining()
                navigate('/console/evaluations/' + row.id)
              })
            }
          >
            {t(busy ? '正在校验并提交…' : '开始独立评估')}
          </Button>
        </Card>
      ) : null}
      {!evaluationId && !form && loaded && pending.length > 0 && (
        <Card className="space-y-2 text-sm">
          <h2 className="font-semibold">{t('待独立评估')}</h2>
          {pending.map(item => (
            <Link
              key={item.version_id}
              className="flex items-center gap-3 border-t border-sand-200 py-3 hover:bg-sand-50"
              to={evaluationUrl({ version: item.version_id, revision: item.revision_id })}
            >
              <span className="min-w-0 flex-1 break-words" translate="no">{nameFor(item.version_id)}</span>
              <span className="shrink-0 text-pine-700">{t('前往评估')} ›</span>
            </Link>
          ))}
        </Card>
      )}
      {!evaluationId && !form && (
        <Card className="space-y-2 text-sm">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">{t('评估记录')}</h2>
            <Button variant="secondary" size="sm" onClick={() => void Promise.all([load(), loadEditions()]).catch(setError)}>
              {t('刷新')}
            </Button>
          </div>
          {!rows.length && <p className="text-ink-500">{t(loaded ? '还没有评估记录。' : '加载中…')}</p>}
          {rows.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 border-b border-sand-200 py-3">
              <Link className="flex min-w-0 flex-1 basis-72 flex-wrap items-center gap-3 hover:text-pine-700"
                to={'/console/evaluations/' + r.id}>
                <span className="min-w-0 flex-1 basis-48 break-words" translate="no">{nameFor(r.model_version_id)}</span>
                <span className="text-xs text-ink-500">{formatDateTime(r.created_at)}</span>
                <span className="text-pine-700">{['running','queued'].includes(r.state) ? <EvaluationStatus row={r} /> : t(lifecycleState(r.state))} ›</span>
              </Link>
              {nextStep(r)}
            </div>
          ))}
        </Card>
      )}
      {evaluationId && !detail && !error && <p>{t('加载中…')}</p>}
      {detail ? (
        <Card className="space-y-3">
          <h3 className="flex flex-wrap items-center gap-2 break-words font-semibold">
            <span translate="no">{modelLabel(detail.kind || '',detail.model_identity,t)}</span>
            <span className={'whitespace-nowrap rounded-full px-3 py-1 text-xs ' +
              (['rejected','failed'].includes(detail.state) ? 'bg-amber-50 text-amber-800' : 'bg-pine-50 text-pine-700')}>
              {t(detail.state === 'running' ? '评估中' : lifecycleState(detail.state))}
            </span>
          </h3>
          <EvaluationReport row={detail} />
          <div className="flex flex-wrap items-center gap-3">
            {nextStep(detail)}
            {['passed', 'rejected'].includes(detail.state) && detail.result?.metrics && (
              <Button variant="secondary" onClick={() => void action(download)}>
                {t('导出评估报告')}
              </Button>
            )}
          </div>
          {!current && detail.latest_id && (
            <Link
              className="block text-sm text-pine-700"
              to={'/console/evaluations/' + detail.latest_id}
            >
              {t('查看该版本最新评估')} →
            </Link>
          )}
        </Card>
      ) : null}
    </div>
  )
}
