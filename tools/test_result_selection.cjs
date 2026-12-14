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

const {modelHistory, resultFileName}=sandbox.exports
const records=[
 {...history[4],created_at:'2026-12-13T13:52:28',state:'succeeded'},
 ...history.slice(0,3),
 {...history[4],job_id:'other',created_at:'2026-12-12T22:00:00+08:00'},
 {...history[4],job_id:'failed',state:'failed'},
]
const rows=modelHistory(records,'nuclei_segmentation')
assert.deepEqual(Array.from(rows,x=>[x.item.job_id,x.version]),[['cell1','V2'],['other','V1']])
assert.equal(modelHistory(records,'tumor_heatmap').length,0)
assert.equal(modelHistory(records,'virtual_shg').length,3)
assert.equal(rows[0].created,modelHistory([{...records[0],created_at:'2026-12-13T13:52:28Z'}],'nuclei_segmentation')[0].created)
assert.match(resultFileName('病例/测试:01','细胞核分析',rows[0]),/^病例_测试_01_细胞核分析_V2_\d{8}-\d{6}$/)
assert.equal(modelHistory([...records,{...records[0],job_id:'new',created_at:'2026-12-15T00:00:00Z'}],'nuclei_segmentation')[1].version,'V2')
assert.equal(records[0].job_id,'cell1')
console.log('PASS: same-model saved results, newest first, local timestamps, independent numbering, safe export names')
