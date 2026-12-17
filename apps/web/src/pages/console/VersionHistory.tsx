import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Button, Card, ErrorNotice, SectionTitle } from '../../components/ui'
import { api } from '../../lib/api'
import { t, useI18n } from '../../lib/i18n'
import { lifecycleState } from '../../lib/lifecycleState'
import { type ModelFamily, modelLabel, clinicalTask, compareFamilies, modelCategory, trainingLabel } from '../../lib/clinicalPresentation'
import { coreKinds } from '../../lib/releaseSteps'
import { evaluationUrl } from '../../lib/evaluationSelection'

export type Edition = {
  id: string
  model_id: string
  model_name: string
  family?: ModelFamily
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

const kindName = (kind: string) => clinicalTask(kind, t)
const byVersion = (a: Edition, b: Edition) => a.number.localeCompare(b.number, 'en', { numeric: true })
// This grouping is for browsing only. Training, review and release keep the exact task and model IDs.
const category = modelCategory
const purpose: Record<string, string> = {
  tissue_semantic: '区分组织类型，查看分布和占比',
  virtual_shg: '从 H&E 切片预测胶原纤维分布',
  nuclei_segmentation: '定位细胞核，分类并计数',
  virtual_her2: '从 H&E 切片预测 HER2 染色效果',
  tumor_heatmap: '查看疑似肿瘤区域和分布',
}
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

const modes: Record<string, string> = { head: '仅微调输出层', full: '全量微调', scratch: '从头训练' }

function VersionRow({ row, taskKind, base, parent, same, tags, busy, checkedDigest, reload, check, archive }: {
  row: Edition
  parent?: Edition
  taskKind: string
  base: boolean
  same?: string
  tags: string[]
  busy: boolean
  checkedDigest?: string
  reload: () => Promise<void>
  check: (id: string) => Promise<void>
  archive: (row: Edition) => Promise<void>
}) {
  const [full,setFull] = useState<Edition>()
  const [failure,setFailure] = useState<unknown>()
  const [fetching,setFetching] = useState(false)
  const readDetails = async () => {
    if (fetching) return
    setFetching(true)
    setFailure(null)
    try {
      const data = await api.get<{items:Edition[]}>('/lifecycle/version-history', {edition_id:row.id})
      if (!data.items[0]) throw new Error(t('模型版本未登记'))
      setFull(data.items[0])
    } catch (err) { setFailure(err) }
    finally { setFetching(false) }
  }
  return (
    <article className="border-t border-sand-200">
      <details className="text-xs">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 py-3 hover:bg-sand-50">
          <strong className="min-w-0 break-words text-sm text-pine-700" translate="no">
            {base || row.preset
              ? [kindName(taskKind), row.number, t(base ? '基础模型' : '原始权重')].join(' · ')
              : modelLabel(taskKind, row, t)}
          </strong>
          {editionKinds(row).length > 1 && (
            <span className="text-ink-500">
              {editionKinds(row).map(kindName).join(' / ')}{t('共用')}
            </span>
          )}
          <span className="rounded bg-sand-100 px-2 py-1">
            {t(row.status === 'running' ? '训练中' : lifecycleState(row.status))}
          </span>
          {same && <span className="text-ink-500">{t('相同权重')} · {same}</span>}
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
            {row.task && <p>{t('训练任务')} · <span translate="no">{row.task}</span></p>}
            {parent && <p>{t('基础权重版本')} · <span translate="no">
              {modelLabel(editionKinds(parent).includes(taskKind) ? taskKind : parent.kind || taskKind, parent, t)}
            </span></p>}
            {modes[row.config?.mode] && <p>{t('训练方式')} · {t(modes[row.config.mode])}</p>}
            {row.config?.epochs != null && <p>{t('设置轮数')} · {row.config.epochs}</p>}
            {(row.dataset_name || row.dataset_id) && (
              <p>{t('数据集')} · {row.dataset_name || row.dataset_id} · {row.dataset_version || t('未记录版本')}</p>
            )}
            <p>{t('创建时间')} · {new Date(row.created_at).toLocaleString()}</p>
            <Scores row={row} />
          </div>
          <details className="mt-3 space-y-2 break-all text-ink-500" onToggle={event=>{
            if (event.currentTarget.open) void readDetails()
          }}>
          <summary className="cursor-pointer">{t('模型技术信息')}</summary>
          <p>{t('原始模型名称')} · <span translate="no">{row.model_name}</span></p>
          {row.original && <p>{t('原始版本名')} · <span translate="no">{row.original}</span></p>}
          <p>{row.weights_path || t('暂无本地权重路径')}</p>
          <p className="break-all">SHA-256 · {row.weights_sha256 || '—'}</p>
          {failure ? <ErrorNotice error={failure} onRetry={readDetails} /> : fetching || full?.id !== row.id ? t('加载中…') :
          <pre className="mt-2 max-h-72 overflow-auto rounded bg-sand-50 p-3">
            {JSON.stringify(
              {
                version_id: row.version_id,
                base_version_id: row.base_version_id,
                dataset_revision_id: row.revision_id,
                training: row.config,
                metrics: full.metrics,
              },
              null,
              2,
            )}
          </pre>}
          </details>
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
  const [rows, setRows] = useState<Edition[] | null>(() => api.recent?.('/lifecycle/version-history?compact=true')?.items ?? null)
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
    const data = await api.get<{ items: Edition[] }>('/lifecycle/version-history?compact=true')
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
  const byId = new Map(editions.filter(row => row.version_id).map(row => [row.version_id, row]))
  const inCategory = (key: string) => editions.filter(row =>
    editionKinds(row).some(task => category(task) === key))
  const selectedModel = model ? editions.filter(row => row.model_id === model) : []
  const defaultKind = coreKinds.find(key => inCategory(key).length) || coreKinds[0]
  const target = requested || (model ? selectedModel.find(r => r.family?.role === 'preset' && r.preset)?.kind
    || selectedModel[0]?.kind || '' : defaultKind)
  const kind = category(target)
  const source = model ? selectedModel.filter(row => !requested || editionKinds(row).includes(requested)) : target === kind ? inCategory(kind)
    : editions.filter(row => editionKinds(row).includes(target))
  const tags = Array.from(new Set(source.flatMap(r => r.disease_tags))).sort()
  const visible = source.filter(r => !tags.includes(tag) || r.disease_tags.includes(tag))
  const taskFor = (row: Edition) => {
    const keys = editionKinds(row)
    return keys.includes(kind) ? kind : keys.find(k => category(k) === kind) || row.kind || ''
  }
  // Only LocalPreset binds the base checkpoint to a card. A family can
  // include multiple pretrained imports and share a checkpoint across cards.
  const base = source.find(row => row.preset_kinds?.includes(kind))
  const tasks = [...new Set(visible.map(taskFor))].sort((a, b) => Number(b === kind) - Number(a === kind))
  const groups = tasks.flatMap(task => {
    const all = source.filter(row => taskFor(row) === task).sort(byVersion)
    const ids = [...new Set(all.slice().sort(compareFamilies).map(row => row.model_id))]
    return ids.map(id => {
      const family = all.filter(row => row.model_id === id)
      const primary = task === kind && id === base?.model_id
      const group = family.filter(row => visible.includes(row))
      return { task, id, family, group, primary }
    }).filter(g => g.group.length)
  })
  const expanded = !!model || target !== kind || tags.includes(tag)
  const main = groups.filter(g => expanded || g.primary)
  const other = groups.filter(g => !expanded && !g.primary)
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
  const renderGroup = ({ task, id, family, group, primary }: typeof groups[number]) => {
    const train = new URLSearchParams({ kind: task, model_id: id })
    const title = primary || family[0].family?.role === 'preset'
      ? kindName(task) : trainingLabel(task, family[0].family, t)
    const history = primary && !expanded ? group.filter(r => r !== base && r.preset) : []
    const renderRow = (row: Edition) => (
      <VersionRow key={row.id} row={row} taskKind={task} base={row === base} same={sameWeights(family, row)}
        parent={byId.get(row.base_version_id || row.config?.base_version_id)}
        tags={tags} busy={busy} checkedDigest={row.version_id ? verified[row.version_id] : undefined}
        reload={load} check={check} archive={archive} />
    )
    return (
      <Card key={task + id} className="min-w-0">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{title}</h2>
          {task && <Link className="text-sm font-medium text-pine-700" to={'/console/training?' + train}>
            {t('微调训练')}
          </Link>}
        </div>
        {base && group.includes(base) && renderRow(base)}
        {group.filter(row => row !== base && !history.includes(row)).map(renderRow)}
        {!!history.length && (
          <details className="border-t border-sand-200 pt-3 text-sm">
            <summary className="cursor-pointer text-ink-500">{t('历史权重')}</summary>
            {history.map(renderRow)}
          </details>
        )}
      </Card>
    )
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
          {main.map(renderGroup)}
          {!!other.length && (
            <details key={kind} className="space-y-3 text-sm">
              <summary className="cursor-pointer font-medium text-pine-700">
                {t('专项与自定义模型')}
              </summary>
              {other.map(renderGroup)}
            </details>
          )}
          {!model && coreKinds.includes(kind) && (
            <Link className="inline-block text-xs text-ink-500 hover:text-pine-700"
              to={'/console/catalog?view=maintenance&kind=' + encodeURIComponent(kind)}>
              {t('模型维护')}
            </Link>
          )}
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
