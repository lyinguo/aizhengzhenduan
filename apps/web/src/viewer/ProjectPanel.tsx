/** Real model launch controls shared by project and public-slide viewers. */
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Play, Package, RefreshCw } from 'lucide-react'
import { Button, Field, Select, Spinner } from '../components/ui'
import { classifierGrid, partitionLines, lungGrid, analysisBody, analysisIssue, analysisRegion, analysisStatus, canCancelAnalysis, isAnalysisBusy, savedAnalysisRegion, requestedAnalysisVersion, analysisVersions } from './analysisRequest'
import { savedResultLabel } from './overlayGeometry'
import type { JobBrief, JobCreate, JobKindItem, JobResult, RoiRect, ViewerSlide } from './types'
import { clinicalTask, modelCategory, modelLabel } from '../lib/clinicalPresentation'
import { t, useI18n } from '../lib/i18n'

interface ProjectPanelProps {
  kinds: JobKindItem[]
  defaultKind: string
  thumbnailUrl?: string
  roi: RoiRect | null
  slide: ViewerSlide
  creating: boolean
  pendingJob: JobBrief | null
  onCreateJob: (body: JobCreate) => void
  onExportJob: () => void
  exporting: boolean
  canExport: boolean
  showManagement?: boolean
  exportOnly?: boolean
  result?: JobResult | null
  error?: string | null
  onUseSavedRegion?: (region: RoiRect) => void
  onRefreshModels?: () => void
  refreshingModels?: boolean
  onCancelJob?: () => void
  cancellingJob?: boolean
  checkingJob?: boolean
  requestedVersion?: string
  onChooseVersion?: (kind: string, id: string) => void
}

