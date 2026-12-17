import { trainingBases, trainingDataQuery, preferredRevision } from '../../lib/trainingData'
import { evaluationUrl } from '../../lib/evaluationSelection'
import { clinicalTask, trainingLabel, modelCategory, modelLabel, compareFamilies } from '../../lib/clinicalPresentation'
import FineTuneReport from '../../components/console/FineTuneReport'
import { lifecycleState } from '../../lib/lifecycleState'
import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../../lib/api'
import { Button, Card, ErrorNotice, SectionTitle } from '../../components/ui'
import { t, useI18n } from '../../lib/i18n'
const input = 'w-full rounded-lg border border-sand-300 bg-white p-2 text-sm'
const overviewUrl = '/lifecycle/training?compact=true'
const optionsUrl = '/lifecycle/training-options?include_models=true'
const phaseNames: Record<string, string> = {
  pending_queue: '队列暂不可用，等待自动重试',
  cpu_busy: '等待 CPU 空闲',
  memory_busy: '等待可用内存',
  gpu_busy: '等待可用显存',
  worker_busy: '等待前序任务完成',
}
const requiredData: Record<string, string> = {
  tissue_semantic: '组织图块和类别标签，每组至少包含相同的两类组织。',
  tumor_heatmap: '肿瘤和其他组织图块，肿瘤类别标记为 tumor。',
  virtual_shg: '同一区域配准的 H&E 图和单通道 SHG 原图。',
  virtual_her2: '同一区域配准的 H&E 图和 HER2 免疫组化彩图。',
  nuclei_segmentation: '每张图的细胞核轮廓和分型标注，各组都要有细胞实例。',
  fine_tissue: '结直肠组织图块，每组覆盖九类组织。',
}

