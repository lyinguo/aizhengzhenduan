/**
 * 数据源实现：公开演示（/portal/demo/*）与项目模式（/projects/{pid}/*）。
 * 两者实现同一个 ViewerSource 契约，UI 组件只依赖契约。
 */
import { api, apiFetch, apiUrl, withToken } from '../lib/api'
import { selectResults } from './resultSelection'
import {
  ANALYSIS_MODELS,
  SHOWCASE_KINDS,
  type AnnotationCreate,
  type AnnotationItem,
  type InterpretRequest,
  type JobBrief,
  type JobCreate,
  type JobKindItem,
  type JobResult,
  type ShowcaseModel,
  type SlideLevels,
  type SlideOption,
  type VectorPayload,
  type ViewerSlide,
  type ViewerSource,
} from './types'

interface PortalPayload {
  showcase_models?: ShowcaseModel[]
  analysis_models?: ShowcaseModel[]
  demo_slides?: Array<{
    slide_id: string
    title?: string | null
    name?: string | null
    description?: string | null
  }>
}

interface SlideDetailPayload {
  slide: Record<string, any>
  results?: Array<Record<string, any>>
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function normalizeLevels(raw: unknown, width: number, height: number): SlideLevels {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, any>) : {}
  return {
    width: num(source.width) ?? width,
    height: num(source.height) ?? height,
    zmax: num(source.zmax) ?? Math.ceil(Math.log2(Math.max(width, height))),
    tile_size: num(source.tile_size) ?? 254,
    overlap: num(source.overlap) ?? 1,
    levels: Array.isArray(source.levels) ? source.levels : undefined,
    backend: typeof source.backend === 'string' ? source.backend : undefined,
    source: source.source?.provider === 'NCI-GDC' ? source.source : undefined,
  }
}

function normalizeSlide(raw: Record<string, any>): ViewerSlide {
  const width = num(raw.width) ?? 1
  const height = num(raw.height) ?? 1
  return {
    id: String(raw.id),
    name: String(raw.name || '未命名切片'),
    width,
    height,
    mpp_x: num(raw.mpp_x),
    mpp_y: num(raw.mpp_y),
    objective_power: num(raw.objective_power),
    state: typeof raw.state === 'string' ? raw.state : undefined,
    is_demo: Boolean(raw.is_demo),
    tags: Array.isArray(raw.tags) ? raw.tags : undefined,
    // 项目模式把金字塔信息放在 viewer 字段，演示模式放在 levels 字段
    levels: normalizeLevels(raw.viewer ?? raw.levels, width, height),
  }
}

function normalizeResult(raw: Record<string, any>): JobResult {
  return {
    job_id: String(raw.job_id ?? raw.id),
    created_at: raw.created_at,
    kind: String(raw.kind),
    state: typeof raw.state === 'string' ? raw.state : undefined,
    algorithm_version: raw.algorithm_version ?? null,
    device: (raw.device as Record<string, unknown>) ?? null,
    summary: (raw.summary as Record<string, any>) ?? null,
    overlay: raw.overlay ?? null,
    vector: raw.vector ?? null,
    coordinate_space: raw.coordinate_space,
    overlay_url: raw.overlay_url ?? null,
    vector_url: raw.vector_url ?? null,
    export_url: raw.export_url ?? null,
  }
}

async function loadShowcaseModels(): Promise<ShowcaseModel[]> {
  try {
    const data = await api.get<PortalPayload>('/portal')
    const models = (data.analysis_models || data.showcase_models || []).filter((model) => SHOWCASE_KINDS.includes(model.kind))
    return [...models, ...ANALYSIS_MODELS.filter(fallback => !models.some(model => model.kind === fallback.kind))]
  } catch {
    return ANALYSIS_MODELS
  }
}

async function withPublishedModels(items:JobKindItem[],environment:'portal_demo'|'production'){
 const bindings=await api.get<{items:any[]}>('/lifecycle/portal-models',{environment})
 return items.map(item=>{const b=bindings.items.find(b=>b.kind===item.kind);return {...item,model_environment:environment,current_model:b?.current,model_versions:b?.versions||[]}})
}