export default function ProjectPanel({ kinds, defaultKind, thumbnailUrl, roi, slide, creating, pendingJob, onCreateJob,
  onExportJob, exporting, canExport, showManagement = false, exportOnly = false, result = null, error, onUseSavedRegion, onRefreshModels, refreshingModels = false, onCancelJob, cancellingJob = false, checkingJob = false, requestedVersion, onChooseVersion }: ProjectPanelProps) {
  useI18n()
  const kind = defaultKind
  const [scope, setScope] = useState<'whole_slide' | 'rect'>('whole_slide')
  useEffect(() => { setScope(roi ? 'rect' : 'whole_slide') }, [roi])
  const current = kinds.find(item => item.kind === kind)
  const { defaultVersion, alternatives } = analysisVersions(current)
  const [choice, setChoice] = useState<{kind: string; id: string} | null>(null)
  useEffect(() => { setChoice(null) }, [kind, requestedVersion])
  const groups = kinds.filter(item => modelCategory(item.kind) === modelCategory(kind))
    .sort((a,b) => Number(a.kind !== modelCategory(kind)) - Number(b.kind !== modelCategory(kind)))
    .map(item => {
      const { defaultVersion, alternatives } = analysisVersions(item)
      const versions = defaultVersion ? [defaultVersion, ...alternatives] : alternatives
      return { kind: item.kind, versions, defaultVersion }
    }).filter(group => group.versions.length)
  const multiple = groups.length > 1 || alternatives.length > 0 || groups.some(group => group.kind !== kind)
  const actual = pendingJob?.model_version_id
  const requested = choice?.kind === kind ? choice.id : requestedVersion || requestedAnalysisVersion(current, actual || undefined)
  const version = requestedAnalysisVersion(current, requested)
  const unavailable = Boolean(requested && !version)
  const selected = alternatives.find(v => v.model_version_id === version) || defaultVersion
  const environment = selected?.environment || current?.model_environment || 'production'
  const choose = (id: string) => {
    const target = groups.find(group => group.versions.some(v => v.model_version_id === id))
    if (onChooseVersion) onChooseVersion(target?.kind || kind, id)
    else setChoice({kind, id})
  }
  const differentResult = result?.kind === kind && result.model_version_id && selected && result.model_version_id !== selected.model_version_id
  const streaming = scope==='whole_slide' && current?.supports_whole_slide_streaming
  const gpu = Boolean((streaming ? current?.streaming_devices : current?.available_devices)?.includes('cuda'))
  const region = analysisRegion(scope, roi, slide)
  const tileControl = kind === 'lung_segmentation' && streaming
  const [tileEdge, setTileEdge] = useState<string | null>(null)
  const [dynamic, setDynamic] = useState<boolean | null>(null)
  const savedPlan = result?.kind === kind ? result.summary?.streaming : undefined
  const runningPlan = pendingJob?.kind === kind && isAnalysisBusy(pendingJob) ? pendingJob.input?.streaming_plan : null
  const reference = runningPlan || savedPlan
  const recommended = lungGrid(slide)!.recommended
  const adaptive = runningPlan ? !!runningPlan.feature_mode : dynamic ?? !!savedPlan?.feature_mode
  const edge = runningPlan?.chunk_size ?? tileEdge ?? reference?.chunk_size ?? recommended
  const grid = tileControl ? lungGrid(slide, Number(edge), adaptive) : null
  const partitioned = scope === 'whole_slide' && (kind === 'tissue_semantic' || kind === 'tumor_heatmap')
  const layout = classifierGrid(slide, selected?.patch_size_level0)
  const [customCount, setCustomCount] = useState<string | null>(null)
  useEffect(() => { setCustomCount(null) }, [kind, slide.id, selected?.model_version_id, result?.job_id])
  const savedCount = !differentResult && result?.kind === kind ? result.summary?.partition_count : undefined
  const live = pendingJob?.kind === kind && isAnalysisBusy(pendingJob)
  const countText = live ? pendingJob.input?.params?.partition_count ?? layout.recommended
    : customCount ?? savedCount ?? layout.recommended
  const count = Number(countText)
  const invalid = partitioned && (!Number.isInteger(count) || count < 1 || count > layout.maximum)
  const issue = invalid ? '请输入范围内的整数分片数量' : tileControl && !grid ? '分片边长须在 512 到 3072 像素之间，且为 16 的倍数'
    : analysisIssue(current, region, slide, scope)
  const wholeSlideBlocked = scope === 'whole_slide' && Boolean(current && issue)
  const busy = creating || checkingJob || refreshingModels || isAnalysisBusy(pendingJob)
  const rawStatus = checkingJob ? '正在查找运行中的任务' : analysisStatus(pendingJob, kind, result, creating)
  const status = error ? '识别请求异常' : result?.kind === kind && ['已有保存结果','识别完成'].includes(rawStatus) ? savedResultLabel(result,slide) : rawStatus
  const saved = savedAnalysisRegion(result?.kind === kind ? result : null, slide)
  const sameRegion = Boolean(region && saved && ['x', 'y', 'width', 'height'].every(key => region[key as keyof RoiRect] === saved[key as keyof RoiRect]))
  const progress = pendingJob?.state !== 'canceled' && pendingJob?.total_units ? Math.min(100, Math.floor((pendingJob.done_units || 0) / pendingJob.total_units * 100)) : null
  const disk = pendingJob?.state === 'waiting_resources' ? pendingJob.storage_status : null
  const gib = (value: number) => value > 0 && value < 0.1 * 1024 ** 3 ? '<0.1 GiB' : `${(value / 1024 ** 3).toFixed(1)} GiB`
  const usable = disk ? Math.max(0, disk.free_bytes - disk.safety_reserve_bytes - disk.reserved_remaining_bytes) : 0
  const waitingDisk = pendingJob?.state === 'waiting_resources'
  if (exportOnly) {
    const raw = Boolean(result?.summary?.streaming)
    const label = t(raw ? '导出完整整片结果（TIFF）' : '导出分析结果（ZIP）')
    return <div className="space-y-2">
      <Button size="sm" variant="secondary" className="w-full" onClick={onExportJob} loading={exporting}
        disabled={!canExport} icon={<Package className="h-3.5 w-3.5" />}>{label}</Button>
      <p className="text-[11px] leading-relaxed text-ink-500">{t(result?.summary?.streaming?.feature_downsample > 1
        ? '完整 TIFF 按原图尺寸保存，来自下采样特征，细小结构可能丢失。'
        : raw ? '完整 TIFF 包含所有原分辨率预测像素，由浏览器直接下载；预览图仅供快速查看。'
        : kind === 'nuclei_segmentation' ? '包含细胞核标注和统计数据，不含原始切片。' : '包含分析摘要和统计数据，不含原始切片。')}</p>
    </div>
  }
  const number = (n: number) => n.toLocaleString('en-US')
  const startLabel = scope === 'whole_slide'
    ? result?.kind === kind ? '整片识别（优先复用）' : '开始整片识别'
    : result?.kind === kind ? '识别（优先复用）' : '开始识别'
  const submit = (reuse = true) => {
    if (busy || issue || unavailable || !region) return
    if (!reuse && !window.confirm(t('重新识别将新建任务，已有结果会保留。确认继续？'))) return
    onCreateJob({...analysisBody(kind, scope, region), reuse_existing:reuse, model_version_id:version || (multiple ? defaultVersion?.model_version_id : undefined),
      params:{model_environment:environment,whole_slide_streaming:scope==='whole_slide'&&Boolean(current?.supports_whole_slide_streaming),
        ...(partitioned && count !== layout.recommended ? {partition_count:count} : {}),
        ...(grid ? {lung_tile_size:grid.step,lung_adaptive:adaptive} : {})}})
  }
  return <section id="model-analysis-controls" aria-label={t('模型识别控制栏')} className="space-y-3 border-b border-sand-300 bg-pine-50/60 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold text-pine-700">{t('模型识别')}</h2>
      {!busy && current && <span className="text-xs text-ink-500">{t('本次设备')} · GPU</span>}
      <span role="status" aria-label={t('识别状态')} className="rounded-full border border-pine-600/30 bg-white px-3 py-1 text-xs text-pine-700">{t(status)}</span>
    </div>
    <div className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto]">
      <Field label={t('识别范围')}><Select aria-label={t('识别范围')} value={scope} disabled={busy} onChange={event => setScope(event.target.value as typeof scope)}>
        <option value="whole_slide">{t('整张切片（默认）')}</option><option value="rect" disabled={current?.supports_roi === false}>{t('当前 ROI（局部）')}</option>
      </Select></Field>
      <Field label={t('模型版本')}>
        <Select aria-label={t('模型版本')} value={unavailable ? 'unavailable' : version || defaultVersion?.model_version_id || ''}
          disabled={busy || (!multiple && !unavailable)} onChange={event => choose(event.target.value)}>
          {unavailable && <option value="unavailable" disabled>{t('所选版本不可用，请重新选择')}</option>}
          {!defaultVersion && <option value="">{t('当前配置模型（资源未核验）')}</option>}
          {groups.map(group => {
            const task = clinicalTask(group.kind, t)
            const options = group.versions.map(v => <option value={v.model_version_id} key={v.model_version_id}>
              {modelLabel(group.kind, v, t)}
            </option>)
            return groups.length > 1 ? <optgroup label={task} key={group.kind}>{options}</optgroup> : options
          })}
        </Select>
      </Field>
      <Button size="sm" variant="primary" onClick={() => submit()} loading={creating} disabled={busy || unavailable || Boolean(issue) || (scope === 'rect' && current?.supports_roi === false)}
        icon={result?.kind === kind ? <RefreshCw className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}>
        {t(creating ? '正在提交' : checkingJob ? '正在查询任务' : pendingJob?.state === 'cancel_requested' ? '取消中' : waitingDisk ? '等待磁盘空间' : isAnalysisBusy(pendingJob) ? '任务处理中' : wholeSlideBlocked ? '整片暂不可运行' : !result && (pendingJob?.lease_expired || pendingJob?.state === 'canceled') ? '重新识别' : startLabel)}
      </Button>
    </div>
    {partitioned && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-sand-300 bg-white px-3 py-2 text-xs text-ink-600">
      <label className="flex items-center gap-2 font-medium text-pine-700">
        {t('整片分片数量')}
        <input aria-label={t('整片分片数量')} aria-invalid={invalid} type="number" min={1} max={layout.maximum} step={1}
          value={countText} disabled={busy} onChange={event=>setCustomCount(event.target.value)}
          className="w-24 rounded-md border border-sand-300 px-2 py-1.5" />
        {t('片')}
      </label>
      <button type="button" className="text-pine-700 underline" disabled={busy}
        onClick={()=>setCustomCount(String(layout.recommended))}>{t('使用推荐值')} · {number(layout.recommended)} {t('片')}</button>
      <span className={invalid ? 'text-coral-600' : 'text-ink-500'}>1 – {number(layout.maximum)} {t('片')}</span>
      {!invalid && count <= 4096 && <details className="text-pine-700">
        <summary className="cursor-pointer">{t('分片预览')}</summary>
        <svg role="img" aria-label={t('分片预览')} className="mt-2 max-h-36 w-52 rounded border border-sand-300"
          viewBox={`0 0 ${slide.width} ${slide.height}`}>
          {thumbnailUrl && <image href={thumbnailUrl} width={slide.width} height={slide.height} preserveAspectRatio="none" />}
          <path d={partitionLines(layout,count)} fill="none" stroke="currentColor" strokeWidth={1} vectorEffect="non-scaling-stroke"/>
        </svg>
      </details>}
      {!invalid && count < layout.recommended && <p className="w-full">{t('大分片会分批读取，模型识别尺度不变。')}</p>}
    </div>}
    {tileControl && <details className="rounded-lg border border-sand-300 bg-white px-3 py-2 text-xs text-ink-600">
      <summary className="cursor-pointer font-medium text-pine-700">
        {t('整片分片')}{grid && grid.step !== recommended && <> {grid.step} px</>} · {t('推荐边长')} {recommended} px
        {grid && <> · {grid.cols} × {grid.rows} = {number(grid.count)} {t('块')} · {grid.scale > 1 ? t('特征下采样') + ' ' + grid.scale + '×' : t('原精度')}</>}
      </summary>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        {grid && <div className="relative w-36 shrink-0 overflow-hidden rounded border border-sand-300 bg-sand-100"
          style={{aspectRatio: slide.width / slide.height, width: Math.min(160, 140 * slide.width / slide.height)}} role="img" aria-label={t('分片预览')}>
          {thumbnailUrl && <img loading="lazy" src={thumbnailUrl} alt="" className="absolute inset-0 h-full w-full" />}
          <div className="absolute inset-0" style={{backgroundSize: (grid.step * 100 / slide.width) + '% ' + (grid.step * 100 / slide.height) + '%',
            backgroundImage:'linear-gradient(to right, #2946ce88 1px, transparent 1px),linear-gradient(to bottom, #2946ce88 1px, transparent 1px)'}} />
        </div>}
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2">{t('分片边长')}
              <input aria-label={t('分片边长')} type="number" min={512} max={3072} step={16} value={edge}
                className="w-24 rounded-md border border-sand-300 px-2 py-1.5" disabled={busy}
                onChange={event => setTileEdge(event.target.value)} /> px
            </label>
            <button type="button" className="text-pine-700 underline" disabled={busy} onClick={()=>setTileEdge(String(recommended))}>{t('使用推荐值')}</button>
          </div>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={adaptive} disabled={busy} onChange={event=>setDynamic(event.target.checked)} />
            {t('动态特征下采样（实验性预览）')}
          </label>
          {grid && <p aria-live="polite">{t('模型窗口')} {grid.window} × {grid.window} px · {t('步长')} {96 * grid.scale} px</p>}
        </div>
      </div>
    </details>}
    {grid && grid.scale > 1 && savedPlan?.feature_downsample !== grid.scale && <p className="text-xs text-coral-600">{t('下采样可能遗漏细小结构，建议用原精度复核。')}</p>}
    {savedPlan?.feature_downsample > 1 && <p className="text-xs text-coral-600">{t('当前保存结果使用特征下采样')} {savedPlan.feature_downsample}× · {t('下采样可能遗漏细小结构，建议用原精度复核。')}</p>}
    {unavailable ? (
      <p role="alert" className="text-xs text-coral-600">{t('所选版本不可用，请重新选择')}</p>
    ) : differentResult ? (
      <p role="status" className="text-xs text-pine-700">{t('当前显示的是其他版本的历史结果，请点击识别查看所选版本。')}</p>
    ) : selected?.environment === 'portal_demo' ? (
      <p className="text-xs text-pine-700">{t('本次试用门户版本，不更改正式分析默认模型。')}</p>
    ) : multiple ? (
      <p className="text-xs text-ink-500">{t('选择仅用于本次识别，不更改默认模型或历史结果。')}</p>
    ) : defaultVersion ? <p className="text-xs text-ink-500">{t('当前仅有一个可用于切片识别的版本。')}</p> : null}
    {scope === 'whole_slide' && !issue && kinds.some(item => item.kind === 'nuclei_segmentation' && item.supports_whole_slide_streaming) && ['nuclei_segmentation', 'tissue_semantic', 'tumor_heatmap'].includes(kind) ? <p className="text-xs text-ink-500">{t('后台自动分块，空闲 GPU 可协同处理大切片。')}</p> : null}
    <details className="text-xs text-ink-500"><summary className="cursor-pointer font-medium text-pine-700">{t('更多设置与模型信息')}</summary>
    <div className="mt-3 flex flex-wrap items-end gap-2 text-xs">
      {selected && <span>{t('所选权重')} · {modelLabel(kind, selected, t)}</span>}
      {result && <Button size="sm" variant="secondary" disabled={busy || unavailable || Boolean(issue)}
        onClick={() => submit(false)}>{t('强制重新识别')}</Button>}
      <Button size="sm" variant="secondary" disabled={busy||!onRefreshModels} loading={refreshingModels} onClick={onRefreshModels}>{t('刷新可用版本')}</Button>
      {saved && onUseSavedRegion ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => { setScope('rect'); onUseSavedRegion(saved) }}>{t('沿用上次范围')}</Button> : null}
      <span>{t('本次范围')}：{region ? `${region.width} × ${region.height} px · ${number(region.width * region.height)} px` : t('尚未框选')}</span>
      {current?.supports_whole_slide_streaming && scope === 'whole_slide' ? <span>{t('整片分块识别（后台）')}</span> : current?.max_region_pixels ? <span>{t('单次上限')}：{number(current.max_region_pixels)} px</span> : null}
    </div>
    {current?.supports_whole_slide_streaming && scope === 'whole_slide' ? <p className="text-xs text-ink-500">{t(kind==='lung_segmentation' ? grid && grid.scale > 1 ? '输入保持原图，模型提取特征后缩小特征图，输出按原图坐标拼接。' : '按原分辨率分块识别并拼接整片掩码，适用于肺腺癌组织。' : kind==='nuclei_segmentation' ? '全片统计细胞核，放大查看局部轮廓。可离开页面，在任务中心查看进度或取消。' : kind==='fine_tissue' ? '自动识别整张切片的所有图块并拼接分类图层，无需手动框选。完成后自动加载新结果，视野保持不变；关闭页面不会中断任务。' : '按原始分辨率分块识别，输出完整 TIFF。可离开页面，在任务中心查看进度或取消。')}</p> : null}
    {showManagement && <details className="text-xs text-ink-500"><summary className="cursor-pointer font-medium text-pine-700">{t('如何切换自己训练的模型？')}</summary>
      <p className="mt-2">{t(['virtual_shg','virtual_her2','nuclei_segmentation'].includes(kind)
        ? '该功能的微调版本目前只支持门户预览，切片分析使用预置权重。'
        : '微调版本通过评估并上架后，可在“模型版本”中切换。')}</p>
      <p className="mt-1">{t('切换后点击识别才会生成新结果。')}</p>
      <p className="mt-1">{t('当前模型环境')}：{t(environment === 'portal_demo' ? '门户演示' : '正式部署')}。{t('已安装权重可直接识别，无需先训练。')}</p>
      <div className="mt-2 flex flex-wrap gap-3 text-pine-700 underline">
        <Link to={'/console/catalog?kind='+encodeURIComponent(kind)} target="_blank" rel="noreferrer">{t('本类模型与训练能力')}</Link>
        <Link to={'/console/training?kind='+encodeURIComponent(kind)} target="_blank" rel="noreferrer">{t('训练本类模型')}</Link>
        <Link to={'/console/releases?kind='+encodeURIComponent(kind)+'&environment='+(current?.model_environment||'production')} target="_blank" rel="noreferrer">{t('评估通过后上架')}</Link>
      </div>
    </details>}
    {current?.scope_note ? <p className="text-[11px] leading-relaxed text-ink-500">{t(current.scope_note)}</p> : null}
    {saved ? <p className="text-xs text-pine-700">{t('当前显示的保存结果')}：X {saved.x} · Y {saved.y} · {saved.width} × {saved.height} px · {t('覆盖全片')} {(saved.width * saved.height / (slide.width * slide.height) * 100).toFixed(4)}%。{t('未分析区域保留原图，不代表阴性或漏检。')}{!sameRegion && roi ? ' ' + t('当前框选区域与保存结果不同，需点击开始或重新识别。') : ''}</p> : null}
    </details>
    {issue && !isAnalysisBusy(pendingJob) ? <p role="status" className="text-xs text-coral-600">{t(issue)}</p> : null}
    {error ? <p role="alert" className="rounded-lg border border-coral-600/30 bg-white p-2 text-xs text-coral-600">{t(error)}</p> : null}
    {!result && !pendingJob && !checkingJob ? <p className="text-xs text-pine-700">{t('本片尚无保存结果，点击开始识别后运行。')}</p> : null}
    {!busy && current && !gpu && <p role="status" className="text-xs text-ink-500">{t('GPU 暂未上线，提交后将排队等待。')}</p>}
    {pendingJob ? <div aria-label={t('当前任务进度')} className="rounded-lg border border-sand-300 bg-white p-2 text-xs">
      {pendingJob.state === 'cancel_requested' ? <p role="status" className="mb-2 text-amber-700">{t('已收到取消请求，后台正在结束任务。')}</p>
        : pendingJob.lease_expired ? <p role="status" className="mb-2 text-amber-700">{t('旧任务长时间未响应。重新识别将创建新任务，保留原记录。')}</p>
        : !waitingDisk && isAnalysisBusy(pendingJob) ? <p className="mb-2 text-pine-700">{t('此模型在后台处理，可切换其他模型继续识别。')}</p> : null}
      <div className="flex flex-wrap justify-between gap-2"><span>{modelLabel(pendingJob.kind, pendingJob.model_identity || alternatives.find(v => v.model_version_id === pendingJob.model_version_id), t)}</span><span>{t(analysisStatus(pendingJob, pendingJob.kind, null, false))}{progress !== null ? ` · ${progress}% (${pendingJob.done_units || 0}/${pendingJob.total_units})` : ''}</span></div>
      {progress !== null ? <div role="progressbar" aria-label={t('识别进度')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} className="mt-2 h-1.5 overflow-hidden rounded-full bg-sand-200"><div className="h-full bg-pine-600 transition-all" style={{width: `${progress}%`}} /></div> : null}
      {waitingDisk ? <div role="status" aria-label={t('磁盘空间账目')} className="mt-2 space-y-2 text-ink-600">
        {disk && disk.shortfall_bytes > 0 ? <>
          <p className="font-medium text-amber-700">{t('可用空间')} {gib(usable)} · {t('预计需要')} {gib(disk.requested_bytes)} · {t('还差约')} {gib(disk.shortfall_bytes)}</p>
          <p>{t(disk.free_bytes < disk.requested_bytes + disk.safety_reserve_bytes
            ? '扣除安全保留后，磁盘空间不足。请释放空间或扩容，空间满足后自动开始。'
            : '其他任务正在预留磁盘空间，空间满足后自动开始。')}</p>
          <details>
            <summary className="cursor-pointer text-pine-700">{t('空间明细')}</summary>
            <dl className="mt-1 space-y-1">
              {(['当前空闲磁盘','安全保留空间','其他任务剩余预留'] as const).map((label,index) => <div className="flex justify-between" key={label}><dt>{t(label)}</dt><dd>{gib([disk.free_bytes,disk.safety_reserve_bytes,disk.reserved_remaining_bytes][index])}</dd></div>)}
            </dl>
            {disk.blocking_jobs.map((job,index) => (
              <p key={job.job_id || index}>
                {t(kinds.find(item => item.kind === job.kind)?.label || job.kind)} · {t(
                  job.state === 'running' ? '识别中' : job.state === 'cancel_requested' ? '取消中' : '排队中'
                )}
                {job.total_units > 0 && job.state === 'running' ? ` ${Math.floor(job.done_units / job.total_units * 100)}%` : null}
              </p>
            ))}
          </details>
        </> : <p>{t(disk ? '空间已满足，等待调度。' : '正在核对磁盘空间，无需重复提交。')}</p>}
      </div> : isAnalysisBusy(pendingJob) && pendingJob.state !== 'cancel_requested' ? (
        <Spinner label={t(pendingJob.state === 'queued' && pendingJob.requested_device === 'cuda'
          ? '正在等待可用 GPU，空闲后自动开始，可离开本页。' : '正在处理，请勿重复提交；可继续浏览切片。')} />
      ) : null}
      {canCancelAnalysis(pendingJob) && onCancelJob ? <Button size="sm" variant="secondary" onClick={onCancelJob} loading={cancellingJob}>{t('取消当前任务')}</Button> : null}
      {pendingJob.error_message ? <p role="alert" className="mt-2 text-coral-600">{t(pendingJob.error_message)}</p> : null}
      {busy && result ? <p className="mt-2 text-ink-500">{t('正在显示旧结果；新任务完成后才会替换。')}</p> : null}
    </div> : null}
  </section>
}
