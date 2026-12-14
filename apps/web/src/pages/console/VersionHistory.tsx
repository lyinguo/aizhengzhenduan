import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Button, Card, ErrorNotice, SectionTitle } from '../../components/ui'
import { api } from '../../lib/api'
import { t, useI18n } from '../../lib/i18n'
import { lifecycleState } from '../../lib/lifecycleState'
import { analysisName } from '../../lib/clinicalPresentation'
import { coreKinds } from '../../lib/releaseSteps'
import { evaluationUrl } from '../../lib/evaluationSelection'

type Edition = {
  id: string
  model_id: string
  model_name: string
  number: string
  kind: string | null
  preset_kinds?: string[]
  status: string
  original?: string
  version_id?: string
  created_at: string
  preset: boolean
  task?: string
  run_id?: string
  progress?: number
  error?: string
  dataset_id?: string
  base_version_id?: string
  dataset_name?: string
  dataset_version?: string
  revision_id?: string
  config: Record<string, any>
  weights_path?: string
  weights_sha256?: string
  metrics: Record<string, any>
  evaluation?: { id: string; state: string }
  disease_tags: string[]
  tag_revision: number
  taggable: boolean
}
function editionKinds(row: Edition) {
  const kinds = [row.kind, ...(row.preset_kinds ?? [])].filter((k): k is string => !!k)
  return [...new Set(kinds)]
}

const kindName = (kind: string) => t(analysisName(kind, kind))
const rank = (kind: string) => coreKinds.includes(kind) ? coreKinds.indexOf(kind) : coreKinds.length

const input = 'min-w-0 rounded-lg border border-sand-300 bg-white p-2 text-sm'
const splitTags = (text: string) =>
  text
    .split(/[,，、;；\n]+/)
    .map((v) => v.trim())
    .filter(Boolean)
const active = (row: Edition) =>
  ['pending_queue', 'running', 'queued', 'evaluating'].includes(row.status) ||
  ['running', 'queued'].includes(row.evaluation?.state || '')

function Tags({ row, suggestions, reload }: { row: Edition; suggestions: string[]; reload: () => Promise<void> }) {
  const [draft, setDraft] = useState<{ text: string; revision: number } | null>(null)
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const save = async () => {
    if (!draft || busy) return
    setBusy(true)
    setError(undefined)
    try {
      await api.patch('/lifecycle/versions/' + row.version_id + '/disease-tags', {
        tags: splitTags(draft.text),
        expected_revision: draft.revision,
      })
      setDraft(null)
      await reload()
      setSaved(true)
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }
  if (!row.taggable) return null
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {row.disease_tags.map((tag) => (
          <span key={tag} className="rounded-full bg-pine-50 px-3 py-1 text-pine-700">
            {tag}
          </span>
        ))}
        {!draft && (
          <button
            className="font-medium text-pine-700 hover:underline"
            onClick={() => {
              setDraft({ text: row.disease_tags.join('、'), revision: row.tag_revision })
              setSaved(false)
              setError(undefined)
            }}
          >
            {t(row.disease_tags.length ? '编辑疾病标签' : '添加疾病标签')}
          </button>
        )}
        {saved && (
          <span role="status" className="text-xs text-ink-500">
            {t('标签已保存')}
          </span>
        )}
      </div>
      {draft && (
        <form
          className="space-y-2 rounded-lg bg-sand-50 p-3"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <label className="block text-sm">
            {t('疾病标签')}
            <input
              autoFocus
              aria-label={t('疾病标签')}
              className={input + ' mt-1 w-full'}
              value={draft.text}
              disabled={busy}
              onChange={(e) => setDraft({ ...draft, text: e.target.value })}
              placeholder={t('例如胃癌、甲状腺癌、肺癌')}
            />
          </label>
          <p className="text-xs text-ink-500">
            {t('标签用于区分适用范围，不能证明诊断能力。用顿号分隔，清空可移除。')}
          </p>
          <div className="flex flex-wrap gap-2">
            {suggestions
              .filter((tag) => !splitTags(draft.text).includes(tag))
              .slice(0, 8)
              .map((tag) => (
                <button
                  type="button"
                  key={tag}
                  disabled={busy}
                  className="rounded border bg-white px-2 py-1 text-xs"
                  onClick={() => setDraft({ ...draft, text: [...splitTags(draft.text), tag].join('、') })}
                >
                  + {tag}
                </button>
              ))}
          </div>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} type="submit">
              {t('保存标签')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setDraft(null)
                setError(undefined)
                void reload().catch(setError)
              }}
            >
              {t('取消')}
            </Button>
          </div>
        </form>
      )}
      {error ? <ErrorNotice error={error} /> : null}
    </div>
  )
}

