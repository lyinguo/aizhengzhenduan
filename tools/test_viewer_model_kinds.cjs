// Deterministic request timing for the workbench model list. No job writes.
const assert = require('node:assert/strict')
const path = require('node:path'), fs = require('node:fs'), vm = require('node:vm')
const web = path.join(__dirname, '../apps/web')
const ts = require(path.join(web, 'node_modules/typescript'))
const source = fs.readFileSync(path.join(web, 'src/viewer/useModelKinds.ts'), 'utf8')
const timers = new Map()
let serial = 0, state, cleanup
const window = Object.assign(new EventTarget(), {
  setTimeout(fn, delay) { timers.set(++serial, { fn, delay }); return serial },
  clearTimeout(id) { timers.delete(id) },
})
const document = Object.assign(new EventTarget(), { hidden: false })
const hooks = {
  useRef: current => ({current}),
  useState(initial) {
    state = initial
    return [state, next => { state = typeof next === 'function' ? next(state) : next }]
  },
  useEffect(effect) { cleanup = effect() },
}
const context = { exports: {}, window, document, AbortController, TypeError,
  require(name) { assert.equal(name, 'react'); return hooks } }
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
}}).outputText, context)
const flush = () => new Promise(resolve => setImmediate(resolve))
async function tick(delay) {
  assert.equal(timers.size, 1)
  const [[id, timer]] = timers
  assert.equal(timer.delay, delay)
  timers.delete(id)
  timer.fn()
  await flush()
}
;(async () => {
  const requests = []
  const { retry } = context.exports.useModelKinds({
    getKinds(signal) {
      return new Promise((resolve, reject) => {
        requests.push({resolve, reject, signal})
        signal.addEventListener('abort', () => reject(signal.reason))
      })
    },
  }, true)
  const first = [{ kind: 'tumor_heatmap', current_model: {version:'v1'} }]
  requests[0].resolve(first)
  await flush()
  for (let i=0; i<5; ++i) window.dispatchEvent(new Event('focus'))
  assert.equal(requests.length, 2)
  requests[1].reject({status:502})
  await flush()
  assert.equal(state.items, first)
  assert.match(state.warning, /自动重试/)
  await tick(1000)
  requests[2].reject({status:504})
  await flush()
  document.hidden = true
  await tick(3000)
  assert.equal(requests.length, 3)
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  await tick(15000)
  assert.ok(requests[3].signal.aborted)
  window.dispatchEvent(new Event('online'))
  const next = [{ kind: 'tumor_heatmap', current_model: {version:'v2'} }]
  requests[4].resolve(next)
  await flush()
  assert.equal(state.items, next)
  assert.equal(state.warning, undefined)
  assert.equal(timers.size, 0)
  retry()
  requests[5].reject({status:403})
  await flush()
  assert.equal(state.items.length, 0)
  assert.equal(timers.size, 0)
  window.dispatchEvent(new Event('focus'))
  assert.equal(requests.length, 6)
  retry()
  const last = state
  cleanup()
  await flush()
  assert.equal(state, last)
  assert.ok(requests[6].signal.aborted)
  assert.equal(timers.size, 0)
  window.dispatchEvent(new Event('online'))
  assert.equal(requests.length, 7)
  console.log('PASS: model list retries, timeout, deduplication, background, authorization, cleanup')
})().catch(error => { console.error(error); process.exitCode = 1 })
