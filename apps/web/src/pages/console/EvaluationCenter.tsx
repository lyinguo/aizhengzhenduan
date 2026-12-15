import { latestResults } from '../../lib/releaseSteps'
import { evaluationChoices, evaluationUrl } from '../../lib/evaluationSelection'
import type { Edition } from './VersionHistory'
import { clinicalTask, modelLabel } from '../../lib/clinicalPresentation'
import { formatDateTime } from '../../components/console/data-format'
import { Comparison } from '../../components/console/FineTuneReport'
import { lifecycleState } from '../../lib/lifecycleState'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, apiFetch } from '../../lib/api'
import { Button, Card, ErrorNotice, SectionTitle } from '../../components/ui'
import { t, useI18n } from '../../lib/i18n'
const input = 'w-full rounded-lg border border-sand-300 bg-white p-2 text-sm'
type Version = Edition & { version_id: string }
export default function EvaluationCenter() {
  const [search] = useSearchParams()
  return <EvaluationWorkspace key={search.toString()} search={search} />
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
    [rows, setRows] = useState<any[]>([]),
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
  const load = async () => setRows((await api.get<any>('/lifecycle/evaluations')).items)
  const [creating, setCreating] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [editions, setEditions] = useState<Version[]>([])
  const form = !evaluationId && (creating || !!search.get('version') || !!kind || !!modelId)
  const loadEditions = async () => {
    const { items } = await api.get<{ items: Edition[] }>('/lifecycle/version-history')
    setEditions(items.filter((item): item is Version => !!item.version_id))
  }
  useEffect(() => {
    void loadEditions().catch(setError)
  }, [evaluationId])
  useEffect(() => {
    if (!form) return
    void api
      .get<any>('/lifecycle/catalog')
      .then((r) => { setModels(r.items); setCatalogReady(true) })
      .catch(setError)
  }, [form])
  useEffect(() => {
    if (form)
      void api
        .get<any>('/lifecycle/datasets')
        .then((r) => { setDatasets(r.items); setDatasetsReady(true) })
        .catch(setError)
  }, [form])
  useEffect(() => {
    void load()
      .catch(setError)
      .finally(() => setLoaded(true))
  }, [evaluationId])
  useEffect(() => {
    if (!rows.some((r) => ['running', 'queued'].includes(r.state))) return
    const id = setTimeout(
      () =>
        void load().catch((e) => {
          setError(e)
          setRows((prev) => [...prev])
        }),
      3000,
    )
    return () => clearTimeout(id)
  }, [rows])
  const latest = latestResults(rows)
  // A task name is a display label. Only the immutable version ID links it to an evaluation.
  const labels = new Map<string, string>()
  for (const model of models) {
    for (const v of model.versions) labels.set(v.id, modelLabel(v.params?.lifecycle_kind || model.kind, v, t))
  }
  for (const item of editions) {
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
  const gates: Record<string, string> = {
    psnr: '峰值信噪比',
    mae: '平均绝对误差',
    dice: '前景 Dice',
    iou: '前景 IoU',
    typed_pixel_accuracy: '分型像素准确率',
    class_support: '每类样本或像素数',
    baseline_regression: '相对初始模型的退步幅度',
    accuracy: '准确率',
    macro_f1: '宏平均 F1',
    mean_iou: '平均 IoU',
    mean_dice: '平均 Dice',
  }
  const failed = Object.keys(detail?.result?.gates || {}).filter((key) => !detail.result.gates[key])
  const action = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      await load()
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
  const current = detail && latest.get(detail.model_version_id)?.id === detail.id
  const nextStep = (row: any) => {
    if (latest.get(row.model_version_id)?.id !== row.id) return null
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
  const evaluating = ['queued', 'running'].includes(latest.get(version)?.state)
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle title={t(evaluationId ? '评估结果' : form ? '新建评估' : '模型评估')} />
        {evaluationId || form ? (
          <Link className="text-sm text-pine-700" onClick={() => setCreating(false)} to="/console/evaluations">
            ‹ {t('全部评估记录')}
          </Link>
        ) : (
          <Button onClick={() => { setSelected(undefined); setSelectedRevision(undefined); setCreating(true) }}>{t('新建评估')}</Button>
        )}
      </div>
      {error ? <ErrorNotice error={error} /> : null}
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
              <option value="">选择数据版本</option>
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
          <p className="text-sm">{t('测试集不得参与训练；本次评估不构成临床有效性证明。')}</p>
          <Button
            disabled={busy || evaluating || !target || !revisions.some((r) => r.id === revision)}
            onClick={() =>
              void action(async () => {
                const row = await api.post<any>('/lifecycle/evaluations', {
                  ...policy,
                  model_version_id: version,
                  dataset_revision_id: revision,
                  device: 'cpu',
                })
                setCreating(false)
                navigate('/console/evaluations/' + row.id)
              })
            }
          >
            {t('开始独立评估')}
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
                <span className="text-pine-700">{t(lifecycleState(r.state))} ›</span>
              </Link>
              {nextStep(r)}
            </div>
          ))}
        </Card>
      )}
      {evaluationId && !detail && <p>{t(loaded ? '近期记录中未找到该评估。' : '加载中…')}</p>}
      {detail ? (
        <Card className="space-y-3">
          <h3 className="break-words font-semibold">
            <span translate="no">{nameFor(detail.model_version_id)}</span> · {t(lifecycleState(detail.state))}
          </h3>
          {detail.error ? <p role="alert">{detail.error}</p> : null}
          <div className="flex flex-wrap items-center gap-3">
            {nextStep(detail)}
            {['passed', 'rejected'].includes(detail.state) && detail.result?.metrics && (
              <Button variant="secondary" onClick={() => void action(download)}>
                {t('导出评估报告')}
              </Button>
            )}
          </div>
          {!current && (
            <Link
              className="block text-sm text-pine-700"
              to={'/console/evaluations/' + latest.get(detail.model_version_id)?.id}
            >
              {t('查看该版本最新评估')} →
            </Link>
          )}
          {failed.length > 0 && (
            <p className="text-coral-600">
              {t('未通过项目')} · {failed.map((k) => t(gates[k] || k)).join('、')}
            </p>
          )}
          {!detail.result?.metrics ? null : detail.result?.baseline ? (
            <Comparison metrics={detail.result} />
          ) : (
            <div className="overflow-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr>
                    <th>{t('指标')}</th>
                    <th>{t('当前版本')}</th>
                    <th>{t('基础权重对照')}</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    'accuracy',
                    'macro_precision',
                    'macro_recall',
                    'macro_f1',
                    'auc',
                    'mean_iou',
                    'mean_dice',
                    'samples',
                  ]
                    .filter((k) => detail.result?.metrics?.[k] != null)
                    .map((k) => (
                      <tr key={k}>
                        <td>{t(gates[k] || k)}</td>
                        <td>{detail.result.metrics[k]}</td>
                        <td>{detail.result.baseline?.[k] ?? '—'}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
          <details>
            <summary>{t('评估详情')}</summary>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all text-xs">
              {JSON.stringify(detail, null, 2)}
            </pre>
          </details>
        </Card>
      ) : null}
    </div>
  )
}
