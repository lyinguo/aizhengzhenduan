/** 切片库与数据集页面用到的后端响应类型。 */

export interface ProjectItem {
  id: string
  name: string
  description?: string | null
  is_demo: boolean
  role: 'admin' | 'researcher' | 'observer' | string
  slide_count: number
  created_at?: string | null
  updated_at?: string | null
}

export interface SlideItem {
  id: string
  project_id: string
  name: string
  tags: string[]
  state: string
  format?: string | null
  width?: number | null
  height?: number | null
  level_count?: number | null
  mpp_x?: number | null
  mpp_y?: number | null
  objective_power?: number | null
  is_demo: boolean
  error_code?: string | null
  error_message?: string | null
  created_at?: string | null
}

export interface SlideListResponse {
  items: SlideItem[]
  total: number
  limit: number
  offset: number
}

export interface UploadSession {
  upload_id: string
  next_offset: number
  chunk_bytes: number
  expires_at?: string
  name?: string
  state?: string
  expected_bytes?: number
  slide_id?: string | null
}

export interface DatasetSummary {
  id: string
  project_id?: string | null
  name: string
  description?: string | null
  task_type: string
  labels: string[]
  item_count: number
  split: Record<string, number>
  source?: string | null
  state?: string | null
  created_by?: string | null
  created_at?: string | null
  updated_at?: string | null
}

export interface DatasetDetail extends DatasetSummary {
  label_counts: { label: string; count: number }[]
}

export interface DatasetItemRow {
  id: string
  dataset_id: string
  slide_id?: string | null
  label: string
  split: string
  patch_x?: number | null
  patch_y?: number | null
  patch_size?: number | null
  meta: Record<string, unknown>
  created_at?: string | null
}

export interface Paged<T> {
  items: T[]
  total: number
  limit: number
  offset: number
}

export interface DatasetExport {
  dataset: DatasetSummary
  root: string
  items: {
    id: string
    label: string
    split: string
    path: string
    patch: { x?: number | null; y?: number | null; size?: number | null }
    meta: Record<string, unknown>
  }[]
}

export const SPLITS = ['train', 'val', 'test'] as const
export type SplitName = (typeof SPLITS)[number]

export const SPLIT_LABEL: Record<string, string> = {
  train: '训练',
  val: '验证',
  test: '测试',
}

export const TASK_TYPE_LABEL: Record<string, string> = {
  classification: '图块分类',
  segmentation: '分割',
  embedding: '嵌入检索',
  instance: '实例分割',
}
