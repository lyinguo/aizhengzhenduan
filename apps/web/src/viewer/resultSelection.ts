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
