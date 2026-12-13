/**
 * 切片查看器页面。
 * - 公开演示模式：/viewer 或 /viewer/:slideId（登录后只读）
 * - 项目模式：/console/viewer?project=<pid>&slide=<sid>（需要登录，可发起分析、保存标注、导出产物）
 * 两种模式共用同一套 UI，仅数据源实现不同（见 src/viewer/sources.ts）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { PanelRightOpen } from 'lucide-react'
import { api, ApiError } from '../../lib/api'
import { refreshTaskNotifications } from '../../lib/taskNotifications'
import { Button, EmptyState, ErrorNotice, Spinner, pushToast } from '../../components/ui'
import InfoBar from '../../viewer/InfoBar'
import ModelTabs from '../../viewer/ModelTabs'
import { resolveModel, primaryModels, isBaseKind } from '../../viewer/modelSelection'
import { savedResultCoverage, showSavedResult } from '../../viewer/overlayGeometry'
import { resultClassKeys, toggleIntensityRange, toggleSingleClass } from '../../viewer/layerSelection'
import RightPanel from '../../viewer/RightPanel'
import ProjectPanel from '../../viewer/ProjectPanel'
import { isAnalysisBusy } from '../../viewer/analysisRequest'
import Toolbar from '../../viewer/Toolbar'
import ViewerCanvas from '../../viewer/ViewerCanvas'
import { createDemoSource, createProjectSource } from '../../viewer/sources'
import { useVectorData, useViewerData } from '../../viewer/useSlideData'
import { scopeForRoi, useScopedStatistics } from '../../viewer/useScopedStatistics'
import { TOUR_PHASES, useViewerTour } from '../../viewer/useViewerTour'
import { useViewerFullscreen } from '../../viewer/useViewerFullscreen'
import ViewerHelp from '../../viewer/ViewerHelp'
import { viewerShortcut } from '../../viewer/shortcuts'
import { useViewerGuide } from '../../viewer/useViewerGuide'
import SlidePicker from '../../viewer/SlidePicker'
import type {
  Interpretation,
  JobBrief,
  JobCreate,
  JobKindItem,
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
  const slideKey = workbench ? [query.get('project'), query.get('slide')].join('/') : slideId
  return <SlideViewer key={slideKey} isProject={workbench} />
}

function SlideViewer({ isProject }: { isProject: boolean }) {
  useI18n()
  useEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }) }, [])
  const params = useParams<{ slideId?: string }>()
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()

  const projectId = searchParams.get('project')
  const slideParam = searchParams.get('slide')
  const modelEnvironment = searchParams.get('model_environment') === 'portal_demo' ? 'portal_demo' : 'production'

  const [fallbackSlideId, setFallbackSlideId] = useState<string | null>(null)
  const demoSlideId = params.slideId || fallbackSlideId || ''

  // 演示模式下未指定切片时，取已有结果的预置切片
  useEffect(() => {
    if (isProject || params.slideId || fallbackSlideId) return
    let cancelled = false
    api
      .get<{ demo_slides?: Array<{ slide_id: string; result_kinds?: string[] }> }>('/portal')
      .then((data) => {
        if (!cancelled) setFallbackSlideId(data.demo_slides?.find(item => item.result_kinds?.length)?.slide_id || '')
      })
      .catch(() => {
        if (!cancelled) setFallbackSlideId('')
      })
    return () => {
      cancelled = true
    }
  }, [isProject, params.slideId, fallbackSlideId])

  const source = useMemo(() => {
    if (isProject) return createProjectSource(projectId as string, slideParam as string, searchParams.get('analysis_job'), modelEnvironment)
    if (!demoSlideId) return null
    // The selected run is read initially, then changed in place without resetting
    // the source/camera every time the URL or model tab changes.
    return createDemoSource(demoSlideId, searchParams.get('analysis_job'))
  }, [isProject, projectId, slideParam, demoSlideId, modelEnvironment])

  const { models, slideOptions, slide, results, history, annotations, loading, error, reload } = useViewerData(source)

  const [modelKey, setModelKey] = useState(() => searchParams.get('model') || '')
  const requestedJob = searchParams.get('analysis_job')
  const requestedResult = results.find(item => item.job_id === requestedJob)
  const savedKind = !modelKey && (requestedResult?.kind || (!isProject &&
    primaryModels(models).find(model => results.some(item => item.kind === model.kind))?.kind))
  const selectedModel = resolveModel(models, savedKind || modelKey)
  // Old specialist links may open their saved outputs, never change the analysis task behind a base tab.
  const activeModel = selectedModel && !isBaseKind(selectedModel.kind) && !loading &&
    !results.some(item => item.kind === selectedModel.kind) ? primaryModels(models)[0] : selectedModel
  const historicalOnly = Boolean(activeModel && !isBaseKind(activeModel.kind))

  useEffect(() => {
    // The placeholder list cannot validate keys from a not-yet-loaded CMS.
    if (!loading && slide && activeModel && modelKey !== activeModel.key) {
      setModelKey(activeModel.key)
    }
  }, [loading, slide?.id, activeModel?.key, modelKey])

  const handleModelSelect = useCallback(
    (key: string) => {
      setModelKey(key)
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

  const result = useMemo(
    () => (activeModel ? results.find((item) => item.kind === activeModel.kind) ?? null : null),
    [results, activeModel],
  )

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
  const [roi, setRoi] = useState<RoiRect | null>(null)
  const [split, setSplit] = useState(50)
  const [panelTab, setPanelTab] = useState<PanelTab>('layers')
  const [panelOpen, setPanelOpen] = useState(true)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)

  const apiRef = useRef<ViewerApi | null>(null)
  const fullscreen = useViewerFullscreen()
  const coverage = savedResultCoverage(result, slide)
  const handleViewModeChange = (mode: ViewMode) => {
    stopPlayback()
    setViewMode(mode)
  }
  const handleLocateStainRegion = () => {
    showSavedResult(result,slide,{
      stopPlayback,
      clearSelection:()=>{setRoi(null);setRoiTool(false)},
      resetFilters:nextOpacity=>{setVisibleClasses(resultClassKeys(result));setIntensityRange(null);setOpacity(nextOpacity)},
      showOverlay:()=>setViewMode('overlay'),
      fitRect:bounds=>apiRef.current?.fitRect(bounds),
    })
  }
  const interpretationRequest = useRef(0)
  const statistics = useScopedStatistics(source, results, roi)
  const panelResult = result ? { ...result, summary: statistics.summaries[result.job_id] || (roi ? null : result.summary) } : null
  const tourModels = primaryModels(models)
  const tour = useViewerTour(tourModels, results, `${source?.mode}:${source?.projectId || ''}:${source?.slideId}`, modelKey, viewMode, handleModelSelect, setViewMode)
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
  useEffect(() => {
    setRoi(null)
    setRoiTool(false)
    setViewMode('overlay')
    setInterpretation(null)
    setInterpretationError(null)
    setPendingJob(null)
    setPendingJobId(null)
    setJobError(null)
    setJobQueryError(null)
    setCreatingJob(false)
    submittedJobId.current = null
    submittingSource.current = null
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
  const [kinds, setKinds] = useState<JobKindItem[]>([])
  const [kindsError, setKindsError] = useState<unknown>(null)
  const [kindsLoading, setKindsLoading] = useState(false)
  const [refreshingModels,setRefreshingModels]=useState(false)
  const handleRefreshModels=async()=>{
    if(!source?.getKinds||refreshingModels)return
    setRefreshingModels(true)
    try{
      const items=await source.getKinds()
      if(currentSource.current===source){setKinds(items);setKindsError(null);setJobError(null)}
    }catch(err){if(currentSource.current===source)setJobError('刷新模型版本失败：'+errorMessage(err))}
    finally{if(currentSource.current===source)setRefreshingModels(false)}
  }
  const [creatingJob, setCreatingJob] = useState(false)
  const [pendingJob, setPendingJob] = useState<JobBrief | null>(null)
  const [pendingJobId, setPendingJobId] = useState<string | null>(null)
  const [cancellingJob,setCancellingJob] = useState(false)
  const [checkingJob,setCheckingJob] = useState(false)
  const [jobError, setJobError] = useState<string | null>(null)
  const [jobQueryError, setJobQueryError] = useState<string | null>(null)
  const submittedJobId = useRef<string | null>(null)
  const submittingSource = useRef<typeof source>(null)
  const currentSource = useRef(source)
  currentSource.current = source
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [savingAnnotation, setSavingAnnotation] = useState(false)
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    if (!source?.getKinds) {
      setKinds([])
      return
    }
    let cancelled = false
    setRefreshingModels(false)
    setKinds([])
    setKindsError(null)
    setKindsLoading(true)
    source
      .getKinds()
      .then((items) => {
        if (!cancelled) setKinds(items)
      })
      .catch((err) => {
        if (!cancelled) { setKinds([]); setKindsError(err) }
      })
      .finally(() => { if (!cancelled) setKindsLoading(false) })
    return () => {
      cancelled = true
    }
  }, [source])

  useEffect(() => {
    if (source?.projectId && kinds.length && searchParams.get('analysis_job')) {
      setPendingJobId(searchParams.get('analysis_job'))
    }
    // Resume a persisted run once authorization has loaded, not on every poll.
  }, [source, kinds])

  useEffect(() => {
    if (!source?.getActiveJob || !kinds.length || !activeModel || searchParams.get('analysis_job') || pendingJobId || creatingJob || pendingJob?.kind === activeModel.kind) return
    let canceled = false
    setCheckingJob(true)
    source.getActiveJob(activeModel.kind).then(job => {
      if (canceled || !job) return
      setPendingJob(job)
      setPendingJobId(job.id)
      setJobQueryError(null)
    }).catch(err => {
      if (!canceled) setJobQueryError(`查询任务状态失败：${errorMessage(err)}`)
    }).finally(() => { if (!canceled) setCheckingJob(false) })
    return () => { canceled = true; setCheckingJob(false) }
  }, [source, kinds, activeModel?.kind, pendingJobId, creatingJob, pendingJob?.kind])

  const handleSelectResult = (id: string | null) => {
    setPendingJobId(null)
    setPendingJob(null)
    setJobError(null)
    setJobQueryError(null)
    submittedJobId.current = null
    source?.selectResult?.(id)
    const next = new URLSearchParams(searchParams)
    const selected = history.find(item => item.job_id === id)
    const nextModel = models.find(item => item.kind === selected?.kind)
    if (id) next.set('analysis_job', id)
    else next.delete('analysis_job')
    if (nextModel && nextModel.key !== activeModel?.key) {
      stopPlayback()
      setModelKey(nextModel.key)
      next.set('model', nextModel.key)
      next.delete('model_version_id')
    }
    navigate({ search: '?' + next.toString(), hash: location.hash }, { replace: true })
    reload()
  }

  const handleCreateJob = useCallback(
    async (body: JobCreate) => {
      if (!isBaseKind(body.kind) || !source?.createJob || submittingSource.current === source || isAnalysisBusy(pendingJob)) return
      submittingSource.current = source
      setCreatingJob(true)
      setJobError(null)
      setJobQueryError(null)
      stopPlayback()
      try {
        const job = await source.createJob(body)
        refreshTaskNotifications()
        pushToast('任务已提交，可离开页面；进度和结果可在任务与通知中查看。', 'info')
        if (!mounted.current || currentSource.current !== source) return
        submittedJobId.current = job.id
        setPendingJob(job)
        setPendingJobId(job.id)
        const next = new URLSearchParams(searchParams)
        next.set('analysis_job', job.id)
        navigate({ search: '?' + next.toString(), hash: location.hash }, { replace: true })
      } catch (err) {
        pushToast(`发起分析失败：${errorMessage(err)}`, 'error')
        if (!mounted.current || currentSource.current !== source) return
        setJobError(`发起分析失败：${errorMessage(err)}`)
      } finally {
        if (mounted.current && currentSource.current === source) { setCreatingJob(false); submittingSource.current = null }
      }
    },
    [source, searchParams, navigate, location.hash, pendingJob, stopPlayback],
  )

  useEffect(() => {
    if (!pendingJobId || !source?.getJob) return
    let cancelled = false
    let timer = 0
    const poll = async () => {
      try {
        const job = await source.getJob!(pendingJobId)
        if (cancelled) return
        setPendingJob(job)
        setJobQueryError(null)
        if (job.state === 'succeeded' || job.state === 'failed' || job.state === 'canceled') {
          refreshTaskNotifications()
          setPendingJobId(null)
          if (job.state === 'succeeded') {
            source.selectResult?.(job.id)
            const target = models.find((model) => model.kind === job.kind)
            // A persisted history ID must not override a different model tab
            // selected by the user before refreshing the page.
            if (submittedJobId.current === job.id) {
              if (target) handleModelSelect(target.key)
              setViewMode('overlay')
              setRoiTool(false)
            }
            submittedJobId.current = null
            reload()
          }
          return
        }
        timer = window.setTimeout(poll, 2000)
      } catch (err) {
        if (cancelled) return
        if (err instanceof ApiError && [401, 403, 404].includes(err.status)) {
          setPendingJobId(null)
          setJobQueryError(`查询任务状态失败：${errorMessage(err)}`)
          return
        }
        // A network hiccup is not an inference failure; keep polling the same ID.
        setJobQueryError(`查询任务状态失败，将自动重试：${errorMessage(err)}`)
        pushToast(`查询任务状态失败：${errorMessage(err)}`, 'error')
        timer = window.setTimeout(poll, 5000)
      }
    }
    timer = window.setTimeout(poll, 2000)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [pendingJobId, source, models, handleModelSelect, reload])

  const handleCancelJob = async () => {
    if (!source?.projectId || !pendingJob || !isAnalysisBusy(pendingJob) || cancellingJob) return
    setCancellingJob(true)
    try {
      const job = await api.post<JobBrief>(`/projects/${source.projectId}/jobs/${pendingJob.id}/cancel`)
      if (currentSource.current !== source) return
      setPendingJob(job)
      if (job.state === 'canceled') setPendingJobId(null)
      setJobError(null)
    } catch (err) {
      if (currentSource.current === source) setJobError(`取消任务失败：${errorMessage(err)}`)
    } finally { setCancellingJob(false) }
  }

  const handleSaveAnnotation = useCallback(
    async (label: string) => {
      if (!source?.createAnnotation || !roi) return
      setSavingAnnotation(true)
      try {
        await source.createAnnotation({
          type: 'rectangle',
          geometry: {
            min_x: Math.round(roi.x),
            min_y: Math.round(roi.y),
            max_x: Math.round(roi.x + roi.width),
            max_y: Math.round(roi.y + roi.height),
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
    [source, roi, reload],
  )

  const handleExportJob = useCallback(async () => {
    if (!source?.exportJob || !result) return
    setExporting(true)
    try {
      await source.exportJob(result.job_id)
      pushToast('已开始下载产物压缩包', 'success')
    } catch (err) {
      pushToast(`导出失败：${errorMessage(err)}`, 'error')
    } finally {
      setExporting(false)
    }
  }, [source, result])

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
  }, [togglePlayback, stopPlayback])

  const handleSlideChange = useCallback(
    (nextSlideId: string) => {
      const query = new URLSearchParams()
      const nextSlide = slideOptions.find(option => option.id === nextSlideId)
      if (activeModel && nextSlide?.kinds?.includes(activeModel.kind)) query.set('model', activeModel.key)
      navigate(`/viewer/${nextSlideId}${query.toString() ? `?${query.toString()}` : ''}`)
    },
    [navigate, activeModel, slideOptions],
  )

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
    if ((loading && (!slide || source?.slideId !== slide.id)) || (!isProject && !params.slideId && fallbackSlideId === null)) {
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
        annotations={annotations}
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
      source={source}
      statsLoading={statistics.loading}
      statsError={statistics.error}
      tab={panelTab}
      onTabChange={setPanelTab}
      mode={isProject ? 'project' : 'demo'}
      slide={slide as NonNullable<typeof slide>}
      model={activeModel}
      results={results}
      result={panelResult}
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
      onClearRoi={() => setRoi(null)}
      onFitRoi={() => roi && apiRef.current?.fitRect(roi)}
      onLocateEvidence={(geometry, kind) => {
        const target = models.find((item) => item.kind === kind)
        if (target) handleModelSelect(target.key)
        apiRef.current?.fitRect({ x: geometry.min_x, y: geometry.min_y,
          width: geometry.max_x - geometry.min_x, height: geometry.max_y - geometry.min_y })
      }}
      interpretation={interpretation}
      interpreting={interpreting}
      interpretationError={interpretationError}
      onInterpret={handleInterpret}
      kinds={kinds}
      history={history}
      onSelectResult={handleSelectResult}
      onCreateJob={handleCreateJob}
      creatingJob={creatingJob}
      pendingJob={pendingJob}
      annotations={annotations}
      onSaveAnnotation={handleSaveAnnotation}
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
        slideOptions={slideOptions}
        onSlideChange={handleSlideChange}
        model={activeModel}
        result={result}
        onInterpret={handleInterpret}
        interpreting={interpreting}
        onSaveView={handleSaveView}
        saving={saving}
        onTogglePanel={() => setDrawerOpen(true)}
        extraActions={!isProject ? <SlidePicker onSelect={(id) => { stopPlayback(); handleSlideChange(id) }} /> : null}
      />

      {slide?.levels.source?.provider === 'NCI-GDC' ? <div role="status" aria-label={t('公开原片来源')} className="border-b border-sand-300 bg-pine-50 px-3 py-2 text-xs leading-relaxed text-pine-700">
        <strong>{t('公开研究切片')}</strong> · {t('原片按需加载。')}{' '}
        <a href={slide.levels.source.source_url} target="_blank" rel="noreferrer" className="underline">{t('查看GDC原始资料')}</a>
      </div> : null}
      <ModelTabs
        slide={slide}
        models={models}
        activeKey={activeModel?.key || ''}
        results={results}
        source={source}
        onSelect={(key) => { stopPlayback(); setJobError(null); handleModelSelect(key) }}
      />

      {historicalOnly ? <p role="status" className="border-b border-sand-300 px-3 py-2 text-sm text-ink-600">
        {t('专项历史结果')} · {t(activeModel?.title || '')}
      </p> : isProject && slide ? kindsLoading ? <div className="p-3"><Spinner label={t('正在检查模型与分析权限…')} /></div> : kinds.length ? <ProjectPanel
        key={`${source?.mode}:${source?.slideId}`}
        kinds={kinds} defaultKind={activeModel?.kind || ''} roi={roi} slide={slide}
        creating={creatingJob} pendingJob={pendingJob} result={result} error={jobError || jobQueryError}
        onRefreshModels={()=>void handleRefreshModels()} refreshingModels={refreshingModels}
        onCancelJob={()=>void handleCancelJob()} cancellingJob={cancellingJob}
        checkingJob={checkingJob}
        requestedVersion={searchParams.get('model_version_id') || undefined}
        onCreateJob={handleCreateJob} onDrawRoi={() => { stopPlayback(); setRoiTool(true) }} onUseSavedRegion={region => { stopPlayback(); setRoi(region); setRoiTool(false) }}
        onShowSavedResult={handleLocateStainRegion}
        onExportJob={handleExportJob} exporting={exporting} canExport={Boolean(result)}
      /> : kindsError ? <ErrorNotice error={kindsError} /> : <EmptyState title={t('暂无可用模型')} /> : null}
      </div>
        <Toolbar
          viewMode={viewMode}
          onViewModeChange={handleViewModeChange}
          roiTool={roiTool}
          onRoiToolToggle={() => { stopPlayback(); setRoiTool((value) => !value) }}
          onClearRoi={() => { stopPlayback(); setRoi(null) }}
          hasRoi={Boolean(roi)}
          onZoomIn={() => { stopPlayback(); apiRef.current?.zoomIn() }}
          onZoomOut={() => { stopPlayback(); apiRef.current?.zoomOut() }}
          onFitWindow={() => { stopPlayback(); apiRef.current?.fitWindow() }}
          onGoHome={() => { stopPlayback(); apiRef.current?.goHome() }}
          fullscreen={fullscreen.active}
          onFullscreenToggle={() => { stopPlayback(); void fullscreen.toggle() }}
          onHelp={() => { stopPlayback(); setHelpOpen(true) }}
          disabled={!slide}
        />

        {coverage ? <div role="status" aria-label={t('结果覆盖范围')} className="viewer-result-coverage flex flex-wrap items-center justify-between gap-2 border-b border-sand-300 bg-pine-50 px-3 py-2 text-xs text-pine-700">
          <div className="space-y-1">
            <p><strong>{t(coverage.partial ? '局部结果已保存' : '整片结果已保存')}</strong> · {coverage.bounds.width} × {coverage.bounds.height} px · {t('覆盖全片')} {(coverage.fraction * 100).toFixed(4)}%</p>
            {coverage.partial ? <p>{t('未分析区域不代表阴性。')}</p> : null}
          </div>
          <button type="button" onClick={handleLocateStainRegion} aria-label={t('查看已保存结果（定位并叠加）')} className="shrink-0 rounded-lg border border-pine-600 px-2 py-1">{t('定位结果')}</button>
        </div> : null}
        <div className="viewer-stage relative h-[520px] min-h-[360px] min-w-0 bg-canvas lg:h-[560px]" onPointerDown={stopPlayback} onWheel={stopPlayback}>
          {t(canvas())}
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
