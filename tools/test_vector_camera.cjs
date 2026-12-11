const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..'), ts = require(path.join(root, 'apps/web/node_modules/typescript'))
function moduleAt(name) {
  const sandbox = { exports: {} }
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'apps/web/src/viewer', name + '.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, sandbox)
  return sandbox.exports
}
const { bindVectorCamera } = moduleAt('vectorCamera')
const handlers = new Map(), attributes = new Map()
let bounds = { x: 0, y: 0, width: 1000, height: 500 }, size = { x: 800, y: 400 }, mounted = true
const svg = { setAttribute: (key, value) => attributes.set(key, value) }
const viewer = {
  viewport: { getBounds: current => { assert.equal(current, true); return bounds }, getContainerSize: () => size },
  addHandler: (event, cb) => handlers.set(event, cb), removeHandler: (event, cb) => { assert.equal(handlers.get(event), cb); handlers.delete(event) },
}
const camera = bindVectorCamera(viewer, () => mounted ? svg : null)
assert.equal(attributes.get('viewBox'), '0 0 1000 500')
// Must be correct before the draw event returns: an extra RAF/state update would fail this check.
for (let frame = 0; frame < 120; frame++) {
  bounds = { x: frame * 1.25, y: frame * -2, width: 1000 / (1 + frame / 40), height: 500 / (1 + frame / 40) }
  handlers.get('update-viewport')()
  assert.equal(attributes.get('viewBox'), `${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`)
  assert.equal(attributes.get('data-camera-viewbox'), attributes.get('viewBox'))
}
size = { x: 1200, y: 700 }; handlers.get('resize')()
assert.equal(attributes.get('width'), '1200'); assert.equal(attributes.get('height'), '700')
mounted = false; camera.sync(); mounted = true; camera.sync()
const last = attributes.get('viewBox'); bounds = { x: NaN, y: 0, width: 0, height: 0 }; camera.sync()
assert.equal(attributes.get('viewBox'), last)
camera.dispose(); assert.equal(handlers.size, 0)

const { indexNucleiGeometry, groupNucleiGeometry } = moduleAt('nucleiGeometry')
const cells = Array.from({ length: 3000 }, (_, i) => ({ type: i % 2 ? 'lymphocyte' : 'epithelial',
  points: [[i, 0], [i + 1, 0], [i + 1, 2], [i, 2]] }))
const indexed = indexNucleiGeometry(cells)
const groups = groupNucleiGeometry(indexed, cells)
assert.equal(groups.length, 2); assert.equal(groups.reduce((n, g) => n + g.count, 0), 3000)
assert.equal(groups.reduce((n, g) => n + (g.d.match(/M/g) || []).length, 0), 3000)
assert.ok(indexed.get(cells[0]).includes('M0,0L1,0L1,2L0,2Z'))
Object.defineProperty(cells[0], 'points', { get: () => { throw new Error('Camera filtering must reuse cached contours') } })
const filtered = groupNucleiGeometry(indexed, [cells[0]])
assert.equal(filtered[0].count, 1); assert.equal(filtered[0].d, indexed.get(cells[0]))
console.log('PASS: same-draw camera sync, resize/cleanup, cached exact contours and batched type counts')
