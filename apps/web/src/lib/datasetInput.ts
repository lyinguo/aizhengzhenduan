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

export function datasetTrainingLink(kind: string, revision: string, model?: string) {
  const query = new URLSearchParams({kind, dataset_revision_id: revision})
  if (model) query.set('model_id', model)
  return '/console/training?' + query.toString()
}

export function datasetValidationMessage(code: string) {
  return ({EMPTY_DATASET:'尚未上传样本。',INDEPENDENT_SPLITS_REQUIRED:'需要独立的训练、验证和测试划分。',
    AT_LEAST_TWO_CLASSES_REQUIRED:'分类训练至少需要两个类别。',MISSING_SOURCE_GROUP:'样本缺少来源分组。',
    DUPLICATE_IMAGE:'存在重复图片，请移除重复样本。',GROUP_SPLIT_LEAKAGE:'同一来源分组跨越多个划分，需要调整。',
    SOURCE_AND_LICENSE_REQUIRED:'请补充数据来源和许可证。',INVALID_SAMPLE:'有图片或标注无法读取，或类别不匹配。'} as Record<string,string>)[code] || code
}
