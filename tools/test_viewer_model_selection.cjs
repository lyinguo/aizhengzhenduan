const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const ts = require(path.join(root, 'apps/web/node_modules/typescript'))
function compile(file, imports = {}) {
  const sandbox = { exports: {}, require: name => { assert.ok(name in imports); return imports[name] } }
  const source = fs.readFileSync(path.join(root, 'apps/web/src/viewer', file), 'utf8')
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, sandbox)
  return sandbox.exports
}
const types = compile('types.ts')
const { resolveModel } = compile('modelSelection.ts', { './types': types })
const models = [{ key: 'tissue', kind: 'tissue_mask' }, { key: 'virtual-shg', kind: 'virtual_shg' },
  { key: 'legacy-her2-key', kind: 'virtual_her2' }]
assert.equal(resolveModel(models, 'virtual-shg').kind, 'virtual_shg')
assert.equal(resolveModel(models, 'shg').key, 'virtual-shg')
assert.equal(resolveModel(models, 'virtual_her2').key, 'legacy-her2-key')
assert.equal(resolveModel(models, 'her2').kind, 'virtual_her2')
assert.equal(resolveModel(models, 'unknown').kind, 'tissue_mask')
assert.equal(resolveModel([], 'virtual-shg'), null)
console.log('PASS: legacy CMS keys, stable model aliases and missing model handling')
