import { useIdentity } from '../../components/SessionGate'
/**
 * 切片查看器页面。
 * - 公开演示模式：/viewer 或 /viewer/:slideId（免登录，只读）
 * - 项目模式：/console/viewer?project=<pid>&slide=<sid>（需要登录，可发起分析、保存标注、导出产物）
 * 两种模式共用同一套 UI，仅数据源实现不同（见 src/viewer/sources.ts）。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { PanelRightOpen } from 'lucide-react'
import { api, ApiError } from '../../lib/api'
import { analysisRegion, analysisStatus, isAnalysisBusy } from '../../viewer/analysisRequest'
import { useModelKinds } from '../../viewer/useModelKinds'
import { useModelJobs } from '../../viewer/useModelJobs'
import { useTaskFeed } from '../../components/TaskNotifications'
import { Button, EmptyState, ErrorNotice, Spinner, pushToast } from '../../components/ui'
import InfoBar from '../../viewer/InfoBar'
import ModelTabs from '../../viewer/ModelTabs'
import { analysisName, slideLabel, modelCategory, phasePercent } from '../../lib/clinicalPresentation'
import { modelHistory, resultFileName } from '../../viewer/resultSelection'
import { resolveModel, primaryModels, isBaseKind } from '../../viewer/modelSelection'
import { savedResultCoverage, showSavedResult } from '../../viewer/overlayGeometry'
import { resultClassKeys, toggleIntensityRange, toggleSingleClass } from '../../viewer/layerSelection'
import RightPanel from '../../viewer/RightPanel'
import ProjectPanel from '../../viewer/ProjectPanel'
import Toolbar from '../../viewer/Toolbar'
import ViewerCanvas from '../../viewer/ViewerCanvas'
import { createDemoSource, createProjectSource, type DemoSnapshot } from '../../viewer/sources'
import { useVectorData, useViewerData } from '../../viewer/useSlideData'
import { scopeForRoi, useScopedStatistics } from '../../viewer/useScopedStatistics'
import { TOUR_PHASES, useViewerTour } from '../../viewer/useViewerTour'
import { useViewerFullscreen } from '../../viewer/useViewerFullscreen'
import ViewerHelp from '../../viewer/ViewerHelp'
import { viewerShortcut } from '../../viewer/shortcuts'
import { useViewerGuide } from '../../viewer/useViewerGuide'
import type {
  Interpretation,
  JobCreate,
  IntensityRange,
  PanelTab,
  RoiRect,
  ViewerApi,
  ViewMode,
} from '../../viewer/types'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error ?? '未知错误')
}

export default function ViewerPage({ workbench = false }: { workbench?: boolean }) {
  const [query] = useSearchParams()
  const { slideId } = useParams()
  const location = useLocation()
  const hasProject = Boolean(query.get('project') && query.get('slide'))
  if (workbench && !hasProject) return <Navigate replace to="/console/slides" />
  // Old task notifications open the authenticated workbench, never a writable portal.
  if (!workbench && hasProject && location.pathname === '/viewer') {
    return <Navigate replace to={'/console/viewer' + location.search} />
  }
  if (!workbench) return <FixedDemo requestedSlide={slideId} />
  const slideKey = [query.get('project'), query.get('slide'), query.get('model_environment')].join('/')
  return <SlideViewer key={slideKey} isProject />
}

function FixedDemo({ requestedSlide }: { requestedSlide?: string }) {
  useI18n()
  const [query] = useSearchParams()
  const [demo, setDemo] = useState<{slideId: string; snapshot?: DemoSnapshot} | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let cancelled = false
    const timer = window.setTimeout(() => controller.abort(), 5000)
    async function load() {
      try {
        const response = await fetch('/demo-static/index.json', {
          signal: controller.signal,
        })
        if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
          const snapshot: DemoSnapshot = await response.json()
          const slideId = snapshot.detail?.slide?.id
          if (slideId && snapshot.detail.results?.length && snapshot.assets && snapshot.models) {
            if (!cancelled) setDemo({slideId, snapshot})
            return
          }
        }
      } catch { /* Unconfigured installations still support the public API. */ }
      finally { window.clearTimeout(timer) }
      if (cancelled) return
      const data = await api.get<{demo_slides: Array<{slide_id: string; result_kinds: string[]}>}>('/portal')
      if (!cancelled) setDemo({slideId: data.demo_slides.find(s => s.result_kinds.length)?.slide_id || ''})
    }
    load().catch(err => { if (!cancelled) setError(err) })
    return () => { cancelled = true; controller.abort(); window.clearTimeout(timer) }
  }, [attempt])
  if (error) return <ErrorNotice error={error} onRetry={() => { setError(null); setAttempt(n => n + 1) }} />
  if (!demo) return <Spinner label={t('正在加载切片与结果…')} />
  const { slideId } = demo
  if (!slideId) return <EmptyState title={t('暂无演示结果')} />
  if (requestedSlide !== slideId || query.has('analysis_job')) {
    // An old link can select a model, never a slide or a workbench run.
    const model = query.get('model')
    return <Navigate replace to={'/viewer/' + encodeURIComponent(slideId) + (model ? '?model=' + encodeURIComponent(model) : '')} />
  }
  return <SlideViewer key={slideId} isProject={false} snapshot={demo.snapshot} />
}

