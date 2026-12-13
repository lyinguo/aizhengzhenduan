import { trainingChoices } from '../../lib/trainingData'
import { analysisName } from '../../lib/clinicalPresentation'
import { datasetValidationMessage } from '../../lib/datasetInput'
import FineTuneReport from '../../components/console/FineTuneReport'
import { lifecycleState } from '../../lib/lifecycleState'
import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../../lib/api'
import { Button, Card, ErrorNotice, SectionTitle } from '../../components/ui'
import { t, useI18n } from '../../lib/i18n'
const input = 'w-full rounded-lg border border-sand-300 bg-white p-2 text-sm'
const phaseNames: Record<string, string> = {
  pending_queue: '队列暂不可用，等待自动重试',
  cpu_busy: '等待 CPU 空闲',
  memory_busy: '等待可用内存',
  gpu_busy: '等待可用显存',
  worker_busy: '等待前序任务完成',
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
    [datasets, setDatasets] = useState<any[]>([]),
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
  }, [requestedKind, requestedModel, requestedRevision])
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
  const load = async () => setRuns((await api.get<any>('/lifecycle/training')).items)
  const [loaded, setLoaded] = useState(false)
  const [newRun, setNewRun] = useState(false)
  const configuring =
    !runId &&
    (newRun ||
      !!search.get('kind') ||
      !!requestedModel ||
      !!requestedRevision ||
      location.pathname.endsWith('/new'))
  useEffect(() => {
    void load()
      .catch(setError)
      .finally(() => setLoaded(true))
  }, [runId])
  const active = runs.some((r) => ['queued', 'running', 'pending_queue'].includes(r.state))
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(
      () =>
        void load().catch((e) => {
          setError(e)
          setRuns((prev) => [...prev])
        }),
      3000,
    )
    return () => clearTimeout(timer)
  }, [runs, active])
  useEffect(() => {
    if (!configuring) return
    let live = true
    void Promise.all([
      api.get<any>('/lifecycle/catalog'),
      api.get<any>('/lifecycle/datasets'),
      api.get<any>('/lifecycle/training-options'),
    ])
      .then(([a, b, c]) => {
        if (!live) return
        setModels(a.items)
        setDatasets(b.items)
        setConfig((old: any) => ({ ...old, device: c.devices.cuda?.available ? 'cuda' : 'cpu' }))
        setDevices(c.devices)
        setPresets(c.presets)
      })
      .catch((e) => {
        if (live) setError(e)
      })
    return () => {
      live = false
    }
  }, [configuring])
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
  const preset = presets.find((p) => p.kind === kind)
  const simple = !!preset && !advanced && (!modelId || modelId === preset.model_id)
  const activeId = simple ? preset.model_id : modelId
  const model = models.find((m) => m.id === activeId),
    detail = runs.find((r) => r.id === runId)
  const trainable = models.filter(
    (m) => m.kind === (kind === 'tumor_heatmap' ? 'tissue_semantic' : kind) && m.contract.training_modes.length,
  )
  const maxBatch = model?.contract.max_batch_size || 128
  const allowed: string[] = (model?.contract.training_modes || []).filter(
    (m: string) => !simple || m !== 'scratch',
  )
  const activeMode = allowed.includes(mode) ? mode : allowed.find((m) => m !== 'scratch') || allowed[0] || ''

  const classes = Array.from(new Set([...presets.map((p) => p.kind), ...models.map((m) => m.kind)]))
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
  const { matching: revisions, alternatives, drafts } = trainingChoices(datasets, models, presets, kind, model)
  const validRevision = revisions.some((r) => r.id === revisionId)
  const alternative = alternatives.find((r) => r.id === revisionId)
  const draft = drafts.find((r) => r.id === revisionId)?.dataset
  const [draftIssue, setDraftIssue] = useState('')
  useEffect(() => setDraftIssue(''), [revisionId, activeId])
  const [saving, setSaving] = useState(false)
  const draftVersion = draft?.source_info?.draft_version || 'v1'
  const canSave =
    draft &&
    draft.item_count > 0 &&
    !draft.revisions.length &&
    model &&
    activeMode &&
    draft.validation?.state !== 'invalid' &&
    !draft.validation?.contains_wsi
  const saveDraft = async () => {
    if (!canSave || saving) return
    setSaving(true)
    setDraftIssue('')
    try {
      const r = await api.post<any>('/lifecycle/datasets/' + draft.id + '/revisions', {
        version: draftVersion,
        preprocess: {
          input_size: model.contract.input_size,
          normalization: model.contract.normalization,
          patch_size: 0,
          augment: 'flips',
          label_mapping: {},
        },
      })
      setDatasets((prev) =>
        prev.map((d) =>
          d.id === draft.id
            ? { ...d, state: 'ready', validation: r.validation, revisions: [r, ...d.revisions] }
            : d,
        ),
      )
      setRevisionId(r.id)
    } catch (err: any) {
      const issue = err.details?.validation?.errors?.[0]
      setDraftIssue(
        issue ? issue.reason || datasetValidationMessage(issue.code) : err.message || '保存失败，请重试',
      )
    } finally {
      setSaving(false)
    }
  }
  const switchForData = () => {
    if (!alternative) return
    setKind(alternative.kind)
    setAdvanced(!alternative.simple)
    setModelId(alternative.target.id)
    setBaseId(alternative.baseId)
    setMode('head')
    setError(null)
  }
  const bases = models
    .filter((m) => m.kind === model?.kind && m.adapter === model?.adapter)
    .flatMap((m) =>
      m.versions
        .filter(
          (v: any) =>
            v.weights_state === 'verified-local' &&
            v.status !== 'archived' &&
            (!preset ||
              v.source === 'trained' ||
              !['hovernext', 'bci_generator', 'shg_generator'].includes(model?.adapter)),
        )
        .map((v: any) => ({ ...v, model_name: m.name })),
    )
  const activeBase = simple ? preset.version_id : bases.some((v) => v.id === baseId) ? baseId : ''
  const problem =
    alternative || draft
      ? '请完成数据集选择'
      : !model
        ? '请选择可训练的模型'
        : !activeMode
          ? '当前模型不支持微调'
          : !validRevision
            ? '请选择匹配的数据版本'
            : activeMode !== 'scratch' && !activeBase
              ? '请选择基础权重版本'
              : !devices[device]?.available
                ? '请选择可用的训练设备'
                : !name.trim()
                  ? '请填写训练任务名称'
                  : config.batch_size > maxBatch
                    ? '每批样本数超过上限'
                    : ''
  const switchMode = (value: boolean) => {
    setAdvanced(value)
    setModelId(value ? activeId || '' : '')
    setMode('head')
    setBaseId(value ? activeBase || '' : '')
    if (!value && !preset) {
      setKind('tissue_semantic')
      setRevisionId('')
    }
  }
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle title={t(runId ? '训练详情' : configuring ? '新建训练' : '模型训练')} />
        {runId || configuring ? (
          <Link className="text-sm text-pine-700" onClick={() => setNewRun(false)} to="/console/training">
            ‹ {t('全部训练任务')}
          </Link>
        ) : (
          <Button onClick={() => setNewRun(true)}>{t('新建训练')}</Button>
        )}
      </div>
      {error ? <ErrorNotice error={error} /> : null}
      {configuring && !models.length && !error && <p>{t('正在读取模型和数据版本…')}</p>}
      {configuring && models.length > 0 && (
        <fieldset disabled={saving || busy} className="lamina-card min-w-0 space-y-4 p-5 text-sm">
          <h2 className="font-semibold">{t('选择训练模型')}</h2>
          {simple && (
            <>
              {' '}
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
                {presets.map((p) => (
                  <button
                    key={p.kind}
                    aria-pressed={simple && kind === p.kind}
                    className={
                      'rounded-lg border px-3 py-4 text-left text-sm ' +
                      (simple && kind === p.kind ? 'border-pine-600 bg-pine-50 text-pine-700' : 'border-sand-300')
                    }
                    onClick={() => {
                      if (kind === p.kind) return
                      setAdvanced(false)
                      setKind(p.kind)
                      setModelId('')
                      setBaseId('')
                      setRevisionId('')
                      setMode('head')
                    }}
                  >
                    <strong>{t(p.name)}</strong>
                    <span className="mt-1 block truncate text-xs" title={p.version}>
                      {t(p.version ? '预置权重' : '待加载')}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
          {simple && preset.error && (
            <p role="alert" className="text-coral-600">
              {preset.error}
            </p>
          )}
          {simple && model && (
            <p className="text-ink-500">
              {model.name} · {preset.version}
            </p>
          )}
          <button type="button" onClick={() => switchMode(simple)} className="text-pine-700 underline">
            {t(simple ? '选择其他模型或权重' : '返回五款预置模型')}
          </button>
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
                        {t(analysisName(k, k))}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('选择预置模型')}
                  <select
                    className={input}
                    aria-label={t('选择预置模型')}
                    value={modelId}
                    onChange={(e) => {
                      setModelId(e.target.value)
                      setBaseId('')
                      setMode('head')
                    }}
                  >
                    <option value="">请选择模型</option>
                    {trainable.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name.trim().split(/[\\/]/).pop()} · {m.adapter}
                        {trainable.filter((other) => other.name === m.name).length > 1
                          ? ' · ' + m.id.slice(0, 6)
                          : ''}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {!simple && (
              <label>
                {t('基础权重版本')}
                <select
                  className={input}
                  aria-label={t('基础权重版本')}
                  value={activeBase}
                  disabled={activeMode === 'scratch'}
                  onChange={(e) => setBaseId(e.target.value)}
                >
                  <option value="">请选择权重</option>
                  {bases.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.model_name} · {v.number || v.version}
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
                onChange={(e) => setMode(e.target.value)}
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
                value={validRevision || alternative || draft ? revisionId : ''}
                disabled={!revisions.length && !alternatives.length && !drafts.length}
                onChange={(e) => {
                  setRevisionId(e.target.value)
                  setDraftIssue('')
                }}
              >
                <option value="">
                  {t(
                    !revisions.length && !alternatives.length && !drafts.length
                      ? '暂无可选数据'
                      : '请选择数据集和版本',
                  )}
                </option>
                {revisions.length > 0 && (
                  <optgroup label={t('适用于当前模型')}>
                    {revisions.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.dataset_name} · {r.version}
                      </option>
                    ))}
                  </optgroup>
                )}
                {alternatives.length > 0 && (
                  <optgroup label={t('可切换模型使用')}>
                    {alternatives.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.dataset_name} · {r.version} · {t(analysisName(r.kind, r.kind))}
                      </option>
                    ))}
                  </optgroup>
                )}
                {drafts.length > 0 && (
                  <optgroup label={t('当前类别 · 需准备数据')}>
                    {drafts.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ·{' '}
                        {t(
                          !d.item_count
                            ? '待上传'
                            : d.revisions.length
                              ? '版本不匹配'
                              : d.validation?.state === 'invalid'
                                ? '校验未通过'
                                : '未保存版本',
                        )}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
          </div>
          {simple && kind === 'tumor_heatmap' && (
            <p className="text-xs">{t('肿瘤分析与组织分析共用分类器，使用含 tumor 标签的肿瘤分析数据版本。')}</p>
          )}
          {alternative ? (
            <div className="flex flex-wrap items-center gap-3 rounded-lg bg-sand-100 p-3">
              <span>
                {t('该版本适用于')}
                {t(analysisName(alternative.kind, alternative.kind))} · {alternative.target.name}
              </span>
              <Button size="sm" onClick={switchForData}>
                {t('切换模型并使用此版本')}
              </Button>
            </div>
          ) : draft ? (
            <div className="space-y-2 rounded-lg bg-sand-100 p-3">
              <p>
                {draft.name} · {draft.item_count} {t('个样本')} ·{' '}
                {t(
                  !draft.item_count
                    ? '请先上传样本'
                    : draft.revisions.length
                      ? '已有版本与当前模型不匹配，请检查类别、尺寸和归一化设置。'
                      : draft.validation?.contains_wsi
                        ? '请先提取标注图块'
                        : draft.validation?.state === 'invalid'
                          ? '请修正校验问题'
                          : '尚未保存训练版本',
                )}
              </p>
              {draftIssue && (
                <p role="alert" className="text-coral-600">
                  {t(draftIssue)}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-3">
                {canSave && (
                  <Button size="sm" loading={saving} onClick={() => void saveDraft()}>
                    {t('校验并保存版本')} {draftVersion}
                  </Button>
                )}
                <Link className="text-pine-700 underline" to={'/console/data-center/' + draft.id}>
                  {t(draft.item_count ? '查看数据集' : '上传样本')}
                </Link>
              </div>
            </div>
          ) : !revisions.length && model ? (
            <p className="text-sm">
              {t('当前模型没有可用的数据版本。')}
              {alternatives.length > 0 && t('可在上方选择其他数据集并切换模型。')}{' '}
              <Link
                className="text-pine-700 underline"
                to={'/console/data-center?new=1&kind=' + encodeURIComponent(kind)}
              >
                {t('新建匹配数据集')}
              </Link>
            </p>
          ) : null}
          {!trainable.length && (
            <Link className="block text-pine-700" to={'/console/catalog?kind=' + encodeURIComponent(kind)}>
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
                placeholder={t('例如：组织分析第一轮')}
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
          {problem && !draft && !alternative && (
            <p role="status" className="text-ink-500">
              {t(problem)}
            </p>
          )}
          <Button
            disabled={busy || saving || !!problem}
            onClick={() =>
              void action(async () => {
                const row = await api.post<any>('/lifecycle/training', {
                  ...config,
                  device,
                  name,
                  model_id: activeId,
                  dataset_revision_id: revisionId,
                  base_version_id: activeMode === 'scratch' ? null : activeBase,
                  mode: activeMode,
                  preset_kind: simple ? kind : null,
                })
                setNewRun(false)
                navigate('/console/training/' + row.id)
              })
            }
          >
            {t(simple ? '提交微调任务' : '提交训练任务')}
          </Button>
        </fieldset>
      )}
      {!runId && !configuring && (
        <>
          <Card>
            <h3>{t('训练任务')}</h3>
            <div className="max-h-[65vh] overflow-auto">
              {!runs.length && (
                <p className="py-5 text-sm text-ink-500">
                  {t(loaded ? '还没有训练任务。先准备数据集，再新建训练。' : '加载中…')}
                </p>
              )}
              {runs.map((r) => (
                <Link
                  className="block w-full border-b border-sand-300 p-3 text-left text-sm"
                  key={r.id}
                  to={'/console/training/' + r.id}
                >
                  {r.config?.version_number && <strong>{r.config.version_number} · </strong>}
                  {r.name} · {r.config?.device === 'cuda' ? 'GPU' : 'CPU'} · {trainingState(r)} · 第 {r.epoch}/{r.total_epochs} 轮
                  <progress className="ml-3" value={r.progress || 0} max={1} />
                </Link>
              ))}
            </div>
          </Card>
          <Link className="inline-block text-sm text-pine-700" to="/console/data-center">
            {t('管理训练数据')} →
          </Link>
        </>
      )}
      {runId && !detail && <p>{t(loaded ? '未找到此训练任务' : '加载中…')}</p>}
      {detail ? (
        <Card className="space-y-3">
          <h3>
            {detail.name} · {detail.config.device === 'cuda' ? 'GPU' : 'CPU'} · {trainingState(detail)}
          </h3>
          <p className="text-sm">
            {t(
              presets.find((p) => p.kind === detail.config.task_kind)?.name ||
                detail.config.adapter ||
                detail.phase,
            )}{' '}
            · {t(modes[detail.config.mode] || detail.config.mode)}
          </p>
          <Link className="text-sm text-pine-700" to={'/console/model-versions?model_id=' + detail.model_id}>
            {t('模型版本管理')}
          </Link>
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
          {detail.model_version_id ? (
            <Link
              className="inline-block rounded-xl bg-pine-600 px-4 py-2 text-sm text-white"
              to={
                '/console/evaluations?version=' +
                detail.model_version_id +
                '&dataset_revision_id=' +
                detail.config.dataset_revision_id
              }
            >
              {t('前往模型评估')}
            </Link>
          ) : null}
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
