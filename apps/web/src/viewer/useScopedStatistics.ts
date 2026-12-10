import { useEffect, useState } from 'react'
import type { InterpretRequest, JobResult, ResultSummary, RoiRect, ViewerSource } from './types'

export function scopeForRoi(roi: RoiRect | null): InterpretRequest['scope'] {
  return roi ? { type: 'roi', geometry: { min_x: roi.x, min_y: roi.y, max_x: roi.x + roi.width, max_y: roi.y + roi.height } }
    : { type: 'whole_slide' }
}

/** An old request can never replace a newer scope, even when responses arrive out of order. */
export function useScopedStatistics(source: ViewerSource | null, results: JobResult[], roi: RoiRect | null) {
  const key = JSON.stringify([source?.mode, source?.projectId, source?.slideId, results.map((r) => r.job_id), scopeForRoi(roi)])
  const [state, setState] = useState<{ key: string; data: Record<string, ResultSummary>; error: unknown }>({ key: '', data: {}, error: null })
  useEffect(() => {
    if (!source || !results.length) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      source.statistics({ job_ids: results.map((r) => r.job_id), scope: scopeForRoi(roi) })
        .then((response) => {
          if (!cancelled) setState({ key, data: Object.fromEntries(response.items.map((item) => [String(item.job_id), item])), error: null })
        })
        .catch((error: unknown) => { if (!cancelled) setState({ key, data: {}, error }) })
    }, 180)
    return () => { cancelled = true; window.clearTimeout(timer) }
    // key includes source identity, selected published jobs, and the full geometry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return { summaries: state.key === key ? state.data : {}, loading: !!results.length && state.key !== key,
    error: state.key === key ? state.error : null }
}
