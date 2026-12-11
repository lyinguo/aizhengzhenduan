const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const sandbox = { exports: {} }
const source = fs.readFileSync(path.join(root, 'apps/web/src/viewer/overlayGeometry.ts'), 'utf8')
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, sandbox)
const { isRasterOverlay, partialStainBounds, stainCoverage } = sandbox.exports
assert.equal(isRasterOverlay({ type: 'image' }), true)
assert.equal(isRasterOverlay({ type: 'rgb' }), true)
assert.equal(isRasterOverlay({ type: 'classes' }), false)
assert.equal(isRasterOverlay(null), false)
const slide = { width: 6001, height: 4503 }
const legacy = { kind: 'virtual_shg', overlay: { type: 'image', width: 6001, height: 4503,
  source_bounds: { x: 1800, y: 1400, width: 512, height: 512 } } }
const before = JSON.stringify(legacy)
assert.deepEqual(JSON.parse(JSON.stringify(partialStainBounds(legacy, slide))), legacy.overlay.source_bounds)
assert.equal(JSON.stringify(legacy), before)
assert.equal(stainCoverage(legacy, slide).partial, true)
assert.equal((stainCoverage(legacy, slide).fraction * 100).toFixed(2), '0.97')
const cropped = { kind: 'virtual_her2', overlay: { type: 'rgb', width: 512, height: 512, origin_x: 1800, origin_y: 1400 } }
assert.deepEqual(JSON.parse(JSON.stringify(partialStainBounds(cropped, slide))), legacy.overlay.source_bounds)
assert.equal(partialStainBounds({ kind: 'virtual_shg', overlay: { type: 'rgb', width: 6001, height: 4503 } }, slide), null)
assert.equal(stainCoverage({ kind: 'virtual_shg', overlay: { type: 'rgb', width: 6001, height: 4503 } }, slide).fraction, 1)
assert.equal(stainCoverage({ kind: 'virtual_shg', overlay: { type: 'rgb', width: 6001, height: 4503 } }, slide).partial, false)
assert.equal(stainCoverage(legacy, { width: 0, height: 4503 }), null)
assert.equal(stainCoverage({ ...legacy, overlay: { ...legacy.overlay, source_bounds: { x: 9000, y: 0, width: 512, height: 512 } } }, slide), null)
assert.equal(partialStainBounds({ ...legacy, kind: 'tissue_semantic' }, slide), null)
assert.equal(partialStainBounds({ ...legacy, overlay: { ...legacy.overlay, source_bounds: { x: Infinity, y: 0, width: 10, height: 10 } } }, slide), null)
assert.deepEqual(JSON.parse(JSON.stringify(partialStainBounds({ ...cropped, summary: { region: { x: 5900, y: 4400, width: 512, height: 512 } } }, slide))), { x: 5900, y: 4400, width: 101, height: 103 })
console.log('PASS: legacy raster detection, full-slide vs ROI geometry, clipped bounds and unchanged saved metadata')
