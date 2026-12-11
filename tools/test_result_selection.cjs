const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..'), ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const sandbox = { exports: {} }
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'apps/web/src/viewer/resultSelection.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, sandbox)
const { selectResults } = sandbox.exports
const job = (id, kind, scope) => ({job_id:id, kind, summary:{scope:{type:scope}}})
const history = [job('whole1','virtual_shg','whole_slide'), job('roi1','virtual_shg','rectangle'), job('whole2','virtual_shg','whole_slide'), job('roi2','virtual_shg','rectangle'), job('cell1','nuclei_segmentation','rectangle')]
assert.equal(selectResults(history).find(x=>x.kind==='virtual_shg').job_id,'whole2')
assert.equal(selectResults(history,'roi2').find(x=>x.kind==='virtual_shg').job_id,'roi2')
assert.equal(selectResults(history,'not-this-slide').find(x=>x.kind==='virtual_shg').job_id,'whole2')
assert.equal(selectResults(history,'roi1').find(x=>x.kind==='nuclei_segmentation').job_id,'cell1')
assert.equal(history.length,5)
console.log('PASS: full-slide default, explicit ROI selection, foreign-ID rejection and other-model preservation')
