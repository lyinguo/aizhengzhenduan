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
const { resolveModel, primaryModels, groupModel, primaryKind } = compile('modelSelection.ts', { './types': types })
const models = [{ key: 'tissue', kind: 'tissue_mask' }, { key: 'virtual-shg', kind: 'virtual_shg' },
  { key: 'legacy-her2-key', kind: 'virtual_her2' }]
assert.equal(resolveModel(models, 'virtual-shg').kind, 'virtual_shg')
assert.equal(resolveModel(models, 'shg').key, 'virtual-shg')
assert.equal(resolveModel(models, 'virtual_her2').key, 'legacy-her2-key')
assert.equal(resolveModel(models, 'her2').kind, 'virtual_her2')
assert.equal(resolveModel(models, 'unknown').kind, 'tissue_mask')
assert.equal(resolveModel([], 'virtual-shg'), null)
const catalog = types.ANALYSIS_MODELS.map(model => ({ ...model }))
catalog.find(model => model.kind === 'virtual_shg').key = 'virtual-shg'
assert.deepEqual(Array.from(primaryModels(catalog), model => model.kind),
  ['tissue_semantic', 'virtual_shg', 'nuclei_segmentation', 'virtual_her2', 'tumor_heatmap'])
const result = { kind: 'fine_tissue', job_id: 'actual-pathmnist-result' }
const before = JSON.stringify(result)
assert.equal(groupModel(catalog, [result], 'tissue_semantic').kind, 'fine_tissue')
assert.equal(groupModel(catalog, [result], 'tissue_semantic', 'semantic').kind, 'tissue_semantic')
assert.equal(groupModel(catalog, [{ kind: 'lung_segmentation' }], 'tissue_semantic').kind, 'lung_segmentation')
assert.equal(primaryKind('fine_tissue'), 'tissue_semantic')
assert.equal(primaryKind('lung_segmentation'), 'tissue_semantic')
assert.equal(resolveModel(catalog, 'fine').kind, 'fine_tissue')
assert.equal(resolveModel(catalog, 'tissue').kind, 'tissue_mask')
assert.equal(resolveModel(catalog, 'similar').kind, 'similar_patches')
assert.equal(resolveModel(catalog, '').kind, 'tissue_semantic')
assert.equal(primaryModels(catalog)[1].key, 'virtual-shg')
assert.equal(JSON.stringify(result), before)
console.log('PASS: legacy CMS keys, stable model aliases and missing model handling')
