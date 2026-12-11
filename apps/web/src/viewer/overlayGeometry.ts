import type { JobResult, OverlayManifest, RoiRect, ViewerSlide } from './types'

export function isRasterOverlay(overlay: OverlayManifest | null | undefined): boolean {
  return overlay?.type === 'rgb' || overlay?.type === 'image'
}

/** Legacy pyramids cover the full slide; only source_bounds contains prediction pixels. */
export function partialStainBounds(result: JobResult | null, slide: Pick<ViewerSlide, 'width' | 'height'> | null): RoiRect | null {
  if (!slide || !result || !['virtual_shg', 'virtual_her2'].includes(result.kind) || !isRasterOverlay(result.overlay)) return null
  const overlay = result.overlay!
  const region = overlay.source_bounds || result.summary?.region || {
    x: overlay.origin_x || 0, y: overlay.origin_y || 0,
    width: overlay.width * (overlay.downsample || 1), height: overlay.height * (overlay.downsample || 1),
  }
  const { x, y, width, height } = region
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null
  const left = Math.max(0, x), top = Math.max(0, y)
  const right = Math.min(slide.width, x + width), bottom = Math.min(slide.height, y + height)
  if (right <= left || bottom <= top || (left === 0 && top === 0 && right === slide.width && bottom === slide.height)) return null
  return { x: left, y: top, width: right - left, height: bottom - top }
}