/** 浏览无需登录；发起/轮询/导出分析委托到已有项目，并保留其权限检查。 */
export function createDemoSource(slideId: string, selectedJobId?: string | null): ViewerSource {
  const base = `/portal/demo/slides/${slideId}`
  let detail: Promise<SlideDetailPayload> | null = null
  let preferredId = selectedJobId
  let project: ViewerSource | null = null
  const requireProject = () => {
    if (!project) throw new Error('请先登录并加载分析权限')
    return project
  }
  const history = async () => ((await loadDetail()).results || [])
    .filter(item => SHOWCASE_KINDS.includes(String(item.kind))).map(normalizeResult)
  const loadDetail = () => {
    if (!detail) detail = api.get<SlideDetailPayload>(base)
    return detail
  }

  return {
    mode: 'demo',
    slideId,
    get projectId() { return project?.projectId },
    invalidate() {
      detail = null
    },
    async getModels() {
      return loadShowcaseModels()
    },
    async getSlideOptions() {
      const data = await api.get<{ items: Array<{ id: string; title: string; name: string; organ_code: string; kinds: string[] }> }>('/portal/demo/slides')
      return data.items.map<SlideOption>((item) => ({
        id: item.id,
        title: item.title || item.name || item.id,
        subtitle: item.name,
        organ_code: item.organ_code,
        kinds: item.kinds,
      }))
    },
    async getSlide() {
      const data = await loadDetail()
      return normalizeSlide(data.slide)
    },
    async getResults() {
      return selectResults(await history(), preferredId)
    },
    getResultHistory: history,
    selectResult(jobId) { preferredId = jobId },
    async getKinds() {
      project = null
      const context = await api.get<{project_id: string; items: JobKindItem[]}>(`${base}/analysis-context`)
      project = createProjectSource(context.project_id, slideId)
      return withPublishedModels(context.items,'portal_demo')
    },
    async createJob(body) { return requireProject().createJob!({...body,params:{...body.params,model_environment:'portal_demo'}}) },
    async getActiveJob(kind) { return requireProject().getActiveJob!(kind) },
    async getJob(id) {
      const job = await requireProject().getJob!(id) as JobBrief & {slide_id: string}
      if (job.slide_id !== slideId) throw new Error('任务不属于当前切片')
      return job
    },
    async exportJob(id) { return requireProject().exportJob!(id) },
    async getVector(jobId) {
      return api.get<VectorPayload>(`/portal/demo/jobs/${jobId}/vector`)
    },
    async interpret(body: InterpretRequest) {
      return api.post(`${base}/interpret`, body)
    },
    async statistics(body: InterpretRequest) {
      return api.post(`${base}/statistics`, body)
    },
    tileUrl(z, x, y) {
      return withToken(apiUrl(`${base}/tiles/${z}/${x}_${y}.jpg`))
    },
    thumbnailUrl() {
      return withToken(apiUrl(`${base}/thumbnail`))
    },
    overlayUrl(jobId, z, x, y, classes, intensityRange) {
      return withToken(
        apiUrl(`/portal/demo/jobs/${jobId}/overlay/${z}/${x}_${y}.png`, {
          classes: classes.length ? classes.join(',') : undefined,
          intensity_min: intensityRange?.low,
          intensity_max: intensityRange?.high,
          render: 'rgba-v2',
        }),
      )
    },
  }
}

