import type { JobResult, OverlayManifest, RoiRect, ViewerSlide } from './types'

export function isRasterOverlay(overlay: OverlayManifest | null | undefined): boolean {
  return overlay?.type === 'rgb' || overlay?.type === 'image'
}

/** Preserve actual cell spacing. The final partial cell is clipped, never stretched to fit. */
export function overlayDisplayWidth(overlay: OverlayManifest, slide: Pick<ViewerSlide,'width'|'height'>) {
  const ds = overlay.downsample || 1
  const aligned = overlay.width === Math.ceil(slide.width / ds) && overlay.height === Math.ceil(slide.height / ds)
  return aligned || isRasterOverlay(overlay) || overlay.origin_x !== undefined ? overlay.width * ds : slide.width
}

/** Legacy pyramid dimensions can describe the canvas rather than the prediction. */
export function stainCoverage(result: JobResult | null, slide: Pick<ViewerSlide, 'width' | 'height'> | null): { bounds: RoiRect; fraction: number; partial: boolean } | null {
  if (!slide || !result || !['virtual_shg', 'virtual_her2'].includes(result.kind) || !isRasterOverlay(result.overlay)) return null
  if (![slide.width, slide.height].every(value => Number.isFinite(value) && value > 0)) return null
  const overlay = result.overlay!
  const region = overlay.source_bounds || result.summary?.region || {
    x: overlay.origin_x || 0, y: overlay.origin_y || 0,
    width: overlay.width * (overlay.downsample || 1), height: overlay.height * (overlay.downsample || 1),
  }
  const { x, y, width, height } = region
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null
  const left = Math.max(0, x), top = Math.max(0, y)
  const right = Math.min(slide.width, x + width), bottom = Math.min(slide.height, y + height)
  if (right <= left || bottom <= top) return null
  const bounds = { x: left, y: top, width: right - left, height: bottom - top }
  return { bounds, fraction: bounds.width * bounds.height / (slide.width * slide.height),
    partial: left !== 0 || top !== 0 || right !== slide.width || bottom !== slide.height }
}

export function partialStainBounds(result: JobResult | null, slide: Pick<ViewerSlide, 'width' | 'height'> | null): RoiRect | null {
  const coverage = stainCoverage(result, slide)
  return coverage?.partial ? coverage.bounds : null
}

/** Saved coverage is independent of the selected next-run scope or current viewport. */
export function savedResultCoverage(result: JobResult | null, slide: Pick<ViewerSlide, 'width' | 'height'> | null): { bounds: RoiRect; fraction: number; partial: boolean } | null {
  if (!result || !slide || ![slide.width, slide.height].every(n => Number.isFinite(n) && n > 0)) return null
  if (['virtual_shg', 'virtual_her2'].includes(result.kind) && isRasterOverlay(result.overlay)) return stainCoverage(result, slide)
  const scope = result.summary?.scope
  const g = scope?.geometry
  const region = result.overlay?.source_bounds || result.summary?.region || (g && [g.min_x,g.min_y,g.max_x,g.max_y].every(Number.isFinite)
    ? {x:g.min_x,y:g.min_y,width:g.max_x-g.min_x,height:g.max_y-g.min_y}
    : scope?.type === 'whole_slide' ? {x:0,y:0,width:slide.width,height:slide.height} : null)
  if (!region || ![region.x,region.y,region.width,region.height].every(Number.isFinite) || region.width <= 0 || region.height <= 0) return null
  const x=Math.max(0,region.x),y=Math.max(0,region.y),right=Math.min(slide.width,region.x+region.width),bottom=Math.min(slide.height,region.y+region.height)
  if (right<=x || bottom<=y) return null
  const bounds={x,y,width:right-x,height:bottom-y}
  return {bounds,fraction:bounds.width*bounds.height/(slide.width*slide.height),partial:scope?.type==='polygon' || x!==0 || y!==0 || right!==slide.width || bottom!==slide.height}
}

export function savedResultLabel(result: JobResult, slide: Pick<ViewerSlide, 'width' | 'height'> | null): string {
  const coverage=savedResultCoverage(result,slide)
  if (coverage && !coverage.partial && result.summary?.overview) return '整片概览（旧版）'
  return coverage ? coverage.partial ? '局部结果已保存' : '整片结果已保存' : '结果已保存（范围未确认）'
}

/** Grid edge cells may extend beyond the actual analyzed rectangle. */
export function resultClipBounds(result: JobResult | null, slide: Pick<ViewerSlide, 'width' | 'height'>, roi: RoiRect | null): RoiRect | null {
  const saved=savedResultCoverage(result,slide)?.bounds
  if (!saved) return roi
  if (!roi) return saved
  const x=Math.max(saved.x,roi.x),y=Math.max(saved.y,roi.y)
  return {x,y,width:Math.max(0,Math.min(saved.x+saved.width,roi.x+roi.width)-x),height:Math.max(0,Math.min(saved.y+saved.height,roi.y+roi.height)-y)}
}

/** Explicit viewing action only: no inference, result mutation or automatic zoom. */
export function showSavedResult(result: JobResult | null, slide: Pick<ViewerSlide,'width'|'height'> | null, controls: {
  roi: RoiRect | null;
  stopPlayback: () => void; stopDrawing: () => void; resetFilters: (opacity:number) => void;
  showOverlay: () => void; fitRect: (bounds:RoiRect) => void;
}): boolean {
  const coverage=savedResultCoverage(result,slide)
  if (!coverage) return false
  const opacity=result?.overlay?.default_opacity
  controls.stopPlayback()
  controls.stopDrawing()
  controls.resetFilters(typeof opacity==='number' && Number.isFinite(opacity) && opacity>0 ? Math.min(100,Math.round(opacity*100)) : 60)
  controls.showOverlay()
  // The camera follows the selection. Only the overlay is clipped to saved coverage.
  controls.fitRect(controls.roi ?? coverage.bounds)
  return true
}
