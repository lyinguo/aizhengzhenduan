const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const source = fs.readFileSync(path.join(root, 'apps/web/src/viewer/modelPlayback.ts'), 'utf8')
const sandbox = { exports: {} }
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, sandbox)
const pending = new Map()
let nextId = 0
const selections = [], running = []
const player = sandbox.exports.createModelPlayback(key => selections.push(key), state => running.push(state), {
  schedule: (callback, delay) => { assert.equal(delay, 4000); pending.set(++nextId, callback); return nextId },
  cancel: id => pending.delete(id),
})
function tick() {
  assert.equal(pending.size, 1)
  const [id, callback] = [...pending][0]
  pending.delete(id)
  callback()
}
player.start(['semantic', 'shg', 'nuclei', 'her2', 'tumor'], 'tumor')
assert.deepEqual(selections, ['tumor'])
for (let i = 0; i < 5; i++) tick()
assert.deepEqual(selections, ['tumor', 'semantic', 'shg', 'nuclei', 'her2'])
assert.equal(pending.size, 0)
assert.equal(running.at(-1), false)

// Pause/unmount cancels the timer; an already-queued callback must also be harmless.
player.start(['semantic', 'shg'], 'semantic')
const stale = [...pending.values()][0]
player.stop()
const count = selections.length
stale()
assert.equal(selections.length, count)
assert.equal(pending.size, 0)

// Restarting cannot let an old callback replace or orphan the new run's timer.
player.start(['nuclei', 'her2'], 'nuclei')
stale()
assert.equal(pending.size, 1)
tick()
assert.equal(selections.at(-1), 'her2')
player.stop()
assert.equal(pending.size, 0)

// Missing/single/duplicate results cannot produce a pretend multi-model demo.
const before = selections.length
player.start([], '')
player.start(['shg', 'shg'], 'shg')
assert.equal(selections.length, before)
assert.equal(pending.size, 0)
player.start(['semantic', 'her2'], 'unknown-old-key')
assert.equal(selections.at(-1), 'semantic')
player.stop()
console.log('PASS: saved-model order, single cycle, pause, stale timer cancellation and sparse result handling')
