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
    project_role: raw.project_role,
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
    can_manage: raw.can_manage === true,
    created_at: raw.created_at,
    kind: String(raw.kind),
    state: typeof raw.state === 'string' ? raw.state : undefined,
    model_identity: raw.model_identity ?? null,
    model_version_id: raw.model_version_id ?? null,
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

export interface DemoSnapshot {
  detail: SlideDetailPayload
  models: ShowcaseModel[]
  assets: Record<string, string>
  vectors: Record<string, string>
  first_contours?: string
  compact_vectors?: Record<string, string>
  stats: Record<string, {scope: unknown; items: Record<string, any>[]}>
}

type PackedNuclei = {
  format: string
  meta: { types: unknown[] }
  columns: Record<string, unknown[]>
  centers: number[]
  offsets: number[][]
}

export function unpackNuclei(data: PackedNuclei): VectorPayload {
  const { columns, centers, offsets, meta } = data
  const length = offsets.length
  const keys = Object.keys(columns)
  if (data.format !== 'nuclei-delta-v1' || !Array.isArray(meta.types) || !length ||
      centers.length !== length*2 || !centers.every(Number.isSafeInteger) ||
      !keys.includes('type') || !keys.includes('score') ||
      keys.some(k => !Array.isArray(columns[k]) || columns[k].length !== length)) {
    throw new Error('Invalid nucleus data')
  }
  const instances = offsets.map((values, i) => {
    const x = centers[i*2], y = centers[i*2+1]
    if (values.length % 2 || !values.every(Number.isSafeInteger)) throw new Error('Invalid contour')
    const points: number[][] = []
    for (let j = 0; j < values.length; j += 2) points.push([(x+values[j])/1000, (y+values[j+1])/1000])
    const cell: Record<string, unknown> = { centroid:[x/1000, y/1000], points }
    for (const key of keys) cell[key] = columns[key][i]
    return cell
  })
  return { ...meta, instances } as unknown as VectorPayload
}

function showcaseModels(rows: ShowcaseModel[]) {
  const models = rows.filter(model => SHOWCASE_KINDS.includes(model.kind))
  return [...models, ...ANALYSIS_MODELS.filter(fallback => !models.some(model => model.kind === fallback.kind))]
}

async function loadShowcaseModels(): Promise<ShowcaseModel[]> {
  try {
    const data = await api.get<PortalPayload>('/portal')
    return showcaseModels(data.analysis_models || data.showcase_models || [])
  } catch {
    return ANALYSIS_MODELS
  }
}

