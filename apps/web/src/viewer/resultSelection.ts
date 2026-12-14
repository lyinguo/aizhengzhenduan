import type { JobResult } from './types'

/** Keep curated full-slide defaults unless a user explicitly selects a saved run. */
export function selectResults(history: JobResult[], preferredId?: string | null): JobResult[] {
  const newest = new Map<string, JobResult>()
  for (const current of history) {
    const previous = newest.get(current.kind)
    const whole = !current.summary?.scope || current.summary.scope.type === 'whole_slide'
    const previousWhole = previous && (!previous.summary?.scope || previous.summary.scope.type === 'whole_slide')
    if (!previous || whole || !previousWhole) newest.set(current.kind, current)
  }
  const selected = history.find(item => item.job_id === preferredId)
  if (selected) newest.set(selected.kind, selected)
  return Array.from(newest.values())
}

// Jobs are persisted as UTC. Older APIs omit the zone on ISO timestamps.
function creationTime(value?: string): number {
  if (!value) return NaN
  return Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(value) ? value : value + 'Z')
}

function localTime(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return ''
  const date = new Date(timestamp)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join(':')
}

/** Result numbers are local to the slide and analysis kind, independent of model weights. */
export function modelHistory(history: JobResult[], kind: string) {
  return history
    .filter(item => item.kind === kind && (!item.state || item.state === 'succeeded'))
    .map(item => ({ item, time: creationTime(item.created_at) }))
    .sort((a, b) => (a.time || 0) - (b.time || 0))
    .map(({ item, time }, index) => ({ item, version: 'V' + (index + 1), created: localTime(time) }))
    .reverse()
}

export type HistoryEntry = ReturnType<typeof modelHistory>[number]

export function resultFileName(slide: string, analysis: string, entry: HistoryEntry): string {
  const safe = slide.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 48)
  return [safe, analysis, entry.version, entry.created.replace(/[-:]/g, '').replace(' ', '-')]
    .filter(Boolean).join('_')
}
