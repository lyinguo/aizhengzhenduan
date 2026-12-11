import type { NucleusInstance, RoiRect } from './types'

export const MAX_NUCLEI = 3000
export function indexNuclei(instances: NucleusInstance[]) {
  return instances.map(instance => ({ instance,
    left: Math.min(...instance.points.map(p => p[0])), right: Math.max(...instance.points.map(p => p[0])),
    top: Math.min(...instance.points.map(p => p[1])), bottom: Math.max(...instance.points.map(p => p[1])),
  })).sort((a, b) => (b.instance.score || 0) - (a.instance.score || 0))
}
export function selectNucleiInView(index: ReturnType<typeof indexNuclei>, keys: string[], bounds: RoiRect | null, limit = MAX_NUCLEI) {
  const selected = new Set(keys)
  const rows = index.filter(row => selected.has(row.instance.type) && (!bounds || (
    row.right >= bounds.x && row.left <= bounds.x + bounds.width && row.bottom >= bounds.y && row.top <= bounds.y + bounds.height)))
  return { instances: rows.slice(0, limit).map(row => row.instance), truncated: rows.length > limit }
}
