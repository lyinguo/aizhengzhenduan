/** Real model launch controls shared by project and public-slide viewers. */
import { useEffect, useState } from 'react'
import { Play, Package, RefreshCw } from 'lucide-react'
import { Button, Field, Select, Spinner } from '../components/ui'
import { streamingGrid, shgOutput, sampledGrid, classifierGrid, partitionLines, lungGrid, analysisBody, analysisIssue, analysisRegion, analysisStatus, canCancelAnalysis, isAnalysisBusy, requestedAnalysisVersion, analysisVersions } from './analysisRequest'
import { savedResultCoverage, savedResultLabel } from './overlayGeometry'
import type { JobBrief, JobCreate, JobKindItem, JobResult, RoiRect, ViewerSlide } from './types'
import { clinicalTask, modelCategory, modelLabel, phasePercent, progressText } from '../lib/clinicalPresentation'
import { t, useI18n } from '../lib/i18n'

interface ProjectPanelProps {
  kinds: JobKindItem[]
  defaultKind: string
  thumbnailUrl?: string
  roi: RoiRect | null
  roiTool?: boolean
  onScopeChange?: (scope: 'whole_slide' | 'rect') => void
  slide: ViewerSlide
  creating: boolean
  pendingJob: JobBrief | null
  onCreateJob: (body: JobCreate) => void
  onExportJob: () => void
  exporting: boolean
  canExport: boolean
  exportOnly?: boolean
  result?: JobResult | null
  error?: string | null
  onUseSavedRegion?: (region: RoiRect) => void
  onViewResult?: () => void
  onCancelJob?: () => void
  cancellingJob?: boolean
  checkingJob?: boolean
  requestedVersion?: string
  onChooseVersion?: (kind: string, id: string) => void
}

