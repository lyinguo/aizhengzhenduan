const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const sandbox = { exports: {} }
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'apps/web/src/viewer/layerSelection.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, sandbox)
const { resultClassKeys, toggleSingleClass, statisticClassKey, toggleIntensityRange, selectVisibleNuclei } = sandbox.exports
const keys = ['1', '2', '3']
const original = [...keys]
assert.equal(JSON.stringify(toggleSingleClass(keys, '2', keys)), '["2"]')
assert.equal(JSON.stringify(toggleSingleClass(['2'], '2', keys)), JSON.stringify(keys))
assert.equal(JSON.stringify(toggleSingleClass(['1'], '3', keys)), '["3"]')
assert.deepEqual(keys, original)
assert.equal(toggleSingleClass(keys, 'unknown', keys), keys)
const legend = [{ key: '1', label: 'Fat' }, { key: '2', label: 'Tumor' }]
assert.equal(statisticClassKey({ key: '2', label: 'Tumor' }, legend), '2')
assert.equal(statisticClassKey({ label: 'Fat' }, legend), '1')
assert.equal(statisticClassKey({ key: 'unknown', label: 'Fat' }, legend), undefined)
assert.equal(statisticClassKey({ label: 'Fat' }, [...legend, { key: '3', label: 'Fat' }]), undefined)
assert.equal(JSON.stringify(resultClassKeys({ summary: { counts: [{ key: 'plasma', label: 'Plasma' }] } })), '["plasma"]')
const range = { low: 51, high: 101 }
assert.equal(toggleIntensityRange(range, { low: 51, high: 101 }), null)
assert.equal(JSON.stringify(toggleIntensityRange(range, { low: 204, high: 255 })), '{"low":204,"high":255}')
const instances = [{ type: 'plasma' }, { type: 'epithelial' }, { type: 'plasma' }]
assert.equal(selectVisibleNuclei(instances, ['plasma']).length, 2)
assert.equal(selectVisibleNuclei(instances, []).length, 0)
assert.equal(instances.length, 3)
console.log('PASS: singleton toggle/reset, unambiguous stored keys, brightness ranges and real instance filtering')
