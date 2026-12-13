import { useEffect, useState } from 'react'
import type { InterpretRequest, ResultSummary, RoiRect, ViewerSource } from './types'

export function scopeForRoi(roi: RoiRect | null): InterpretRequest['scope'] {
  return roi ? { type: 'roi', geometry: { min_x: roi.x, min_y: roi.y, max_x: roi.x + roi.width, max_y: roi.y + roi.height } }
    : { type: 'whole_slide' }
}

/** An old request can never replace a newer scope, even when responses arrive out of order. */
export function useScopedStatistics(source: ViewerSource | null, jobId: string | undefined, roi: RoiRect | null) {
  const [attempt, setAttempt] = useState(0)
  const key = JSON.stringify([source?.mode, source?.projectId, source?.slideId, jobId, scopeForRoi(roi), attempt])
  const [state, setState] = useState<{ key: string; summary: ResultSummary | null; error: unknown } | null>(null)
  useEffect(() => {
    if (!source || !jobId) return
    const controller = new AbortController()
    const { signal } = controller
    let deadline: number | undefined
    const timer = window.setTimeout(async () => {
      deadline = window.setTimeout(() => {
        controller.abort()
        setState({ key, summary: null, error: new Error('统计加载超时，请重试或缩小选区。') })
      }, roi ? 120_000 : 30_000)
      try {
        // The panel only displays the selected job. Other models may span billions of pixels.
        const response = await source.statistics({ job_ids: [jobId], scope: scopeForRoi(roi) }, signal)
        const summary = response.items.find(item => item.job_id === jobId)
        if (!summary) throw new Error('未获取到当前任务的统计结果。')
        if (!signal.aborted) setState({ key, summary, error: null })
      } catch (error) {
        if (!signal.aborted) setState({ key, summary: null, error })
      } finally {
        window.clearTimeout(deadline)
      }
    }, roi ? 180 : 0)
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(deadline)
      controller.abort()
    }
  }, [source, jobId, roi, key])
  const current = state?.key === key ? state : null
  return { summary: current?.summary, loading: !!source && !!jobId && !current,
    error: current?.error, retry: () => setAttempt(value => value + 1) }
}
