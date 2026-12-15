import { useEffect, useState } from 'react'
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom'
import { ModelShowcase } from '../../components/portal/ModelShowcase'
import { clinicalTask, compareFamilies, trainingLabel, modelCategory, modelLabel, presetTitles } from '../../lib/clinicalPresentation'
import { lifecycleState } from '../../lib/lifecycleState'
import { evaluationUrl } from '../../lib/evaluationSelection'
import { api } from '../../lib/api'
import { Button, Card, ErrorNotice } from '../../components/ui'
import { t, useI18n } from '../../lib/i18n'

export default function ModelCatalogPage() {
  useI18n()
  const { modelId } = useParams()
  const [search] = useSearchParams()
  const requestedKind = search.get('kind') || ''
  const requested = !!modelId || !!requestedKind
  const [expanded, setExpanded] = useState(requested)
  useEffect(() => { setExpanded(requested) }, [modelId, requestedKind, requested])
  // Older bookmarks used the technical registry as a second version browser.
  if (!modelId && search.get('view') === 'all') {
    const filters = new URLSearchParams(search)
    filters.delete('view')
    return <Navigate replace to={'/console/model-versions' + (filters.size ? '?' + filters : '')} />
  }
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t('预置模型库')}</h1>
        <Link className="rounded-lg border border-sand-300 bg-white px-3 py-2 text-sm font-medium text-pine-700 hover:border-pine-600"
          to="/console/model-versions">{t('模型版本管理')}</Link>
      </div>
      <ModelShowcase manage />
      <details open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}
        className="rounded-xl border border-sand-300 bg-white p-4">
        <summary className="cursor-pointer text-sm font-medium text-pine-700">{t('模型登记与技术检查')}</summary>
        {expanded && <CatalogRecords key={modelId} modelId={modelId} requestedKind={requestedKind} />}
      </details>
    </div>
  )
}

function CatalogRecords({ modelId, requestedKind }: { modelId?: string; requestedKind: string }) {
  const [, setSearch] = useSearchParams()
  const [items, setItems] = useState<any[]>([]),
    [categories, setCategories] = useState<any[]>([]),
    [error, setError] = useState<unknown>(null),
    [checks, setChecks] = useState<Record<string, any>>({}),
    [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [name, setName] = useState(''),
    [kind, setKind] = useState(requestedKind || 'tissue_semantic'),
    [adapter, setAdapter] = useState('resnet18')
  const load = async () => {
    const [a, b] = await Promise.all([api.get<any>('/lifecycle/catalog'), api.get<any>('/lifecycle/categories')])
    setItems(a.items)
    setCategories(b.items)
  }
  useEffect(() => {
    void load().catch(setError).finally(() => setLoading(false))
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
  const groups = new Set([...Object.keys(presetTitles), ...items.map(m => modelCategory(m.kind))])
  const selectedGroup = modelCategory(requestedKind)
  const visible = items
    .filter(m => modelId ? m.id === modelId : selectedGroup && modelCategory(m.kind) === selectedGroup)
    .sort(compareFamilies)
  return (
    <div className="mt-4 space-y-4">
      {modelId && <Link className="text-sm text-pine-700" to="/console/catalog">‹ {t('预置模型库')}</Link>}
      {error ? <ErrorNotice error={error} /> : null}
      {loading && <p role="status" className="text-sm text-ink-500">{t('加载中…')}</p>}
      {!modelId && !loading ? (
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
                {!adapters.length && <option value="">{t('当前不可训练')}</option>}
                {adapters.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <Button
                disabled={busy || !name.trim() || !adapters.includes(adapter)}
                onClick={() => void action(() => api.post('/lifecycle/catalog', { name, kind, adapter }))}
              >
                {t('创建模型')}
              </Button>
            </div>
          </Card>
        </details>
      ) : null}
      {!modelId && !loading ? (
        <select
          className={input}
          aria-label={t('筛选功能类别')}
          value={selectedGroup}
          onChange={(e) => {
            setSearch({ kind: e.target.value }, { replace: true })
            setKind(e.target.value)
          }}
        >
          <option value="" disabled>{t('选择要检查的模型类别')}</option>
          {[...groups].map(group => (
            <option key={group} value={group}>
              {clinicalTask(group, t)}
            </option>
          ))}
        </select>
      ) : null}
      {!loading && !error && (modelId || selectedGroup) && !visible.length && (
        <p role="status" className="text-sm text-ink-500">{t('暂无记录')}</p>
      )}
      {visible.map((model) => (
          <details className="space-y-3 border-t border-sand-200 pt-3 text-sm" key={model.id} open={!!modelId}>
            <summary className="cursor-pointer break-words font-medium">
              {model.family?.role === 'custom' && model.name?.trim()
                ? <>{clinicalTask(model.kind, t)} · <span translate="no">{model.name}</span></>
                : trainingLabel(model.kind, model.family, t)} · {model.versions.length} {t('个版本')}
            </summary>
            <div className="space-y-2 text-ink-500">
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
            </div>
            {model.versions.length > 0 && <Link className="mr-4 text-pine-700 underline"
              to={'/console/model-versions?' + new URLSearchParams({ model_id: model.id })}>
              {t('模型版本')}
            </Link>}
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
                    <strong translate="no">{modelLabel(v.params?.lifecycle_kind || model.kind, v, t)}</strong> ·{' '}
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
                  {!v.params?.dataset_revision_id && v.status !== 'archived' && (
                    <Link className="ml-4 text-pine-700" to={evaluationUrl({ version: v.id })}>{t('独立模型评估')}</Link>
                  )}
                  {v.source === 'trained' && !v.training_run_id && !v.params?.runtime ? (
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        if (v.status !== 'archived' && !window.confirm(t('确定归档此模型版本？'))) return
                        void action(() => api.post(
                          '/lifecycle/versions/' + v.id + '/archive?archived=' + (v.status !== 'archived'), {},
                        ))
                      }}
                    >
                      {t(v.status === 'archived' ? '恢复模型版本' : '归档模型版本')}
                    </Button>
                  ) : null}
                  {checks[v.id] ? (
                    <details className="text-xs">
                      <summary>{t(checks[v.id].real_forward_pass ? '模型检查通过' : '查看检查结果')}</summary>
                      <pre className="overflow-auto">{JSON.stringify(checks[v.id], null, 2)}</pre>
                    </details>
                  ) : null}
                </div>
              ))
            )}
          </details>
        ))}
    </div>
  )
}
