// Older summaries store model descriptions and per-task warnings together.
// Match only known boilerplate before translation, keeping coverage and data errors.
const modelNotices = [
  '该分类器由样例数据训练',
  '合成演示切片与样例数据仅用于功能验证',
  '真实公开模型生成的 SHG 研究预测',
  'BCI 乳腺 H&E 到 HER2 虚拟预测',
  '热图统计单位为保存的分析网格',
  '热图阈值统计来自量化模型分数',
  '真实细胞模型预测，准确率和跨设备泛化',
  '分类与分型结果来自模型在采样网格上的推理',
  'Heatmap statistics count saved analysis grid cells.',
  'Heatmap threshold statistics use quantized model scores.',
  'Real cell-model predictions. Accuracy and generalization',
]

function isModelNotice(text: string) {
  const line = text.trim()
  return /^整片输入和输出均按 \d+ 倍下采样，细微结构可能丢失。$/.test(line)
    || modelNotices.some(prefix => line.startsWith(prefix))
}

export function taskNotices(messages: string[] = []) {
  return messages.filter(message => !isModelNotice(message))
}

// Filter only the generated list, never the findings, original report or export.
export function previewNarrative(narrative: string, noticesTitle: string) {
  return narrative.split(/(?=^## )/m).map(section => {
    const [heading, ...lines] = section.split(/\r?\n/)
    if (!/^## (局限与覆盖范围|局限|Limitations)\s*$/i.test(heading)) return section
    const remaining = lines.filter(line => !/^-\s+/.test(line) || !isModelNotice(line.slice(2)))
    if (!remaining.some(line => line.trim())) return ''
    return [`## ${noticesTitle}`, ...remaining].join('\n').replace(/\n{3,}/g, '\n\n')
  }).join('').trimEnd()
}
