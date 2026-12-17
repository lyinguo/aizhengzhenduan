import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { DatasetPackage, ModelMatch, SampleBrowser } from '../../components/console/DatasetBatch'
import { issueText } from '../../lib/datasetUpload'
import { lifecycleState } from '../../lib/lifecycleState'
import { api } from '../../lib/api'
import { Button, Card, ErrorNotice, Field, pushToast } from '../../components/ui'
import { t, useI18n } from '../../lib/i18n'
import DatasetImageUpload from '../../components/console/DatasetImageUpload'
import DatasetSplit from '../../components/console/DatasetSplit'
import { type DatasetNameRow, datasetNameError, parseDatasetLabels, datasetTrainingLink, requiresDatasetLabels } from '../../lib/datasetInput'
import { formatDateTime } from '../../components/console/data-format'
import { slideLabel, clinicalTask, modelLabel, trainingLabel, compareFamilies } from '../../lib/clinicalPresentation'
const input = 'w-full rounded-lg border border-sand-300 bg-white p-2 text-sm'

export function datasetState(row: any) {
  if (row.state === 'deleted') return '已删除'
  if (row.state === 'archived') return '已归档'
  if (!row.item_count) return '待上传'
  const state = row.validation?.state || row.validation_state
  if (state === 'invalid') return '需修正'
  if (row.validation?.format_example || row.format_example) return '格式示例'
  return state === 'ready' && row.state === 'ready' ? '校验通过' : '待校验'
}

const splits: Record<string, string> = { train: '训练集', val: '验证集', test: '测试集' }
function SplitCounts({ values }: { values?: Record<string, number> }) {
  if (!values) return null
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink-500">
      {Object.entries(splits).map(([key, title]) => (
        <span key={key}>
          {t(title)} <b className="tabular-nums text-ink">{values[key] ?? 0}</b>
        </span>
      ))}
    </div>
  )
}

const fieldNames: Record<string, string> = {
  label: '类别',
  group_id: '来源分组',
  x: '起点 X',
  y: '起点 Y',
  width: '宽度',
  height: '高度',
  patch_size: '图块边长',
}
const labelsText = (labels: any[]) =>
  labels.every((v) => typeof v === 'string' && !/[,，\n]/.test(v)) ? labels.join('\n') : JSON.stringify(labels)
