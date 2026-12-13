/** 查看器数据加载：模型页签、切片、结果列表、标注与矢量产物。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ANALYSIS_MODELS,
  type AnnotationItem,
  type JobResult,
  type ShowcaseModel,
  type SlideOption,
  type VectorPayload,
  type ViewerSlide,
  type ViewerSource,
} from './types'

export interface ViewerData {
  models: ShowcaseModel[]
  slideOptions: SlideOption[]
  slide: ViewerSlide | null
  results: JobResult[]
  history: JobResult[]
  annotations: AnnotationItem[]
  loading: boolean
  error: unknown
  reload: () => void
}

/** 加载数据源的基础数据；source 变化或 reload() 时重新拉取。 */
export function useViewerData(source: ViewerSource | null): ViewerData {
  const [models, setModels] = useState<ShowcaseModel[]>(ANALYSIS_MODELS)
  const [slideOptions, setSlideOptions] = useState<SlideOption[]>([])
  const [slide, setSlide] = useState<ViewerSlide | null>(null)
  const [results, setResults] = useState<JobResult[]>([])
  const [history, setHistory] = useState<JobResult[]>([])
  const [annotations, setAnnotations] = useState<AnnotationItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [token, setToken] = useState(0)
  const previous = useRef<ViewerSource | null>(null)

  const reload = useCallback(() => setToken((value) => value + 1), [])

  useEffect(() => {
    if (previous.current !== source) {
      previous.current = source
      setSlide(null)
      setResults([])
      setHistory([])
      setAnnotations([])
      setModels(ANALYSIS_MODELS)
      setSlideOptions([])
    }
    if (!source) {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    if (token > 0) source.invalidate?.()
    Promise.all([
      source.getModels().catch(() => ANALYSIS_MODELS),
      source.getSlideOptions().catch(() => [] as SlideOption[]),
      // Authorize the slide on each visit, then start drawing while results load.
      source.getSlide().then(next => {
        if (!cancelled) setSlide(next)
        return next
      }),
      source.getResults(),
      source.getAnnotations ? source.getAnnotations().catch(() => [] as AnnotationItem[]) : Promise.resolve([]),
      source.getResultHistory ? source.getResultHistory() : Promise.resolve([] as JobResult[]),
    ])
      .then(([nextModels, nextOptions, nextSlide, nextResults, nextAnnotations, nextHistory]) => {
        if (cancelled) return
        setModels(nextModels)
        setSlideOptions(nextOptions)
        setSlide(nextSlide)
        setResults(nextResults)
        setHistory(nextHistory)
        setAnnotations(nextAnnotations)
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        cancelled = true
        setError(err)
        setSlide(null)
        setResults([])
        setHistory([])
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [source, token])

  if (source !== previous.current) {
    return { models: ANALYSIS_MODELS, slideOptions: [], slide: null, results: [], history: [],
      annotations: [], loading: !!source, error: null, reload }
  }
  return { models, slideOptions, slide, results, history, annotations, loading, error, reload }
}

export interface VectorData {
  vector: VectorPayload | null
  loading: boolean
  error: unknown
}

/** 按需加载当前结果的矢量产物（细胞核实例 / 相似图块）。 */
export function useVectorData(
  source: ViewerSource | null,
  jobId: string | null,
  enabled: boolean,
): VectorData {
  const [vector, setVector] = useState<VectorPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<unknown>(null)

  useEffect(() => {
    if (!source || !jobId || !enabled) {
      setVector(null)
      setError(null)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    setVector(null)
    source
      .getVector(jobId)
      .then((payload) => {
        if (cancelled) return
        setVector(payload)
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setVector(null)
        setError(err)
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [source, jobId, enabled])

  return { vector, loading, error }
}