function Scores({ row }: { row: Edition }) {
  const report = row.metrics.independent_evaluation
  const values = report?.metrics || row.metrics.validation || row.metrics
  const keys = [
    'accuracy',
    'macro_f1',
    'mean_iou',
    'mean_dice',
    'dice',
    'iou',
    'typed_pixel_accuracy',
    'psnr',
    'mae',
  ]
  const scores = keys.filter((k) => Number.isFinite(values[k]))
  if (!scores.length) return null
  return (
    <div className="flex flex-wrap gap-3 text-xs text-ink-500">
      <span>{t(report ? '独立测试集' : row.metrics.validation ? '验证集' : '训练记录')}</span>
      {scores.map((k) => (
        <span key={k}>
          {k.toUpperCase()} {values[k].toFixed(4)}
        </span>
      ))}
    </div>
  )
}

export default function VersionHistory() {
  useI18n()
  const [query, setQuery] = useSearchParams()
  const model = query.get('model_id') || ''
  const kind = model ? '' : query.get('kind') || ''
  const [tag, setTag] = useState('')
  const [rows, setRows] = useState<Edition[] | null>(null)
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [verified, setVerified] = useState<Record<string, string>>({})
  const check = async (id: string) => {
    setBusy(true)
    setError(undefined)
    try {
      const result = await api.post<any>('/lifecycle/versions/' + id + '/check', {})
      if (result.real_forward_pass) setVerified((items) => ({ ...items, [id]: result.weights_sha256 }))
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }
  const seq = useRef(0)
  const load = useCallback(async () => {
    const call = ++seq.current
    const data = await api.get<{ items: Edition[] }>('/lifecycle/version-history')
    if (call === seq.current) {
      setRows(data.items)
      setError(undefined)
    }
  }, [])
  useEffect(() => {
    void load().catch(setError)
  }, [load])
  const polling = !!rows?.some(active)
  useEffect(() => {
    if (!polling) return
    const timer = setInterval(() => void load().catch(setError), 4000)
    return () => clearInterval(timer)
  }, [polling, load])
  const editions = rows ?? []
  const kinds = [...new Set(editions.flatMap(editionKinds))].sort((a, b) => rank(a) - rank(b))
  const models = [...new Map(editions.map(r => [r.model_id, r.model_name]))].map(([id, name]) => {
    const versions = editions.filter(r => r.model_id === id)
    const supported = [...new Set(versions.flatMap(editionKinds))].sort((a, b) => rank(a) - rank(b))
    return { id, name, supported }
  }).sort((a, b) => rank(a.supported[0]) - rank(b.supported[0]))
  // Keep model-specific links and distinguish independent models in the same category.
  const specificModels = models.filter(m => m.id === model || !m.supported.length ||
    m.supported.some(k => models.some(other => other.id !== m.id && other.supported.includes(k))))
  const tags = Array.from(new Set(editions.flatMap(r => r.disease_tags))).sort()
  const visible = editions.filter(r => (!model || r.model_id === model) &&
    (!kind || editionKinds(r).includes(kind)) && (!tag || !tags.includes(tag) || r.disease_tags.includes(tag)))
  const archive = async (r: Edition) => {
    if (r.status !== 'archived' && !window.confirm(t('确定归档此模型版本？'))) return
    setBusy(true)
    try {
      await api.post('/lifecycle/versions/' + r.version_id + '/archive?archived=' + (r.status !== 'archived'), {})
      await load()
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-5">
      <SectionTitle title={t('模型版本')} />
      <div className="flex flex-wrap items-center gap-3">
        <select
          aria-label={t('筛选模型')}
          className={input + ' max-w-full'}
          value={model || kind}
          onChange={(e) => {
            const value = e.target.value
            setQuery(!value ? {} : kinds.includes(value) ? { kind: value } : { model_id: value }, { replace: true })
          }}
        >
          <option value="">{t('全部模型')}</option>
          {kinds.map(k => <option key={k} value={k}>{kindName(k)}</option>)}
          {specificModels.length > 0 && (
            <optgroup label={t('具体模型')}>
              {specificModels.map(({ id, name, supported }) => (
                <option key={id} value={id}>
                  {supported.length ? supported.map(kindName).join(' / ') + ' · ' : ''}{name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        <select
          aria-label={t('筛选疾病标签')}
          className={input}
          value={tags.includes(tag) ? tag : ''}
          onChange={(e) => setTag(e.target.value)}
        >
          <option value="">{t('全部疾病标签')}</option>
          {tags.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <Button size="sm" variant="secondary" onClick={() => void load().catch(setError)}>
          {t('刷新')}
        </Button>
        <Link to="/console/training/new" className="ml-auto text-sm font-medium text-pine-700">
          {t('微调训练')}
        </Link>
      </div>
      {error ? <ErrorNotice error={error} /> : null}
      {!rows && !error ? <p>{t('加载中…')}</p> : null}
      {rows && !visible.length && <p>{t('暂无符合条件的版本')}</p>}
      {models.map(({ id, name }) => {
        const list = visible.filter((r) => r.model_id === id)
        if (!list.length) return null
        const functions = [...new Set(list.flatMap(editionKinds))].sort((a, b) => rank(a) - rank(b))
        const heading = kind ? kindName(kind) : functions.map(kindName).join(' / ') || name
        const distinguish = specificModels.some(m => m.id === id) && heading !== name
        return (
          <Card key={id} className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="break-words font-semibold">{heading}</h2>
                {distinguish && <p className="mt-1 break-words text-xs text-ink-500">{name}</p>}
              </div>
              <Link className="shrink-0 text-xs text-pine-700" to={'/console/catalog/' + id}>
                {t('管理模型')}
              </Link>
            </div>
            {list.map((row) => (
              <article key={row.id} className="space-y-3 border-t border-sand-200 pt-4">
                <div className="flex flex-wrap items-center gap-3">
                  <strong className="rounded-lg bg-pine-50 px-3 py-2 text-pine-700">{row.number}</strong>
                  <span className="text-sm font-medium">
                    {row.preset ? t('原始预置模型') : row.task || row.original}
                  </span>
                  {functions.length > 1 && (
                    <span className="text-xs text-pine-700">
                      {editionKinds(row).map(kindName).join(' / ')}{editionKinds(row).length > 1 && t('共用')}
                    </span>
                  )}
                  <span className="text-xs text-ink-500">
                    {t(row.status === 'running' ? '训练中' : lifecycleState(row.status))}
                  </span>
                  <time className="ml-auto text-xs text-ink-500">{new Date(row.created_at).toLocaleString()}</time>
                </div>

                {row.dataset_id && (
                  <p className="text-sm">
                    {t('数据集')} · {row.dataset_name || row.dataset_id} · {row.dataset_version || t('未记录版本')}
                  </p>
                )}
                {!row.version_id && active(row) && (
                  <progress max={1} value={row.progress || 0} className="w-full" />
                )}
                {row.error && <p className="break-all text-xs text-coral-600">{row.error}</p>}
                <Scores row={row} />
                <Tags row={row} suggestions={tags} reload={load} />
                <div className="flex flex-wrap items-center gap-4 text-xs text-pine-700">
                  {row.version_id && row.taggable && row.weights_path && (
                    <button disabled={busy} onClick={() => void check(row.version_id!)}>
                      {t('实际加载并试推理')}
                    </button>
                  )}
                  {row.version_id && row.weights_sha256 && verified[row.version_id] === row.weights_sha256 && (
                    <span role="status">{t('检查通过')}</span>
                  )}
                  {row.version_id && row.status === 'evaluated' && (
                    <Link to={'/console/releases?version=' + row.version_id}>{t('申请上架')}</Link>
                  )}
                  {row.run_id && row.revision_id && (
                    <Link to={'/console/training/' + row.run_id}>{t('查看训练记录')}</Link>
                  )}
                  {row.evaluation && (
                    <Link to={'/console/evaluations/' + row.evaluation.id}>
                      {t('评估详情')} · {t(lifecycleState(row.evaluation.state))}
                    </Link>
                  )}
                  {row.version_id && row.revision_id && row.status !== 'archived' && (
                    <Link to={evaluationUrl({ version: row.version_id, revision: row.revision_id })}>
                      {t('独立模型评估')}
                    </Link>
                  )}
                  {row.taggable && (
                    <button disabled={busy} onClick={() => void archive(row)}>
                      {t(row.status === 'archived' ? '恢复模型版本' : '归档模型版本')}
                    </button>
                  )}
                </div>
                <details className="text-xs">
                  <summary className="cursor-pointer text-ink-500">{t('权重、训练参数与评估记录')}</summary>
                  <p className="mt-2 break-words">{t('模型名称')} · {name}</p>
                  <p>{row.original}</p>
                  <p className="mt-2 break-all">{row.weights_path || t('暂无本地权重路径')}</p>
                  <p className="break-all">SHA-256 · {row.weights_sha256 || '—'}</p>
                  <pre className="mt-2 max-h-72 overflow-auto rounded bg-sand-50 p-3">
                    {JSON.stringify(
                      {
                        version_id: row.version_id,
                        base_version_id: row.base_version_id,
                        dataset_revision_id: row.revision_id,
                        training: row.config,
                        metrics: row.metrics,
                      },
                      null,
                      2,
                    )}
                  </pre>
                </details>
              </article>
            ))}
          </Card>
        )
      })}
    </div>
  )
}
