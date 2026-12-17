import type { JobBrief, JobCreate, JobKindItem, JobResult, RoiRect, ViewerSlide } from './types'

/** The preview and submitted bounds must agree, including fractional ROI edges. */
export function analysisRegion(scope: 'whole_slide' | 'rect', roi: RoiRect | null, slide: ViewerSlide) {
  if (scope === 'rect' && !roi) return null
  const x = scope === 'rect' ? Math.max(0, Math.floor(roi!.x)) : 0
  const y = scope === 'rect' ? Math.max(0, Math.floor(roi!.y)) : 0
  const right = scope === 'rect' ? Math.min(slide.width, Math.ceil(roi!.x + roi!.width)) : slide.width
  const bottom = scope === 'rect' ? Math.min(slide.height, Math.ceil(roi!.y + roi!.height)) : slide.height
  return { x, y, width: right - x, height: bottom - y }
}

export function analysisIssue(kind: JobKindItem | undefined, region: RoiRect | null, slide: ViewerSlide, scope?: 'whole_slide' | 'rect'): string | null {
  if (!kind) return '当前模型不可运行，请检查模型与分析权限。'
  if (!region) return '请先在组织上框选 ROI，再开始识别。'
  const area = region.width * region.height
  if (![region.x, region.y, region.width, region.height].every(Number.isFinite) || Math.min(region.width, region.height) <= 0) return '选区无效，请重新框选。'
  const tiled = scope === 'rect' ? kind.supports_roi_streaming : scope === 'whole_slide' && kind.supports_whole_slide_streaming
  if (kind.max_region_pixels && area > kind.max_region_pixels && !tiled) return scope === 'whole_slide'
    ? '整张切片超过当前模型单次处理上限。请选择较小切片，或切换为 ROI 局部识别；当前未启动任务。'
    : '选区超过单次分析上限，请缩小 ROI；不会自动裁掉或跳过部分选区。'
  if (kind.target_mpp && kind.max_inference_pixels && !tiled) {
    const w = slide.mpp_x && slide.mpp_y ? Math.max(1, Math.round(region.width * slide.mpp_x / kind.target_mpp)) : region.width
    const h = slide.mpp_x && slide.mpp_y ? Math.max(1, Math.round(region.height * slide.mpp_y / kind.target_mpp)) : region.height
    if (w * h > kind.max_inference_pixels) return '选区按模型像素尺度转换后超限，请缩小 ROI。'
  }
  return null
}

export function analysisBody(kind: string, scope: 'whole_slide' | 'rect', region: RoiRect): JobCreate {
  return { kind, device: 'cuda', scope: scope === 'whole_slide' ? { type: 'whole_slide' } : {
    type: 'rect', geometry: { min_x: region.x, min_y: region.y, max_x: region.x + region.width, max_y: region.y + region.height },
  } }
}

export const isAnalysisBusy = (job: JobBrief | null) => Boolean(job && (
  job.state === 'cancel_requested' || (!job.lease_expired && ['waiting_resources', 'queued', 'running'].includes(job.state))
))

export const canCancelAnalysis = (job: JobBrief | null) =>
  Boolean(job && ['waiting_resources', 'queued', 'running'].includes(job.state))

/** A binding's current version also occurs in its installed/published list. */
export function analysisVersions(kind?: JobKindItem) {
  const currentId = kind?.current_model?.model_version_id
  const seen = new Set<string>()
  const versions = (kind?.model_versions || []).filter(v => {
    if (!v.model_version_id || seen.has(v.model_version_id)) return false
    if (v.origin === 'published' && v.state && !['listed', 'published'].includes(v.state) && v.model_version_id !== currentId) return false
    seen.add(v.model_version_id)
    return true
  })
  const defaultVersion = versions.find(v => v.model_version_id === currentId)
  const alternatives = versions.filter(v => v.model_version_id !== currentId)
  return { defaultVersion, alternatives }
}

export function requestedAnalysisVersion(kind: JobKindItem | undefined, requested?: string): string {
  if (!requested) return ''
  const { defaultVersion, alternatives } = analysisVersions(kind)
  return defaultVersion?.model_version_id === requested || alternatives.some(v => v.model_version_id === requested) ? requested : ''
}

export function analysisStatus(job: JobBrief | null, kind: string, result: JobResult | null, creating: boolean): string {
  if (creating) return '正在提交识别任务'
  if (job?.kind === kind && job.state === 'queued' && job.memory_wait) return '等待主机内存'
  if (job?.kind === kind && job.state === 'running' && job.lease_expired) return '任务心跳已过期'
  if (job?.kind === kind && job.state === 'running') {
    if (job.phase === 'assemble') return '正在拼接结果'
    if (job.phase === 'pyramid') return '正在生成图层'
    if (job.total_units && (job.done_units || 0) >= job.total_units) return '正在整理结果'
  }
  if (job?.kind === kind) return ({ waiting_resources: '等待磁盘空间', queued: job.requested_device === 'cuda' ? 'GPU 排队中' : '排队中', running: job.requested_device === 'cuda' ? 'GPU 识别中' : '识别中', succeeded: '识别完成', failed: '识别失败', canceled: '识别已取消', cancel_requested: '取消中' } as Record<string, string>)[job.state] || job.state
  return result?.kind === kind ? '已有保存结果' : '尚未开始识别'
}