/** 项目模式数据源：需要登录，瓦片等 <img> 资源附带 access_token。 */
export function createProjectSource(projectId: string, slideId: string, selectedJobId?: string | null, environment: 'portal_demo' | 'production' = 'production'): ViewerSource {
  const slideBase = `/projects/${projectId}/slides/${slideId}`
  let slide: Promise<ViewerSlide> | null = null
  let annotations: Promise<AnnotationItem[]> | null = null
  let preferredId = selectedJobId
  let jobs: Promise<JobBrief[]> | null = null
  const loadJobs = () => {
    if (!jobs) jobs = (async () => {
      const items: JobBrief[] = []
      let offset = 0
      while (true) {
        const page = await api.get<{ items: JobBrief[]; total: number }>(`/projects/${projectId}/jobs`, {
          slide_id: slideId, state: 'succeeded', limit: 100, offset,
        })
        // Keep history restricted to this slide even if an upstream response is malformed.
        items.push(...page.items.filter(item => (!item.slide_id || item.slide_id === slideId) && SHOWCASE_KINDS.includes(item.kind)))
        offset += page.items.length
        if (!page.items.length || offset >= page.total) break
      }
      return items
    })().catch(error => { jobs = null; throw error })
    return jobs
  }

  return {
    mode: 'project',
    slideId,
    projectId,
    invalidate() {
      slide = null
      annotations = null
      jobs = null
    },
    async getModels() {
      return loadShowcaseModels()
    },
    async getSlideOptions() {
      return []
    },
    async getSlide() {
      if (!slide) {
        slide = api
          .get<Record<string, any>>(slideBase)
          .then(normalizeSlide)
          .catch((error) => {
            slide = null
            throw error
          })
      }
      return slide
    },
    async getResults() {
      const list = await loadJobs()
      // 同一 kind 取最新一条（列表按创建时间倒序）
      const newest = new Map<string, string>()
      for (const item of list) {
        if (!SHOWCASE_KINDS.includes(item.kind) || newest.has(item.kind)) continue
        newest.set(item.kind, item.id)
      }
      const selected = list.find(item => item.id === preferredId)
      if (selected) newest.set(selected.kind, selected.id)
      const loaded = await Promise.all(
        Array.from(newest.entries()).map(async ([kind, id]) => {
          try {
            const detail = await api.get<Record<string, any>>(`/projects/${projectId}/jobs/${id}/result`)
            const brief = list.find(item => item.id === id)
            return normalizeResult({ ...detail, created_at: brief?.created_at, job_id: detail.job_id || id, kind: detail.kind || kind })
          } catch (error) {
            // Never silently replace a selected historical run with another result.
            if (id === preferredId) throw error
            return null
          }
        }),
      )
      return loaded.filter((item): item is JobResult => item !== null)
    },
    async getResultHistory() {
      return (await loadJobs()).slice().reverse().map(item => normalizeResult({
        ...item, summary: { scope: item.input?.roi || item.input?.scope || { type: 'whole_slide' } },
      }))
    },
    selectResult(jobId) { preferredId = jobId },
    async getVector(jobId) {
      return api.get<VectorPayload>(`/projects/${projectId}/jobs/${jobId}/vector`)
    },
    async interpret(body: InterpretRequest) {
      return api.post(`${slideBase}/interpret`, body)
    },
    async statistics(body: InterpretRequest) {
      return api.post(`${slideBase}/statistics`, body)
    },
    tileUrl(z, x, y) {
      return withToken(apiUrl(`${slideBase}/tiles/${z}/${x}_${y}.jpg`))
    },
    thumbnailUrl() {
      return withToken(apiUrl(`${slideBase}/thumbnail`))
    },
    overlayUrl(jobId, z, x, y, classes, intensityRange) {
      return withToken(
        apiUrl(`/projects/${projectId}/jobs/${jobId}/overlay/${z}/${x}_${y}.png`, {
          classes: classes.length ? classes.join(',') : undefined,
          intensity_min: intensityRange?.low,
          intensity_max: intensityRange?.high,
          render: 'rgba-v2',
        }),
      )
    },
    async getKinds() {
      const data = await api.get<{ items: JobKindItem[] }>(`/projects/${projectId}/kinds`)
      return withPublishedModels(data.items || [],environment)
    },
    async createJob(body: JobCreate) {
      return api.post<JobBrief>(`${slideBase}/jobs`, {...body,params:{model_environment:environment,...body.params}})
    },
    async getJob(jobId) {
      const job = await api.get<JobBrief>(`/projects/${projectId}/jobs/${jobId}`)
      if (job.slide_id !== slideId) throw new Error('任务不属于当前切片')
      return job
    },
    async getActiveJob(kind) {
      const page = await api.get<{ items: JobBrief[] }>(`/projects/${projectId}/jobs`, {
        slide_id: slideId, kind, active_only: true, limit: 1,
      })
      const job = page.items.find(item => item.slide_id === slideId && item.kind === kind && ['waiting_resources','queued','running','cancel_requested'].includes(item.state))
      return job ? this.getJob!(job.id) : null
    },
    async getAnnotations() {
      if (!annotations) {
        annotations = api
          .get<{ items: AnnotationItem[] }>(`${slideBase}/annotations`)
          .then((data) => data.items || [])
          .catch((error) => {
            annotations = null
            throw error
          })
      }
      return annotations
    },
    async createAnnotation(body: AnnotationCreate) {
      const created = await api.post<AnnotationItem>(`${slideBase}/annotations`, body)
      annotations = null
      return created
    },
    async exportJob(jobId) {
      const result = await api.get<{summary?: {streaming?: unknown}}>(`/projects/${projectId}/jobs/${jobId}/result`)
      if (result.summary?.streaming) {
        const ticket=await api.post<{url:string}>(`/projects/${projectId}/jobs/${jobId}/prediction-ticket`,{})
        const link=document.createElement('a');link.href=ticket.url;link.rel='noreferrer';link.download='prediction.tiff'
        document.body.appendChild(link);link.click();link.remove();return
      }
      const response = await apiFetch<Response>(`/projects/${projectId}/jobs/${jobId}/export`, {
        method: 'GET',
        raw: true,
      })
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `lamina-job-${jobId.slice(0, 8)}.zip`
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 2000)
    },
  }
}
