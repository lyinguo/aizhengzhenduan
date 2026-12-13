import { useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { refreshTaskNotifications } from '../lib/taskNotifications'
import { pushToast } from '../components/ui'
import { canCancelAnalysis, isAnalysisBusy } from './analysisRequest'
import type { JobBrief, JobCreate, ViewerSource } from './types'

interface Run {
  job?: JobBrief | null
  creating?: boolean
  cancelling?: boolean
  error?: string | null
  queryError?: string | null
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error)

// Each source represents one slide and environment. Two kinds may share the same weights.
export function useModelJobs(source: ViewerSource | null, kind: string, enabled: boolean,
  requestedId: string | null, onSubmitted: (id: string, reusedKind?: string) => void, onCompleted: (id: string) => void, navigationKey?: string) {
  // SlideViewer is keyed by project, slide and model environment.
  const [runs, setRuns] = useState<Partial<Record<string, Run>>>({})
  const requests = useMemo(() => new Set<string>(), [source])
  const current = useRef({ source, kind, requestedId, onSubmitted, onCompleted })
  current.current = { source, kind, requestedId, onSubmitted, onCompleted }
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [source])

  const run = runs[kind]
  const job = requestedId && requestedId !== run?.job?.id ? null : run?.job ?? null
  const creating = Boolean(run?.creating)
  const cancelling = Boolean(run?.cancelling)
  const checking = enabled && (requestedId ? !job : run?.job === undefined) && !run?.queryError && !creating
  const update = (patch: Run, target = kind) => {
    if (!mounted.current || current.current.source !== source) return
    setRuns(previous => ({ ...previous, [target]: { ...previous[target], ...patch } }))
  }

  // One slide-wide read for the other cards. Never write a stale response
  // over a submission, cancellation or a more recent poll of the selected tab.
  const [activity, setActivity] = useState<JobBrief[]>([])
  const [activityError, setActivityError] = useState(false)
  const activityRevision = useRef(0)
  const rememberJob = (next: JobBrief) => {
    if (!mounted.current || current.current.source !== source) return
    activityRevision.current++
    setActivity(previous => [next, ...previous.filter(item => item.kind !== next.kind)])
  }
  useEffect(() => {
    if (!enabled || !source?.getActiveJobs) return
    let stopped = false
    let timer = 0
    const poll = async () => {
      try {
        const revision = activityRevision.current
        const next = await source.getActiveJobs!()
        if (!stopped && revision === activityRevision.current) {
          setActivity(next)
          setActivityError(false)
        }
      } catch { if (!stopped) setActivityError(true) }
      if (!stopped) timer = window.setTimeout(poll, 5000)
    }
    void poll()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [source, enabled])

  // A job can start in another browser after the selected tab's initial lookup returned null.
  // An explicit link always wins, including when inspecting a previous attempt.
  const observedId = requestedId || activity.find(item => item.kind === kind && isAnalysisBusy(item))?.id
  // Poll full job details for the visible tab. On return, follow its last job even if it finished
  // while hidden and therefore no longer appears in the active-only API.
  useEffect(() => {
    if (!enabled || !source?.getActiveJob || !source.getJob || creating || cancelling) return
    let stopped = false
    let timer = 0
    // A deep link identifies an attempt, not simply the most recent job of that kind.
    let id = observedId || (job && isAnalysisBusy(job) ? job.id : null)
    const stale = () => stopped || current.current.source !== source || current.current.kind !== kind ||
      current.current.requestedId !== requestedId || requests.has(kind)
    const poll = async () => {
      try {
        const next = id ? await source.getJob!(id) : await source.getActiveJob!(kind)
        if (stale()) return
        if ((id && next?.id !== id) || (next && next.kind !== kind)) {
          update({ job: null, queryError: next?.id === id ? '任务与当前模型不匹配' : '未找到指定任务' })
          return
        }
        update({ job: next, queryError: null, ...(job?.id !== next?.id ? { error: null } : {}) })
        if (next && isAnalysisBusy(next)) {
          id = next.id
          timer = window.setTimeout(poll, 2000)
        } else if (next && id) {
          refreshTaskNotifications()
          if (next.state === 'succeeded') {
            // Viewing a previous result is an explicit choice. Do not replace it.
            if (!requestedId || requestedId === next.id) current.current.onCompleted(next.id)
          }
        }
      } catch (err) {
        if (stale()) return
        if (err instanceof ApiError && [401, 403, 404].includes(err.status)) {
          update({ job: null, queryError: '查询任务状态失败：' + message(err) })
          return
        }
        update({ queryError: '查询任务状态失败，将自动重试：' + message(err) })
        timer = window.setTimeout(poll, 5000)
      }
    }
    void poll()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [source, kind, requestedId, observedId, enabled, creating, cancelling, requests, navigationKey])

  const submit = async (body: JobCreate, background = false) => {
    const target = body.kind
    const other = target !== kind
    if (!enabled || !source?.createJob || requests.has(target)) return
    if (other ? !background || !source.getActiveJob : checking || isAnalysisBusy(job)) return
    requests.add(target)
    update({ creating: true, error: null, queryError: null }, target)
    try {
      if (other || (requestedId && !isAnalysisBusy(job) && source.getActiveJob)) {
        const existing = await source.getActiveJob!(target)
        if (!mounted.current || current.current.source !== source) return
        if (existing && isAnalysisBusy(existing)) {
          rememberJob(existing)
          if (!other && requestedId !== existing.id && current.current.kind === target &&
              current.current.requestedId === requestedId) {
            current.current.onSubmitted(existing.id)
          }
          update({ job: existing }, target)
          pushToast('此模型在后台处理，可切换其他模型继续识别。', 'info')
          return
        }
      }
      const created = await source.createJob(body)
      if (created.reused && created.state === 'succeeded' && created.kind === target) {
        const active = current.current
        if (!mounted.current || active.source !== source) return
        update({ job: created }, target)
        pushToast('已复用保存结果，未重复识别。', 'success')
        if (active.kind === kind && active.requestedId === requestedId) active.onSubmitted(created.id, target)
        return
      }
      refreshTaskNotifications()
      pushToast('任务已提交，可切换其他模型继续识别。', 'info')
      update({ job: created }, target)
      rememberJob(created)
      const active = current.current
      if (!other && mounted.current && active.source === source && active.kind === kind && active.requestedId === requestedId) {
        active.onSubmitted(created.id)
      }
    } catch (err) {
      const error = '发起分析失败：' + message(err)
      update({ error }, target)
      pushToast(error, 'error')
    } finally {
      requests.delete(target)
      update({ creating: false }, target)
    }
  }

  const cancel = async () => {
    if (!source?.projectId || !job || !canCancelAnalysis(job) || requests.has(kind)) return
    requests.add(kind)
    update({ cancelling: true })
    try {
      const response = await api.post<JobBrief>(`/projects/${source.projectId}/jobs/${job.id}/cancel`)
      rememberJob(response)
      update({ job: response, error: null, queryError: null })
      if (response.state === 'canceled') pushToast('任务已取消', 'success')
      refreshTaskNotifications()
    } catch (err) {
      update({ error: '取消任务失败：' + message(err) })
    } finally {
      requests.delete(kind)
      update({ cancelling: false })
    }
  }

  const cardRun = (target: string) => {
    const listed = activity.find(item => item.kind === target && isAnalysisBusy(item))
    const exact = target === kind && !checking && job
    return {
      creating: Boolean(runs[target]?.creating),
      unknown: target === kind ? !!run?.queryError : activityError,
      job: exact && (isAnalysisBusy(exact) || listed?.id === exact.id) ? exact : listed || null,
    }
  }
  return { job, activity, creating, cancelling, checking, submit, cancel, cardRun, error: run?.error || run?.queryError }
}
