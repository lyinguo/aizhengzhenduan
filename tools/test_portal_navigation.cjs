const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const frames = new Map()
const sections = new Map()
const visits = []
let nextId = 0
const sandbox = { exports: {},
  window: {
    requestAnimationFrame: callback => { frames.set(++nextId, callback); return nextId },
    cancelAnimationFrame: id => frames.delete(id),
    scrollTo: options => visits.push(['top', options.top]),
  },
  document: { getElementById: id => sections.get(id) },
}
const source = fs.readFileSync(path.join(root, 'apps/web/src/lib/portalNavigation.ts'), 'utf8')
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, sandbox)
const { schedulePortalScroll, portalLinkTarget } = sandbox.exports
assert.equal(portalLinkTarget('#coverage'), '/#coverage')
assert.equal(portalLinkTarget('#workspace'), '/#workspace')
assert.equal(portalLinkTarget('/#annotations'), '/#annotations')
assert.equal(portalLinkTarget('/console'), '/console')
assert.equal(portalLinkTarget('/viewer?model=tumor&slide_id=demo#workspace'), '/viewer?model=tumor&slide_id=demo#workspace')
assert.equal(portalLinkTarget('https://example.com/#coverage'), 'https://example.com/#coverage')
function paint() {
  const pending = [...frames.values()]
  frames.clear()
  pending.forEach(callback => callback())
}
function settle() { paint(); paint() }
function section(id) { sections.set(id, { scrollIntoView: options => visits.push([id, options.block]) }) }

// A fragment can be requested before async content/the final mobile layout exists.
schedulePortalScroll('#coverage')
assert.equal(visits.length, 0)
section('coverage')
settle()
assert.deepEqual(visits.pop(), ['coverage', 'start'])

// Rapid navigation/unmount must cancel a pending jump to the previous page.
const cancel = schedulePortalScroll('#coverage')
cancel()
section('annotations')
schedulePortalScroll('#annotations')
settle()
assert.deepEqual(visits.pop(), ['annotations', 'start'])
assert.equal(visits.length, 0)

// An encoded CMS anchor is resolved without using it as a CSS selector.
section('介绍')
schedulePortalScroll('#%E4%BB%8B%E7%BB%8D')
settle()
assert.deepEqual(visits.pop(), ['介绍', 'start'])

// Unknown/invalid anchors do not accidentally return the user to the top.
schedulePortalScroll('#missing')
schedulePortalScroll('#%invalid')
settle()
assert.equal(visits.length, 0)

// The viewer, including query-only model switching, retains its own position.
schedulePortalScroll('#workspace')
assert.equal(frames.size, 0)
schedulePortalScroll('')
settle()
assert.deepEqual(visits.pop(), ['top', 0])

// Navigation between the two paints also cancels the correction.
const cancelDuringLayout = schedulePortalScroll('#coverage')
paint()
assert.equal(visits.length, 0)
cancelDuringLayout()
paint()
assert.equal(visits.length, 0)
console.log('PASS: deferred portal anchors, cancellation, encoded/invalid targets, home and viewer positions')
