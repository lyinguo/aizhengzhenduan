const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const sandbox = { exports: {} }
const source = fs.readFileSync(path.join(root, 'apps/web/src/lib/technicalText.ts'), 'utf8')
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, sandbox)
const { isTechnicalDisplayValue } = sandbox.exports
for (const value of ['66.935s', 'ROI 1608×965 px', 'ROI 1608×965 px · 0.097 mm²', '0.12 × 2.010 µm/px', '27,022,503', '42.8429%', 'RGB', 'rgba', 'cpu', '1e-5 mm']) assert.equal(isTechnicalDisplayValue(value), true, value)
for (const value of ['Stage III tumor', '215 inflammatory nuclei', 'Tumor fraction 42.8429%', 'Review this ROI', '发现215个细胞核', '推荐复核']) assert.equal(isTechnicalDisplayValue(value), false, value)
console.log('PASS: numbers, units and ROI dimensions are protected without suppressing medical prose')
