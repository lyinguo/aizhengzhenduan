const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..'), ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const sandbox = { exports: {} }
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'apps/web/src/components/portal/coverageSummary.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, sandbox)
const { coverageSummary } = sandbox.exports
const organs = [{ cancer_types: [{ code: 'LUAD' }, { code: 'LUSC' }], instances: 999999 }, { cancer_types: [{ code: 'LUAD' }] }]
const slides = [{ tags: ['NCI-GDC'] }, { tags: ['public-research'] }, { tags: ['合成示例','public-research'] }, { tags: [] }]
const counts = coverageSummary(organs, slides)
assert.equal(counts.organs, 2); assert.equal(counts.cancerTypes, 2)
assert.equal(counts.slides, 4); assert.equal(counts.research, 2); assert.equal(counts.synthetic, 1); assert.equal(counts.other, 1)
assert.equal(coverageSummary([], []).research, 0)
assert.equal(coverageSummary([{instances: 999999}], [{}]).cancerTypes, 0)
assert.equal(coverageSummary([], [{}]).research, 0) // Missing provenance must not become a claimed real image.
console.log('PASS: actual catalog counts, cancer deduplication, synthetic precedence and unknown provenance')
