import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { ModelShowcase } from '../../components/portal/ModelShowcase'
import { clinicalTask, trainingLabel } from '../../lib/clinicalPresentation'
import { lifecycleState } from '../../lib/lifecycleState'
import { evaluationUrl } from '../../lib/evaluationSelection'
import { api } from '../../lib/api'
import { Button, Card, ErrorNotice, SectionTitle } from '../../components/ui'
import { t, useI18n } from '../../lib/i18n'
import type { Edition } from './VersionHistory'

const modes: Record<string, string> = { head: '仅微调输出层', full: '全量微调', scratch: '从头训练' }

function TraceSummary({ row, records }: { row: Edition; records: Map<string, Edition> }) {
  const config = row.config || {}
  const base = records.get(row.base_version_id || config.base_version_id)
  const dataset = [row.dataset_name, row.dataset_version].filter(Boolean).join(' · ')
  return (
    <dl className="my-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-lg bg-sand-50 p-3 text-sm text-ink-500 [&>dd]:break-words [&>dd]:text-ink">
      {row.task && <><dt>{t('训练任务')}</dt><dd translate="no">{row.task}</dd></>}
      {row.preset && <><dt>{t('版本来源')}</dt><dd>{t('原始预置权重')}</dd></>}
      {base && <><dt>{t('基础权重版本')}</dt><dd>
        {base.model_id !== row.model_id && trainingLabel(base.kind || '', base.family, t) + ' · '}{base.number}
      </dd></>}
      {dataset && <><dt>{t('数据集')}</dt><dd translate="no">{dataset}</dd></>}
      {modes[config.mode] && <><dt>{t('训练方式')}</dt><dd>{t(modes[config.mode])}</dd></>}
      {config.epochs != null && <><dt>{t('设置轮数')}</dt><dd>{config.epochs}</dd></>}
      <dt>{t('创建时间')}</dt><dd>{new Date(row.created_at).toLocaleString()}</dd>
      {row.evaluation && <><dt>{t('独立评估')}</dt><dd>
        <Link className="text-pine-700 underline" to={'/console/evaluations/' + row.evaluation.id}>
          {t(lifecycleState(row.evaluation.state))}
        </Link>
      </dd></>}
    </dl>
  )
}

export default function ModelCatalogPage() {
  useI18n()
  const { modelId } = useParams()
  const [search] = useSearchParams()
  const requestedKind = search.get('kind') || ''
  if (!modelId && !requestedKind && search.get('view') !== 'all') {
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">{t('预置模型库')}</h1>
          <div className="flex gap-4 text-sm text-pine-700">
            <Link to="/console/model-versions">{t('模型版本管理')}</Link>
            <Link to="/console/catalog?view=all">{t('全部模型与版本')}</Link>
          </div>
        </div>
        <ModelShowcase manage />
      </div>
    )
  }
  return <CatalogRecords key={modelId} modelId={modelId} requestedKind={requestedKind} />
}