export default function ProjectPanel({ kinds, defaultKind, thumbnailUrl, roi, roiTool, onScopeChange, slide, creating, pendingJob, onCreateJob,
  onExportJob, exporting, canExport, exportOnly = false, result = null, error, onUseSavedRegion, onViewResult, onCancelJob, cancellingJob = false, checkingJob = false, requestedVersion, onChooseVersion }: ProjectPanelProps) {
  useI18n()
  const kind = defaultKind
  // Saved result bounds never implicitly select the next job's input.
  const scope = roi || roiTool ? 'rect' : 'whole_slide'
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
  const region = analysisRegion(scope, roi, slide)
  const tiledRoi = scope === 'rect' && current?.supports_roi_streaming && !!region &&
    Boolean(analysisIssue({...current, supports_roi_streaming:false}, region, slide, scope))
  const gpu = Boolean((streaming || tiledRoi ? current?.streaming_devices : current?.available_devices)?.includes('cuda'))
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
  const streamLayout = streaming && current ? streamingGrid(slide, current, grid?.step) : null
  const partitioned = scope === 'whole_slide' && (kind === 'tissue_semantic' || kind === 'tumor_heatmap' || !!streamLayout)
  const layout = streamLayout || classifierGrid(slide, selected?.patch_size_level0)
  const [customCount, setCustomCount] = useState<string | null>(null)
  const [preview, setPreview] = useState<'closed' | 'open' | 'failed'>('closed')
  const [nativeClassifier, setNativeClassifier] = useState(false)
  const classifier = kind === 'tissue_semantic' || kind === 'tumor_heatmap'
  const [wideField, setWideField] = useState<boolean | null>(null)
  const [fixedScale,setFixedScale] = useState<number>()
  useEffect(() => { setCustomCount(null); setFixedScale(undefined); setWideField(null); setNativeClassifier(false); setPreview('closed') }, [kind, slide.id, selected?.model_version_id, result?.job_id])
  const savedCount = !result?.summary?.overview && !differentResult && result?.kind === kind ? result.summary?.partition_count ?? savedPlan?.partition_count : undefined
  const live = pendingJob?.kind === kind && isAnalysisBusy(pendingJob)
  const usesImageTiles = ['virtual_shg', 'virtual_her2', 'lung_segmentation'].includes(kind)
  const plannedCount = usesImageTiles && !pendingJob?.input?.roi ? runningPlan?.chunks : undefined
  const countText = live ? pendingJob.input?.params?.partition_count ?? plannedCount ?? layout.recommended
    : customCount ?? (tileControl && tileEdge !== null ? undefined : savedCount) ?? layout.recommended
  const count = Number(countText)
  const maxCount = layout.maximum
  const invalid = partitioned && (!Number.isInteger(count) || count < 1 || count > maxCount)
  const savedScale = kind === 'virtual_shg' ? savedPlan?.downsample || 1 : 1
  const legacyShg = live && runningPlan?.inference_mode !== 'shg-direct-v1'
  const savedDirect = savedPlan?.inference_mode === 'shg-direct-v1'
  const shg = partitioned && kind === 'virtual_shg' && current && !invalid
    ? shgOutput(slide, current, count, live ? runningPlan?.downsample || 1
      : customCount === null && savedCount && savedDirect ? savedScale : fixedScale,legacyShg)
    : null
  const nativeStep = 'step' in layout ? layout.step : layout.block * layout.ds
  const savedSampled = !!result?.summary?.sampling && !differentResult && result.kind === kind
  const canSample = classifier && partitioned && !invalid && count < layout.recommended
  const sampled = canSample && (live ? pendingJob.input?.params?.partition_mode === 'sampled-grid-v1'
    : !nativeClassifier && (customCount !== null || savedSampled))
  const localGrid = sampled ? sampledGrid(slide, layout.ds, count, selected?.input_size) : null
  const nuclei = kind === 'nuclei_segmentation' && !!streamLayout
  const savedTiling = nuclei && !differentResult && result?.kind === kind ? result.summary?.tiling : undefined
  const savedWide = savedTiling?.feature_downsample === 2
  const largeNuclei = nuclei && !invalid && count < layout.recommended
  const useWide = largeNuclei && (live ? runningPlan?.feature_downsample === 2
    : wideField ?? (customCount === null && savedCount != null ? savedWide : true))
  const issue = invalid ? '请输入范围内的整数分片数量' : shg && !shg.fits ? '当前分片无法整块送入模型，请增加片数。' : tileControl && !grid ? '分片边长须在 512 到 3072 像素之间，且为 16 的倍数'
    : analysisIssue(current, region, slide, scope)
  const wholeSlideBlocked = scope === 'whole_slide' && Boolean(current && issue)
  const busy = creating || checkingJob || isAnalysisBusy(pendingJob)
  const rawStatus = checkingJob ? '正在查找运行中的任务' : analysisStatus(pendingJob, kind, result, creating)
  const status = error ? '识别请求异常' : result?.kind === kind && ['已有保存结果','识别完成'].includes(rawStatus) ? savedResultLabel(result,slide) : rawStatus
  const coverage = savedResultCoverage(result?.kind === kind ? result : null, slide)
  const saved = coverage?.bounds
  const sameRegion = Boolean(region && saved && ['x', 'y', 'width', 'height'].every(key => region[key as keyof RoiRect] === saved[key as keyof RoiRect]))
  const sameVersion = selected && result?.model_version_id === selected.model_version_id && !unavailable
  const samePlan = (!partitioned || (!result?.summary?.overview && sampled === savedSampled && count === (savedCount ?? layout.recommended)))
    && (!shg || shg.scale === savedScale)
    && (!nuclei || (Boolean(savedTiling) && useWide === savedWide))
    && (!grid || (grid.step === (savedPlan?.chunk_size ?? recommended) && adaptive === !!savedPlan?.feature_mode))
  const rerun = sameRegion && sameVersion && samePlan && result?.summary?.scope?.type !== 'polygon'
    && (scope === 'rect' || !coverage?.partial) && !pendingJob?.lease_expired
  const progress = pendingJob && pendingJob.state !== 'canceled' ? phasePercent(pendingJob) : null
  const disk = pendingJob?.state === 'waiting_resources' ? pendingJob.storage_status : null
  const gib = (value: number) => value > 0 && value < 0.1 * 1024 ** 3 ? '<0.1 GiB' : `${(value / 1024 ** 3).toFixed(1)} GiB`
  const usable = disk ? Math.max(0, disk.free_bytes - disk.safety_reserve_bytes - disk.reserved_remaining_bytes) : 0
  const waitingDisk = pendingJob?.state === 'waiting_resources'
  if (exportOnly) {
    const raw = Boolean(result?.summary?.streaming)
    const label = t(raw ? coverage?.partial ? '导出选区结果（TIFF）' : '导出完整整片结果（TIFF）' : '导出分析结果（ZIP）')
    return <div className="space-y-2">
      <Button size="sm" variant="secondary" className="w-full" onClick={onExportJob} loading={exporting}
        disabled={!canExport} icon={<Package className="h-3.5 w-3.5" />}>{label}</Button>
      <p className="text-[11px] leading-relaxed text-ink-500">{t(result?.summary?.overview ? '历史结果经过降采样，请用原尺度或 ROI 复核细节。' : result?.summary?.streaming?.feature_downsample > 1
        ? '完整 TIFF 按原图尺寸保存，来自下采样特征，细小结构可能丢失。'
        : savedScale > 1 ? 'TIFF 为下采样结果，覆盖全片，细节少于原尺度。'
        : raw ? '完整 TIFF 包含所有原分辨率预测像素，由浏览器直接下载；预览图仅供快速查看。'
        : kind === 'nuclei_segmentation' ? '包含细胞核标注和统计数据，不含原始切片。' : '包含分析摘要和统计数据，不含原始切片。')}</p>
    </div>
  }
  const number = (n: number) => n.toLocaleString('en-US')
  const startLabel = rerun ? '重新识别' : scope === 'whole_slide' ? '开始整片识别' : '开始识别'
  const submit = (reuse = true) => {
    if (busy || issue || unavailable || !region) return
    if (!reuse && !window.confirm(t('重新识别将新建任务，已有结果会保留。确认继续？'))) return
    onCreateJob({...analysisBody(kind, scope, region), reuse_existing:reuse, model_version_id:version || (multiple ? defaultVersion?.model_version_id : undefined),
      params:{model_environment:environment,whole_slide_streaming:scope==='whole_slide'&&Boolean(current?.supports_whole_slide_streaming),
        ...(sampled ? {partition_count:count, partition_mode:'sampled-grid-v1'} :
          partitioned && (shg || count !== layout.recommended) ? {partition_count:count} : {}),
        ...(useWide ? {nuclei_adaptive:true} : {}),
        ...(shg && shg.scale > 1 ? {shg_downsample:shg.scale} : {}),
        ...(grid ? {lung_tile_size:grid.step,lung_adaptive:adaptive} : {})}})
  }
  return <section id="model-analysis-controls" aria-label={t('模型识别控制栏')} className="space-y-3 border-b border-sand-300 bg-pine-50/60 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold text-pine-700">{t('模型识别')}</h2>
      {coverage && <div className="flex flex-wrap items-center gap-2 text-xs text-ink-600">
        <span>{coverage.partial && t('历史局部结果') + ' · '}{t('覆盖全片')} {coverage.partial ? (coverage.fraction * 100).toFixed(4) : '100'}%</span>
        {savedScale > 1 && <span>{t('已保存结果')} · {t('下采样')} {savedScale}×</span>}
        {savedDirect && result?.summary?.model?.forward_calls != null &&
          <span>{t('实际推理')} {result.summary.model.forward_calls} {t('次')}</span>}
        {usesImageTiles && !live && !coverage.partial && savedCount > 0 && savedPlan?.completed_chunks === savedPlan?.chunks && savedPlan?.chunks > 0 &&
          <span>{t('已保存结果')} · {savedCount}/{savedCount} {t('片')}</span>}
        {result?.summary?.model?.training_data?.demo_only && <span className="rounded bg-amber-50 px-2 py-1 text-amber-800">{t('演示权重')}</span>}
        {onViewResult && <button type="button" onClick={onViewResult} className="font-medium text-pine-700 underline">{t('查看结果')}</button>}
        {coverage.partial && !sameRegion && onUseSavedRegion && current?.supports_roi !== false && result?.summary?.scope?.type !== 'polygon' &&
          <button type="button" className="font-medium text-pine-700 underline" disabled={busy}
            onClick={() => onUseSavedRegion(coverage.bounds)}>{t('沿用上次范围')}</button>}
      </div>}
      <span role="status" aria-label={t('识别状态')} className="rounded-full border border-pine-600/30 bg-white px-3 py-1 text-xs text-pine-700">{t(status)}</span>
    </div>
    <div className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto]">
      <Field label={t(coverage?.partial && !roi ? '下次识别范围' : '识别范围')}><Select aria-label={t('识别范围')} value={scope} disabled={busy}
        onChange={event => onScopeChange?.(event.target.value === 'rect' ? 'rect' : 'whole_slide')}>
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
      <Button size="sm" variant="primary" onClick={() => submit(!rerun)} loading={creating} disabled={busy || unavailable || Boolean(issue) || (scope === 'rect' && current?.supports_roi === false)}
        icon={rerun ? <RefreshCw className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}>
        {t(creating ? '正在提交' : checkingJob ? '正在查询任务' : pendingJob?.state === 'cancel_requested' ? '取消中' : waitingDisk ? '等待磁盘空间' : isAnalysisBusy(pendingJob) ? '任务处理中' : wholeSlideBlocked ? '整片暂不可运行' : !result && (pendingJob?.lease_expired || pendingJob?.state === 'canceled') ? '重新识别' : startLabel)}
      </Button>
    </div>
    {partitioned && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-sand-300 bg-white px-3 py-2 text-xs text-ink-600">
      <label className="flex items-center gap-2 font-medium text-pine-700">
        {t('整片分片数量')}
        <input aria-label={t('整片分片数量')} aria-invalid={invalid} type="number" min={1} max={maxCount} step={1}
          value={countText} disabled={busy} onChange={event=>{ setCustomCount(event.target.value); setFixedScale(undefined); setNativeClassifier(false); setWideField(null); setPreview('open') }}
          className="w-24 rounded-md border border-sand-300 px-2 py-1.5" />
        {t('片')}
      </label>
      <button type="button" className="text-pine-700 underline" disabled={busy}
        onClick={()=>{ setCustomCount(String(layout.recommended)); setFixedScale(undefined); setNativeClassifier(false); setWideField(null); setDynamic(false) }}>{t('使用推荐值')} · {number(layout.recommended)} {t('片')}</button>
      <span className={invalid ? 'text-coral-600' : 'text-ink-500'}>1 – {number(maxCount)} {t('片')}</span>
      {canSample && !live && <label className="flex items-center gap-2">
        {t('识别方式')}
        <select aria-label={t('识别方式')} disabled={busy} value={sampled ? 'sampled' : 'native'}
          className="rounded-md border border-sand-300 px-2 py-1 text-xs"
          onChange={event => {
            setCustomCount(String(count))
            setNativeClassifier(event.target.value === 'native')
          }}>
          <option value="sampled">{t('多点采样')}</option>
          <option value="native">{t('原尺度')}</option>
        </select>
      </label>}
      {!invalid && count <= 4096 && <details className="text-pine-700" open={preview !== 'closed'}
        onToggle={event => setPreview(event.currentTarget.open ? 'open' : 'closed')}>
        <summary className="cursor-pointer">{t('分片预览')}</summary>
        {preview !== 'closed' && (!thumbnailUrl || preview === 'failed' ? <div className="mt-2" role="status">
          {t('切片缩略图加载失败')}
          {thumbnailUrl && <button type="button" className="ml-2 underline" onClick={() => setPreview('open')}>{t('重试')}</button>}
        </div> : <svg role="img" aria-label={t('分片预览')} className="mt-2 max-h-36 w-52 rounded border border-sand-300"
          viewBox={`0 0 ${slide.width} ${slide.height}`}>
          <image href={thumbnailUrl} width={slide.width} height={slide.height} preserveAspectRatio="none"
            onError={() => setPreview('failed')} />
          <path d={partitionLines(localGrid || shg?.preview || layout,count)} fill="none" stroke="currentColor" strokeWidth={1} vectorEffect="non-scaling-stroke"/>
        </svg>)}
      </details>}
      {shg && current ? <div className="w-full space-y-2" aria-live="polite">
        {legacyShg ? <p>{t('旧任务沿用滑窗识别')}</p> : shg.fits &&
          <p className="font-medium">{count} {t('片')} · {t('每片整图推理一次')}</p>}
        <label className="flex items-center gap-2">{t('输入与输出尺度')}
          <select aria-label={t('输入与输出尺度')} disabled={busy} value={shg.scale}
            className="rounded-md border border-sand-300 px-2 py-1 text-xs"
            onChange={event=>{
              const scale = Number(event.target.value)
              setFixedScale(scale)
              setCustomCount(String(shgOutput(slide,current,count,scale).grid.recommended))
            }}>
            {[1,2,4,8,16,32,64,128].filter(n=>n===shg.scale || n===1 || Math.min(slide.width,slide.height)>=128*n)
              .map(n=><option key={n} value={n}>{n===1 ? t('原尺度') : t('下采样')+' '+n+'×'}</option>)}
          </select>
        </label>
        <p>{t('整片输出')} {shg.grid.width} × {shg.grid.height} px · {t('预计占用')} {(shg.bytes/1024**3).toFixed(1)} GiB</p>
        {shg.scale > 1 && <p className="text-amber-800">{t('降采样可能遗漏细节，请用原尺度或 ROI 复核。')}</p>}
        {!live && <p>{t('修改片数会自动调整尺度，选择尺度会重算片数。')}</p>}
        {waitingDisk && shg.scale===1 && <p>{t('可取消等待，改选下采样后重新提交。')}</p>}
      </div> : localGrid ? <div aria-live="polite" className="w-full space-y-1">
        <p>{t('多点采样')} · {count} {t('片')} · {t('全片采样网格')} {localGrid.cols} × {localGrid.rows}
          {' · '}{t('相邻区域重叠识别，空白不着色。')}</p>
        <p className="text-amber-800">{t('降采样可能遗漏细节，请用原尺度或 ROI 复核。')}</p>
      </div> : nuclei && !invalid ? <div className="w-full space-y-1" aria-live="polite">
        {largeNuclei && <label className="flex items-center gap-2">
          <input type="checkbox" checked={useWide} disabled={busy} onChange={e=>setWideField(e.target.checked)} />
          {t('扩大识别视野 · 深层特征下采样 2×（实验性）')}
        </label>}
        <p>{t(live ? '当前任务' : '本次设置')} · {count} {t('片')} · {useWide
          ? t('512 × 512 窗口，保留浅层细节') : t('256 × 256 窗口，原尺度')} · {t('重叠识别，按细胞中心合并')}</p>
        {useWide && <p className="text-amber-800">{t('小细胞可能漏检，建议用推荐分片复核。')}</p>}
        {!largeNuclei && layout.recommended > 1 && <p>{t('少于推荐片数时可扩大识别视野。')}</p>}
        {savedTiling && <p>{t('已保存结果')} · {savedCount} {t('片')} · {savedTiling.chunks} {t('批次')} · {t(savedWide ? '深层特征下采样 2×' : '原尺度')}</p>}
      </div> : !invalid && <p className="w-full">{t('原尺度分批识别')} · {slide.width} × {slide.height} px · {t('读取边长')} {nativeStep} px
        {'block' in layout && <> · {t('分类图块')} {layout.ds} px</>}
      </p>}
      {!invalid && !live && count === layout.recommended && (!shg || shg.scale===1) && <p className="w-full text-ink-500">{t('推荐分片')} {Math.ceil(slide.width / nativeStep)} × {Math.ceil(slide.height / nativeStep)} = {number(layout.recommended)} {t('片')} · {t('按原尺度保留细节')}</p>}
    </div>}
    {tileControl && <details className="rounded-lg border border-sand-300 bg-white px-3 py-2 text-xs text-ink-600">
      <summary className="cursor-pointer font-medium text-pine-700">
        {t('高级设置')}{grid && grid.step !== recommended && <> {grid.step} px</>} · {t('推荐边长')} {recommended} px
        {grid && count === layout.recommended && <> · {grid.cols} × {grid.rows} = {number(grid.count)} {t('块')}</>}
        {grid && <> · {grid.scale > 1 ? t('特征下采样') + ' ' + grid.scale + '×' : t('原精度')}</>}
      </summary>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2">{t('分片边长')}
              <input aria-label={t('分片边长')} type="number" min={512} max={3072} step={16} value={edge}
                className="w-24 rounded-md border border-sand-300 px-2 py-1.5" disabled={busy}
                onChange={event => { setTileEdge(event.target.value); setCustomCount(null) }} /> px
            </label>
            <button type="button" className="text-pine-700 underline" disabled={busy} onClick={()=>{ setTileEdge(String(recommended)); setCustomCount(null) }}>{t('使用推荐值')}</button>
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
    {savedSampled && <p className="text-xs text-ink-500">{t('已保存结果')} · {t('多点采样')} · {savedCount} {t('片')} · {t('有效分类图块')} {number(result!.summary!.sampling.model_inputs)}</p>}
    {unavailable ? (
      <p role="alert" className="text-xs text-coral-600">{t('所选版本不可用，请重新选择')}</p>
    ) : differentResult ? (
      <p role="status" className="text-xs text-pine-700">{t('当前显示的是其他版本的历史结果，请点击识别查看所选版本。')}</p>
    ) : selected?.environment === 'portal_demo' ? (
      <p className="text-xs text-pine-700">{t('本次试用门户版本，不更改正式分析默认模型。')}</p>
    ) : null}
    {coverage?.partial && <p className="text-xs text-ink-500">{t('未分析区域不代表阴性。')}
      {roi && !sameRegion && ' ' + t('当前框选区域与保存结果不同，需点击开始或重新识别。')}</p>}
    {tiledRoi && !issue && !busy && !rerun && <p className="text-xs text-ink-500">{t('优先复用已有结果，未命中时自动分块识别整个选区。')}</p>}
    {issue && !isAnalysisBusy(pendingJob) ? <p role="status" className="text-xs text-coral-600">{t(issue)}</p> : null}
    {error ? <p role="alert" className="rounded-lg border border-coral-600/30 bg-white p-2 text-xs text-coral-600">{t(error)}</p> : null}
    {!busy && current && !gpu && <p role="status" className="text-xs text-ink-500">{t('GPU 暂未上线，提交后将排队等待。')}</p>}
    {pendingJob ? <div aria-label={t('当前任务进度')} className="rounded-lg border border-sand-300 bg-white p-2 text-xs">
      {isAnalysisBusy(pendingJob) && (pendingJob.input?.scope || pendingJob.input?.roi) &&
        <p>{t('本次任务范围')} · {t(pendingJob.input.roi || pendingJob.input.scope?.type !== 'whole_slide' ? '当前 ROI（局部）' : '整张切片')}</p>}
      {pendingJob.state === 'cancel_requested' ? <p role="status" className="mb-2 text-amber-700">{t('已收到取消请求，后台正在结束任务。')}</p>
        : pendingJob.lease_expired ? <p role="status" className="mb-2 text-amber-700">{t('旧任务长时间未响应。重新识别将创建新任务，保留原记录。')}</p>
        : !waitingDisk && isAnalysisBusy(pendingJob) ? <p className="mb-2 text-pine-700">{nuclei && live && pendingJob.state === 'running'
          ? <>{count} {t('片')} · {t(useWide ? '深层特征下采样 2×' : '原尺度')} · {t('下方进度按实际处理批次计算')}</>
          : t('此模型在后台处理，可切换其他模型继续识别。')}</p> : null}
      <div className="flex flex-wrap justify-between gap-2"><span>{modelLabel(pendingJob.kind, pendingJob.model_identity || alternatives.find(v => v.model_version_id === pendingJob.model_version_id), t)}</span><span>{t(analysisStatus(pendingJob, pendingJob.kind, null, false))}{progress !== null ? ` · ${progressText(pendingJob, t)}` : ''}</span></div>
      {progress !== null ? <div role="progressbar" aria-label={t(pendingJob.phase === 'pyramid' ? '正在生成图层' : pendingJob.phase === 'assemble' ? '正在拼接结果' : '识别进度')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} className="mt-2 h-1.5 overflow-hidden rounded-full bg-sand-200"><div className="h-full bg-pine-600 transition-all" style={{width: `${progress}%`}} /></div> : null}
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
                {job.total_units > 0 && job.state === 'running' ? ` ${phasePercent(job)}%` : null}
              </p>
            ))}
          </details>
        </> : <p>{t(disk ? '空间已满足，等待调度。' : '正在核对磁盘空间，无需重复提交。')}</p>}
      </div> : pendingJob.state === 'queued' && pendingJob.memory_wait ? (
        <p role="status" className="text-xs leading-relaxed text-amber-700">
          {t('主机可用内存')} {Math.floor(pendingJob.memory_wait.available_bytes / 1024 ** 2)} MiB · {t('启动至少需要')} {gib(pendingJob.memory_wait.required_bytes)}。
          {t('内存释放后自动开始，无需重复提交。')}
        </p>
      ) : isAnalysisBusy(pendingJob) && pendingJob.state !== 'cancel_requested' ? (
        <Spinner label={t(pendingJob.state === 'queued' && pendingJob.requested_device === 'cuda'
          ? '任务已排队，资源就绪后自动开始。' : '正在处理，请勿重复提交；可继续浏览切片。')} />
      ) : null}
      {canCancelAnalysis(pendingJob) && onCancelJob ? <Button size="sm" variant="secondary" onClick={onCancelJob} loading={cancellingJob}>{t('取消当前任务')}</Button> : null}
      {pendingJob.error_message ? <p role="alert" className="mt-2 text-coral-600">{t(pendingJob.error_message)}</p> : null}
      {busy && result ? <p className="mt-2 text-ink-500">{t('正在显示旧结果；新任务完成后才会替换。')}</p> : null}
    </div> : null}
  </section>
}