function SlideViewer({ isProject, snapshot }: { isProject: boolean; snapshot?: DemoSnapshot }) {
  useI18n()
  useEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }) }, [])
  const params = useParams<{ slideId?: string }>()
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()

  const projectId = searchParams.get('project')
  const slideParam = searchParams.get('slide')
  const modelEnvironment = searchParams.get('model_environment') === 'portal_demo' ? 'portal_demo' : 'production'

  const demoSlideId = params.slideId

  const source = useMemo(() => {
    if (isProject) return createProjectSource(projectId as string, slideParam as string, searchParams.get('analysis_job'), modelEnvironment)
    if (!demoSlideId) return null
    return createDemoSource(demoSlideId, null, snapshot)
  }, [isProject, projectId, slideParam, demoSlideId, modelEnvironment, snapshot])

  const { models, slide, results: loadedResults, history, annotations, loading, error, reload } = useViewerData(source)
  const user = useIdentity()
  const canAnalyze = isProject && (slide?.project_role === 'researcher' || slide?.project_role === 'admin')

  // A notification may switch models without changing the slide or remounting this viewer.
  const modelKey = searchParams.get('model') || ''
  const requestedJob = searchParams.get('analysis_job')
  const previousJob = useRef(requestedJob)
  useEffect(() => {
    if (!isProject) return
    source?.selectResult?.(requestedJob)
    // Handle clearing a pinned result even when it was the newest run, including
    // browser navigation, model changes and version changes.
    if (previousJob.current !== requestedJob && (!requestedJob || history.some(row => row.job_id === requestedJob))) reload()
    previousJob.current = requestedJob
  }, [source, isProject, requestedJob, history, reload])
  const results = useMemo(() => !isProject ? loadedResults : loadedResults.filter(item =>
    item.job_id === requestedJob || !isBaseKind(modelCategory(item.kind)) ||
    !savedResultCoverage(item, slide)?.partial), [isProject, loadedResults, requestedJob, slide])
  const requestedResult = results.find(item => item.job_id === requestedJob)
  const savedKind = !modelKey && (requestedResult?.kind || (!isProject &&
    primaryModels(models).find(model => results.some(item => item.kind === model.kind))?.kind))
  const selectedModel = resolveModel(models, savedKind || modelKey)
  // Specialist tasks stay under their parent card. The portal remains read-only.
  const projectTask = (kind: string) => isBaseKind(modelCategory(kind))
  const historyOnlyKind = selectedModel && !(isProject ? projectTask(selectedModel.kind) : isBaseKind(selectedModel.kind))
  const activeModel = selectedModel && historyOnlyKind && !loading &&
    !results.some(item => item.kind === selectedModel.kind) ? primaryModels(models)[0] : selectedModel
  const historicalOnly = Boolean(historyOnlyKind && activeModel === selectedModel)

  const records = useMemo(() => modelHistory(history, activeModel?.kind || ''), [history, activeModel?.kind])
  const handleModelSelect = useCallback(
    (key: string) => {
      const next = new URLSearchParams(searchParams)
      next.set('model', key)
      if (key !== activeModel?.key) {
        next.delete('model_version_id')
        next.delete('analysis_job')
      }
      navigate({ search: '?' + next.toString(), hash: location.hash }, { replace: true })
    },
    [searchParams, navigate, location.hash, activeModel?.key],
  )

  const saved = results.find(item => item.kind === activeModel?.kind) ?? null
  // A notification points to one attempt. Never put a different run's overlay,
  // statistics or export button under the selected attempt's progress.
  const result = isProject && requestedJob && saved?.job_id !== requestedJob ? null : saved

  const [visibleClasses, setVisibleClasses] = useState<string[]>([])
  const [intensityRange, setIntensityRange] = useState<IntensityRange | null>(null)
  const [opacity, setOpacity] = useState(60)

  useEffect(() => {
    const overlay = result?.overlay
    setVisibleClasses(resultClassKeys(result))
    setIntensityRange(null)
    setOpacity(overlay?.default_opacity !== undefined ? Math.round(overlay.default_opacity * 100) : 60)
    // 仅在切换结果时重置，避免拖动滑块被覆盖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result?.job_id])

  const [viewMode, setViewMode] = useState<ViewMode>('overlay')
  const [roiTool, setRoiTool] = useState(false)
  const [showAnnotations, setShowAnnotations] = useState(false)
  const [selections, setSelections] = useState<(RoiRect | null)[]>([null])
  const roi = selections[selections.length - 1]
  const setRoi = useCallback((next: RoiRect | null) => {
    setRoiTool(false)
    setSelections(previous => {
      const last = previous[previous.length - 1]
      if (last === next || (last && next && last.x === next.x && last.y === next.y &&
          last.width === next.width && last.height === next.height)) return previous
      return [...previous.slice(-30), next]
    })
  }, [])
  const undoRoi = useCallback(() => {
    setRoiTool(false)
    setSelections(previous => previous.length > 1 ? previous.slice(0, -1) : previous)
  }, [])
  const [split, setSplit] = useState(50)
  const [panelTab, setPanelTab] = useState<PanelTab>('layers')
  const [panelOpen, setPanelOpen] = useState(true)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)

  const apiRef = useRef<ViewerApi | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const panelScrollRef = useRef<HTMLDivElement>(null)
  const [located, setLocated] = useState<{ jobId: string } | null>(null)
  const fullscreen = useViewerFullscreen()
  const coverage = savedResultCoverage(result, slide)
  const pinnedPartial = Boolean(isProject && requestedJob && coverage?.partial)
  // The viewer stays mounted across tabs. Removing the overlay clip alone
  // leaves the camera zoomed in on the previous ROI.
  const localView = Boolean(roi || pinnedPartial)
  const wasLocal = useRef(false)
  useLayoutEffect(() => {
    if (wasLocal.current && !localView) {
      apiRef.current?.goHome()
      setLocated(null)
    }
    wasLocal.current = localView
  }, [localView])
  const clearScope = useCallback(() => {
    setRoi(null)
    if (!pinnedPartial) return
    const next = new URLSearchParams(searchParams)
    next.delete('analysis_job')
    if (activeModel) next.set('model', activeModel.key)
    navigate({search:'?' + next.toString(), hash: location.hash}, {replace:true})
  }, [pinnedPartial, setRoi, searchParams, activeModel, navigate, location.hash])
  useEffect(() => {
    if (!located) return
    if (located.jobId !== result?.job_id || viewMode !== 'overlay') {
      setLocated(null)
      return
    }
    // Wait for the panel to reopen before measuring the available viewport.
    const stage = stageRef.current
    stage?.focus({ preventScroll: true })
    if (!fullscreen.active) stage?.scrollIntoView({ block: 'center', inline: 'nearest' })
    panelScrollRef.current?.scrollTo({ top: 0 })
    const timer = window.setTimeout(() => setLocated(null), 2400)
    return () => window.clearTimeout(timer)
  }, [located, result?.job_id, viewMode, fullscreen.active])
  const handleViewModeChange = (mode: ViewMode) => {
    stopPlayback()
    setViewMode(mode)
  }
  const handleViewResult = () => {
    if (!result) return
    showSavedResult(result,slide,{
      stopPlayback,
      roi,
      stopDrawing: () => setRoiTool(false),
      resetFilters:nextOpacity=>{setVisibleClasses(resultClassKeys(result));setIntensityRange(null);setOpacity(nextOpacity)},
      showOverlay: () => {
        setViewMode('overlay')
        setPanelOpen(true)
        setPanelTab('layers')
        setLocated({ jobId: result.job_id })
      },
      fitRect:bounds=>apiRef.current?.fitRect(bounds),
    })
  }
  const interpretationRequest = useRef(0)
  const statistics = useScopedStatistics(source, result?.job_id, roi)
  const panelResult = result ? { ...result, summary: statistics.summary || (roi ? null : result.summary) } : null
  const tourModels = primaryModels(models)
  const tour = useViewerTour(tourModels, results, `${source?.mode}:${source?.projectId || ''}:${source?.slideId}`, activeModel?.key || modelKey, viewMode, handleModelSelect, setViewMode)
  const applyGuidePhase = (phase: number) => {
    if (phase === 0) { setViewMode('original'); apiRef.current?.fitWindow() }
    else if (phase === 1) {
      if (roi) apiRef.current?.fitRect(roi)
      else apiRef.current?.zoomIn()
    } else setViewMode(phase === 2 ? 'overlay' : 'compare')
  }

  const guide = useViewerGuide(`${source?.mode}:${source?.projectId || ''}:${source?.slideId}`, Boolean(slide && result && !loading), applyGuidePhase)
  const lastPlayback = useRef<'model' | 'guide'>('model')
  const stopPlayback = useCallback(() => { tour.stop(); guide.stop() }, [tour.stop, guide.stop])
  const handleModelPlayback = () => { lastPlayback.current = 'model'; guide.stop(); tour.toggle() }
  const handleGuidePlayback = () => { lastPlayback.current = 'guide'; tour.stop(); setRoiTool(false); guide.toggle() }
  const togglePlayback = () => lastPlayback.current === 'guide' ? handleGuidePlayback() : handleModelPlayback()
  const handleGuideStep = (phase: number) => { lastPlayback.current = 'guide'; tour.stop(); setRoiTool(false); guide.select(phase) }

  const { vector, loading: vectorLoading } = useVectorData(
    source,
    result?.job_id ?? null,
    Boolean(result?.vector),
  )

  // 切换切片时重置视图状态
  useLayoutEffect(() => {
    if (!isProject) return
    setSelections([null])
    setRoiTool(false)
  }, [isProject, activeModel?.kind])
  useEffect(() => {
    setSelections([null])
    setRoiTool(false)
    setViewMode('overlay')
    setInterpretation(null)
    setInterpretationError(null)
  }, [source])

  // ---------------------------------------------------------------- AI 解读
  const [interpretation, setInterpretation] = useState<Interpretation | null>(null)
  const [interpreting, setInterpreting] = useState(false)
  const [interpretationError, setInterpretationError] = useState<unknown>(null)
  const scopeKey = JSON.stringify(scopeForRoi(roi))
  useEffect(() => {
    interpretationRequest.current += 1
    setInterpretation(null)
    setInterpretationError(null)
    setInterpreting(false)
  }, [source, scopeKey])

  const handleInterpret = useCallback(async () => {
    if (!source?.interpret) return
    const requestId = ++interpretationRequest.current
    setInterpreting(true)
    setInterpretationError(null)
    setPanelTab('ai')
    setPanelOpen(true)
    setDrawerOpen(true)
    try {
      const data = await source.interpret({
        job_ids: results.map((item) => item.job_id),
        scope: roi
          ? {
              type: 'roi',
              geometry: {
                min_x: Math.round(roi.x),
                min_y: Math.round(roi.y),
                max_x: Math.round(roi.x + roi.width),
                max_y: Math.round(roi.y + roi.height),
              },
            }
          : { type: 'whole_slide' },
      })
      if (requestId === interpretationRequest.current) setInterpretation(data)
    } catch (err) {
      if (requestId === interpretationRequest.current) setInterpretationError(err)
      pushToast(`解读失败：${errorMessage(err)}`, 'error')
    } finally {
      if (requestId === interpretationRequest.current) setInterpreting(false)
    }
  }, [source, results, roi])

  // ---------------------------------------------------------------- 保存视图
  const [saving, setSaving] = useState(false)

  const handleSaveView = useCallback(async () => {
    const viewer = apiRef.current
    if (!viewer || !slide) return
    setSaving(true)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const safeName = slide.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')
    try {
      const ok = await viewer.exportPng(`${safeName}-${stamp}.png`)
      if (ok) pushToast('已导出当前视图 PNG', 'success')
    } finally { setSaving(false) }
  }, [slide])

  // ---------------------------------------------------------------- 项目模式：发起分析与轮询
  const { items: kinds, warning: modelWarning, refreshing, retry: retryModels } = useModelKinds(source, canAnalyze)
  const kindsLoading = refreshing && !kinds.length && !modelWarning
  const [savingAnnotation, setSavingAnnotation] = useState(false)
  const [exporting, setExporting] = useState(false)

  const { job: pendingJob, activity, creating: creatingJob, cancelling: cancellingJob, checking: checkingJob,
    error: jobQueryError, submit, cardRun, cancel: handleCancelJob } = useModelJobs(
    source, activeModel?.kind || '', Boolean(isProject && activeModel && !historicalOnly),
    requestedJob,
    (id, reusedKind) => { // Follow a submission only while the same model is still open.
      const next = new URLSearchParams(searchParams)
      next.set('analysis_job', id)
      const target = reusedKind ? models.find(item => item.kind === reusedKind) : activeModel
      if (target) next.set('model', target.key)
      if (reusedKind) {
        if (reusedKind !== activeModel?.kind) next.delete('model_version_id')
        setViewMode('overlay')
        setRoiTool(false)
      }
      navigate({ search: '?' + next.toString(), hash: location.hash }, { replace: true })
    },
    id => {
      if (result?.job_id === id) return
      source?.selectResult?.(requestedJob)
      setViewMode('overlay')
      setRoiTool(false)
      reload()
    },
    location.key,
  )

  // The slide-wide poll sees a job disappear on completion. The inbox also
  // covers short jobs that start and finish between two slide polls.
  const feed = useTaskFeed()
  const lastActive = useRef<string[]>([])
  const refreshed = useRef(new Set<string>())
  useEffect(() => {
    if (!isProject || loading || error || !slide) return
    const active = new Set(activity.map(item => item.id))
    const savedIds = new Set(history.map(item => item.job_id))
    const changed = lastActive.current.filter(id => !active.has(id))
    lastActive.current = [...active]
    for (const item of feed?.items || []) {
      if (item.project_id === projectId && item.slide_id === slideParam &&
          item.state === 'succeeded' && projectTask(item.kind)) changed.push(item.id)
    }
    const missing = changed.filter(id => !savedIds.has(id) && !refreshed.current.has(id))
    if (!missing.length) return
    missing.forEach(id => refreshed.current.add(id))
    reload()
  }, [activity, feed, history, isProject, loading, error, slide, projectId, slideParam, reload])

  useEffect(() => {
    if (!isProject || !source) return
    const onRemoved = (event: Event) => {
      const id = (event as CustomEvent<string>).detail
      if (requestedJob !== id && !history.some(row => row.job_id === id)) return
      refreshed.current.add(id)
      if (requestedJob === id) {
        source.selectResult?.(null)
        const next = new URLSearchParams(searchParams)
        next.delete('analysis_job')
        navigate({search: '?' + next.toString(), hash: location.hash}, { replace: true })
      } else reload()
      if (result?.job_id === id) {
        setViewMode('original')
        setRoi(null)
      }
    }
    window.addEventListener('lamina-result-removed', onRemoved)
    return () => window.removeEventListener('lamina-result-removed', onRemoved)
  }, [source, isProject, requestedJob, result, history, searchParams, navigate, location.hash, reload])

  const handleSelectResult = (id: string) => {
    if (!records.some(row => row.item.job_id === id) || id === result?.job_id) return
    stopPlayback()
    setRoi(null)
    setViewMode('overlay')
    source?.selectResult?.(id)
    const next = new URLSearchParams(searchParams)
    next.set('analysis_job', id)
    navigate({ search: '?' + next.toString(), hash: location.hash }, { replace: true })
    if (!isProject) reload()
  }

  const handleCreateJob = (body: JobCreate) => {
    if (!canAnalyze || !projectTask(body.kind) || body.kind !== activeModel?.kind) return
    stopPlayback()
    void submit(body)
  }

  const handleSaveAnnotation = useCallback(
    async (label: string) => {
      if (!source?.createAnnotation || !roi || !slide) return
      const bounds = analysisRegion('rect', roi, slide)!
      setSavingAnnotation(true)
      try {
        await source.createAnnotation({
          type: 'rectangle',
          geometry: {
            min_x: bounds.x,
            min_y: bounds.y,
            max_x: bounds.x + bounds.width,
            max_y: bounds.y + bounds.height,
          },
          label: label || undefined,
          color: '#F2A03D',
        })
        pushToast('已保存为标注', 'success')
        reload()
      } catch (err) {
        pushToast(
          err instanceof ApiError && err.status === 403
            ? '保存标注需要研究员及以上角色'
            : `保存标注失败：${errorMessage(err)}`,
          'error',
        )
      } finally {
        setSavingAnnotation(false)
      }
    },
    [source, roi, slide, reload],
  )

  const deleteAnnotation = async (id: string) => {
    if (!source?.deleteAnnotation || savingAnnotation ||
        !window.confirm(t('删除这条已保存的标注？识别结果将保留。'))) return
    setSavingAnnotation(true)
    try {
      await source.deleteAnnotation(id)
      const g = annotations.find(item => item.id === id)?.geometry
      const region = slide && roi && analysisRegion('rect', roi, slide)
      if (g && region && g.min_x === region.x && g.min_y === region.y &&
          g.max_x === region.x + region.width && g.max_y === region.y + region.height) {
        // Clear the overlapping temporary box only if the user hasn't drawn another one.
        setSelections(previous => previous[previous.length - 1] === roi ? [...previous.slice(-30), null] : previous)
      }
      pushToast('标注已删除', 'success')
      reload()
    } catch (err) {
      pushToast(errorMessage(err), 'error')
    } finally {
      setSavingAnnotation(false)
    }
  }

  const handleExportJob = useCallback(async () => {
    const entry = records.find(row => row.item.job_id === result?.job_id)
    if (!source?.exportJob || !slide || !result || !entry || result.kind !== entry.item.kind) return
    setExporting(true)
    try {
      const name = resultFileName(slideLabel(slide.name, slide.tags), t(analysisName(result.kind)), entry)
      await source.exportJob(result.job_id, name)
      pushToast(t('已开始下载分析结果'), 'success')
    } catch (err) {
      pushToast(`导出失败：${errorMessage(err)}`, 'error')
    } finally {
      setExporting(false)
    }
  }, [source, slide, result, records])

  // ---------------------------------------------------------------- 快捷键
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const action = viewerShortcut(event, {
        editing: Boolean(target?.closest('input,textarea,select,[contenteditable="true"]') || target?.isContentEditable),
        interactive: Boolean(target?.closest('button,a,[role="button"],[role="tab"],[role="checkbox"],[role="slider"]')),
        dialog: Boolean(document.querySelector('[role="dialog"][aria-modal="true"]')),
      })
      if (!action) return
      if (action === 'clearRoi' || action === 'undoRoi') {
        if (action === 'clearRoi' ? !roi && !pinnedPartial && !roiTool : selections.length < 2) return
        event.preventDefault()
        stopPlayback()
        if (action === 'clearRoi') clearScope()
        else undoRoi()
        return
      }
      if (action === 'escape') {
        stopPlayback()
        setRoiTool(false)
        setHelpOpen(false)
        setDrawerOpen(false)
        return
      }
      if (action === 'play') { togglePlayback(); event.preventDefault(); return }
      const viewer = apiRef.current
      if (!viewer) return
      if (action === 'roi') {
        stopPlayback()
        setRoiTool(current => !current)
        event.preventDefault()
      } else if (action === 'in') {
        stopPlayback()
        viewer.zoomIn()
        event.preventDefault()
      } else if (action === 'out') {
        stopPlayback()
        viewer.zoomOut()
        event.preventDefault()
      } else if (action === 'home') {
        stopPlayback()
        viewer.goHome()
        event.preventDefault()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [togglePlayback, stopPlayback, roi, selections.length, clearScope, undoRoi, pinnedPartial, roiTool])

  const handleToggleClass = useCallback((key: string) => {
    stopPlayback()
    setIntensityRange(null)
    setViewMode('overlay')
    setVisibleClasses((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    )
  }, [])
  const handleSelectClass = (key: string) => {
    const available = resultClassKeys(result)
    if (!available.includes(key)) return
    stopPlayback()
    setVisibleClasses(current => toggleSingleClass(current, key, available))
    setIntensityRange(null)
    setViewMode('overlay')
    setOpacity(current => current || 60)
  }
  const handleSelectIntensity = (range: IntensityRange) => {
    stopPlayback()
    setIntensityRange(current => toggleIntensityRange(current, range))
    setViewMode('overlay')
    setOpacity(current => current || 60)
  }
  const handleResetFilters = () => {
    stopPlayback()
    setVisibleClasses(resultClassKeys(result))
    setIntensityRange(null)
    setViewMode('overlay')
  }

  const canvas = () => {
    // Keep the existing viewer mounted during a same-slide result refresh.
    if (loading && (!slide || source?.slideId !== slide.id)) {
      return (
        <div className="flex h-full items-center justify-center bg-canvas">
          <div className="rounded-xl bg-sand-50 px-6">
            <Spinner label={t("正在加载切片与结果…")} />
          </div>
        </div>
      )
    }
    if (error) {
      return (
        <div className="flex h-full items-center justify-center bg-canvas p-6">
          <div className="w-full max-w-md rounded-2xl bg-sand-50 p-4">
            <ErrorNotice error={error} onRetry={reload} />
            {t(error instanceof ApiError && error.status === 401 ? (
              <p className="mt-3 text-xs text-ink-500">{t("项目模式需要登录，请先前往工作台登录。")}</p>
            ) : null)}
          </div>
        </div>
      )
    }
    if (!source || !slide) {
      return (
        <div className="flex h-full items-center justify-center bg-canvas p-6">
          <div className="w-full max-w-md rounded-2xl bg-sand-50 p-4">
            <EmptyState title={t("没有可用的切片")} description={t("请从首页进入演示切片，或在项目中选择切片。")} />
          </div>
        </div>
      )
    }
    return (
      <ViewerCanvas
        source={source}
        slide={slide}
        result={result}
        overlayVisible={viewMode !== 'original'}
        overlayOpacity={opacity / 100}
        visibleClasses={visibleClasses}
        intensityRange={intensityRange}
        vector={vector}
        annotations={!isProject || showAnnotations ? annotations : []}
        compare={viewMode === 'compare'}
        split={split}
        onSplitChange={setSplit}
        roiTool={roiTool}
        roi={roi}
        onRoiChange={setRoi}
        apiRef={apiRef}
      />
    )
  }

  const panel = (
    <RightPanel
      scrollRef={panelScrollRef}
      source={source}
      statsLoading={statistics.loading}
      statsError={statistics.error}
      onRetryStats={statistics.retry}
      tab={panelTab}
      onTabChange={setPanelTab}
      mode={isProject ? 'project' : 'demo'}
      slide={slide as NonNullable<typeof slide>}
      model={activeModel}
      results={results}
      result={panelTab === 'analysis' ? result : panelResult}
      overlay={result?.overlay ?? null}
      visibleClasses={visibleClasses}
      onToggleClass={handleToggleClass}
      onSelectClass={handleSelectClass}
      intensityRange={intensityRange}
      onSelectIntensity={handleSelectIntensity}
      onResetFilters={handleResetFilters}
      opacity={opacity}
      onOpacityChange={setOpacity}
      vector={vector}
      vectorLoading={vectorLoading}
      roi={roi}
      onClearRoi={clearScope}
      onFitRoi={() => roi && apiRef.current?.fitRect(roi)}
      onLocateEvidence={(geometry, kind) => {
        const target = models.find((item) => item.kind === kind)
        // An explicit evidence location wins over the default whole-slide camera.
        if (target && target.kind !== activeModel?.kind) wasLocal.current = false
        if (target) handleModelSelect(target.key)
        apiRef.current?.fitRect({ x: geometry.min_x, y: geometry.min_y,
          width: geometry.max_x - geometry.min_x, height: geometry.max_y - geometry.min_y })
      }}
      interpretation={interpretation}
      interpreting={interpreting}
      interpretationError={interpretationError}
      onInterpret={handleInterpret}
      kinds={kinds}
      history={records}
      onSelectResult={handleSelectResult}
      onCreateJob={handleCreateJob}
      creatingJob={creatingJob}
      pendingJob={pendingJob}
      annotations={annotations}
      onSaveAnnotation={canAnalyze ? handleSaveAnnotation : undefined}
      canDeleteAnnotation={annotation => canAnalyze && (slide?.project_role === 'admin' || Boolean(user && user.id === annotation.creator_id))}
      onDeleteAnnotation={deleteAnnotation}
      onSelectAnnotation={bounds => { stopPlayback(); setRoi(bounds); apiRef.current?.fitRect(bounds) }}
      savingAnnotation={savingAnnotation}
      onExportJob={handleExportJob}
      exporting={exporting}
      onCollapse={() => setPanelOpen(false)}
    />
  )

  return (
    <section ref={fullscreen.ref} id="workspace" data-fullscreen-mode={fullscreen.mode} className={`lamina-container py-4 ${fullscreen.active ? 'viewer-fullscreen' : ''}`}>
      <div className="viewer-heading mb-4">
        <h1 className="text-xl font-semibold text-ink">{t(isProject ? '阅片工作台' : '模型效果演示')}</h1>
      </div>
      <div className={`viewer-grid grid items-start gap-5 ${panelOpen ? 'lg:grid-cols-[minmax(0,1fr)_330px]' : ''}`}>
      <div className="viewer-main min-w-0 overflow-hidden rounded-2xl border border-white bg-white/70 shadow-card">
      <div className="viewer-controls">
      <InfoBar
        mode={isProject ? 'project' : 'demo'}
        slide={slide}
        model={activeModel}
        result={result}
        onInterpret={handleInterpret}
        interpreting={interpreting}
        onSaveView={handleSaveView}
        saving={saving}
        onTogglePanel={() => setDrawerOpen(true)}
      />

      <ModelTabs
        slide={slide}
        models={models}
        activeKey={activeModel?.key || ''}
        statusFor={canAnalyze && !historicalOnly && slide ? kind => {
          const { job, creating, unknown } = cardRun(kind)
          if (unknown && !creating) return t('正在核对任务状态')
          if (creating || isAnalysisBusy(job)) {
            const progress = job?.state === 'running' && job.total_units
              ? ' · ' + phasePercent(job) + '%' : ''
            return t(analysisStatus(job, kind, null, creating)) + progress
          }
          return undefined
        } : undefined}
        results={results}
        source={source}
        onSelect={(key) => {
          stopPlayback()
          const target = models.find(model => model.key === key)
          const live = target && cardRun(target.kind).job
          if (isProject && target && live && isAnalysisBusy(live)) {
            const next = new URLSearchParams(searchParams)
            next.set('analysis_job', live.id)
            next.set('model', target.key)
            next.delete('model_version_id')
            navigate({ search: '?' + next.toString(), hash: location.hash }, { replace: true })
          } else handleModelSelect(key)
        }}
      />

      {canAnalyze && !historicalOnly && modelWarning && (
        <div role="status" aria-label={t('模型版本更新状态')} className="flex items-center justify-between gap-2 border-b border-sand-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {t(modelWarning)}
          <button type="button" disabled={refreshing} onClick={retryModels} className="shrink-0 font-medium text-pine-700 underline disabled:opacity-50">
            {t(refreshing ? '正在重试' : '重试')}
          </button>
        </div>
      )}
      {historicalOnly ? <p role="status" className="border-b border-sand-300 px-3 py-2 text-sm text-ink-600">
        {t('专项历史结果')} · {t(activeModel?.title || '')}
      </p> : canAnalyze && slide ? kindsLoading ? <div className="p-3"><Spinner label={t('正在检查模型与分析权限…')} /></div> : kinds.length || pendingJob ? <ProjectPanel
        key={`${source?.mode}:${source?.slideId}:${activeModel?.kind}`}
        thumbnailUrl={source?.thumbnailUrl()}
        kinds={kinds} defaultKind={activeModel?.kind || ''} roi={roi} roiTool={roiTool} slide={slide}
        onScopeChange={scope => {
          stopPlayback()
          if (scope === 'whole_slide') clearScope()
          else setRoiTool(true)
        }}
        creating={creatingJob} pendingJob={pendingJob} result={result} error={jobQueryError}
        onViewResult={handleViewResult}
        onCancelJob={pendingJob?.can_manage ? () => void handleCancelJob() : undefined} cancellingJob={cancellingJob}
        checkingJob={checkingJob}
        requestedVersion={searchParams.get('model_version_id') || (requestedJob && result?.model_version_id) || undefined}
        onChooseVersion={(kind, id) => {
          const target = models.find(m => m.kind === kind)
          if (!target || modelCategory(kind) !== modelCategory(activeModel?.kind || '')) return
          stopPlayback()
          const next = new URLSearchParams(searchParams)
          next.set('model', target.key)
          if (id) next.set('model_version_id', id)
          else next.delete('model_version_id')
          next.delete('analysis_job')
          source?.selectResult?.(null)
          navigate({search:'?' + next.toString(), hash:location.hash}, {replace:true})
        }}
        onCreateJob={handleCreateJob} onUseSavedRegion={region => { stopPlayback(); setRoi(region); setRoiTool(false) }}
        onExportJob={handleExportJob} exporting={exporting} canExport={Boolean(result)}
      /> : modelWarning ? null : <EmptyState title={t('暂无可用模型')} /> : null}
      </div>
        <Toolbar
          viewMode={viewMode}
          onViewModeChange={handleViewModeChange}
          roiTool={roiTool}
          onRoiToolToggle={() => { stopPlayback(); setRoiTool((value) => !value) }}
          onClearRoi={() => { stopPlayback(); clearScope() }}
          onExitPartial={pinnedPartial ? () => { stopPlayback(); clearScope() } : undefined}
          showAnnotations={showAnnotations}
          onToggleAnnotations={isProject && annotations.length ? () => setShowAnnotations(value => !value) : undefined}
          onUndoRoi={selections.length > 1 ? () => { stopPlayback(); undoRoi() } : undefined}
          hasRoi={Boolean(roi || roiTool)}
          onZoomIn={() => { stopPlayback(); apiRef.current?.zoomIn() }}
          onZoomOut={() => { stopPlayback(); apiRef.current?.zoomOut() }}
          onGoHome={() => { stopPlayback(); apiRef.current?.goHome() }}
          fullscreen={fullscreen.active}
          onFullscreenToggle={() => { stopPlayback(); void fullscreen.toggle() }}
          onHelp={() => { stopPlayback(); setHelpOpen(true) }}
          disabled={!slide}
        />

        {isProject && !loading && !result && !requestedJob && !roi && !pendingJob && records.some(row =>
          row.item.summary?.scope && row.item.summary.scope.type !== 'whole_slide') &&
          <p className="px-3 py-2 text-xs text-ink-500">{t('暂无整片结果，局部记录可在“历史与导出”查看。')}</p>}
        {coverage && (!canAnalyze || historicalOnly || kindsLoading || (!kinds.length && !pendingJob)) ? <div role="status" aria-label={t('结果覆盖范围')} className="viewer-result-coverage flex flex-wrap items-center justify-between gap-2 border-b border-sand-300 bg-pine-50 px-3 py-2 text-xs text-pine-700">
          <div className="space-y-1">
            <p><strong>{t(coverage.partial ? '局部结果已保存' : '整片结果已保存')}</strong> · {coverage.bounds.width} × {coverage.bounds.height} px · {t('覆盖全片')} {(coverage.fraction * 100).toFixed(4)}%</p>
            {coverage.partial ? <p>{t('未分析区域不代表阴性。')}</p> : null}
          </div>
          <button type="button" onClick={handleViewResult} aria-label={t('查看已保存结果（定位并叠加）')} className="shrink-0 rounded-lg border border-pine-600 px-2 py-1">{t('定位结果')}</button>
        </div> : null}
        <div ref={stageRef} tabIndex={-1} className="viewer-stage relative h-[520px] min-h-[360px] min-w-0 bg-canvas focus:outline-none lg:h-[560px]" onPointerDown={stopPlayback} onWheel={stopPlayback}>
          {t(canvas())}
          {located && result && located.jobId === result.job_id && viewMode === 'overlay' && (
            <div role="status" className="pointer-events-none absolute left-1/2 top-3 z-20 -translate-x-1/2 whitespace-nowrap rounded-full bg-ink/90 px-4 py-2 text-xs font-medium text-white shadow-panel">
              {t(analysisName(result.kind))} · {t('结果叠加')}
            </div>
          )}
          {t(!panelOpen ? (
            <button
              type="button"
              onClick={() => setPanelOpen(true)}
              aria-label={t("展开结果面板")}
              className="absolute right-3 top-3 z-20 hidden items-center gap-1 rounded-xl border border-sand-300/40 bg-canvas/85 px-2.5 py-1.5 text-xs text-sand-100 shadow-panel hover:bg-canvas lg:inline-flex"
            >
              <PanelRightOpen className="h-3.5 w-3.5" />
              {t("结果面板")}</button>
          ) : null)}
        </div>

      </div>
      {panelOpen && slide ? <div onPointerDown={stopPlayback} className="viewer-panel hidden h-[820px] min-w-0 overflow-hidden rounded-2xl border border-white shadow-card lg:block">{panel}</div> : null}
      </div>
      <details className="viewer-guide mt-4 rounded-xl border border-sand-300 bg-white/60 p-4" aria-label={t('操作导览')}>
        <summary className="cursor-pointer text-sm text-ink-500">{t('操作帮助与导览')}</summary>
        <div className="mt-4 mb-4 flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-sm font-semibold text-pine-700">{t('连续四步导览')}</h2><p className="mt-1 text-xs text-ink-500">{t('单独启动后会缩放视野；手动操作会停止导览。')}</p></div>
          <div className="flex items-center gap-2"><Button disabled={!guide.available} onClick={handleGuidePlayback} size="sm">{t(guide.running ? '暂停导览' : guide.finished ? '重新播放导览' : guide.phase >= 0 ? '继续导览' : '播放四步导览')}</Button>
            <Button disabled={guide.phase < 0} onClick={guide.stop} size="sm" variant="secondary">{t('停止导览')}</Button></div>
        </div>
        <p role="status" aria-label={t('导览进度')} className="mb-3 text-xs text-ink-500">{t(guide.finished ? '导览已完成' : guide.phase < 0 ? '导览未启动' : guide.running ? '导览播放中' : '导览已暂停')}{guide.phase >= 0 ? ` · ${guide.phase + 1}/4 · ${t(TOUR_PHASES[guide.phase])}` : ''}</p>
        <div className="grid gap-3 sm:grid-cols-4">{TOUR_PHASES.map((phase, index) => <button key={phase} type="button" disabled={!guide.available} aria-pressed={guide.phase === index} onClick={() => handleGuideStep(index)} className={`rounded-xl border p-4 text-left hover:border-pine-600 disabled:opacity-40 ${guide.phase === index ? 'border-pine-600 bg-pine-50' : 'border-sand-300 bg-white'}`}><span className="text-xs text-ink-400">0{index + 1}</span><span className="mt-1 block text-sm font-semibold text-pine-700">{t(phase)}</span></button>)}</div>
        <div className="mt-3 flex items-center gap-3 text-xs text-ink-500">
          <Button size="sm" variant="secondary" disabled={!tour.available} onClick={handleModelPlayback}>{t(tour.running ? '暂停轮播' : '轮播已有模型结果')}</Button>
          <span>{t('播放保持当前视野')}</span>
        </div>
      </details>

      <ViewerHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
      {t(drawerOpen && slide ? (
        <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true" aria-label={t("结果面板")}>
          <div className="fixed inset-0 bg-ink/50" onClick={() => setDrawerOpen(false)} />
          <div onPointerDown={stopPlayback} className="relative z-10 ml-auto h-full w-[340px] max-w-[90vw] shadow-panel">{t(panel)}</div>
        </div>
      ) : null)}
    </section>
  )
}
