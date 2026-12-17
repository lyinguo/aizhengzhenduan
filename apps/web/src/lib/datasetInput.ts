/** User-entered labels and links are normalized before reaching training APIs. */
export function parseDatasetLabels(raw: string): any[] {
  const value = raw.trim()
  if (!value) return []
  const labels = value.startsWith('[') ? JSON.parse(value) : value.split(/[\r\n,，]+/).map(x => x.trim()).filter(Boolean)
  if (!Array.isArray(labels) || labels.length > 500) throw Error('标签必须是类别列表，最多500项。')
  const keys = labels.map(item => String(item && typeof item === 'object' ? item.key ?? '' : item).trim())
  if (keys.some(key => !key || key.length > 64) || new Set(keys).size !== keys.length) throw Error('类别名称不能为空、重复或超过64个字符。')
  return labels.map((item, index) => item && typeof item === 'object' ? {...item, key: keys[index]} : keys[index])
}

export function requiresDatasetLabels(task?: string) {
  return ['classification', 'segmentation', 'instance'].includes(task || '')
}

export type DatasetNameRow = { id: string; name: string; state: string; kind: string }

export function datasetNameError(
  name: string, datasets: DatasetNameRow[], kind: string, currentId?: string,
) {
  const key = name.trim().toLowerCase()
  if (!key) return '请填写数据集名称'
  const match = datasets.find(row =>
    row.id !== currentId && (row.kind || 'tissue_semantic') === kind && row.name.trim().toLowerCase() === key
  )
  if (!match) return ''
  if (match.state === 'deleted') return '回收站中已有同名数据集，请恢复或更换名称。'
  if (match.state === 'archived') return '同名数据集已归档，请恢复或更换名称。'
  return '当前任务下数据集名称已存在，请更换名称或在原数据集中保存新版本。'
}

export function validateDatasetDraft(draft: {
  name: string; datasets?: DatasetNameRow[]
  kind: string; task?: string; labels: string; deferLabels?: boolean
}) {
  const issues: Record<string, string> = {}
  const nameError = datasetNameError(draft.name, draft.datasets || [], draft.kind)
  if (nameError) issues.name = nameError
  let schema: ReturnType<typeof parseDatasetLabels> = []
  if (requiresDatasetLabels(draft.task) && !(draft.deferLabels && !draft.labels.trim())) {
    try {
      schema = parseDatasetLabels(draft.labels)
      if (!schema.length) issues.labels = '请填写类别标签或使用预置标签'
      else if (draft.kind === 'tumor_heatmap' && !schema.some(item => (item.key ?? item) === 'tumor'))
        issues.labels = '肿瘤分析的标签须包含 tumor'
    } catch (error) {
      issues.labels = error instanceof SyntaxError ? '标签格式有误，请每行填写一个类别' : (error as Error).message
    }
  }
  return { issues, schema }
}

export function datasetTrainingLink(kind: string, revision: string, model?: string) {
  const query = new URLSearchParams({kind, dataset_revision_id: revision})
  if (model) query.set('model_id', model)
  return '/console/training?' + query.toString()
}

export function datasetValidationMessage(code: string) {
  return ({EMPTY_DATASET:'尚未上传样本。',INDEPENDENT_SPLITS_REQUIRED:'需要独立的训练、验证和测试划分。',
    AT_LEAST_TWO_CLASSES_REQUIRED:'分类训练至少需要两个类别。',MISSING_SOURCE_GROUP:'样本缺少来源分组。',
    DUPLICATE_IMAGE:'存在重复图片，请移除重复样本。',GROUP_SPLIT_LEAKAGE:'同一来源分组跨越多个划分，需要调整。',
    SOURCE_AND_LICENSE_REQUIRED:'请重新校验数据集。',INVALID_SAMPLE:'有图片或标注无法读取，或类别不匹配。'} as Record<string,string>)[code] || code
}
