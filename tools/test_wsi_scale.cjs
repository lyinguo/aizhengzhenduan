const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..'), ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const sandbox = { exports: {} }
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'apps/web/src/viewer/format.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, sandbox)
const format = sandbox.exports.formatMagnification
assert.equal(format(.004321), '0.0043')
assert.equal(format(.00001234), '0.000012')
assert.equal(format(.12), '0.12')
assert.equal(format(1.25), '1.3')
assert.equal(format(0), '—')
assert.equal(format(NaN), '—')
assert.equal(format(Infinity), '—')
console.log('PASS: native large-WSI overview scale stays nonzero; normal zoom formatting preserved')
