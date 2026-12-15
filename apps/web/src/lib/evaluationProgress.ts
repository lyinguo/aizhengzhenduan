export type Progress = {
  phase: string
  test_samples: number
  compare: boolean
  current: number
  baseline: number
  updated_at?: string
}

const stages: Record<string, string> = {
  queued: '等待评估设备空闲', verify: '校验文件和测试集划分', load: '加载当前模型',
  current: '正在测试当前版本', load_baseline: '加载对照模型', baseline: '正在测试对照版本',
  score: '汇总指标并检查通过条件', complete: '已完成评估',
}

export function progressInfo(state: string, p?: Progress) {
  const phase = state === 'queued' ? 'queued' : p?.phase === 'queued' ? 'verify' : p?.phase
  const total = (p?.test_samples || 0) * (p?.compare ? 2 : 1)
  const done = (p?.current || 0) + (p?.baseline || 0)
  const percent = total > 0 ? Math.min(100, Math.floor(done / total * 100)) : null
  return { phase, label: stages[phase || ''] || '评估中，等待进度回传', percent }
}

export const measures: Record<string, [string, string, string]> = {
  psnr: ['峰值信噪比 (PSNR)', 'psnr', '按像素误差的平方计算，较大的偏差对结果影响更大。'],
  mae: ['平均绝对误差 (MAE)', 'max_mae', '预测图与目标图的平均像素差，越接近零越好。'],
  dice: ['前景 Dice', 'mean_dice', '预测的细胞核区域与标注区域的重叠程度。'],
  iou: ['前景 IoU', 'mean_iou', '预测与标注的交集占两者并集的比例。'],
  typed_pixel_accuracy: ['分型像素准确率', 'typed_pixel_accuracy', '在已标注的细胞核像素中，类型预测正确的比例。'],
  mean_dice: ['平均 Dice', 'mean_dice', '各类别预测区域与标注区域的平均重叠程度。'],
  mean_iou: ['平均 IoU', 'mean_iou', '各类别预测和标注的交集占并集比例的平均值。'],
  accuracy: ['准确率', 'accuracy', '全部测试样本中分类正确的比例。'],
  macro_f1: ['宏平均 F1', 'macro_f1', '分别计算每类的 F1，再对所有类别取平均。'],
  macro_precision: ['宏平均精确率', '', '各类别预测结果中正确比例的平均值。'],
  macro_recall: ['宏平均召回率', '', '各类别实际样本被正确识别的比例的平均值。'],
  auc: ['AUC', '', '衡量模型区分不同类别的能力。'],
  loss: ['损失', '', '模型在测试集上的损失值。'],
}

export const lowerBetter = (key: string) => key === 'mae' || key === 'loss'
export function metricChange(key: string, value: number, baseline?: number) {
  if (!Number.isFinite(value) || baseline == null || !Number.isFinite(baseline)) return null
  const delta = value - baseline
  const improvement = lowerBetter(key) ? -delta : delta
  return { delta, label: improvement > 0 ? '改善' : improvement < 0 ? '变差' : '持平' }
}

// Retain each stored check. Direction of change alone never determines acceptance.
export function metricChecks(key: string, report: {
  gates?: Record<string, boolean>, score_key?: string, baseline?: Record<string, number> | null
}) {
  const absolute = report.gates?.[key]
  const relative = key === report.score_key && Number.isFinite(report.baseline?.[key])
    ? report.gates?.baseline_regression : undefined
  const checks = [absolute, relative].filter(v => typeof v === 'boolean')
  return { absolute, relative, passed: checks.length ? checks.every(Boolean) : undefined }
}

// SHG uses L1 loss on the same scale as MAE. Keep distinct loss values (e.g. HER2).
export function repeatsMae(values?: Record<string, number> | null) {
  return !!values && Number.isFinite(values.mae) && Number.isFinite(values.loss) &&
    Math.abs(values.mae - values.loss) <= 1e-7
}

export const ratio = (key: string) => !lowerBetter(key) && key !== 'psnr'
export function formatScore(key: string, n: number) {
  if (!Number.isFinite(n)) return '—'
  if (key === 'psnr') return n.toFixed(2) + ' dB'
  return ratio(key) ? (n * 100).toFixed(2) + '%' : n.toFixed(4)
}

export function comparisonScale(key: string, values: number[]) {
  const finite = values.filter(Number.isFinite)
  const min = Math.min(0, ...finite)
  const max = Math.max(ratio(key) ? 1 : 0, ...finite)
  const range = max - min || 1
  return (value: number) => Math.max(0, Math.min(100, 100 * (value - min) / range))
}
