import type { IntensityRange, JobResult, LegendItem, NucleusInstance } from './types'

export function resultLegend(result: JobResult | null): LegendItem[] {
  const rows = result?.overlay?.legend?.length ? result.overlay.legend : result?.summary?.counts || []
  return rows.filter((row: { key?: string }) => row.key != null)
    .map((row: LegendItem) => ({ key: String(row.key), label: row.label || String(row.key), color: row.color || '#64748b' }))
}

export function resultClassKeys(result: JobResult | null): string[] {
  return [...new Set(resultLegend(result).map(row => row.key))]
}

export function toggleSingleClass(current: string[], key: string, available: string[]): string[] {
  if (!available.includes(key)) return current
  return current.length === 1 && current[0] === key ? [...available] : [key]
}

export function statisticClassKey(row: { key?: string; label: string }, legend: LegendItem[]): string | undefined {
  if (row.key != null) return legend.some(item => item.key === String(row.key)) ? String(row.key) : undefined
  const matches = legend.filter(item => item.label === row.label)
  return matches.length === 1 ? matches[0].key : undefined
}

export function toggleIntensityRange(current: IntensityRange | null, next: IntensityRange): IntensityRange | null {
  return current?.low === next.low && current?.high === next.high ? null : next
}

export function selectVisibleNuclei(instances: NucleusInstance[], keys: string[]): NucleusInstance[] {
  const selected = new Set(keys)
  return instances.filter(instance => selected.has(instance.type))
}
