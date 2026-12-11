import type { JobResult, OverlayManifest, RoiRect, ViewerSlide } from './types'

export function isRasterOverlay(overlay: OverlayManifest | null | undefined): boolean {
  return overlay?.type === 'rgb' || overlay?.type === 'image'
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
