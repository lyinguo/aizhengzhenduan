/**
 * 查看器共享类型：切片、结果、叠加层、矢量产物、解读与数据源契约。
 * 坐标约定：所有几何量均为 level 0 像素（coordinate_space = level0_px）。
 */

export type ViewerMode = 'demo' | 'project'
export interface IntensityRange { low: number; high: number }

/** 展示模型（门户 showcase_models），页签按 kind 与结果对应。 */
export interface ShowcaseModel {
  key: string
  title: string
  subtitle?: string | null
  badge?: string | null
  description?: string | null
  kind: string
  order?: number
  model_available?: boolean
}

/** 金字塔信息：与后端 tiles.slide_levels() 一致。 */
export interface SlideLevels {
  width: number
  height: number
  zmax: number
  tile_size: number
  overlap: number
  levels?: Array<Record<string, unknown>>
  backend?: string
  source?: { provider: string; mode: string; file_id: string; source_url: string; file_checksum_locally_verified: boolean }
}

export interface ViewerSlide {
  project_role?: 'observer' | 'researcher' | 'admin'
  id: string
  name: string
  width: number
  height: number
  mpp_x: number | null
  mpp_y: number | null
  objective_power?: number | null
  state?: string
  is_demo?: boolean
  tags?: string[]
  levels: SlideLevels
}

export interface LegendItem {
  key: string
  label: string
  color: string
}

/** 结果叠加层清单（manifest.overlay）。 */
export interface OverlayManifest {
  type: 'mask' | 'classes' | 'heatmap' | string
  width: number
  height: number
  max_level: number
  tile_size: number
  analysis_level?: number
  downsample?: number
  palette?: Record<string, string>
  ramp?: Array<[number, string]>
  legend: LegendItem[]
  default_opacity?: number
  positive_label?: string
  origin_x?: number
  origin_y?: number
  source_bounds?: { x: number; y: number; width: number; height: number }
}

export type ResultSummary = Record<string, any>

export interface JobResult {
  can_manage?: boolean
  model_identity?: import('../lib/clinicalPresentation').ModelIdentity | null
  model_version_id?: string | null
  job_id: string
  created_at?: string
  kind: string
  state?: string
  algorithm_version?: string | null
  device?: Record<string, unknown> | null
  summary: ResultSummary | null
  overlay: OverlayManifest | null
  /** 矢量产物文件名（存在即表示有矢量） */
  vector?: string | null
  coordinate_space?: string
  overlay_url?: string | null
  vector_url?: string | null
  export_url?: string | null
}

export interface NucleusInstance {
  points: number[][]
  type: string
  area_px: number
  area_um2: number | null
  circularity: number
  score: number
  centroid: number[]
}

export interface NucleiVector {
  types: LegendItem[]
  instances: NucleusInstance[]
  tiled?: boolean
  sampled?: boolean
}

export interface SimilarMatch {
  slide_id: string
  x: number
  y: number
  size: number
  similarity: number
}

export interface SimilarVector {
  matches: SimilarMatch[]
}

export type VectorPayload = NucleiVector | SimilarVector

export function isNucleiVector(value: VectorPayload | null): value is NucleiVector {
  return !!value && Array.isArray((value as NucleiVector).instances)
}

export function isSimilarVector(value: VectorPayload | null): value is SimilarVector {
  return !!value && Array.isArray((value as SimilarVector).matches)
}

export interface InterpretationFinding {
  label: string
  value: string
  detail?: string
}

export interface Interpretation {
  title: string
  engine: string
  disclaimer: string
  findings: InterpretationFinding[]
  observations: string[]
  suggestions: string[]
  limitations: string[]
  generated_at: string
  scope?: unknown
}

export interface InterpretRequest {
  job_ids?: string[]
  scope?: { type: 'whole_slide' | 'roi'; geometry?: Record<string, number> }
}

/** 矩形 ROI（level 0 像素，x/y 为左上角）。 */
export interface RoiRect {
  x: number
  y: number
  width: number
  height: number
}

