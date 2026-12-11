/** Synchronize SVG with the frame OpenSeadragon has just drawn, without a second RAF/React commit. */
interface CameraViewer {
  viewport: {
    getBounds(current: boolean): { x: number; y: number; width: number; height: number }
    getContainerSize(): { x: number; y: number }
  }
  addHandler(event: string, handler: () => void): unknown
  removeHandler(event: string, handler: () => void): unknown
}

export function bindVectorCamera(viewer: CameraViewer, getSvg: () => SVGSVGElement | null) {
  const sync = () => {
    const svg = getSvg()
    if (!svg) return
    const b = viewer.viewport.getBounds(true)
    const s = viewer.viewport.getContainerSize()
    if (![b.x, b.y, b.width, b.height, s.x, s.y].every(Number.isFinite) || b.width <= 0 || b.height <= 0 || s.x <= 0 || s.y <= 0) return
    const box = `${b.x} ${b.y} ${b.width} ${b.height}`
    svg.setAttribute('viewBox', box)
    svg.setAttribute('width', String(s.x))
    svg.setAttribute('height', String(s.y))
    // This records the drawn camera for DOM-based alignment checks; React does not own these attributes.
    svg.setAttribute('data-camera-viewbox', box)
  }
  const events = ['update-viewport', 'open', 'resize']
  events.forEach(event => viewer.addHandler(event, sync))
  sync()
  return { sync, dispose: () => events.forEach(event => viewer.removeHandler(event, sync)) }
}
