const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const web = path.resolve(__dirname, '../apps/web')
const ts = require(path.join(web, 'node_modules/typescript'))
const sandbox = { exports: {} }
const source = fs.readFileSync(path.join(web, 'src/viewer/analysisNotices.ts'), 'utf8')
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, sandbox)
const { taskNotices, previewNarrative } = sandbox.exports

const defaults = [
  '该分类器由样例数据训练，仅用于演示流程，不能作为真实病理识别能力已验证的证据。',
  '真实公开模型生成的 SHG 研究预测，不是实测 SHG，也不是胶原定量或临床结论。',
  'BCI 乳腺 H&E 到 HER2 虚拟预测，仅限非商业研究；不是实际免疫组化检测，不提供 HER2 临床评分。',
  '热图统计单位为保存的分析网格；零值可能包含空白或未分类网格，不是病理确诊阳性率。',
  '热图阈值统计来自量化模型分数，零值可能含空白或未分类网格；不是已校准患癌概率或病理确诊阳性率。',
  '真实细胞模型预测，准确率和跨设备泛化尚未验收，需人工复核。',
  '分类与分型结果来自模型在采样网格上的推理，网格越粗估计越粗略。',
]
const alerts = [
  '结果瓦片不完整，缺失像素未参与统计。',
  '所选范围超出该任务原始分析区域；未覆盖区域没有模型证据。',
  '细胞核实例数量超过上限，结果已按置信度截断。',
  '缺少输入像素尺度，不输出物理密度。',
]
assert.equal(taskNotices(defaults).length, 0)
assert.deepEqual(taskNotices(['整片输入和输出均按 4 倍下采样，细微结构可能丢失。','结果瓦片不完整，缺失像素未参与统计。']),['结果瓦片不完整，缺失像素未参与统计。'])
assert.deepEqual(taskNotices(Object.freeze([...defaults, ...alerts])), alerts)
const findings = '## 分析依据\n\n- 热图高分网格占比 9.7%'
const original = findings + '\n\n## 局限与覆盖范围\n\n- ' + defaults.join('\n\n- ')
assert.equal(previewNarrative(original, '结果提示'), findings)
const mixed = original + '\n\n- ' + alerts[0] + '\n\n## 其他\n\n- ' + defaults[0]
assert.equal(previewNarrative(mixed, '结果提示'),
  findings + '\n\n## 结果提示\n\n- ' + alerts[0] + '\n\n## 其他\n\n- ' + defaults[0])
assert.equal(previewNarrative('## Limitations\n- Heatmap threshold statistics use quantized model scores.', 'Result notices'), '')
assert.equal(previewNarrative(findings, '结果提示'), findings)
console.log('PASS: omit repetitive model notes, retain measurements, coverage alerts and other sections')