export interface AnnotationGeometry {
  min_x?: number
  min_y?: number
  max_x?: number
  max_y?: number
  points?: number[][]
}

export interface AnnotationItem {
  creator_id?: string
  id: string
  type: 'rectangle' | 'polygon' | 'measurement' | string
  geometry: AnnotationGeometry
  label?: string | null
  note?: string | null
  color?: string | null
  revision?: number
}

export interface AnnotationCreate {
  type: 'rectangle'
  geometry: { min_x: number; min_y: number; max_x: number; max_y: number }
  label?: string
  color?: string
}

export interface JobKindItem {
  kind: string
  label: string
  needs_classifier: boolean
  model_environment?: 'portal_demo' | 'production'
  current_model?: {model_version_id:string;model_name:string;version:string} | null
  model_versions?: Array<{model_version_id:string;patch_size_level0?:number|null;input_size?:number;number?:string|null;model_name:string;version:string;weights_sha256:string;origin?:string;state?:string;environment?:'production'|'portal_demo';training_name?:string|null}>
  supports_roi: boolean
  scope_note?: string
  available_devices?: string[]
  streaming_devices?: string[]
  supports_whole_slide_streaming?: boolean
  supports_roi_streaming?: boolean
  max_region_pixels?: number | null
  max_inference_pixels?: number | null
  target_mpp?: number | null
  suggested_limit?: number | null
}

export interface JobBrief {
  can_manage?: boolean
  model_identity?: import('../lib/clinicalPresentation').ModelIdentity | null
  model_version_id?: string | null
  reused?: boolean
  lease_expired?: boolean
  requested_device?: string
  memory_wait?: { available_bytes: number; required_bytes: number }
  id: string
  slide_id?: string
  created_at?: string
  input?: { roi?: Record<string, any>; scope?: Record<string, any>; params?: {partition_count?:number;partition_mode?:string;model_environment?:string}
    streaming_plan?: { mode?: string; chunks?: number; chunk_size?: number; feature_mode?: string; feature_downsample?: number; downsample?: number; inference_mode?: string }
  }
  kind: string
  kind_label?: string
  state: string
  phase?: string | null
  done_units?: number
  total_units?: number
  progress_unit?: 'partition' | 'batch'
  progress_percent?: number
  error_message?: string | null
  algorithm_version?: string | null
  storage_status?: {
    free_bytes: number
    requested_bytes: number
    reserved_remaining_bytes: number
    safety_reserve_bytes: number
    shortfall_bytes: number
    blocking_jobs: { job_id?: string; kind: string; state: string; done_units: number; total_units: number }[]
  }
}

export interface JobCreate {
  reuse_existing?: boolean
  kind: string
  scope: { type: 'whole_slide' } | { type: 'rect'; geometry: Record<string, number> }
  device?: 'auto' | 'cpu' | 'cuda'
  model_version_id?: string
  params?: Record<string, unknown>
}

/** 视口状态：bounds 为 level 0 像素（世界坐标 = level 0 像素）。 */
export interface ViewportInfo {
  bounds: { x: number; y: number; width: number; height: number }
  /** 屏幕 CSS 像素 / level 0 像素 */
  pxPerLevel0: number
  width: number
  height: number
}

/** 画布对外暴露的命令式接口。 */
export interface ViewerApi {
  zoomIn(): void
  zoomOut(): void
  /** 动画适应窗口 */
  fitWindow(): void
  /** 立即回到全片 */
  goHome(): void
  fitRect(rect: RoiRect, immediately?: boolean): void
  panToImage(x: number, y: number): void
  /** 画布元素内的 CSS 像素 → level 0 像素 */
  toImage(offsetX: number, offsetY: number): { x: number; y: number } | null
  /** level 0 像素 → 画布元素内的 CSS 像素 */
  toScreen(x: number, y: number): { x: number; y: number } | null
  exportPng(filename: string): Promise<boolean>
}

export type ViewMode = 'original' | 'overlay' | 'compare'

export type PanelTab = 'layers' | 'stats' | 'roi' | 'ai' | 'analysis'