/** 公开演示仅浏览预置切片、已保存的结果及其统计，不解析项目权限。 */
export function createDemoSource(slideId: string, selectedJobId?: string | null, snapshot?: DemoSnapshot): ViewerSource {
  const base = `/portal/demo/slides/${slideId}`
  let detail: Promise<SlideDetailPayload> | null = snapshot ? Promise.resolve(snapshot.detail) : null
  let preferredId = selectedJobId
  const vectors = new Map<string, Promise<VectorPayload>>()
  const history = async () => ((await loadDetail()).results || [])
    .filter(item => SHOWCASE_KINDS.includes(String(item.kind))).map(normalizeResult)
  const loadDetail = () => {
    if (!detail) detail = api.get<SlideDetailPayload>(base).catch(error => { detail = null; throw error })
    return detail
  }

  return {
    mode: 'demo',
    slideId,
    invalidate() {
      detail = null
      vectors.clear()
      snapshot = undefined
    },
    async getModels() {
      return snapshot ? showcaseModels(snapshot.models) : loadShowcaseModels()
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
    async getVector(jobId, box) {
      if (!box && snapshot?.vectors[jobId]) {
        const packed = snapshot.compact_vectors?.[jobId]
        const original = snapshot.vectors[jobId]
        const cached = vectors.get(jobId)
        if (cached) return cached
        const load = async () => {
          if (packed && packed === snapshot?.first_contours) {
            try {
              const response = await fetch('/demo-static/contours.json')
              if (response.ok) {
                const entry = await response.json()
                if (entry.source === packed) return unpackNuclei(entry.packed)
              }
            } catch { /* Publication changed or the optional preload is absent. */ }
          }
          if (packed) {
            try {
              const response = await fetch(packed, { credentials: 'omit' })
              if (response.ok) return unpackNuclei(await response.json())
            } catch { /* Fall back to the same generation's original contours. */ }
          }
          const response = await fetch(original, { credentials: 'omit' })
          if (!response.ok) throw new Error('Snapshot changed')
          return await response.json() as VectorPayload
        }
        const pending = load().catch(() => {
          vectors.delete(jobId)
          return api.artifact<VectorPayload>(`/portal/demo/jobs/${jobId}/vector`)
        })
        vectors.set(jobId, pending)
        return pending
      }
      return api.artifact<VectorPayload>(`/portal/demo/jobs/${jobId}/vector` + (box ? `?box=${encodeURIComponent(box)}` : ''))
    },
    async statistics(body: InterpretRequest, signal) {
      if (body.scope?.type === 'whole_slide' && body.job_ids?.length === 1) {
        const saved = snapshot?.stats[body.job_ids[0]]
        if (saved) return saved
      }
      return apiFetch(`${base}/statistics`, { method: 'POST', body, signal })
    },
    tileUrl(z, x, y) {
      return snapshot?.assets[`base/${z}/${x}_${y}`] || apiUrl(`${base}/tiles/${z}/${x}_${y}.jpg`)
    },
    thumbnailUrl() {
      return snapshot?.assets.thumbnail || apiUrl(`${base}/thumbnail`)
    },
    overlayUrl(jobId, z, x, y, classes, intensityRange) {
      const tile = snapshot?.assets[`${jobId}/${z}/${x}_${y}`]
      if (tile && !intensityRange) {
        const overlay = snapshot?.detail.results?.find(row => row.job_id === jobId)?.overlay
        const legend = overlay?.legend || []
        if (overlay?.type !== 'classes' || (legend.length && legend.every((row: any) => classes.includes(String(row.key)))))
          return tile
      }
      return apiUrl(`/portal/demo/jobs/${jobId}/overlay/${z}/${x}_${y}.png`, {
        classes: classes.length ? classes.join(',') : undefined,
        intensity_min: intensityRange?.low,
        intensity_max: intensityRange?.high,
        render: 'rgba-v2',
      })
    },
  }
}

// Retired quick overviews have whole-slide geometry but a different inference
// contract. Some older jobs only recorded the mode on the plan or algorithm.
function isOverview(job: JobBrief) {
  return job.input?.params?.partition_mode === 'overview-v1' ||
    job.input?.streaming_plan?.mode === 'overview-v1' ||
    job.algorithm_version?.endsWith('@overview-v1') === true
}

/** 项目模式数据源：需要登录，瓦片等 <img> 资源附带 access_token。 */
export function createProjectSource(projectId: string, slideId: string, selectedJobId?: string | null, environment: 'portal_demo' | 'production' = 'production'): ViewerSource {
  const slideBase = `/projects/${projectId}/slides/${slideId}`
  let slide: Promise<ViewerSlide> | null = null
  let annotations: Promise<AnnotationItem[]> | null = null
  let preferredId = selectedJobId
  let jobs: Promise<JobBrief[]> | null = null
  const needsWholeSlide = (kind: string) => kind !== 'similar_patches' && kind !== 'tissue_mask'
  // Scoped to this viewer, slide and environment. A reused job keeps its old
  // creation time. Remember it across tabs until a newer full result arrives.
  const lastWhole = new Map<string, { id: string; latest: string }>()
  const rank = (job: JobBrief) => (isOverview(job) ? 2 : 0) +
    ((job.input?.params?.model_environment ?? 'production') === environment ? 0 : 1)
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
      const snapshot = loadJobs()
      const list = await snapshot
      // A recent crop belongs in history, never in the default whole-slide view.
      // Keep the selection stable across async artifact reads.
      const pinned = preferredId
      const defaults = new Map<string, JobBrief>()
      const byId = new Map(list.map(item => [item.id, item]))
      for (const item of list) {
        if (needsWholeSlide(item.kind) &&
          (item.input?.roi || (item.input?.scope && item.input.scope.type !== 'whole_slide'))) continue
        const best = defaults.get(item.kind)
        if (!best || rank(item) < rank(best)) defaults.set(item.kind, item)
      }
      const targets = new Map(defaults)
      for (const [kind, saved] of lastWhole) {
        const previous = byId.get(saved.id)
        if (previous?.kind === kind && defaults.get(kind)?.id === saved.latest) targets.set(kind, previous)
        else if (jobs === snapshot) lastWhole.delete(kind)
      }
      const selected = pinned && byId.get(pinned)
      if (selected) targets.set(selected.kind, selected)
      const loaded = await Promise.all(
        Array.from(targets.values()).map(async brief => {
          const { kind, id } = brief
          try {
            const path = `/projects/${projectId}/jobs/${id}/result`
            const detail = await (id === pinned ? api.get : api.artifact)<Record<string, any>>(path)
            const scope = detail.summary?.scope ?? brief.input?.roi ?? brief.input?.scope
            if (id !== pinned && needsWholeSlide(kind) && scope && scope.type !== 'whole_slide') return null
            const latest = defaults.get(kind)
            if (id === pinned && preferredId === id && jobs === snapshot && latest && needsWholeSlide(kind) &&
                scope?.type === 'whole_slide' && !brief.input?.roi && !isOverview(brief) && !detail.summary?.overview) {
              lastWhole.set(kind, { id, latest: latest.id })
            }
            return normalizeResult({ ...detail, summary: {...detail.summary, scope},
              model_identity: detail.model_identity ?? brief.model_identity,
              model_version_id: detail.model_version_id ?? brief.model_version_id,
              created_at: brief.created_at, job_id: detail.job_id || id, kind: detail.kind || kind })
          } catch (error) {
            // Never silently replace a selected historical run with another result.
            if (id === pinned) throw error
            return null
          }
        }),
      )
      return loaded.filter((item): item is JobResult => item !== null)
    },
    async getResultHistory() {
      return (await loadJobs()).slice().reverse().map(item => normalizeResult({
        ...item, summary: { scope: item.input?.roi || item.input?.scope || { type: 'whole_slide' }, overview: isOverview(item) },
      }))
    },
    selectResult(jobId) { preferredId = jobId },
    async getVector(jobId, box) {
      return api.artifact<VectorPayload>(`/projects/${projectId}/jobs/${jobId}/vector` + (box ? `?box=${encodeURIComponent(box)}` : ''))
    },
    async interpret(body: InterpretRequest) {
      return api.post(`${slideBase}/interpret`, body)
    },
    async statistics(body: InterpretRequest, signal) {
      return apiFetch(`${slideBase}/statistics`, { method: 'POST', body, signal })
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
    async getKinds(signal = AbortSignal.timeout(15000)) {
      const data = await apiFetch<{ items: JobKindItem[] }>(`/projects/${projectId}/kinds`, {
        method: 'GET', query: { model_environment: environment, slide_id: slideId }, signal, cache: 'no-store', retryRead: false,
      })
      if (!Array.isArray(data?.items)) throw new Error('模型版本列表格式异常')
      return data.items
    },
    async createJob(body: JobCreate) {
      return api.post<JobBrief>(`${slideBase}/jobs`, {reuse_existing:true,...body,params:{model_environment:environment,...body.params}})
    },
    async getJob(jobId) {
      const job = await apiFetch<JobBrief>(`/projects/${projectId}/jobs/${jobId}`, {
        signal: AbortSignal.timeout(12000), cache: 'no-store',
      })
      if (job.slide_id !== slideId) throw new Error('任务不属于当前切片')
      return job
    },
    async getActiveJobs() {
      const page = await apiFetch<{ items: JobBrief[] }>(`/projects/${projectId}/jobs`, {
        query: { slide_id: slideId, active_only: true, limit: 100 },
        signal: AbortSignal.timeout(12000), cache: 'no-store',
      })
      return page.items.filter(item => item.slide_id === slideId && SHOWCASE_KINDS.includes(item.kind))
    },
    async getActiveJob(kind) {
      const page = await apiFetch<{ items: JobBrief[] }>(`/projects/${projectId}/jobs`, {
        query: { slide_id: slideId, kind, active_only: true, limit: 1 },
        signal: AbortSignal.timeout(12000), cache: 'no-store',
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
    async deleteAnnotation(id) {
      await api.del(`${slideBase}/annotations/${encodeURIComponent(id)}`)
      annotations = null
    },
    async exportJob(jobId, fileName) {
      const result = await api.get<{summary?: {streaming?: unknown}}>(`/projects/${projectId}/jobs/${jobId}/result`)
      if (result.summary?.streaming) {
        const ticket=await api.post<{url:string}>(`/projects/${projectId}/jobs/${jobId}/prediction-ticket`,{})
        const link=document.createElement('a');link.href=ticket.url;link.rel='noreferrer';link.download=fileName + '.tiff'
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
      link.download = fileName + '.zip'
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 2000)
    },
  }
}
