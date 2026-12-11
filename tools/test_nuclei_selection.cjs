const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..'), ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const sandbox = { exports: {} }
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'apps/web/src/viewer/nucleiSelection.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, sandbox)
const { indexNuclei, selectNucleiInView } = sandbox.exports
const cell = (type, x, score) => ({ type, score, points: [[x, 0], [x + 10, 0], [x + 10, 10], [x, 10]] })
const cells = [cell('lymphocyte', 0, .4), cell('lymphocyte', 100, .9), cell('mitosis', 105, .99)]
const indexed = indexNuclei(cells)
assert.equal(cells[0].score, .4)
let selected = selectNucleiInView(indexed, ['lymphocyte'], { x: 99, y: 1, width: 20, height: 5 })
assert.equal(selected.instances.length, 1); assert.equal(selected.instances[0], cells[1])
selected = selectNucleiInView(indexed, ['lymphocyte', 'mitosis'], null, 1)
assert.equal(selected.instances[0], cells[2]); assert.equal(selected.truncated, true)
selected = selectNucleiInView(indexed, ['mitosis'], { x: 200, y: 0, width: 10, height: 10 })
assert.equal(selected.instances.length, 0); assert.equal(selected.truncated, false)
// A viewport contained inside a polygon must keep that nucleus, even if no vertex is inside.
assert.equal(selectNucleiInView(indexed, ['lymphocyte'], { x: 2, y: 2, width: 1, height: 1 }).instances[0], cells[0])
const many = indexNuclei(Array.from({ length: 5000 }, (_, i) => cell('lymphocyte', i*20, i/5000)))
selected = selectNucleiInView(many, ['lymphocyte'], { x: 0, y: 0, width: 200, height: 20 }, 3000)
assert.equal(selected.instances.length, 11); assert.equal(selected.truncated, false)
assert.equal(selected.instances[0].score, 10/5000)
console.log('PASS: viewport intersection, score order, class filters, cap status and all-instance preservation')
