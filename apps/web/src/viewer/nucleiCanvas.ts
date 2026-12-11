import { indexNuclei, selectNucleiInView } from './nucleiSelection'
import { indexNucleiGeometry } from './nucleiGeometry'
import type { NucleiVector, NucleusInstance, RoiRect } from './types'

export interface NucleiPaintOptions {
  classes: string[]
  roi: RoiRect | null
  compare: boolean
  split: number
}

interface Frame {
  bounds: RoiRect
  cssWidth: number
  pixelWidth: number
  pixelHeight: number
}

/** Cache original model contours as native paths, never as screen coordinates. */
export function createNucleiPainter(vector: NucleiVector) {
  const index = indexNuclei(vector.instances)
  const paths = new Map([...indexNucleiGeometry(vector.instances)].map(([cell, d]) => [cell, new Path2D(d)]))
  const colors = new Map(vector.types.map(type => [type.key, type.color]))
  let previous: NucleusInstance[] = []
  let groups: Array<{type: string; path: Path2D; count: number}> = []

  return {
    paint(ctx: CanvasRenderingContext2D, frame: Frame, options: NucleiPaintOptions) {
      const { bounds: b, cssWidth, pixelWidth, pixelHeight } = frame
      if (![b.x, b.y, b.width, b.height, cssWidth, pixelWidth, pixelHeight].every(Number.isFinite) ||
          Math.min(b.width, b.height, cssWidth, pixelWidth, pixelHeight) <= 0) return null
      let selectionBounds: RoiRect | null = b
      if (options.roi) {
        const r = options.roi
        const x = Math.max(b.x, r.x), y = Math.max(b.y, r.y)
        const right = Math.min(b.x + b.width, r.x + r.width), bottom = Math.min(b.y + b.height, r.y + r.height)
        selectionBounds = right > x && bottom > y ? {x, y, width: right - x, height: bottom - y} : null
      }
      const selected = selectionBounds ? selectNucleiInView(index, options.classes, selectionBounds) : {instances: [], truncated: false}
      if (previous.length !== selected.instances.length || previous.some((cell, i) => cell !== selected.instances[i])) {
        const byType = new Map<string, {type: string; path: Path2D; count: number}>()
        for (const cell of selected.instances) {
          let group = byType.get(cell.type)
          if (!group) { group = {type: cell.type, path: new Path2D(), count: 0}; byType.set(cell.type, group) }
          group.path.addPath(paths.get(cell)!)
          group.count++
        }
        groups = [...byType.values()]
        previous = selected.instances
      }
      ctx.save()
      // Paint after OSD's base/overlay/compare pass into its own image canvas.
      // A single canvas is presented atomically, without a separate SVG surface.
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalCompositeOperation = 'source-over'
      if (options.compare) {
        const left = pixelWidth * Math.max(0, Math.min(100, options.split)) / 100
        ctx.beginPath(); ctx.rect(left, 0, pixelWidth - left, pixelHeight); ctx.clip()
      }
      const sx = pixelWidth / b.width, sy = pixelHeight / b.height
      ctx.setTransform(sx, 0, 0, sy, -b.x * sx, -b.y * sy)
      if (options.roi) {
        const r = options.roi
        ctx.beginPath(); ctx.rect(r.x, r.y, r.width, r.height); ctx.clip()
      }
      ctx.lineWidth = 1.1 * b.width / cssWidth
      const types: Record<string, number> = {}
      for (const group of groups) {
        ctx.fillStyle = ctx.strokeStyle = colors.get(group.type) || '#9CCC65'
        ctx.globalAlpha = .16; ctx.fill(group.path)
        ctx.globalAlpha = 1; ctx.stroke(group.path)
        types[group.type] = group.count
      }
      ctx.restore()
      return {count: selected.instances.length, truncated: selected.truncated, types}
    },
  }
}

interface CanvasViewer {
  drawer: { canvas: HTMLElement | HTMLCanvasElement }
  viewport: { getBounds(current: boolean): RoiRect; getContainerSize(): { x: number; y: number } }
  addHandler(event: string, handler: () => void): unknown
  removeHandler(event: string, handler: () => void): unknown
  forceRedraw(): unknown
}

/** update-viewport is raised synchronously after world.draw() in installed OSD 5. */
export function bindNucleiCanvas(viewer: CanvasViewer, painter: ReturnType<typeof createNucleiPainter>,
  getOptions: () => NucleiPaintOptions, onTruncated: (value: boolean) => void) {
  let previousTruncated: boolean | null = null
  let frames = 0, maxDrawMs = 0
  // ViewerCanvas explicitly selects OSD's canvas drawer; v3 typings also allow HTML.
  const canvas = viewer.drawer.canvas as HTMLCanvasElement
  const draw = () => {
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const started = performance.now()
    const bounds = viewer.viewport.getBounds(true)
    const result = painter.paint(ctx, {bounds, cssWidth: viewer.viewport.getContainerSize().x,
      pixelWidth: canvas.width, pixelHeight: canvas.height}, getOptions())
    if (!result) return
    canvas.setAttribute('data-nuclei-renderer', 'same-canvas-v2')
    canvas.setAttribute('data-nuclei-count', String(result.count))
    canvas.setAttribute('data-nuclei-types', JSON.stringify(result.types))
    canvas.setAttribute('data-nuclei-camera', `${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`)
    const elapsed = performance.now() - started
    maxDrawMs = Math.max(maxDrawMs, elapsed)
    canvas.setAttribute('data-nuclei-draw-ms', elapsed.toFixed(3))
    canvas.setAttribute('data-nuclei-max-draw-ms', maxDrawMs.toFixed(3))
    canvas.setAttribute('data-nuclei-frame-count', String(++frames))
    if (previousTruncated !== result.truncated) { previousTruncated = result.truncated; onTruncated(result.truncated) }
  }
  viewer.addHandler('update-viewport', draw)
  viewer.forceRedraw()
  return {dispose() {
    viewer.removeHandler('update-viewport', draw)
    for (const key of ['renderer', 'count', 'types', 'camera', 'draw-ms', 'max-draw-ms', 'frame-count']) canvas.removeAttribute('data-nuclei-' + key)
    viewer.forceRedraw()
  }}
}
