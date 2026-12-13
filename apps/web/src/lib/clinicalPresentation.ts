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
