/**
 * 管理后台共享数据类型（与后端 /api/v1 契约保持一致）。
 * 仅声明页面实际读取的字段，后端返回的额外字段不影响类型检查。
 */

export interface PortalSectionRow {
  id: string
  key: string
  title: string
  subtitle: string | null
  body: string | null
  cta_label: string | null
  cta_href: string | null
  order_index: number
  visible: boolean
  config_json: Record<string, unknown> | null
  updated_at?: string | null
}

export interface PortalStatRow {
  id: string
  label: string
  value: string
  unit: string | null
  note: string | null
  order_index: number
  visible: boolean
}

export interface OrganRow {
  id: string
  code: string
  name_zh: string
  name_en: string
  description: string | null
  order_index: number
  visible: boolean
}

export interface CancerTypeRow {
  id: string
  organ_id: string
  code: string
  name_zh: string
  name_en: string | null
  cohort: string | null
  is_private: boolean
  order_index: number
}

export interface AnnotationStatRow {
  id: string
  organ_id: string
  instances: number
  categories: number
  as_of: string | null
}

export interface AnnotationCategoryRow {
  id: string
  organ_id: string | null
  name: string
  name_en: string | null
  instances: number
  color: string | null
  order_index: number
}

export interface ShowcaseModelRow {
  id: string
  key: string
  title: string
  subtitle: string | null
  badge: string | null
  description: string | null
  kind: string
  legend_json: unknown[] | null
  order_index: number
  visible: boolean
}

export interface DemoSlideRow {
  id: string
  slide_id: string
  title: string
  description: string | null
  organ_code: string | null
  order_index: number
  visible: boolean
}

export interface PortalStepRow {
  id: string
  step_no: string
  title: string
  description: string | null
  order_index: number
  visible: boolean
}

export interface AvailableSlide {
  id: string
  name: string
  state: string
  is_demo: boolean
}

export interface PortalRaw {
  sections: PortalSectionRow[]
  stats: PortalStatRow[]
  organs: OrganRow[]
  cancer_types: CancerTypeRow[]
  annotation_stats: AnnotationStatRow[]
  annotation_categories: AnnotationCategoryRow[]
  showcase_models: ShowcaseModelRow[]
  demo_slides: DemoSlideRow[]
  steps: PortalStepRow[]
  settings: Record<string, unknown> & { nav: { label: string; href: string; visible: boolean }[] }
  available_slides: AvailableSlide[]
}

export interface PortalPayload {
  demo_slides?: Array<{ slide_id: string; title: string; result_kinds: string[] }>
  settings: Record<string, unknown>
  raw: PortalRaw
}

export interface SiteSettingItem {
  key: string
  value: unknown
}

export interface AdminOverview {
  results_disk?: {
    total_bytes: number
    used_bytes: number
    free_bytes: number
    system_reserved_bytes: number
    safety_reserve_bytes: number
  } | null
  users: number
  projects: number
  slides: number
  slides_ready: number
  jobs: number
  job_states: Record<string, number>
  datasets: number
  models: number
  model_versions: number
  deployments: number
  training_runs: number
  training_states: Record<string, number>
}

export interface CapabilityDevice {
  device: string
  available: boolean
  workers: number
}

export interface CapabilityModel {
  name: string
  license: string
  source?: string
  path: string
  available: boolean
  size_mb?: number
}

export interface Capabilities {
  app: { name: string; version: string }
  default_device: string
  devices: CapabilityDevice[]
  kinds: { kind: string; label: string }[]
  models: Record<string, CapabilityModel>
  limits: {
    max_upload_bytes: number
    upload_chunk_bytes: number
    max_slide_edge: number
    dzi_tile_size: number
  }
  storage?: { data_root?: string }
}

export interface AdminUser {
  id: string
  username: string
  email: string | null
  full_name: string | null
  is_superuser: boolean
  is_active: boolean
  created_at: string | null
  last_login_at: string | null
}

export interface ProjectItem {
  id: string
  name: string
  description: string | null
  is_demo: boolean
  role: string
  slide_count: number
  created_at: string | null
}

export interface JobKindItem {
  kind: string
  label: string
  needs_classifier: boolean
  supports_roi: boolean
}

export interface JobBrief {
  can_manage?: boolean
  model_identity?: import('../../lib/clinicalPresentation').ModelIdentity | null
  lease_expired?: boolean
  id: string
  project_id: string
  slide_id: string | null
  kind: string
  kind_label?: string
  state: string
  phase: string | null
  attempt: number
  done_units: number
  total_units: number
  requested_device: string
  actual_device: { type?: string; backend?: string; worker?: string; workers?: string[] } | null
  algorithm_version: string
  model_version_id: string | null
  error_code: string | null
  error_message: string | null
  created_at: string | null
  started_at: string | null
  finished_at: string | null
}

export interface JobListResponse {
  items: JobBrief[]
  total: number
  limit: number
  offset: number
}

export interface OverlayLegendItem {
  key?: string
  label?: string
  color?: string
}

export interface OverlayManifest {
  type?: string
  width?: number
  height?: number
  max_level?: number
  tile_size?: number
  tile_url_template?: string
  analysis_level?: number
  downsample?: number
  default_opacity?: number
  palette?: Record<string, string>
  legend?: OverlayLegendItem[]
}

export interface JobResultPayload {
  model_identity?: import('../../lib/clinicalPresentation').ModelIdentity | null
  job_id: string
  kind: string
  state: string
  algorithm_version: string
  device: { type?: string; backend?: string; worker?: string; workers?: string[] } | null
  summary: Record<string, unknown> | null
  overlay: OverlayManifest | null
  vector: string | null
  coordinate_space: string
  overlay_url: string | null
  vector_url: string | null
  export_url: string | null
}
