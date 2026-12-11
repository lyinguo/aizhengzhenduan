/** 模型注册表、训练台与推理服务的后端响应类型。 */

export interface ModelVersionItem {
  id: string
  model_id: string
  version: string
  source: string
  status: string
  weights_sha256?: string | null
  training_data?: {name?: string | null; source: string; demo_only: boolean; synthetic?: boolean | null} | null
  runtime?: {kind: string; available: boolean; verification: string; last_inference_job?: string | null; algorithm_version: string} | null
  weights_path?: string | null
  metrics: Record<string, number>
  created_at?: string | null
}

export interface ModelItem {
  id: string
  key: string
  name: string
  task: string
  framework: string
  source_repo?: string | null
  source_url?: string | null
  license?: string | null
  description?: string | null
  is_pretrained: boolean
  trainable: boolean
  created_at?: string | null
  versions: ModelVersionItem[]
  has_healthy_deployment: boolean
}

export interface OpenSourceEntry {
  name: string
  license?: string | null
  source?: string | null
  path?: string | null
  available: boolean
  size_mb?: number
}

export interface HistoryEntry {
  epoch: number
  train_loss: number
  train_accuracy: number
  val_loss?: number | null
  val_accuracy: number
  val_macro_f1: number
  elapsed_seconds?: number
}

export interface PerClassMetric {
  label: string
  precision: number
  recall: number
  f1: number
  support: number
}

export interface EvalMetrics {
  accuracy?: number
  macro_precision?: number
  macro_recall?: number
  macro_f1?: number
  auc?: number | null
  samples?: number
  per_class?: PerClassMetric[]
  confusion_matrix?: number[][]
}

export interface RunMetrics {
  val?: EvalMetrics
  test?: EvalMetrics
  best_val_accuracy?: number
  epochs?: number
  train_samples?: number
  val_samples?: number
  test_samples?: number
  elapsed_seconds?: number
}

export interface TrainingRunItem {
  id: string
  name: string
  project_id?: string | null
  dataset_id: string
  dataset_name?: string | null
  model_id: string
  model_name?: string | null
  state: string
  phase?: string | null
  progress: number
  epoch: number
  total_epochs: number
  model_version_id?: string | null
  cancel_requested: boolean
  error_message?: string | null
  created_at?: string | null
  started_at?: string | null
  finished_at?: string | null
}

export interface TrainingRunDetail extends TrainingRunItem {
  config: Record<string, unknown>
  history: HistoryEntry[]
  metrics: RunMetrics
  logs: string[]
  artifact_dir?: string | null
  model_version?: ModelVersionItem | null
}

export interface DeploymentItem {
  id: string
  name: string
  endpoint: string
  state: string
  device: string
  model_version_id: string
  model_id?: string | null
  model_name?: string | null
  model_key?: string | null
  version?: string | null
  health: Record<string, unknown>
  last_health_at?: string | null
  created_at?: string | null
  updated_at?: string | null
}

export interface PredictResult {
  deployment_id: string
  model_version_id: string
  labels: string[]
  results: {
    label: string
    confidence: number
    probabilities: Record<string, number>
  }[]
  latency_ms: number
}

export const RUN_STATES = ['queued', 'running', 'succeeded', 'failed', 'canceled'] as const

export const ARCH_OPTIONS = [
  { value: 'resnet18', label: 'ResNet-18' },
  { value: 'resnet34', label: 'ResNet-34' },
  { value: 'mobilenet_v3_small', label: 'MobileNetV3-Small' },
] as const

export const TASK_LABEL: Record<string, string> = {
  classification: '图块分类',
  'image-to-image': '虚拟成像',
  segmentation: '语义分割',
  embedding: '嵌入检索',
  instance: '实例分割',
}

/** 训练产出的版本指标带 test_/val_ 前缀，登记版本可能只有裸指标。 */
export function pickMetric(
  metrics: Record<string, number> | undefined,
  key: 'accuracy' | 'macro_f1' | 'auc',
): number | null {
  if (!metrics) return null
  const candidates = [`test_${key}`, `val_${key}`, key]
  for (const candidate of candidates) {
    const value = metrics[candidate]
    if (typeof value === 'number' && !Number.isNaN(value)) return value
  }
  return null
}