/**
 * 数据源契约：公开演示与项目模式各实现一份，UI 组件完全复用。
 * 门户和项目共用 api.ts 的 tokenStore 提供的登录令牌，
 * <img> 资源用 withToken(apiUrl(...)) 拼接 access_token。
 */
export interface ViewerSource {
  readonly mode: ViewerMode
  readonly slideId: string
  readonly projectId?: string

  /** 清空内部请求缓存（重新加载前调用） */
  invalidate?(): void

  getModels(): Promise<ShowcaseModel[]>
  getSlide(): Promise<ViewerSlide>
  getResults(): Promise<JobResult[]>
  getVector(jobId: string, box?: string): Promise<VectorPayload | null>
  interpret?(body: InterpretRequest): Promise<Interpretation>
  statistics(body: InterpretRequest, signal?: AbortSignal): Promise<{ scope: unknown; items: ResultSummary[] }>

  tileUrl(z: number, x: number, y: number): string
  thumbnailUrl(): string
  overlayUrl(jobId: string, z: number, x: number, y: number, classes: string[], intensityRange?: IntensityRange | null): string

  // ---- 仅后台工作台提供分析能力 ----
  getKinds?(signal?: AbortSignal): Promise<JobKindItem[]>
  createJob?(body: JobCreate): Promise<JobBrief>
  getJob?(jobId: string): Promise<JobBrief>
  getActiveJobs?(): Promise<JobBrief[]>
  getActiveJob?(kind: string): Promise<JobBrief | null>
  getAnnotations?(): Promise<AnnotationItem[]>
  createAnnotation?(body: AnnotationCreate): Promise<AnnotationItem>
  deleteAnnotation?(id: string): Promise<void>
  /** 导出任务产物（fetch + Authorization + Blob 下载） */
  exportJob?(jobId: string, fileName: string): Promise<void>
  getResultHistory?(): Promise<JobResult[]>
  selectResult?(jobId: string | null): void
}

/** showcase_models 不可用时的兜底页签（kind 与后端一致）。 */
export const DEFAULT_MODELS: ShowcaseModel[] = [
  { key: 'semantic', title: '组织分析', subtitle: 'patch_classifier', badge: 'SEMANTIC SEGMENTATION', kind: 'tissue_semantic' },
  { key: 'shg', title: '虚拟SHG成像', subtitle: 'UW-LOCI H&E-to-SHG', badge: 'VIRTUAL SHG', kind: 'virtual_shg' },
  { key: 'nuclei', title: '细胞核分析', subtitle: 'nuclei_sam@1.0.0', badge: 'NUCLEI INSTANCE', kind: 'nuclei_segmentation' },
  { key: 'her2', title: 'HER2虚拟染色', subtitle: 'BCI Attention-U-Net', badge: 'VIRTUAL HER2', kind: 'virtual_her2' },
  { key: 'tumor', title: '肿瘤分析', subtitle: 'patch_classifier', badge: 'TUMOR MAP', kind: 'tumor_heatmap' },
]

/** Auxiliary implementations remain usable in analysis/history, not new perspectives. */
export const ANALYSIS_MODELS: ShowcaseModel[] = [
  ...DEFAULT_MODELS,
  { key: 'tissue', title: '组织前景估计', subtitle: 'tissue_mask@1.0.0', badge: 'TISSUE FOREGROUND', kind: 'tissue_mask' },
  { key: 'similar', title: '相似图块检索', subtitle: 'similar_patches@1.0.0', badge: 'SIMILAR PATCHES', kind: 'similar_patches' },
  { key: 'lung', title: '肿瘤分析 · 肺腺癌区域分割', subtitle: 'Lamina Lung U-Net', badge: 'LUAD SEGMENTATION', kind: 'lung_segmentation' },
  { key: 'fine', title: '组织分析 · 结直肠九分类', subtitle: 'PathMNIST ResNet18', badge: '9-CLASS TISSUE', kind: 'fine_tissue' },
]

/** 参与展示的结果类型（patch_index 等中间产物不进入页签）。 */
export const SHOWCASE_KINDS = ANALYSIS_MODELS.map((model) => model.kind)