function trainingState(run: any) {
  const label = t(
    run.state === 'running' ? '训练中' : run.state === 'queued' ? '排队中' : lifecycleState(run.state),
  )
  return ['pending_queue', 'queued'].includes(run.state) && phaseNames[run.phase]
    ? label + ' · ' + t(phaseNames[run.phase])
    : label
}
export default function TrainingCenter() {
  useI18n()
  const location = useLocation()
  const navigate = useNavigate()
  const { runId } = useParams()
  const [search] = useSearchParams()
  const requestedKind = search.get('kind') || 'tissue_semantic'
  const [presets, setPresets] = useState<any[]>([])
  const [advanced, setAdvanced] = useState(false)
  const [models, setModels] = useState<any[]>([]),
    [data, setData] = useState<{ query: string; items: any[]; problems?: string[]; error?: unknown; refreshing?: boolean } | null>(null),
    [runs, setRuns] = useState<any[]>([]),
    [devices, setDevices] = useState<any>({}),
    [error, setError] = useState<unknown>(null),
    [busy, setBusy] = useState(false)
  const requestedModel = search.get('model_id') || '',
    requestedRevision = search.get('dataset_revision_id') || ''
  const [kind, setKind] = useState(requestedKind),
    [modelId, setModelId] = useState(requestedModel),
    [revisionId, setRevisionId] = useState(requestedRevision),
    [baseId, setBaseId] = useState(''),
    [mode, setMode] = useState('head'),
    [name, setName] = useState('')
  useEffect(() => {
    setAdvanced(false)
    setMode('head')
    setKind(requestedKind)
    setModelId(requestedModel)
    setRevisionId(requestedRevision)
    setBaseId('')
  }, [requestedKind, requestedModel, requestedRevision, location.key])
  const [config, setConfig] = useState<any>({
    epochs: 3,
    batch_size: 2,
    learning_rate: 0.0001,
    weight_decay: 0.0001,
    optimizer: 'adamw',
    validation_frequency: 1,
    early_stopping: 3,
    augment: 'flips',
    device: '',
    seed: 42,
  })
  const device = config.device || (devices.cuda?.available ? 'cuda' : 'cpu')
  const configuring =
    !runId &&
    (!!search.get('kind') ||
      !!requestedModel ||
      !!requestedRevision ||
      location.pathname.endsWith('/new'))
  const source = configuring ? '' : runId ? '/lifecycle/training/' + encodeURIComponent(runId) : overviewUrl
  const [shown, setShown] = useState(source)
  const [loaded, setLoaded] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [optionsReady, setOptionsReady] = useState(false)
  const snapshot = source === overviewUrl ? api.trainingSnapshot(source) : null
  const rows = shown === source && runs.length ? runs : snapshot?.items || []
  const detail = runId && shown === source ? runs.find((r) => r.id === runId) : undefined
  // Warm only the lightweight options while the list is visible. Do not scan
  // five datasets or delay the list for a user who only wants to check a run.
  useEffect(() => {
    if (source === overviewUrl) void api.trainingRead(optionsUrl, false).catch(() => {})
  }, [source])
  useEffect(() => {
    setError(null)
    if (!source) return
    let live = true
    let timer: number | undefined
    setLoaded(false)
    const read = async () => {
      let retry = true
      try {
        const result = runId ? await api.get<any>(source) : await api.trainingRead(source)
        if (!live) return
        const items = runId ? [result] : result.items
        setShown(source)
        setRuns(items)
        setLoaded(true)
        setError(null)
        retry = items.some((r: any) => ['queued', 'running', 'pending_queue'].includes(r.state))
      } catch (e) {
        if (live) setError(e)
        retry = ![401,403,404].includes((e as any)?.status)
      }
      if (live && retry) timer = window.setTimeout(read, 3000)
    }
    void read()
    return () => { live = false; window.clearTimeout(timer) }
  }, [source, runId, refresh])
  useEffect(() => {
    if (!configuring) return
    let live = true
    const show = (c: any) => {
      if (!live) return
      setModels(c.models)
      setDevices(c.devices)
      setPresets(c.presets)
      setOptionsReady(true)
    }
    const cached = api.trainingSnapshot(optionsUrl)
    if (cached) show(cached)
    void api.trainingRead(optionsUrl).then(show)
      .catch((e) => {
        if (live) setError(e)
      })
    return () => {
      live = false
    }
  }, [configuring])
  const action = async (fn: () => Promise<unknown>, refreshCurrent = true) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      api.invalidateTraining()
      if (refreshCurrent) setRefresh(n => n + 1)
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }
  const preset = presets.find((p) => p.kind === kind)
  // The nine-class model uses registered weights, not the general tissue package.
  const colorectal = models.find(m => m.kind === 'fine_tissue' && m.family?.role === 'preset'
    && m.contract.training_modes.some((mode: string) => mode !== 'scratch'))
  const specialist = kind === 'fine_tissue' ? colorectal : undefined
  const defaultId = specialist?.id ?? preset?.model_id
  const simple = !!(preset || specialist) && !advanced && (!modelId || modelId === defaultId)
  const card = modelCategory(kind)
  const selectPreset = (nextKind: string) => {
    if (nextKind === kind) return
    // Drop the previous model and revision together, including on reload.
    const params = new URLSearchParams({ kind: nextKind })
    if (nextKind === 'fine_tissue' && colorectal) params.set('model_id', colorectal.id)
    navigate({ search: '?' + params }, { replace: true })
  }
  const evaluateRun = (run: any) => run.state === 'succeeded' && run.model_version_id ? (
    <Link className="inline-block shrink-0 rounded-lg bg-pine-600 px-3 py-2 text-sm text-white hover:bg-pine-700"
      to={evaluationUrl({ version: run.model_version_id, revision: run.config?.dataset_revision_id })}>
      {t('前往模型评估')} →
    </Link>
  ) : null
  const activeId = simple ? defaultId : modelId
  const model = models.find((m) => m.id === activeId)
  const trainable = models.filter(
    (m) => (m.kind === kind || (kind === 'tumor_heatmap' && m.kind === 'tissue_semantic')) && m.contract.training_modes.length,
  ).sort(compareFamilies)
  const maxBatch = model?.contract.max_batch_size || 128
  const allowed: string[] = (model?.contract.training_modes || []).filter(
    (m: string) => !simple || m !== 'scratch',
  )
  const activeMode = allowed.includes(mode) ? mode : allowed.find((m) => m !== 'scratch') || allowed[0] || ''

  const classes = Array.from(new Set([...presets.map((p) => p.kind), ...models.filter(m => m.contract.training_modes.length).map((m) => m.kind)]))
  const fields: Record<string, string> = {
    epochs: '训练轮次',
    batch_size: '每批样本数',
    learning_rate: '学习率',
    weight_decay: '权重衰减',
    validation_frequency: '验证间隔',
    early_stopping: '早停耐心值',
    seed: '随机种子',
  }
  const modes: Record<string, string> = { head: '仅微调输出层', full: '全量微调', scratch: '从头训练' }
  const field = (key: string, value: any) => setConfig((c: any) => ({ ...c, [key]: value }))
  useEffect(() => {
    if (config.batch_size > maxBatch) field('batch_size', maxBatch)
  }, [maxBatch])
  const bases = trainingBases(simple && model ? [model] : models, model, kind, preset)
  const original = bases.find((v) => v.original)
  const pretrained = bases.filter((v) => v.source === 'pretrained')
  const defaultBase = original?.id || ((!simple || specialist) && pretrained.length === 1 ? pretrained[0].id : '')
  const activeBase = baseId ? bases.find((v) => v.id === baseId)?.id || '' : defaultBase
  const usePackage = !!activeBase && activeMode !== 'scratch' && activeBase === original?.id
  const query = trainingDataQuery(activeId, kind, activeMode, activeBase, usePackage)
  useEffect(() => {
    if (!configuring || !query) {
      setData(null)
      return
    }
    let live = true
    const cached = api.trainingSnapshot(query)
    setData(cached?.items?.length ? { query, items: cached.items, refreshing: true } : null)
    // Show matching frozen summaries while the server verifies the files.
    // A late preview must never overwrite a verified result or an error.
    let verified = false
    if (!cached?.items?.length) {
      void api.get<any>(query + '&catalog_only=true').then(({ items, pending_verification }) => {
        if (live && !verified && pending_verification && items?.length) {
          setData({ query, items, refreshing: true })
        }
      }).catch(() => {}) // The full check below reports any failure.
    }
    void api.trainingRead(query).then(
      ({ items, problems }) => {
        verified = true
        if (live) setData({ query, items, problems })
      },
      (error) => {
        verified = true
        if (live) setData({ query, items: [], error })
      },
    )
    return () => { live = false }
  }, [configuring, query])
  const checking = !!query && (data?.query !== query || !!data?.refreshing)
  const revisions = query && data?.query === query ? data.items : []
  const selectedRevision = preferredRevision(revisions, revisionId)
  const selected = revisions.find((r) => r.id === selectedRevision)
  const problem = !model ? '请选择可训练的模型'
    : !activeMode ? '当前模型不支持微调'
    : activeMode !== 'scratch' && !activeBase ? '请选择基础权重版本'
    : !selectedRevision ? '请选择匹配的数据版本'
    : !devices[device]?.available ? '请选择可用的训练设备'
    : !name.trim() ? '请填写训练任务名称'
    : config.batch_size > maxBatch ? '每批样本数超过上限' : ''
  const switchMode = (value: boolean) => {
    setAdvanced(value)
    setRevisionId('')
    setModelId(value ? activeId || '' : '')
    setMode('head')
    setBaseId(value ? activeBase || '' : '')
    if (!value && !preset && !specialist) {
      setKind('tissue_semantic')
      setRevisionId('')
    }
  }
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle title={t(runId ? '训练详情' : configuring ? '新建训练' : '模型训练')} />
        {runId || configuring ? (
          <Link className="text-sm text-pine-700" to="/console/training">
            ‹ {t('全部训练任务')}
          </Link>
        ) : (
          <Button onClick={() => navigate('/console/training/new')}>{t('新建训练')}</Button>
        )}
      </div>
      {error ? <ErrorNotice error={error} /> : null}
      {configuring && !models.length && !error && <p>{t(optionsReady ? '当前没有可训练的模型' : '正在读取模型…')}</p>}
      {configuring && models.length > 0 && (
        <fieldset disabled={busy} className="lamina-card min-w-0 space-y-4 p-5 text-sm">
          <h2 className="font-semibold">{t('选择训练模型')}</h2>
          {simple && (
            <>
              {' '}
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
                {presets.map((p) => (
                  <button
                    key={p.kind}
                    aria-pressed={card === p.kind}
                    className={
                      'rounded-lg border px-3 py-4 text-left text-sm ' +
                      (card === p.kind ? 'border-pine-600 bg-pine-50 text-pine-700' : 'border-sand-300')
                    }
                    onClick={() => { if (card !== p.kind) selectPreset(p.kind) }}
                  >
                    <strong>{clinicalTask(p.kind, t)}</strong>
                    <span className="mt-1 block truncate text-xs" title={p.version}>
                      {t(p.version ? '预置权重' : '待加载')}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
          {simple && preset?.error && (
            <p role="alert" className="text-coral-600">
              {preset.error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {simple && card === 'tissue_semantic' && colorectal && (
              <div role="group" aria-label={t('组织分析类型')} className="flex rounded-lg bg-sand-100 p-1">
                {['tissue_semantic', 'fine_tissue'].map(key => (
                  <button key={key} type="button" aria-pressed={kind === key}
                    className={'rounded-md px-3 py-2 text-sm ' + (kind === key
                      ? 'bg-white font-medium text-pine-700 shadow-sm' : 'text-ink-600 hover:text-pine-700')}
                    onClick={() => selectPreset(key)}>
                    {t(key === 'fine_tissue' ? '结直肠九分类' : '通用组织分类')}
                  </button>
                ))}
              </div>
            )}
            <button type="button" onClick={() => switchMode(simple)} className="text-pine-700 underline">
              {t(simple ? '选择其他模型' : '返回五款预置模型')}
            </button>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {!simple && (
              <>
                <label>
                  {t('功能类别')}
                  <select
                    className={input}
                    aria-label={t('功能类别')}
                    value={kind}
                    onChange={(e) => {
                      setKind(e.target.value)
                      setModelId('')
                      setRevisionId('')
                      setBaseId('')
                    }}
                  >
                    {classes.map((k) => (
                      <option key={k} value={k}>
                        {clinicalTask(k, t)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('训练模型')}
                  <select
                    className={input}
                    aria-label={t('训练模型')}
                    value={modelId}
                    onChange={(e) => {
                      setModelId(e.target.value)
                      setRevisionId('')
                      setBaseId('')
                      setMode('head')
                    }}
                  >
                    <option value="">请选择模型</option>
                    {trainable.map((m) => (
                      <option key={m.id} value={m.id}>
                        {trainingLabel(kind, m.family, t)}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {!simple && model && <details className="col-span-full break-all text-xs text-ink-500">
              <summary className="cursor-pointer">{t('模型技术信息')}</summary>
              <p translate="no">{model.name} · {model.adapter}</p>
            </details>}
            {activeMode !== 'scratch' && (
              <label>
                {t('基础权重版本')}
                <select
                  className={input}
                  aria-label={t('基础权重版本')}
                  value={activeBase}
                  disabled={!bases.length}
                  onChange={(e) => setBaseId(e.target.value)}
                >
                  {!activeBase && <option value="" disabled>{t('请选择基础权重版本')}</option>}
                  {bases.map((v) => (
                    <option key={v.id} value={v.id}>
                      {modelLabel(kind, v.original ? {...v, preset:true} : v, t)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              {t('训练方式')}
              <select
                className={input}
                aria-label={t('训练方式')}
                value={activeId ? activeMode : ''}
                disabled={!activeId}
                onChange={(e) => { setMode(e.target.value); setRevisionId('') }}
              >
                <option value="" disabled>
                  {t('请先选择可训练模型')}
                </option>
                {allowed.map((m: string) => (
                  <option key={m} value={m}>
                    {t(modes[m])}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('训练数据集')}
              <select
                className={input}
                aria-label={t('训练数据集')}
                value={selectedRevision}
                disabled={!revisions.length}
                onChange={(e) => setRevisionId(e.target.value)}
              >
                {!selectedRevision && <option value="" disabled>
                  {t(!query ? '请先选择模型和权重' : checking ? '正在核对本地数据…'
                    : revisions.length ? '请选择数据集和版本' : '暂无匹配的训练数据集')}
                </option>}
                {revisions.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.dataset_name} · {r.version} · {r.samples} {t('样本')}{r.synthetic ? ' · ' + t('合成样例') : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {data?.query === query && data?.refreshing && (
            <p role="status" className="text-ink-500">{t('正在核验文件，可先选择数据集和设置参数。')}</p>
          )}
          {selected?.splits && (
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm" role="status">
              <span>{t('训练')} {selected.splits.train} · {t('验证')} {selected.splits.val} · {t('测试')} {selected.splits.test}</span>
              <Link className="text-pine-700 underline" to={'/console/data-center/' + selected.dataset_id}>
                {t('查看样本与标注')}
              </Link>
            </div>
          )}
          {revisionId && !checking && !selected && revisions.length > 0 && (
            <p role="alert">{t('指定的数据版本不可用，请重新选择。')}</p>
          )}
          {query && !checking && (data?.error ? <ErrorNotice error={data.error} /> : !revisions.length ? (
            <div className="space-y-1 text-sm" role="status">
              <p>{data?.problems?.length ? data.problems.map((msg) => t(msg)).join(' ')
                : t('请准备训练、验证、测试三组数据，校验后生成数据集版本。')}</p>
              {requiredData[kind] && <p>{t(requiredData[kind])}</p>}
              <div className="flex flex-wrap gap-4 text-pine-700 underline">
                <Link to={'/console/data-center?new=1&kind=' + encodeURIComponent(kind)}>
                  {t('新建匹配数据集')}
                </Link>
                <Link to="/console/data-center">{t('管理已有数据集')}</Link>
              </div>
            </div>
          ) : null)}
          {!trainable.length && (
            <Link className="block text-pine-700" to={'/console/catalog?view=maintenance&kind=' + encodeURIComponent(kind)}>
              {t('本类别暂不可训练，查看模型要求')}
            </Link>
          )}
          <div className="border-t border-sand-200 pt-4">
            {' '}
            <label>
              {t('训练任务名称')}
              <input
                className={input}
                aria-label={t('训练任务名称')}
                maxLength={128}
                placeholder={t('例如 test-v1，系统会自动添加功能和版本号')}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label>
              {t('训练设备')}
              <select className={input} aria-label={t('训练设备')} value={device}
                onChange={(e) => field('device', e.target.value)}>
                <option value="cuda" disabled={!devices.cuda?.available}>GPU</option>
                <option value="cpu" disabled={!devices.cpu?.available}>CPU</option>
              </select>
            </label>
            {Object.keys(fields)
              .filter((k) => ['epochs', 'batch_size', 'learning_rate'].includes(k))
              .map((key) => (
                <label key={key}>
                  {t(fields[key])}
                  <input
                    max={key === 'batch_size' ? maxBatch : undefined}
                    className={input}
                    aria-label={key}
                    type="number"
                    step={key.includes('rate') || key.includes('decay') ? 'any' : '1'}
                    min={
                      key === 'learning_rate'
                        ? 0.00000001
                        : ['epochs', 'batch_size', 'validation_frequency'].includes(key)
                          ? 1
                          : 0
                    }
                    value={config[key]}
                    onChange={(e) => field(key, Number(e.target.value))}
                  />
                </label>
              ))}
          </div>
          {devices.cuda && !devices.cuda.available && (
            <p role="status" className="text-xs text-ink-500">{t('GPU 训练进程未就绪')}</p>
          )}
          <details className="rounded-xl bg-sand-50 p-3">
            <summary className="cursor-pointer">{t('更多训练设置')}</summary>
            <div className="mt-3 grid gap-3 md:grid-cols-3">
              {Object.keys(fields)
                .filter((k) => !['epochs', 'batch_size', 'learning_rate'].includes(k))
                .map((key) => (
                  <label key={key}>
                    {t(fields[key])}
                    <input
                      max={key === 'batch_size' ? maxBatch : undefined}
                      className={input}
                      aria-label={key}
                      type="number"
                      step={key.includes('rate') || key.includes('decay') ? 'any' : '1'}
                      min={
                        key === 'learning_rate'
                          ? 0.00000001
                          : ['epochs', 'batch_size', 'validation_frequency'].includes(key)
                            ? 1
                            : 0
                      }
                      value={config[key]}
                      onChange={(e) => field(key, Number(e.target.value))}
                    />
                  </label>
                ))}
              {
                <label>
                  {t('优化器')}
                  <select
                    className={input}
                    aria-label="Optimizer"
                    value={config.optimizer}
                    onChange={(e) => field('optimizer', e.target.value)}
                  >
                    <option>adamw</option>
                    <option>sgd</option>
                  </select>
                </label>
              }
              <label>
                {t('数据增强')}
                <select
                  className={input}
                  aria-label={t('数据增强')}
                  value={config.augment}
                  onChange={(e) => field('augment', e.target.value)}
                >
                  <option value="flips">{t('翻转')}</option>
                  <option value="none">{t('不增强')}</option>
                </select>
              </label>
            </div>
            {model && (
              <p className="mt-2 text-xs">
                {t('输入尺寸')} {model.contract.input_size} px · {model.contract.normalization} · {model.license}
              </p>
            )}
            {maxBatch < 128 && (
              <p className="text-xs">
                {t('每批样本上限')} · {maxBatch}
              </p>
            )}
          </details>
          <p className="text-xs text-ink-500">
            {model && <strong>{t('保存到')} {trainingLabel(kind, model.family, t)}。 </strong>}
            {t('训练生成独立版本，保留原权重。完成后可用测试集评估。')}
          </p>
          {problem && (selectedRevision || !query) && (
            <p role="status" className="text-ink-500">
              {t(problem)}
            </p>
          )}
          <Button
            disabled={busy || checking || !!problem}
            onClick={() =>
              void action(async () => {
                const row = await api.post<any>('/lifecycle/training', {
                  ...config,
                  device,
                  name,
                  model_id: activeId,
                  dataset_revision_id: selectedRevision,
                  base_version_id: activeMode === 'scratch' ? null : activeBase,
                  mode: activeMode,
                  preset_kind: usePackage ? kind : null,
                })
                // The creation response is already a real task. Render it
                // while the detail request picks up the latest worker status.
                setShown('/lifecycle/training/' + row.id)
                setRuns([row])
                navigate('/console/training/' + row.id)
              }, false)
            }
          >
            {busy ? <span role="status">{t('正在校验并提交…')}</span> : t(simple ? '提交微调任务' : '提交训练任务')}
          </Button>
        </fieldset>
      )}
      {!runId && !configuring && (
        <>
          <Card>
            <h3>{t('训练任务')}</h3>
            <div className="max-h-[65vh] overflow-auto">
              {!rows.length && !error && (
                <p className="py-5 text-sm text-ink-500">
                  {t(loaded && shown === source ? '还没有训练任务。先准备数据集，再新建训练。' : '加载中…')}
                </p>
              )}
              {rows.map((r: any) => (
                <div key={r.id} className="flex flex-wrap items-center gap-3 border-b border-sand-300 py-3 text-sm">
                  <Link className="min-w-0 flex-1 basis-64 break-words hover:text-pine-700" to={'/console/training/' + r.id}>
                    <strong translate="no">{modelLabel(r.kind || r.config?.task_kind || r.config?.lifecycle_kind, r, t)}</strong> · {r.config?.device === 'cuda' ? 'GPU' : 'CPU'} · {trainingState(r)} · 第 {r.epoch}/{r.total_epochs} 轮
                    <progress className="ml-3" value={r.progress || 0} max={1} />
                  </Link>
                  {evaluateRun(r)}
                </div>
              ))}
            </div>
          </Card>
          <Link className="inline-block text-sm text-pine-700" to="/console/data-center">
            {t('管理训练数据')} →
          </Link>
        </>
      )}
      {runId && !detail && !error && <p>{t(loaded && shown === source ? '未找到此训练任务' : '加载中…')}</p>}
      {detail ? (
        <Card className="space-y-3">
          <h3>
            <span translate="no">{modelLabel(detail.kind || detail.config.task_kind || detail.config.lifecycle_kind, detail, t)}</span> · {detail.config.device === 'cuda' ? 'GPU' : 'CPU'} · {trainingState(detail)}
          </h3>
          <p className="text-sm">
            {t(modes[detail.config.mode] || detail.config.mode)}
          </p>
          <div className="flex flex-wrap items-center gap-4">
            {evaluateRun(detail)}
            <Link className="text-sm text-pine-700" to={'/console/model-versions?' + new URLSearchParams({
              model_id: detail.model_id,
              kind: detail.config.task_kind || detail.config.lifecycle_kind || '',
            })}>
              {t('模型版本管理')}
            </Link>
          </div>
          <FineTuneReport run={detail} />
          <div className="flex gap-3">
            {['pause', 'resume', 'cancel']
              .filter((a) =>
                a === 'pause'
                  ? ['pending_queue', 'queued', 'running'].includes(detail.state)
                  : a === 'resume'
                    ? ['paused', 'failed'].includes(detail.state)
                    : ['pending_queue', 'queued', 'running', 'paused'].includes(detail.state),
              )
              .map((actionName) => (
                <Button
                  key={actionName}
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    if (actionName !== 'cancel' || window.confirm(t('确认取消本次训练？')))
                      void action(() => api.post('/lifecycle/training/' + detail.id + '/' + actionName, {}))
                  }}
                >
                  {t(actionName === 'pause' ? '暂停训练' : actionName === 'resume' ? '恢复训练' : '取消训练')}
                </Button>
              ))}
          </div>
          {detail.error ? (
            <p role="alert" className="text-coral-600">
              {detail.error}
            </p>
          ) : null}
          <details>
            <summary>{t('训练参数与追溯')}</summary>
            <pre className="max-h-64 overflow-auto text-xs">
              {JSON.stringify(
                { config: detail.config, metrics: detail.metrics, model_version_id: detail.model_version_id },
                null,
                2,
              )}
            </pre>
            <table className="w-full text-sm">
              <thead>
                <tr>
                  <th>Epoch</th>
                  <th>Steps</th>
                  <th>Loss</th>
                  <th>{t('验证指标')}</th>
                </tr>
              </thead>
              <tbody>
                {(detail.history || []).map((h: any) => (
                  <tr key={h.epoch}>
                    <td>{h.epoch}</td>
                    <td>{h.steps}</td>
                    <td>{h.train_loss?.toFixed(6)}</td>
                    <td>
                      <pre>{JSON.stringify(h.validation)}</pre>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <pre className="max-h-48 overflow-auto text-xs">{detail.logs}</pre>
          </details>
        </Card>
      ) : null}
    </div>
  )
}
