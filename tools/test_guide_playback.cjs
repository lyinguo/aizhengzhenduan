const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..'), ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const sandbox = { exports: {} }
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'apps/web/src/viewer/guidePlayback.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, sandbox)
let time = 0, next = 0, state
const pending = new Map(), applied = []
const player = sandbox.exports.createGuidePlayback(phase => applied.push(phase), value => { state = value }, {
  now: () => time,
  schedule: (callback, delay) => { pending.set(++next, { callback, delay }); return next },
  cancel: id => pending.delete(id),
})
function tick() { assert.equal(pending.size, 1); const [id, task] = [...pending][0]; pending.delete(id); time += task.delay; task.callback() }
player.play(); assert.deepEqual(applied, [0]); time += 2000
const stale = [...pending.values()][0].callback
player.pause(); assert.equal(pending.size, 0); assert.equal(state.phase, 0)
stale(); assert.deepEqual(applied, [0])
player.play(); assert.equal([...pending.values()][0].delay, 3000)
for (let i = 0; i < 4; i++) tick()
assert.deepEqual(applied, [0, 1, 2, 3]); assert.equal(state.finished, true); assert.equal(state.running, false); assert.equal(pending.size, 0)
player.play(); assert.equal(applied.at(-1), 0); const old = [...pending.values()][0].callback
player.select(2); assert.equal(state.phase, 2); assert.equal(pending.size, 0); old(); assert.equal(applied.at(-1), 2)
player.play(); tick(); assert.equal(applied.at(-1), 3)
player.stop(); assert.equal(state.phase, -1); assert.equal(pending.size, 0)
for (const value of [-1, 4, 1.5, NaN]) player.select(value)
assert.equal(state.phase, -1)
console.log('PASS: four stages, timed completion, remaining-time resume, stale callbacks, manual selection, replay and cancellation')
