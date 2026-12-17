import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { DatasetFiles } from '../../components/console/DatasetFiles'
import { BatchProgress } from '../../components/console/DatasetBatch'
import { previewPackage, type PackagePreview } from '../../lib/datasetPreview'
import { importDatasetFiles } from '../../lib/datasetUpload'
import { modelCategory, presetTitles, clinicalTask } from '../../lib/clinicalPresentation'
import { api } from '../../lib/api'
import { Button, Card, ErrorNotice, Field, SectionTitle, Modal, pushToast } from '../../components/ui'
import { t, useI18n } from '../../lib/i18n'
import { requiresDatasetLabels, validateDatasetDraft } from '../../lib/datasetInput'
import DatasetWorkspace, { datasetState } from './DatasetWorkspace'

const input = 'w-full rounded-lg border border-sand-300 bg-white p-2 text-sm'
export default function DatasetCenter() {
  useI18n()
  const { datasetId } = useParams()
  return datasetId ? <DatasetWorkspace key={datasetId} datasetId={datasetId} /> : <DatasetList />
}

function DatasetList() {
  const navigate = useNavigate()
  const [files, setFiles] = useState<File[]>([])
  const [progress, setProgress] = useState<number>()
  const [items, setItems] = useState<any[]>([]),
    [categories, setCategories] = useState<any[]>([])
  const [params, setParams] = useSearchParams()
  const creating = params.get('new') === '1'
  const requestedKind = creating ? params.get('kind') : null
  const setCreating = (open: boolean) => setParams(open ? { new: '1' } : {}, { replace: true })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null),
    [busy, setBusy] = useState(false)
  const [name, setName] = useState(''),
    [kind, setKind] = useState('tissue_semantic'),
    [labels, setLabels] = useState('')
  const [description, setDescription] = useState('')
  const [query, setQuery] = useState(''),
    [filter, setFilter] = useState('')
  const [trash, setTrash] = useState(false)
  const [preview, setPreview] = useState<{ files: File[]; info?: PackagePreview; error?: string }>()
  const info = preview?.files === files ? preview.info : undefined
  const inspecting = files.length > 0 && !info
  const dataType = info?.dataType || 'patch'
  useEffect(() => {
    if (!files.length) {
      setPreview(undefined)
      return
    }
    let active = true
    previewPackage(kind, files).then(
      result => { if (active) setPreview({ files, info: result }) },
      err => {
        if (active) setPreview({ files, error: err instanceof Error && /[\u4e00-\u9fff]/.test(err.message)
          ? err.message : '文件无法读取，请检查 ZIP 和标注清单。' })
      },
    )
    return () => { active = false }
  }, [files, kind])
  useEffect(() => {
    let active = true
    Promise.all([api.get<any>('/lifecycle/datasets', { compact: true }), api.get<any>('/lifecycle/categories')])
      .then(([list, kinds]) => {
        if (!active) return
        setItems(list.items)
        setCategories(kinds.items)
        const requested = kinds.items.find((c: any) => c.kind === requestedKind)
        if (!requested) setLabels(current => current || (kinds.items.find((c: any) => c.kind === kind)?.classes || []).join('\n'))
        if (requested) {
          setFiles([])
          setKind(requested.kind)
          setLabels((requested.classes || []).join('\n'))
        }
      })
      .catch((e) => {
        if (active) setError(e)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [requestedKind])
  const target = categories.find((c) => c.kind === kind)
  const needsLabels = requiresDatasetLabels(target?.task)
  const [attempted, setAttempted] = useState(false)
  const detected = info?.labels
  const labelInput = detected ? JSON.stringify(detected) : labels
  const { issues, schema } = validateDatasetDraft({ name, datasets: items, kind, task: target?.task, labels: labelInput })
  const showIssue = (key: string) => (attempted || (key === 'name' && !!name.trim()) || (key === 'labels' && !!detected)) && !!issues[key]
  const field = (key: string) => {
    const invalid = showIssue(key)
    return {
      name: key, required: true, 'aria-invalid': invalid,
      'aria-describedby': invalid ? 'dataset-error-' + key : undefined,
      className: invalid ? input + ' !border-coral-500 ring-1 ring-coral-500' : input,
    }
  }
  const message = (key: string) => showIssue(key) && (
    <span id={'dataset-error-' + key} className="mt-1 block text-xs text-coral-600">{t(issues[key])}</span>
  )
  const chooseKind = (value: string) => {
    setKind(value)
    setFiles([])
    setError(null)
    const classes = categories.find((c) => c.kind === value)?.classes || []
    setLabels(classes.join('\n'))
  }
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
      setProgress(undefined)
    }
  }
  const visible = items.filter(
    (x) =>
      (trash ? x.state === 'deleted' : x.state !== 'deleted') &&
      (!filter || modelCategory(x.kind) === filter) &&
      x.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle title={t('数据集管理')} />
        <Button
          disabled={!categories.length}
          onClick={() => {
            setError(null)
            setCreating(true)
          }}
        >
          {t('新建数据集')}
        </Button>
      </div>
      {!creating && error ? <ErrorNotice error={error} /> : null}
      <Modal
        open={creating}
        title={t('新建数据集')}
        size="lg"
        onClose={() => {
          if (!busy) {
            setCreating(false)
            setFiles([])
            setAttempted(false)
            setError(null)
          }
        }}
      >
        <form className="space-y-3 text-sm" noValidate onSubmit={(event) => {
          event.preventDefault()
          if (busy || inspecting || !target) return
          setAttempted(true)
          setError(null)
          const first = Object.keys(issues)[0]
          if (first) {
            const control = event.currentTarget.elements.namedItem(first)
            if (control instanceof HTMLElement) control.focus()
            return
          }
          void run(async () => {
            const draft = {
              name: name.trim(), kind, description, version: info?.version || 'v1', data_type: dataType,
              source_info: { synthetic: false },
              label_schema: schema,
            }
            const row = files.length
              ? await importDatasetFiles(files, {draft}, setProgress)
              : await api.post<any>('/lifecycle/datasets', draft)
            if (row.created) pushToast(t('样本已保存，请查看校验结果'), 'success')
            navigate('/console/data-center/' + row.id)
          })
        }}>
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            <legend className="mb-2 font-medium">{t('用于哪个模型？')}</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {Object.entries(presetTitles).map(([key,title]) => {
                const active = modelCategory(kind)===key
                return <button key={key} type="button" aria-pressed={active}
                  disabled={!categories.some(c=>c.kind===key)} onClick={()=>chooseKind(key)}
                  className={'rounded-xl border px-1 py-3 text-sm font-medium ' +
                    (active ? 'border-pine-600 bg-pine-50 text-pine-700' : 'border-sand-300 bg-white hover:border-pine-600')}>
                  {t(title)}
                </button>
              })}
            </div>
            {!presetTitles[kind] && target && <p className="text-pine-700">{clinicalTask(kind,t)}</p>}
            <Field label="数据集名称" required>
              <input
                aria-label={t('数据集名称')}
                placeholder={t('同一任务内名称不能重复')}
                {...field('name')}
                maxLength={128}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              {message('name')}
            </Field>
            {target && <DatasetFiles key={kind} kind={kind} dataType={dataType}
              classes={schema.map(item=>String(item?.key ?? item))} files={files} disabled={busy}
              onChange={batch=>{setFiles(batch);setError(null)}}/>}
            {inspecting && (preview?.files === files && preview.error
              ? <p role="alert" className="text-coral-600">{t(preview.error)}</p>
              : <p role="status">{t('正在读取样本目录…')}</p>)}
            {info?.dataType === 'wsi' && <p>{t('已识别为全切片，需提取图块后才能训练。')}</p>}
            {info && info.counts.size > 0 && <div className="rounded-xl border border-sand-200 p-3">
              <b>{t(info.fromManifest ? '已读取清单标注' : '已按文件夹名称识别标注')} · {info.counts.size} {t('类')}</b>
              <div className="mt-2 max-h-44 overflow-auto">
                <table className="w-full text-right text-xs tabular-nums">
                  <thead><tr><th className="text-left">{t('类别')}</th><th>{t('训练')}</th><th>{t('验证')}</th><th>{t('测试')}</th></tr></thead>
                  <tbody>{Array.from(info.counts, ([label, counts]) =>
                    <tr key={label} className="border-t border-sand-100">
                      <td translate="no" className="py-1 text-left break-all">{label}</td>
                      {counts.map((n,i) => <td key={i} className={n ? '' : 'text-coral-600'}>{n}</td>)}
                    </tr>)}</tbody>
                </table>
              </div>
              {(info.counts.size < 2 || Array.from(info.counts.values()).some(row => row.includes(0))) &&
                <p className="mt-2 text-xs text-coral-600">{t('训练至少需要两类，每类都要有训练、验证和测试样本。')}</p>}
              {issues.labels && <p role="alert" id="dataset-error-labels" className="text-coral-600">{t(issues.labels)}</p>}
            </div>}
            <details className="space-y-3 rounded-lg border border-sand-200 p-3" open={showIssue('labels') || undefined}>
              <summary className="cursor-pointer text-ink-500">{t('高级设置（专项模型、标签和说明）')}</summary>
              <Field label="功能类别" required>
                <select aria-label={t('功能类别')} className={input} value={kind} onChange={e=>chooseKind(e.target.value)}>
                  {categories.filter(c => !presetTitles[modelCategory(c.kind)] || modelCategory(c.kind)===modelCategory(kind))
                    .map(c=><option value={c.kind} key={c.kind}>{clinicalTask(c.kind,t)}</option>)}
                </select>
              </Field>
              <Field label="数据集说明（选填）">
                <textarea
                  aria-label={t('数据集说明')}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={2}
                  className={input}
                />
              </Field>
              {needsLabels && (
                <>
                  <Field label="类别标签（每行一个）" required>
                    <textarea
                      aria-label={t('类别标签（每行一个）')}
                      {...field('labels')}
                      readOnly={!!detected}
                      required={!detected}
                      value={detected ? detected.join('\n') : labels}
                      onChange={(e) => setLabels(e.target.value)}
                    />
                    {!info?.counts.size && message('labels')}
                    {detected && <span className="text-xs text-ink-500">{t('已从样本读取。要修改类别，请调整目录或清单后重新选择。')}</span>}
                  </Field>
                  {kind === 'fine_tissue' && <p className="text-xs">{t('九类结直肠模型要求其固定九类标签。')}</p>}
                  {!detected && target?.classes?.length ? (
                    <Button type="button" variant="secondary" onClick={() => setLabels(target.classes.join('\n'))}>
                      {t('填入预置模型标签')}
                    </Button>
                  ) : null}
                </>
              )}
            </details>
          </fieldset>
          {progress!==undefined && <BatchProgress progress={progress}/>}
          {error ? <div role="alert" className="whitespace-pre-line break-words"><ErrorNotice error={error}/></div> : null}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={busy || inspecting || !target || (!!detected && !!issues.labels)} loading={busy}>
              {t(files.length ? '上传并校验' : '创建并添加样本')}
            </Button>
            {!files.length && <span className="text-xs text-ink-500">{t('也可先创建，稍后添加样本。')}</span>}
          </div>
        </form>
      </Modal>
      <Card className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2">
            <input
              aria-label={t('搜索数据集')}
              className={input}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('搜索数据集')}
            />
            <select
              className={input}
              aria-label={t('筛选功能类别')}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">{t('全部类别')}</option>
              {categories.filter(c => presetTitles[c.kind] ||
                (!presetTitles[modelCategory(c.kind)] && items.some(item=>item.kind===c.kind))).map((c) => (
                <option key={c.kind} value={c.kind}>
                  {t(c.name)}
                </option>
              ))}
            </select>
          </div>
          <label className="text-sm">
            <input type="checkbox" checked={trash} onChange={(e) => setTrash(e.target.checked)} />
            {t('查看回收站')}
          </label>
        </div>
        {loading ? (
          <p>{t('加载中…')}</p>
        ) : !visible.length ? (
          <p className="py-8 text-center text-sm text-ink-500">{t('暂无匹配的数据集')}</p>
        ) : null}
        <div className="divide-y divide-sand-200">
          {visible.map((row) => (
            <Link
              key={row.id}
              to={'/console/data-center/' + row.id}
              className="grid items-center gap-2 rounded-lg px-2 py-4 text-sm hover:bg-sand-100 md:grid-cols-[minmax(0,1fr)_7rem_6rem_6rem]"
            >
              <div>
                <strong className="break-all text-pine-700">{row.name}</strong>
                <p className="mt-1 text-xs text-ink-500">
                  {clinicalTask(row.kind,t)}
                </p>
              </div>
              <span>
                {row.item_count} {t('个样本')}
              </span>
              <span>
                {row.version_count} {t('个版本')}
              </span>
              <span className="text-pine-700">{t(datasetState(row))} ›</span>
            </Link>
          ))}
        </div>
      </Card>
    </div>
  )
}