function CatalogRecords({ modelId, requestedKind }: { modelId?: string; requestedKind: string }) {
  const [, setSearch] = useSearchParams()
  const [items, setItems] = useState<any[]>([]),
    [categories, setCategories] = useState<any[]>([]),
    [error, setError] = useState<unknown>(null),
    [checks, setChecks] = useState<Record<string, any>>({}),
    [busy, setBusy] = useState(false)
  const [name, setName] = useState(''),
    [kind, setKind] = useState(requestedKind || 'tissue_semantic'),
    [adapter, setAdapter] = useState('resnet18')
  // Request the existing history only on first expansion, shared across all version cards.
  const [records, setRecords] = useState<Map<string, Edition>>()
  const [traceError, setTraceError] = useState<unknown>()
  const fetching = useRef(false)
  const showTrace = async () => {
    if (records || fetching.current) return
    fetching.current = true
    setTraceError(undefined)
    try {
      const result = await api.get<{ items: Edition[] }>('/lifecycle/version-history')
      const versions = new Map<string, Edition>()
      for (const row of result.items) if (row.version_id) versions.set(row.version_id, row)
      setRecords(versions)
    } catch (e) {
      setTraceError(e)
    } finally {
      fetching.current = false
    }
  }
  const load = async () => {
    const [a, b] = await Promise.all([api.get<any>('/lifecycle/catalog'), api.get<any>('/lifecycle/categories')])
    setItems(a.items)
    setCategories(b.items)
  }
  useEffect(() => {
    void load().catch(setError)
  }, [])
  const task = categories.find((c) => c.kind === kind)?.task
  const adapters =
    kind === 'fine_tissue'
      ? ['pathmnist_resnet18']
      : kind === 'lung_segmentation'
        ? ['lung_unet']
        : task === 'classification'
          ? ['resnet18', 'resnet34', 'mobilenet_v3_small']
          : []
  useEffect(() => {
    if (adapters.length && !adapters.includes(adapter)) setAdapter(adapters[0])
  }, [kind, task, adapter])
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
  const input = 'rounded-lg border border-sand-300 bg-white p-2 text-sm'
  return (
    <div className="space-y-5">
      <SectionTitle title={t('模型管理')} description={t('按现有任务类别管理真实架构、权重、输入输出及授权。')} />
      <div className="flex flex-wrap gap-4 text-sm">
        <Link to="/console/data-center">{t('数据集管理中心')}</Link>
        <Link to="/console/catalog">{t('预置模型库')}</Link>
        <Link to="/console/catalog?view=all">{t('全部模型与版本')}</Link>
        <Link to="/console/model-versions">{t('模型版本管理')}</Link>
      </div>
      {error ? <ErrorNotice error={error} /> : null}
      {!modelId && adapters.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-sm text-pine-700">{t('从预置架构创建模型')}</summary>
          <Card className="space-y-3">
            <div className="flex flex-wrap gap-3">
              <input
                aria-label={t('新模型名称')}
                className={input}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <select
                aria-label={t('功能类别')}
                className={input}
                value={kind}
                onChange={(e) => setKind(e.target.value)}
              >
                {categories.map((c) => (
                  <option key={c.kind} value={c.kind}>
                    {clinicalTask(c.kind, t)}
                  </option>
                ))}
              </select>
              <select
                aria-label={t('模型架构')}
                className={input}
                value={adapter}
                onChange={(e) => setAdapter(e.target.value)}
              >
                {adapters.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <Button
                disabled={busy || !name.trim()}
                onClick={() => void action(() => api.post('/lifecycle/catalog', { name, kind, adapter }))}
              >
                {t('创建模型')}
              </Button>
            </div>
          </Card>
        </details>
      ) : null}
      {!modelId ? (
        <select
          className={input}
          aria-label={t('筛选功能类别')}
          value={requestedKind}
          onChange={(e) => {
            setSearch(e.target.value ? { kind: e.target.value } : { view: 'all' }, { replace: true })
            setKind(e.target.value || 'tissue_semantic')
          }}
        >
          <option value="">{t('全部类别')}</option>
          {categories.map((c) => (
            <option key={c.kind} value={c.kind}>
              {clinicalTask(c.kind, t)}
            </option>
          ))}
        </select>
      ) : null}
      {items
        .filter((m) => (!modelId || m.id === modelId) && (!requestedKind || m.kind === requestedKind))
        .map((model) => (
          <Card className="space-y-3" key={model.id}>
            <h2 className="font-semibold">
              <Link to={'/console/catalog/' + model.id}>{trainingLabel(model.kind, model.family, t)}</Link>
            </h2>
            <p>
              {model.versions.length}{' '}
              {t('个版本')}
            </p>
            <details className="text-sm">
              <summary className="cursor-pointer text-ink-500">{t('模型说明与来源')}</summary>
              <p translate="no">{model.name} · {model.adapter}</p>
              <p className="break-all text-xs">
                ID: {model.id} · {model.license}
              </p>
              <a
                className="text-sm text-pine-700"
                href={model.source_url || model.contract.source}
                target="_blank"
                rel="noreferrer"
              >
                {t('查看模型来源')}
              </a>
              <p className="text-xs">
                {t('输入')}：{model.contract.input} · {model.contract.normalization} · {model.contract.input_size}{' '}
                / {t('输出')}：{model.contract.output}
              </p>
              <p className="text-xs">
                {t('支持的训练方式')}：{model.contract.training_modes.join(', ') || t('当前不可训练')} ·{' '}
                {t(model.contract.training_blocker || '')}
              </p>
            </details>
            {model.contract.training_modes.length ? (
              <Link
                className="text-sm text-pine-700 underline"
                to={
                  '/console/training?kind=' +
                  encodeURIComponent(model.kind) +
                  '&model_id=' +
                  encodeURIComponent(model.id)
                }
              >
                {t('训练本类模型')}
              </Link>
            ) : null}
            <p className="text-xs text-coral-600">
              {model.contract.commercial_allowed ? t('数据及权重授权仍需核实') : t('不允许未经授权的商业发布')}
            </p>
            {!model.versions.length ? (
              <p className="text-sm text-ink-500">{t('只有真实架构源码，尚无已登记权重；不宣称已预训练。')}</p>
            ) : (
              model.versions.map((v: any) => (
                <div className="space-y-2 rounded-lg border border-sand-300 p-3" key={v.id}>
                  <p>
                    <strong>{v.number || v.version}</strong> ·{' '}
                    {t(
                      (
                        {
                          'verified-local': '本地权重已核验',
                          'remote-service': '推理服务',
                          'hash-mismatch': '权重校验异常',
                          missing: '缺少权重',
                        } as Record<string, string>
                      )[v.weights_state] || v.weights_state,
                    )}{' '}
                    · {t(lifecycleState(v.status))}
                  </p>
                  <Link
                    className="block text-sm text-pine-700"
                    to={'/console/model-versions?model_id=' + model.id}
                  >
                    {t('模型版本管理')}
                    {v.disease_tags?.length ? ' · ' + v.disease_tags.join('、') : ''}
                  </Link>
                  <Button
                    variant="secondary"
                    disabled={busy || v.weights_state !== 'verified-local'}
                    onClick={() =>
                      void action(async () => {
                        const result = await api.post('/lifecycle/versions/' + v.id + '/check', {})
                        setChecks((p) => ({ ...p, [v.id]: result }))
                      })
                    }
                  >
                    {t('检查模型')}
                  </Button>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm [&>a]:inline-flex [&>a]:min-h-10 [&>a]:items-center [&>a]:hover:underline">
                    {v.training_run_id ? (
                      <Link to={'/console/training/' + v.training_run_id}>{t('查看训练记录')}</Link>
                    ) : null}
                    <Link to={evaluationUrl({ version: v.id })}>{t('独立模型评估')}</Link>
                    {v.status === 'evaluated' && (
                      <Link to={'/console/releases?version=' + v.id}>{t('申请上架')}</Link>
                    )}
                    {v.source === 'trained' && !v.params?.runtime ? (
                      <Button
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          void action(() =>
                            api.post(
                              '/lifecycle/versions/' + v.id + '/archive?archived=' + (v.status !== 'archived'),
                              {},
                            ),
                          )
                        }
                      >
                        {t(v.status === 'archived' ? '恢复模型版本' : '归档模型版本')}
                      </Button>
                    ) : null}
                  </div>
                  {checks[v.id] ? (
                    <details className="text-xs">
                      <summary>{t(checks[v.id].real_forward_pass ? '模型检查通过' : '查看检查结果')}</summary>
                      <pre className="overflow-auto">{JSON.stringify(checks[v.id], null, 2)}</pre>
                    </details>
                  ) : null}
                  <details className="text-xs" onToggle={e => {
                    if (e.currentTarget.open) void showTrace()
                  }}>
                    <summary className="cursor-pointer text-ink-500">{t('版本与训练追溯')}</summary>
                    {traceError ? <ErrorNotice error={traceError} /> : !records ? (
                      <p role="status">{t('加载中…')}</p>
                    ) : records.has(v.id) ? (
                      <TraceSummary row={records.get(v.id)!} records={records} />
                    ) : <p>{t('暂无关联记录')}</p>}
                    <details className="mt-2 text-ink-500">
                      <summary className="cursor-pointer">{t('模型技术信息')}</summary>
                      <pre className="overflow-auto">
                        {JSON.stringify(
                          {
                            id: v.id,
                            version: v.version,
                            source: v.source,
                            sha256: v.weights_sha256,
                            params: v.params,
                            metrics: v.metrics,
                            dataset_id: v.dataset_id,
                            training_run_id: v.training_run_id,
                            weights_path: v.weights_path,
                          },
                          null,
                          2,
                        )}
                      </pre>
                    </details>
                  </details>
                </div>
              ))
            )}
          </Card>
        ))}
    </div>
  )
}
