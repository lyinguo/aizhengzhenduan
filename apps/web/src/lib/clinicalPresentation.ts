/** Interface labels only: model identities, predictions and class labels stay unchanged. */
export function analysisName(kind: string, fallback = '分析结果'): string {
  return ({ tissue_semantic: '组织分析', virtual_shg: '虚拟 SHG 成像', nuclei_segmentation: '细胞核分析',
    virtual_her2: 'HER2 虚拟染色', tumor_heatmap: '肿瘤分布', fine_tissue: '结直肠组织分类',
    lung_segmentation: '肺组织分割' } as Record<string, string>)[kind] || fallback
}

export function analysisSummary(kind: string): string {
  return ({ tissue_semantic: '查看组织类别和分布。', virtual_shg: '查看 SHG 预测成像，供研究复核。',
    nuclei_segmentation: '查看细胞核位置、分型和计数。', virtual_her2: '查看虚拟染色预测，不替代免疫组化检测。',
    tumor_heatmap: '查看模型估计的肿瘤分布。' } as Record<string, string>)[kind] || '查看已保存的分析结果。'
}
