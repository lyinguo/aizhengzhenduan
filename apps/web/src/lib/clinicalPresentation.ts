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
  return ({ tissue_semantic: '组织分析', virtual_shg: '虚拟 SHG 成像', nuclei_segmentation: '细胞核分析',
    virtual_her2: 'HER2 虚拟染色', tumor_heatmap: '肿瘤分析', fine_tissue: '结直肠组织分类',
    lung_segmentation: '肺组织分割' } as Record<string, string>)[kind] || fallback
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
const specialties: Record<string, [string, string]> = {
  fine_tissue: ['tissue_semantic', '结直肠九分类'],
  lung_segmentation: ['tumor_heatmap', '肺腺癌区域分割'],
}

export type ModelFamily = { role: 'preset' | 'custom' | 'alternative'; index: number }
type Translate = (text: string) => string
export const modelCategory = (kind: string) => specialties[kind]?.[0] || kind

export function clinicalTask(kind: string, t: Translate) {
  const name = t(presetTitles[modelCategory(kind)] || (kind === 'patch_index' ? '相似图块检索' : '未分类模型'))
  return specialties[kind] ? name + ' · ' + t(specialties[kind][1]) : name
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