export default function DatasetWorkspace({ datasetId }: { datasetId: string }) {
  useI18n()
  const url = '/lifecycle/datasets/' + datasetId
  const [detail, setDetail] = useState<any>(null)
  const [error, setError] = useState<unknown>(null),
    [busy, setBusy] = useState(false),
    [usage, setUsage] = useState<any>(null)
  const [tab, setTab] = useState(''),
    [method, setMethod] = useState('')
  const [slides, setSlides] = useState<any[]>([]),
    [categories, setCategories] = useState<any[]>([])
  const [extraError, setExtraError] = useState<unknown>(null),
    [pending, setPending] = useState(false)
  const [catalog, setCatalog] = useState<any[] | null>(null)
  const models = catalog || []
  const [otherDatasets, setOtherDatasets] = useState<DatasetNameRow[]>([])
  const [editingName, setEditingName] = useState<string | null>(null)
  const renameIssue = editingName === null || !detail ? '' : datasetNameError(editingName, otherDatasets, detail.kind, datasetId)
  const [version, setVersion] = useState('v1'),
    [size, setSize] = useState('28'),
    [patch, setPatch] = useState(''),
    [normalization, setNormalization] = useState('minus_one_one')
  const [augment, setAugment] = useState('flips'),
    [mapping, setMapping] = useState('{}')
  const [extract, setExtract] = useState<any>({
    slide_id: '',
    label: '',
    group_id: '',
    split: 'train',
    x: 0,
    y: 0,
    width: 512,
    height: 512,
    patch_size: 256,
  })
  const [preprocessModel, setPreprocessModel] = useState('')
  const [splitting, setSplitting] = useState(false)
  const load = useCallback(async () => {
    const row = await api.get<any>(url)
    setDetail(row)
  }, [url])
  useEffect(() => {
    void load().catch(setError)
  }, [load])
  const locked = ['archived', 'deleted'].includes(detail?.state)
  const versioned = detail?.source_info?.format_version === 2 || !!detail?.source_info?.draft_version
  const labelsRequired = versioned && requiresDatasetLabels(detail?.task_type) &&
    (!['tissue_semantic', 'tumor_heatmap'].includes(detail?.kind) || !!detail?.label_schema?.length)
  const page = tab || (!locked && detail?.item_count === 0 ? 'upload' : 'samples')
  const direct = detail?.task_type === 'classification' && ['patch', 'image'].includes(detail.data_type)
  const mode = method || (direct ? 'images' : 'zip')
  // Additional data is needed only when the corresponding panel is opened.
  useEffect(() => {
    if (!detail) return
    let active = true
    const jobs: Promise<void>[] = []
    setExtraError(null)
    if (page === 'upload' && mode === 'slide')
      jobs.push(
        api.get<any>('/lifecycle/source-slides').then((r) => {
          if (active) setSlides(r.items)
        }),
      )
    if (page === 'settings')
      jobs.push(
        api.get<any>('/lifecycle/datasets', { compact: true }).then((r) => {
          if (active) setOtherDatasets(r.items)
        }),
        api.get<any>('/lifecycle/categories').then((r) => {
          if (active) setCategories(r.items)
        }),
      )
    if (page === 'history')
      jobs.push(
        api.get<any>(url + '/usage').then((r) => {
          if (active) setUsage(r)
        }),
      )
    if ((page === 'history' || page === 'versions') && !catalog)
      jobs.push(
        api.get<any>('/lifecycle/catalog').then((r) => {
          if (active) setCatalog(r.items)
        }),
      )
    if (page !== 'settings') setEditingName(null)
    setPending(!!jobs.length)
    void Promise.all(jobs)
      .catch((e) => {
        if (active) setExtraError(e)
      })
      .finally(() => {
        if (active) setPending(false)
      })
    return () => {
      active = false
    }
  }, [page, mode, detail?.id, url])
  const compatible = models.filter(
    (model) =>
      (model.kind === detail?.kind || (detail?.kind === 'tumor_heatmap' && model.kind === 'tissue_semantic')) &&
      model.contract.training_modes.length &&
      (!detail?.matching?.can_train || detail.matching.models.some((m: any) => m.id === model.id && m.trainable)),
  ).sort(compareFamilies)
  const choosePreprocess = (id: string) => {
    setPreprocessModel(id)
    const model = models.find((m) => m.id === id)
    if (model) {
      setSize(String(model.contract.input_size))
      setNormalization(model.contract.normalization)
    }
  }
  useEffect(() => {
    if (!catalog) return
    const preferred =
      compatible.find((m) => detail?.matching?.models.some((x: any) => x.id === m.id && x.trainable)) ||
      compatible[0]
    if (preferred) choosePreprocess(preferred.id)
    else {
      setPreprocessModel('')
      setSize('')
      setPatch('')
      setNormalization('none')
      setAugment('none')
    }
  }, [catalog, detail])
  useEffect(() => {
    if (!detail) return
    let v = detail.source_info?.draft_version || 'v1',
      index = detail.revisions.length
    while (detail.revisions.some((r: any) => r.version === v)) v = 'v' + ++index
    setVersion(v)
  }, [detail])
  const run = async (fn: () => Promise<unknown>, next?: string) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      await load()
      if (next) setTab(next)
      pushToast(t('操作成功'), 'success')
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }
  const apiFetchDraft = (f: FormData) =>
    api.patch('/lifecycle/datasets/' + datasetId, {
      name: String(f.get('name')),
      kind: detail.kind,
      data_type: detail.data_type,
      description: String(f.get('description')),
      version: detail.source_info.draft_version ? String(f.get('version')) : undefined,
      source_info: { source: String(f.get('source') || '').trim() },
      label_schema: parseDatasetLabels(String(f.get('labels'))),
    })
  const back = (
    <Link className="text-sm text-pine-700" to="/console/data-center">
      ‹ {t('数据集列表')}
    </Link>
  )
  if (!detail)
    return (
      <div className="space-y-4">
        {back}
        {error ? <ErrorNotice error={error} /> : <p>{t('加载中…')}</p>}
      </div>
    )
  const check = detail.validation || {},
    issues = check.errors || [],
    state = datasetState(detail)
  const ready = state === '校验通过' && !check.contains_wsi
  const available = detail.revisions.find((r: any) => r.training_models?.length)
  const presets = categories.find((c) => c.kind === detail.kind)?.classes || []
  const change = (key: string) => {
    if (!busy) {
      setSplitting(false)
      setTab(key)
      setError(null)
    }
  }
  const uploaded = async () => {
    await load()
    setTab('samples')
    pushToast(t('样本已保存，请查看校验结果'), 'success')
  }
  const actions = [
    ['samples', '样本与校验'],
    ...(!locked ? [['upload', '添加样本']] : []),
    ['versions', '版本与训练'],
    ['history', '使用记录'],
    ['settings', '数据集设置'],
  ]
  const methods = [
    ...(direct ? [['images', '上传图片']] : []),
    ['zip', '文件夹或 ZIP'],
    ...(detail.task_type === 'classification' ? [['slide', '从切片提取']] : []),
  ]
  const choose = (entries: string[][], selected: string, pick: (key: string) => void) => (
    <div className="flex flex-wrap gap-1 border-b border-sand-300">
      {entries.map(([key, label]) => (
        <button
          type="button"
          key={key}
          disabled={busy}
          aria-pressed={selected === key}
          onClick={() => pick(key)}
          className={
            'border-b-2 px-3 py-2.5 text-sm ' +
            (selected === key
              ? 'border-pine-600 font-semibold text-pine-700'
              : 'border-transparent text-ink-500 hover:bg-sand-100')
          }
        >
          {t(label)}
        </button>
      ))}
    </div>
  )
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      {back}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="break-all text-2xl font-semibold">{detail.name}</h1>
          <p className="mt-2 flex flex-wrap items-center gap-3 text-sm text-ink-500">
            <span>{clinicalTask(detail.kind, t)}</span>
            {detail.source_info?.synthetic && <span>{t('合成示例')}</span>}
            <span>
              {detail.item_count} {t('个样本')}
            </span>
            <span>
              {detail.revisions.length} {t('个版本')}
            </span>
            <span
              className={
                'rounded-md px-2 py-1 text-xs ' +
                (issues.length && !locked ? 'bg-coral-100 text-coral-600' : 'bg-pine-50 text-pine-700')
              }
            >
              {t(state)}
            </span>
          </p>
        </div>
        {!locked && !busy && page !== 'versions' && available ? (
          <Link
            className="rounded-xl bg-pine-600 px-4 py-2 text-sm text-white"
            to={datasetTrainingLink(detail.kind, available.id, available.training_models[0])}
          >
            {t('配置训练')} · {available.version}
          </Link>
        ) : !locked && page === 'samples' && ready ? (
          <Button onClick={() => change('versions')}>{t('准备训练版本')}</Button>
        ) : null}
      </div>
      {choose(actions, page, change)}
      {error ? <ErrorNotice error={error} /> : null}
      {extraError ? <ErrorNotice error={extraError} /> : null}
      {pending ? (
        <p role="status" className="text-sm text-ink-500">
          {t('加载中…')}
        </p>
      ) : null}
      {page === 'upload' && !locked && (
        <>
          {detail.source_info?.synthetic && (
            <p className="rounded-xl bg-pine-50 px-4 py-3 text-sm">
              {t('当前为合成示例。上传自己的样本，请先')}{' '}
              <Link className="font-medium text-pine-700 underline" to="/console/data-center?new=1">
                {t('新建数据集')}
              </Link>
              。
            </p>
          )}
          {methods.length > 1 && choose(methods, mode, setMethod)}
          {direct && mode === 'images' && (
            <>
              {!detail.label_schema?.length && !detail.source_info?.synthetic && (
                <p className="text-sm text-ink-500">
                  {t('可直接填写类别，或在')}{' '}
                  <button className="text-pine-700 underline" disabled={busy} onClick={() => change('settings')}>
                    {t('数据集设置')}
                  </button>{' '}
                  {t('中预设类别。')}
                </p>
              )}
              <DatasetImageUpload
                datasetId={detail.id}
                labels={detail.label_schema || []}
                disabled={busy}
                onBusyChange={setBusy}
                onUploaded={uploaded}
              />
            </>
          )}
          {mode === 'zip' && (
            <DatasetPackage detail={detail} disabled={busy} setBusy={setBusy} refresh={uploaded} />
          )}
          {mode === 'slide' ? (
            <Card className="space-y-3">
              <h3>{t('从已有切片提取分类图块')}</h3>
              <p className="text-xs">
                {t('标签由管理员提供，不会把未标注区域自动当作真实标签；相同切片或患者应使用相同来源分组。')}
              </p>
              <label>
                {t('来源切片')}
                <select
                  className={input}
                  aria-label={t('来源切片')}
                  value={extract.slide_id}
                  onChange={(e) => setExtract((p: any) => ({ ...p, slide_id: e.target.value }))}
                >
                  <option value="">—</option>
                  {slides.map((s) => (
                    <option key={s.id} value={s.id}>
                      {slideLabel(s.name)} · {s.width}×{s.height}
                    </option>
                  ))}
                </select>
              </label>
              <div className="grid gap-3 md:grid-cols-3">
                {['label', 'group_id', 'x', 'y', 'width', 'height', 'patch_size'].map((key) => (
                  <label key={key}>
                    {t(fieldNames[key])}
                    <input
                      className={input}
                      aria-label={'extract-' + key}
                      type={['label', 'group_id'].includes(key) ? 'text' : 'number'}
                      value={extract[key]}
                      onChange={(e) =>
                        setExtract((p: any) => ({
                          ...p,
                          [key]: ['label', 'group_id'].includes(key) ? e.target.value : Number(e.target.value),
                        }))
                      }
                    />
                  </label>
                ))}
                <label>
                  {t('划分')}
                  <select
                    className={input}
                    value={extract.split}
                    onChange={(e) => setExtract((p: any) => ({ ...p, split: e.target.value }))}
                  >
                    {Object.entries(splits).map(([key, title]) => (
                      <option value={key} key={key}>
                        {t(title)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <Button
                disabled={
                  busy ||
                  !extract.slide_id ||
                  !extract.label ||
                  !extract.group_id ||
                  ['archived', 'deleted'].includes(detail.state)
                }
                onClick={() =>
                  void run(
                    () => api.post('/lifecycle/datasets/' + datasetId + '/import-slide', extract),
                    'samples',
                  )
                }
              >
                {t('提取真实图块')}
              </Button>
            </Card>
          ) : null}
        </>
      )}
      {page === 'samples' && (
        <>
          {detail.item_count > 0 ? (
            <>
              <Card className="space-y-3 text-sm">
                {check.format_example && <p className="rounded-lg bg-sand-100 p-3 text-sm">
                  {t(issues.length ? '合成示例只用于格式校验，请新建数据集上传真实样本。' : '示例格式校验通过。合成图不用于训练，请新建数据集上传自己的样本。')}
                  <Link className="text-pine-700 underline" to={'/console/data-center?new=1&kind='+encodeURIComponent(detail.kind)}>{t('新建数据集')}</Link>
                </p>}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <SplitCounts values={check.splits} />
                  {!locked && (
                    <div className="flex flex-wrap gap-2">
                      <Button disabled={busy || splitting} onClick={() => void run(() => api.post(url + '/validate', {}))}>
                        {t('校验数据集')}
                      </Button>
                      <Button
                        variant="secondary"
                        disabled={busy}
                        aria-expanded={splitting}
                        onClick={() => setSplitting(open => !open)}
                      >
                        {t('重新划分')}
                      </Button>
                    </div>
                  )}
                </div>
                {splitting && !locked && (
                  <DatasetSplit key={datasetId} url={url} tests={check.splits?.test || 0}
                    busy={busy} run={run} close={() => setSplitting(false)} />
                )}
                {issues.length > 0 && (
                  <div role="alert" className="max-h-48 space-y-1 overflow-auto break-all text-coral-600">
                    {issues.map((issue: any, i: number) => (
                      <p key={i}>{t(issueText(issue))}</p>
                    ))}
                  </div>
                )}
                {check.warnings?.map((w: string) => (
                  <p key={w} className="text-xs text-ink-500">
                    {t(w)}
                  </p>
                ))}
                {ready && detail.matching?.reasons?.map((w: string) => <p key={w}>{t(w)}</p>)}
                {check.contains_wsi && <p>{t('请先提取带标注的图块。')}</p>}
              </Card>
              <SampleBrowser detail={detail} />
            </>
          ) : (
            <p>{t('暂无样本')}</p>
          )}
        </>
      )}
      {page === 'versions' && (
        <>
          {!locked && compatible.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <label htmlFor="dataset-training-model" className="font-medium">{t('训练模型')}</label>
              <select id="dataset-training-model" aria-label={t('训练模型')} className={input + ' w-auto max-w-full'}
                value={preprocessModel} onChange={(e) => choosePreprocess(e.target.value)}>
                {compatible.map((m) => (
                  <option key={m.id} value={m.id}>{trainingLabel(detail.kind, m.family, t)}</option>
                ))}
              </select>
              {preprocessModel && <details className="text-xs text-ink-500">
                <summary className="cursor-pointer">{t('模型技术信息')}</summary>
                <p className="mt-1 break-all" translate="no">{models.find(m => m.id === preprocessModel)?.name}</p>
              </details>}
            </div>
          )}
          {detail.revisions.map((rev: any) => (
            <Card key={rev.id} className="space-y-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="break-all font-semibold">
                  {t('数据集版本')} {rev.version} · {rev.validation.samples} {t('个样本')}
                </h3>
                {!locked && preprocessModel && rev.training_models?.length && !rev.training_models.includes(preprocessModel) ? (
                  <span className="text-ink-500">{t('此数据版本与所选模型不匹配')}</span>
                ) : rev.training_models?.length && !locked ? (
                  <Link
                    className="rounded-xl bg-pine-600 px-4 py-2 text-white"
                    to={datasetTrainingLink(
                      detail.kind,
                      rev.id,
                      preprocessModel || rev.training_models[0],
                    )}
                  >
                    {t('使用此版本训练')}
                  </Link>
                ) : (
                  <span>{t(locked ? '请先恢复数据集' : '暂无匹配的训练配置')}</span>
                )}
              </div>
              <SplitCounts values={rev.validation.splits} />
              <details className="break-all text-xs text-ink-500">
                <summary className="cursor-pointer">
                  {formatDateTime(rev.created_at)} · {t('版本详情')}
                </summary>
                <p>
                  {t('版本编号')} {rev.id}
                </p>
                <p>
                  {t('清单校验值')} {rev.manifest_sha256}
                </p>
                <pre className="overflow-auto">{JSON.stringify(rev.preprocess, null, 2)}</pre>
              </details>
            </Card>
          ))}
          {!locked && !ready && (
            <Card className="space-y-3 text-sm">
              <p>
                {t(
                  check.format_example ? '合成示例只用于格式校验，请新建数据集上传真实样本。' : !detail.item_count
                    ? '添加样本并通过校验后，即可保存版本。'
                    : check.contains_wsi
                      ? '全切片需先提取图块。'
                      : '请先完成样本校验。',
                )}
              </p>
              <Button onClick={() => change(detail.item_count && !check.contains_wsi ? 'samples' : 'upload')}>
                {t(detail.item_count && !check.contains_wsi ? '查看校验' : '添加样本')}
              </Button>
            </Card>
          )}
          {ready && !locked && catalog && (
            <Card className="space-y-4 text-sm">
              <h3 className="font-semibold">{t('保存新版本')}</h3>
              <p className="text-xs text-ink-500">{t('每个版本保存当时的样本、标签、数据划分和预处理设置。另存为 v2 后，使用 v1 的训练记录不变。')}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <label>
                  {t('版本号')}
                  <input
                    aria-label={t('版本号')}
                    className={input}
                    value={version}
                    onChange={(e) => setVersion(e.target.value)}
                  />
                </label>
              </div>
              {compatible.length > 0 ? (
                <details>
                  <summary className="cursor-pointer text-pine-700"> {t('高级设置')}</summary>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <label>
                      {t('图像尺寸')}
                      <input
                        aria-label={t('图像尺寸')}
                        className={input}
                        type="number"
                        value={size}
                        onChange={(e) => setSize(e.target.value)}
                      />
                    </label>
                    <label>
                      {t('图块尺寸（可选）')}
                      <input
                        aria-label="Patch"
                        className={input}
                        type="number"
                        value={patch}
                        onChange={(e) => setPatch(e.target.value)}
                      />
                    </label>
                    <label>
                      {t('归一化')}
                      <select
                        aria-label={t('归一化')}
                        className={input}
                        value={normalization}
                        onChange={(e) => setNormalization(e.target.value)}
                      >
                        <option value="minus_one_one">−1 ~ 1</option>
                        <option value="imagenet">ImageNet</option>
                        <option value="unit">0 ~ 1</option>
                        <option value="none">{t('不归一化')}</option>
                      </select>
                    </label>
                    <label>
                      {t('数据增强')}
                      <select className={input} value={augment} onChange={(e) => setAugment(e.target.value)}>
                        <option value="flips">{t('翻转')}</option>
                        <option value="none">{t('不增强')}</option>
                      </select>
                    </label>
                    <label>
                      {t('标签映射（JSON对象）')}
                      <input
                        className={input}
                        aria-label={t('标签映射（JSON对象）')}
                        value={mapping}
                        onChange={(e) => setMapping(e.target.value)}
                      />
                    </label>
                  </div>
                </details>
              ) : (
                <p>{t('当前仅可保存原始数据版本。')}</p>
              )}
              {!detail.source_info?.license && (
                <p className="text-xs text-ink-500">{t('未记录授权的版本可用于训练和评估，无法通过上架检查。')}</p>
              )}
              <Button
                disabled={
                  busy ||
                  !version.trim() ||
                  detail.revisions.some((r: any) => r.version === version.trim()) ||
                  !!(compatible.length && !preprocessModel)
                }
                onClick={() =>
                  void run(() =>
                    api.post('/lifecycle/datasets/' + datasetId + '/revisions', {
                      version: version.trim(),
                      preprocess: compatible.length
                        ? {
                            input_size: Number(size) || 0,
                            patch_size: Number(patch) || 0,
                            normalization,
                            augment,
                            label_mapping: JSON.parse(mapping),
                          }
                        : {},
                    }),
                  )
                }
              >
                {t('校验并保存版本')}
              </Button>
              {detail.revisions.some((r: any) => r.version === version.trim()) && (
                <p className="text-coral-600">{t('版本号已存在，请使用新版本号。')}</p>
              )}
            </Card>
          )}
          {!!detail.item_count && (
            <details>
              <summary className="cursor-pointer text-sm text-pine-700">{t('查看模型匹配情况')}</summary>
              <ModelMatch match={detail.matching} />
            </details>
          )}
        </>
      )}
      {page === 'history' && usage && (
        <Card className="space-y-2 text-sm">
          <h3 className="font-semibold">{t('训练与模型记录')}</h3>
          {!usage?.training_runs.length && !usage?.model_versions.length && (
            <p className="text-ink-500">{t('暂无使用记录')}</p>
          )}
          {usage?.training_runs.map((r: any) => (
            <div key={r.id} className="border-t border-sand-200 pt-2">
              <Link className="text-pine-700" to={'/console/training/' + r.id}>
                {modelLabel(r.kind || detail.kind, r, t)}
              </Link>{' '}
              · {detail.revisions.find((v: any) => v.id === r.revision_id)?.version || t('未记录版本')} ·{' '}
              {t(lifecycleState(r.state))}
              <p className="text-xs text-ink-500">
                {formatDateTime(r.created_at)}
              </p>
            </div>
          ))}
          {usage?.model_versions.map((v: any) => {
            const model = models.find(m => m.versions.some((version: any) => version.id === v.id))
            const version = model?.versions.find((item: any) => item.id === v.id)
            return <p key={v.id}>
              {modelLabel(detail.kind, version || v, t)} · {t(lifecycleState(v.status))}
            </p>
          })}
        </Card>
      )}
      {page === 'settings' && (
        <>
          <Card className="space-y-3 text-sm">
            <h3 className="font-semibold">{t('基本信息')}</h3>
            <fieldset disabled={locked || busy}>
              <form
                key={detail.id}
                className="grid gap-3 sm:grid-cols-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (renameIssue) return
                  const f = new FormData(e.currentTarget)
                  void run(() => apiFetchDraft(f), detail.item_count ? 'samples' : 'upload')
                }}
              >
                <Field label="数据集名称" required>
                  <input
                    name="name"
                    required
                    maxLength={128}
                    aria-label={t('编辑数据集名称')}
                    aria-invalid={!!renameIssue}
                    className={renameIssue ? input + ' !border-coral-500' : input}
                    value={editingName ?? detail.name}
                    onChange={e => setEditingName(e.target.value)}
                  />
                  {renameIssue && <span role="alert" className="mt-1 block text-xs text-coral-600">{t(renameIssue)}</span>}
                </Field>
                <Field label="数据出处（选填）">
                  <input name="source" className={input} defaultValue={detail.source_info?.source} />
                  <span className="mt-1 block text-xs text-ink-500">{t('仅供追溯。请在“添加样本”中上传文件。')}</span>
                </Field>
                <Field label="数据集说明（选填）">
                  <textarea name="description" className={input} defaultValue={detail.description} />
                </Field>
                {detail.source_info.draft_version && (
                  <Field label="上传模板版本" required>
                    <input name="version" required pattern="[a-zA-Z0-9][a-zA-Z0-9._\-]*" maxLength={64} className={input} defaultValue={detail.source_info.draft_version} />
                    <span className="mt-1 block text-xs text-ink-500">{t('需与 ZIP 清单中的 version 一致，不改变已保存的训练版本。')}</span>
                  </Field>
                )}
                <div className="sm:col-span-2">
                  <Field label="类别标签（每行一个）" required={labelsRequired}>
                    <textarea
                      name="labels"
                      required={labelsRequired}
                      rows={4}
                      className={input}
                      defaultValue={labelsText(detail.label_schema || [])}
                    />
                  </Field>
                </div>
                {!locked && !['tissue_semantic', 'tumor_heatmap'].includes(detail.kind) && presets.length > 0 && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={(e) => {
                      const field = e.currentTarget.form?.elements.namedItem('labels') as HTMLTextAreaElement
                      if (!field.value.trim() || window.confirm(t('使用预置类别替换输入框里的内容？')))
                        field.value = labelsText(presets)
                    }}
                  >
                    {t('填入预置类别')}
                  </Button>
                )}
                {!locked && (
                  <Button type="submit" disabled={busy || !!renameIssue}>
                    {t('保存设置')}
                  </Button>
                )}
              </form>
            </fieldset>
            <p className="break-all text-xs text-ink-500">{t('服务器存储目录')} <code>{detail.storage_path}</code></p>
            <details className="break-all text-xs text-ink-500">
              <summary className="cursor-pointer">{t('技术信息与校验记录')}</summary>
              <pre className="max-h-64 overflow-auto">{JSON.stringify(check, null, 2)}</pre>
            </details>
          </Card>
          <Card className="flex flex-wrap items-center gap-3 text-sm">
            {detail.state !== 'deleted' && (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  if (locked || window.confirm(t('确定归档该数据集？')))
                    void run(
                      () => api.post(url + '/archive', { archived: !locked }),
                      detail.item_count ? 'samples' : '',
                    )
                }}
              >
                {t(locked ? '恢复数据集' : '归档数据集')}
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                if (detail.state === 'deleted' || window.confirm(t('将该数据集移入回收站？')))
                  void run(() => api.post(url + '/trash', { archived: detail.state !== 'deleted' }), '')
              }}
            >
              {t(detail.state === 'deleted' ? '从回收站恢复' : '移入回收站')}
            </Button>
          </Card>
        </>
      )}
    </div>
  )
}
