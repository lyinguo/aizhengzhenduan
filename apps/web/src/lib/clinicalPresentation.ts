/** Interface labels only: model identities, predictions and class labels stay unchanged. */
const cohortOrgans: Record<string, string> = {
  'TCGA-BLCA': '膀胱', 'TCGA-BRCA': '乳腺', 'TCGA-LUAD': '肺', 'TCGA-PAAD': '胰腺', 'TCGA-COAD': '结肠',
}

// Shorten public catalog filenames only. Do not rename files or infer a disease.
export function slideLabel(name: string, tags: string[] = []): string {
  const match = /^(?:(乳腺|膀胱|肺|结肠|胰腺)\s*·\s*)?TCGA-[A-Z0-9]{2}-([A-Z0-9]{4})(?:-[\w.-]+\.svs)?$/i.exec(name)
  if (!match) return name
  const organ = match[1] || tags.map(tag => cohortOrgans[tag]).find(Boolean) || ''
  return `${organ}切片 · ${match[2]}`
}

export function analysisName(kind: string, fallback = '分析结果'): string {
  return presetTitles[modelCategory(kind)] ? clinicalTask(kind, text => text) : auxiliaryTitles[kind] || fallback
}

export function analysisSummary(kind: string): string {
  return ({ tissue_semantic: '查看组织类别和分布。', virtual_shg: '查看 SHG 预测成像，供研究复核。',
    nuclei_segmentation: '查看细胞核位置、分型和计数。', virtual_her2: '查看虚拟染色预测，不替代免疫组化检测。',
    tumor_heatmap: '查看模型估计的肿瘤分布。' } as Record<string, string>)[kind] || '查看已保存的分析结果。'
}

// Use the five library cards as the shared vocabulary. These labels never
// replace a model ID, an inference kind or the version of a checkpoint.
export const presetTitles: Record<string, string> = {
  tissue_semantic: '组织分析', virtual_shg: '虚拟SHG成像', nuclei_segmentation: '细胞核分析',
  virtual_her2: 'HER2虚拟染色', tumor_heatmap: '肿瘤分析',
}
const auxiliaryTitles: Record<string, string> = { tissue_mask: '组织前景估计', similar_patches: '相似图块检索', patch_index: '图块嵌入索引' }
const specialties: Record<string, [string, string]> = {
  fine_tissue: ['tissue_semantic', '结直肠九分类'],
  lung_segmentation: ['tumor_heatmap', '肺腺癌区域分割'],
}

export type ModelFamily = { role: 'preset' | 'custom' | 'alternative'; index: number }
type Translate = (text: string) => string
export const modelCategory = (kind: string) => specialties[kind]?.[0] || kind

export interface AnalysisProgress {
  phase?: string | null
  done_units?: number
  total_units?: number
  progress_unit?: 'partition' | 'batch'
  progress_percent?: number
}

export function phasePercent(job: AnalysisProgress) {
  if (!job.total_units) return null
  return job.progress_percent ?? Math.min(100, Math.floor(100 * (job.done_units || 0) / job.total_units))
}

export function progressText(job: AnalysisProgress & {kind: string}, t: Translate) {
  const percent = phasePercent(job)
  if (percent === null) return ''
  const ratio = `${job.done_units || 0}/${job.total_units}`
  if (job.phase === 'pyramid' || job.phase === 'assemble') {
    // Older APIs reported file counts here. Only show confirmed inference partitions.
    return job.progress_unit === 'partition' && job.done_units === job.total_units
      ? `${percent}% · ${t('识别完成')} ${ratio} ${t('片')}`
      : `${percent}%`
  }
  if (job.progress_unit) {
    const unit = t(job.progress_unit === 'batch' ? '处理批次' : '分片进度')
    return `${unit} ${ratio} · ${percent}%`
  }
  // A legacy response may contain internal ticks without a declared unit.
  if (['virtual_shg','virtual_her2','lung_segmentation'].includes(job.kind)) return `${percent}%`
  return `${ratio} · ${percent}%`
}

export function clinicalTask(kind: string, t: Translate) {
  const name = t(presetTitles[modelCategory(kind)] || auxiliaryTitles[kind] || '未分类模型')
  return specialties[kind] ? name + ' · ' + t(specialties[kind][1]) : name
}

// One immutable weight can serve two different cards. The caller supplies the
// task being displayed, never infer it from a name or model architecture.
export interface ModelIdentity {
  number?: string | null
  version?: string | null
  training_name?: string | null
  task?: string | null
  origin?: string
  source?: string
  preset?: boolean
}

export function modelLabel(kind: string, item: ModelIdentity | null | undefined, t: Translate) {
  const title = presetTitles[modelCategory(kind)] ? clinicalTask(kind, t) : t(analysisName(kind, kind || '模型'))
  if (!item) return title
  const number = [item.number, item.version].find(n => /^v[1-9]\d*$/i.test(n || ''))?.toUpperCase()
  const custom = item.training_name?.trim() || item.task?.trim()
  const preset = item.origin === 'installed' || item.preset === true || item.source === 'pretrained'
  const name = preset ? t('预置模型') : custom || (item.origin === 'published' || item.source === 'trained' || item.preset === false ? t('训练版本') : '')
  return [title, number, name].filter(Boolean).join(' · ')
}

export function familyLabel(family: ModelFamily | undefined, t: Translate) {
  if (!family) return ''
  if (family.role === 'preset') return t('预置模型')
  return t(family.role === 'custom' ? '自定义模型' : '备选模型') + ' ' + family.index
}

export function trainingLabel(kind: string, family: ModelFamily | undefined, t: Translate) {
  return [clinicalTask(kind, t), familyLabel(family, t)].filter(Boolean).join(' · ')
}

export function compareFamilies(a: {family?: ModelFamily}, b: {family?: ModelFamily}) {
  const order = { preset: 0, custom: 1, alternative: 2 }
  return (a.family ? order[a.family.role] : 3) - (b.family ? order[b.family.role] : 3)
    || (a.family?.index || 0) - (b.family?.index || 0)
}
