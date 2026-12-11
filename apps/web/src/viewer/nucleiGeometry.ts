import type { NucleusInstance } from './types'

/** Build each learned contour once per result. Camera changes never rebuild point strings. */
export function indexNucleiGeometry(instances: NucleusInstance[]) {
  return new Map(instances.map(instance => [instance,
    instance.points.map(([x, y], index) => `${index ? 'L' : 'M'}${x},${y}`).join('') + 'Z']))
}

/** One SVG path per actual type, instead of thousands of independently reconciled polygons. */
export function groupNucleiGeometry(index: ReturnType<typeof indexNucleiGeometry>, instances: NucleusInstance[]) {
  const groups = new Map<string, { type: string; count: number; contours: string[] }>()
  for (const instance of instances) {
    const contour = index.get(instance)
    if (!contour) continue
    let group = groups.get(instance.type)
    if (!group) { group = { type: instance.type, count: 0, contours: [] }; groups.set(instance.type, group) }
    group.count++
    group.contours.push(contour)
  }
  return [...groups.values()].map(({ type, count, contours }) => ({ type, count, d: contours.join('') }))
}
