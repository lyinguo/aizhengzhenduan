import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Button, Card, ErrorNotice, SectionTitle } from '../../components/ui'
import { api } from '../../lib/api'
import { t, useI18n } from '../../lib/i18n'
import { lifecycleState } from '../../lib/lifecycleState'
import { analysisName } from '../../lib/clinicalPresentation'
import { coreKinds } from '../../lib/releaseSteps'
import { evaluationUrl } from '../../lib/evaluationSelection'

export type Edition = {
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
const byVersion = (a: Edition, b: Edition) => a.number.localeCompare(b.number, 'en', { numeric: true })
const versionType = (row: Edition) => {
  if (row.preset_kinds?.length) return t('原始预置模型')
  if (row.preset) return t('预置版本')
  return t(row.version_id ? '训练版本' : '训练任务')
}

// This grouping is for browsing only. Training, review and release keep the exact task and model IDs.
const parentKinds: Record<string, string> = {
  fine_tissue: 'tissue_semantic',
  lung_segmentation: 'tumor_heatmap',
}
const category = (kind: string) => parentKinds[kind] || kind
const purpose: Record<string, string> = {
  tissue_semantic: '区分组织类型，查看分布和占比',
  virtual_shg: '从 H&E 切片预测胶原纤维分布',
  nuclei_segmentation: '定位细胞核，分类并计数',
  virtual_her2: '从 H&E 切片预测 HER2 染色效果',
  tumor_heatmap: '查看疑似肿瘤区域和分布',
}
const taskTitle = (kind: string) => t(({
  tissue_semantic: '通用组织分类',
  fine_tissue: '结直肠组织九分类',
  tumor_heatmap: '肿瘤概率热图',
  lung_segmentation: '肺腺癌区域分割',
} as Record<string, string>)[kind] || analysisName(kind, '未分类模型'))

function sameWeights(list: Edition[], row: Edition) {
  if (!row.weights_sha256 || !/^[0-9a-f]{64}$/i.test(row.weights_sha256)) return
  const first = list.find(r => r.model_id === row.model_id && r.weights_sha256 === row.weights_sha256)
  return first && first.id !== row.id ? first.number : undefined
}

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

function VersionRow({ row, same, tags, busy, checkedDigest, reload, check, archive }: {
  row: Edition
  same?: string
  tags: string[]
  busy: boolean
  checkedDigest?: string
  reload: () => Promise<void>
  check: (id: string) => Promise<void>
  archive: (row: Edition) => Promise<void>
}) {
  return (
    <article className="border-t border-sand-200">
      <details className="text-xs">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 py-3 hover:bg-sand-50">
          <strong className="min-w-10 rounded-lg bg-pine-50 px-2 py-1.5 text-center text-sm text-pine-700">
            {row.number}
          </strong>
          {row.task?.trim() && <span className="min-w-0 break-words text-sm font-medium" translate="no">{row.task}</span>}
          <span className={row.task ? 'text-ink-500' : 'text-sm font-medium'}>{versionType(row)}</span>
          {editionKinds(row).length > 1 && (
            <span className="text-ink-500">
              {editionKinds(row).map(kindName).join(' / ')}{t('共用')}
            </span>
          )}
          {same && <span className="text-ink-500">{t('相同权重')} · {same}</span>}
          <span className="rounded bg-sand-100 px-2 py-1">
            {t(row.status === 'running' ? '训练中' : lifecycleState(row.status))}
          </span>
          {row.disease_tags.map(tag => (
            <span key={tag} className="rounded-full bg-pine-50 px-2 py-1 text-pine-700">{tag}</span>
          ))}
          <span className="ml-auto flex items-center gap-3">
            <time className="text-ink-500" dateTime={row.created_at}>
              {new Date(row.created_at).toLocaleDateString()}
            </time>
            <span className="text-pine-700">{t('版本详情')} ▾</span>
          </span>
        </summary>
        <div className="pb-3">
          <Link className="text-pine-700" to={'/console/catalog/' + row.model_id}>{t('管理模型')}</Link>
          {(row.taggable || row.evaluation || row.revision_id || row.status === 'evaluated') && (
            <div className="mt-3 space-y-3 rounded-lg bg-sand-50 p-3">
              <Tags row={row} suggestions={tags} reload={reload} />
              <div className="flex flex-wrap items-center gap-4 text-xs text-pine-700">
                {row.version_id && row.taggable && row.weights_path && (
                  <button disabled={busy} onClick={() => void check(row.version_id!)}>
                    {t('实际加载并试推理')}
                  </button>
                )}
                {row.version_id && row.weights_sha256 && checkedDigest === row.weights_sha256 && (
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
            </div>
          )}
          <div className="mt-3 space-y-2 break-all">
            <p>{t('原始模型名称')} · <span translate="no">{row.model_name}</span></p>
            {row.original && <p>{t('原始版本名')} · <span translate="no">{row.original}</span></p>}
            {row.dataset_id && (
              <p>{t('数据集')} · {row.dataset_name || row.dataset_id} · {row.dataset_version || t('未记录版本')}</p>
            )}
            <p>{t('创建时间')} · {new Date(row.created_at).toLocaleString()}</p>
            <Scores row={row} />
          </div>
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
        </div>
      </details>
      {!row.version_id && active(row) && (
        <progress max={1} value={row.progress || 0} className="w-full" />
      )}
      {row.error && <p className="break-all text-xs text-coral-600">{row.error}</p>}
    </article>
  )
}

export default function VersionHistory() {
  useI18n()
  const [query, setQuery] = useSearchParams()
  const model = query.get('model_id') || ''
  const requested = query.get('kind') || ''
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
  const inCategory = (key: string) => editions.filter(row =>
    editionKinds(row).some(task => category(task) === key))
  const selectedModel = model ? editions.filter(row => row.model_id === model) : []
  const defaultKind = coreKinds.find(key => inCategory(key).length) || coreKinds[0]
  const target = model ? selectedModel[0]?.kind || '' : requested || defaultKind
  const kind = category(target)
  const source = model ? selectedModel : target === kind ? inCategory(kind)
    : editions.filter(row => editionKinds(row).includes(target))
  const tags = Array.from(new Set(source.flatMap(r => r.disease_tags))).sort()
  const visible = source.filter(r => !tags.includes(tag) || r.disease_tags.includes(tag))
  const taskFor = (row: Edition) => {
    const keys = editionKinds(row)
    return keys.includes(kind) ? kind : keys.find(k => category(k) === kind) || row.kind || ''
  }
  const tasks = [...new Set(visible.map(taskFor))].sort((a, b) => Number(b === kind) - Number(a === kind))
  // Unknown future task types stay discoverable without assigning them to an unrelated clinical function.
  const unmapped = [...new Set(editions.filter(r => !editionKinds(r).some(k => coreKinds.includes(category(k))))
    .map(r => r.model_id))]
  const choose = (value: { kind: string } | { model_id: string }) => {
    setTag('')
    setQuery(value, { replace: true })
  }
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle title={t('模型版本')} />
        <div className="flex flex-wrap items-center gap-2">
          {tags.length > 0 && (
            <select
              aria-label={t('筛选疾病标签')}
              className={input + ' max-w-full'}
              value={tags.includes(tag) ? tag : ''}
              onChange={(e) => setTag(e.target.value)}
            >
              <option value="">{t('全部疾病标签')}</option>
              {tags.map(v => <option key={v}>{v}</option>)}
            </select>
          )}
          <Button size="sm" variant="secondary" onClick={() => void load().catch(setError)}>
            {t('刷新')}
          </Button>
        </div>
      </div>
      {error ? <ErrorNotice error={error} /> : null}
      <div className="grid items-start gap-5 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-1" role="group" aria-label={t('筛选模型')}>
          {coreKinds.map(key => (
            <button key={key} type="button" aria-pressed={kind === key} onClick={() => choose({ kind: key })}
              className={'rounded-xl border p-3 text-left text-sm transition-colors ' +
                (kind === key ? 'border-pine-600 bg-pine-50 text-pine-700' : 'border-sand-300 bg-white hover:border-pine-600')}>
              <strong>{kindName(key)}</strong>
              <span className="mt-1 block text-xs leading-5 text-ink-500">{t(purpose[key])}</span>
            </button>
          ))}
        </div>
        <div className="min-w-0 space-y-4">
          {(model || target !== kind) && coreKinds.includes(kind) && (
            <button type="button" className="text-sm text-pine-700" onClick={() => choose({ kind })}>
              ‹ {t('查看该功能全部版本')}
            </button>
          )}
          {!rows && !error && <p>{t('加载中…')}</p>}
          {rows && !visible.length && <p>{t('暂无符合条件的版本')}</p>}
          {tasks.map(task => {
            const all = source.filter(row => taskFor(row) === task).sort(byVersion)
            const list = visible.filter(row => taskFor(row) === task)
            const ids = [...new Set(all.map(row => row.model_id))]
            const train = new URLSearchParams({ kind: task })
            const presets = [...new Set(all.filter(r => r.preset && r.status !== 'archived').map(r => r.model_id))]
            if (model) train.set('model_id', model)
            else if (!coreKinds.includes(task) && presets.length === 1) train.set('model_id', presets[0])
            return (
              <Card key={task} className="min-w-0">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-semibold">{taskTitle(task)}</h2>
                  {task && <Link className="text-sm font-medium text-pine-700" to={'/console/training?' + train}>
                    {t('微调训练')}
                  </Link>}
                </div>
                {ids.map(id => {
                  const group = list.filter(row => row.model_id === id).sort(byVersion)
                  if (!group.length) return null
                  const family = all.filter(row => row.model_id === id)
                  const first = family[0]
                  return (
                    <div key={id}>
                      {ids.length > 1 && (
                        <h3 className="bg-sand-50 px-2 py-2 text-xs font-medium text-ink-500">
                          {first.preset ? t('预置模型') :
                            t('微调记录') + ' · ' + new Date(first.created_at).toLocaleString()}
                        </h3>
                      )}
                      {group.map(row => {
                        const same = sameWeights(family, row)
                        return (
                          <VersionRow key={row.id} row={row} same={same} tags={tags} busy={busy}
                            checkedDigest={row.version_id ? verified[row.version_id] : undefined}
                            reload={load} check={check} archive={archive} />
                        )
                      })}
                    </div>
                  )
                })}
              </Card>
            )
          })}
          {unmapped.length > 0 && (
            <details className="text-sm text-ink-500">
              <summary className="cursor-pointer">{t('未分类模型')}</summary>
              {unmapped.map((id, index) => (
                <button key={id} type="button" className="mr-4 text-pine-700" onClick={() => choose({ model_id: id })}>
                  {t('未分类模型')} {index + 1}
                </button>
              ))}
            </details>
          )}
        </div>
      </div>
    </div>
  )
}