/** All kinds expose their submitted scope, rather than only virtual stains. */
export function savedAnalysisRegion(result: JobResult | null, slide: ViewerSlide): RoiRect | null {
  if (!result) return null
  const summary = result.summary
  const region = summary?.region
  if (region && [region.x, region.y, region.width, region.height].every(Number.isFinite)) return region
  const scope = summary?.scope
  const g = scope?.geometry
  if (g && [g.min_x, g.min_y, g.max_x, g.max_y].every(Number.isFinite)) return { x: g.min_x, y: g.min_y, width: g.max_x - g.min_x, height: g.max_y - g.min_y }
  return scope?.type === 'whole_slide' ? { x: 0, y: 0, width: slide.width, height: slide.height } : null
}


// Only send the requested edge and mode. The server derives the exact plan again.
export function lungGrid(slide: Pick<ViewerSlide, 'width' | 'height'>, edge?: number, adaptive = false) {
  const { width, height } = slide
  // One aligned block for small images. For WSI use the native 8×254 viewer tile group.
  const recommended = Math.min(2032, Math.max(512, Math.ceil(Math.max(width, height) / 16) * 16))
  const step = edge ?? recommended
  if (!Number.isInteger(step) || step < 512 || step > 3072 || step % 16) return null
  const cols = Math.ceil(width / step), rows = Math.ceil(height / step)
  const span = Math.min(width, height, step)
  const scale = !adaptive ? 1 : span >= 1536 ? 4 : span >= 512 ? 2 : 1
  return { step, recommended, cols, rows, count: cols * rows, scale, window: 128 * scale }
}


export function classifierGrid(slide: Pick<ViewerSlide, 'width'|'height'>, patch?: number | null) {
  let ds = patch || 16
  if (!patch) while ((slide.width / ds) * (slide.height / ds) > 40000) ds *= 2
  const cols = Math.ceil(slide.width / ds), rows = Math.ceil(slide.height / ds)
  const block = Math.max(1, Math.min(32, Math.floor(4096 / ds)))
  const recommended = Math.ceil(cols / block) * Math.ceil(rows / block)
  return { cols, rows, ds, block, recommended, maximum: Math.min(cols * rows, Math.max(65536, recommended)) }
}

/** Match semantic_grid.sampled_layout. The model classifies local patches, not entire partitions. */
export function sampledGrid(slide: Pick<ViewerSlide,'width'|'height'>, native: number, count: number, inputSize = 224) {
  const {width,height} = slide
  const edge = Math.min(256, Math.max(16, Math.floor((inputSize || 224)/2)))
  const budget = Math.max(count, Math.min(64*count, 192*Math.sqrt(count)))
  const ideal = Math.max(Math.sqrt(width * height / budget), Math.max(width,height) / budget)
  let ds = Math.max(native, Math.ceil(ideal), Math.round(ideal / edge) * edge + 1)
  while (ds > native && Math.ceil(width/ds)*Math.ceil(height/ds) < count) ds = Math.max(native, Math.floor(ds/2))
  return { cols:Math.ceil(width/ds), rows:Math.ceil(height/ds), ds, block:8, recommended:0, maximum:65536 }
}

// Match the worker's rounding of half-pixels (Python rounds ties to even).
function roundPixel(value: number) {
  const floor = Math.floor(value)
  return value - floor === 0.5 && floor % 2 === 0 ? floor : Math.round(value)
}

export function streamingGrid(slide: Pick<ViewerSlide, 'width'|'height'|'mpp_x'|'mpp_y'>,
  model: JobKindItem, lungStep?: number) {
  const { width, height, mpp_x, mpp_y } = slide
  let step: number, ds: number
  switch (model.kind) {
    case 'virtual_shg': step = 2032; ds = 254; break
    case 'virtual_her2': step = 1024; ds = 256; break
    case 'lung_segmentation': step = lungStep || 2032; ds = 128; break
    case 'fine_tissue':
      ds = mpp_x && mpp_y ? Math.max(1, roundPixel(112 / mpp_x)) : 224
      step = ds * Math.max(1, Math.min(8, Math.floor(4096 / ds)))
      break
    case 'nuclei_segmentation': {
      const scale = mpp_x && mpp_y && model.target_mpp ? Math.max(mpp_x, mpp_y) / model.target_mpp : 1
      const edge = Math.min(4096, Math.floor(Math.sqrt(model.max_region_pixels || 4000000)),
        Math.floor(Math.floor(Math.sqrt(model.max_inference_pixels || 4000000)) / scale))
      const halo = Math.min(Math.max(1, roundPixel(224 / scale)), Math.floor(edge / 8))
      step = Math.max(64, Math.min(roundPixel(1344 / scale), edge - 2 * halo))
      ds = Math.max(64, Math.floor(step / 6))
      break
    }
    default: return null
  }
  const cols = Math.ceil(width / ds), rows = Math.ceil(height / ds)
  const recommended = Math.ceil(width / step) * Math.ceil(height / step)
  return { cols, rows, ds, step, width, height, recommended, maximum: Math.min(cols * rows, Math.max(65536, recommended)) }
}

