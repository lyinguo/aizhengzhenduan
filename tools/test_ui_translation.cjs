const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const source = fs.readFileSync(path.join(root, 'apps/web/src/lib/content-lexicon.ts'), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
const sandbox = { exports: {} }
vm.runInNewContext(compiled, sandbox)
const pairs = sandbox.exports.bilingualPairs({ organs: [{ name_zh: '膀胱', name_en: 'Bladder', code: 'BLADDER' }],
  categories: [{ name: '炎症细胞', name_en: 'Inflammatory cells' }],
  missing: { name_zh: '尚无译文', name_en: '尚无译文' }, user: { id: 'research-215', name: '自定义标题' } })
assert.deepEqual(JSON.parse(JSON.stringify(pairs)), [['膀胱', 'Bladder'], ['炎症细胞', 'Inflammatory cells']])
const inline = sandbox.exports.chineseInlineTerms('分类 background 58.3333%，ROI X=145，source_background 不变', { '背景': 'background' })
assert.equal(inline, '分类 背景 58.3333%，ROI X=145，source_background 不变')
console.log('PASS: explicit CMS pairs, nested fields and missing-translation handling')