/** Same output lattice as overview.layout. It only defines boundaries, never extra model inputs. */
export function directGrid(slide: Pick<ViewerSlide,'width'|'height'>, count: number, nuclei: boolean) {
  const {width,height}=slide
  const bands=Math.max(Math.ceil(count/width), Math.min(count,height,Math.round(Math.sqrt(count*height/width))))
  const span=Math.max(Math.ceil(width/Math.floor(count/bands)),Math.ceil(height/bands))
  let ds=Math.max(1, Math.ceil(Math.max(width,height)/4096), nuclei ? Math.ceil(span/224) : 1)
  while (Math.ceil(width/ds)*Math.ceil(height/ds)<count) ds--
  return {cols:Math.ceil(width/ds),rows:Math.ceil(height/ds),ds,block:1,recommended:0,maximum:65536}
}

// Mirror the server's geometry for the preview only. New jobs send the count,
// never this estimate. An active job uses its actual plan.
export function stainPreview(slide: Pick<ViewerSlide,'width'|'height'>, model: JobKindItem, count: number, fixed?: number, legacy=false) {
  const at = (scale: number) => streamingGrid({
    width:Math.ceil(slide.width/scale), height:Math.ceil(slide.height/scale),mpp_x:null,mpp_y:null
  },model)!
  let scale = fixed || 1
  let grid = at(scale)
  const fits = () => {
    if (grid.recommended === count) return true
    if (grid.recommended > count || count > grid.maximum) return false
    const {width,height,step}=grid
    const bands=Math.max(Math.ceil(count/width),Math.min(height,count,Math.round(Math.sqrt(count*height/width))))
    return Math.ceil(width/Math.floor(count/bands))<=step && Math.ceil(height/bands)<=step
  }
  while (!fixed && !fits() && scale < 128) {
    const smaller = at(scale*2)
    if (smaller.maximum < count) break
    scale *= 2
    grid = smaller
  }
  const preview = {...grid,width:slide.width,height:slide.height,step:grid.step*scale,
    cols:legacy ? grid.cols : grid.width,rows:legacy ? grid.rows : grid.height,ds:legacy ? grid.ds*scale : scale}
  return {scale,preview,fits:legacy || fits()}
}

// Cover the slide with model-sized inputs. If the native grid cannot fit,
// choose the next coarser pyramid scale, never the arbitrary input limit.
export function directRecommendation(width:number, height:number, edge:number, limit:number) {
  let span = Math.max(1, edge)
  const cells = () => Math.ceil(width/span)*Math.ceil(height/span)
  while (cells() > Math.max(1,limit)) span *= 2
  return cells()
}

export function partitionLines(grid: ReturnType<typeof classifierGrid> | NonNullable<ReturnType<typeof streamingGrid>>, count: number) {
  const { cols, rows, ds, recommended } = grid
  if (!Number.isInteger(count) || count < 1 || count > grid.maximum) return ''
  const dense = count > 4096
  if ('step' in grid && count === recommended) {
    const sx = dense ? Math.ceil(grid.width/grid.step/24) : 1
    const sy = dense ? Math.ceil(grid.height/grid.step/16) : 1
    const lines: string[] = []
    for (let x=sx*grid.step; x < grid.width; x+=sx*grid.step) lines.push('M'+x+' 0V'+grid.height)
    for (let y=sy*grid.step; y < grid.height; y+=sy*grid.step) lines.push('M0 '+y+'H'+grid.width)
    return lines.join('')
  }
  const block = 'block' in grid ? grid.block : 1
  const standard = count === recommended
  const bands = standard ? Math.ceil(rows / block)
    : Math.max(Math.ceil(count / cols), Math.min(rows, count, Math.round(Math.sqrt(count * rows / cols))))
  const lines: string[] = []
  const stride = dense ? Math.ceil(bands / 16) : 1
  for (let i=0; i<bands; i+=stride) {
    const top = standard ? i * block : Math.floor(i * rows / bands)
    const bottom = standard ? Math.min(rows, top + block*stride) : Math.floor(Math.min(bands,i+stride) * rows / bands)
    const across = standard ? Math.ceil(cols / block) : Math.floor(count / bands) + Number(i < count % bands)
    if (top) lines.push('M0 ' + top*ds + 'H' + cols*ds)
    const skip = dense ? Math.ceil(across / 24) : 1
    for (let j=skip; j<across; j+=skip) {
      const x = standard ? j*block : Math.floor(j*cols/across)
      lines.push('M' + x*ds + ' ' + top*ds + 'V' + bottom*ds)
    }
  }
  return lines.join('')
}
