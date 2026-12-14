// Run with node tools/test_cms_read.cjs. No live credentials or server mutations.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const web = path.resolve(__dirname, '../apps/web')
const ts = require(path.join(web, 'node_modules/typescript'))
const source = fs.readFileSync(path.join(web, 'src/lib/cmsRead.ts'), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})
class ApiError extends Error {
  constructor(status) { super(String(status)); this.status = status }
}
const ok = { raw: { settings: {} } }
function fixture(replies) {
  const calls = []
  const delays = []
  const apiFetch = async (url, options) => {
    assert.equal(url, '/admin/portal')
    assert.equal(options.method, 'GET')
    assert.equal(options.cache, 'no-store')
    assert(!options.signal.aborted)
    calls.push(url)
    const response = replies.shift()
    if (response instanceof Error) throw response
    if (typeof response === 'number') throw new ApiError(response)
    return response
  }
  const window = {
    setTimeout(fn, delay) {
      if (delay < 10000) { delays.push(delay); queueMicrotask(fn) }
    },
    clearTimeout() {},
  }
  const ctx = { exports: {}, AbortController, window, TypeError, require: () => ({ ApiError, apiFetch }) }
  vm.runInNewContext(outputText, ctx)
  return { read: ctx.exports.readCms, calls, delays }
}
async function main() {
  const ctrl = new AbortController()
  const idle = () => {}
  for (const fault of [502, 503, 504, new TypeError('network')]) {
    const test = fixture([fault, 502, ok])
    assert.equal(await test.read(ctrl.signal, idle), ok)
    assert.deepEqual(test.delays, [600, 1600])
    assert.equal(test.calls.length, 3)
  }
  for (const status of [400, 401, 403, 404, 500]) {
    const test = fixture([status, ok])
    await assert.rejects(test.read(ctrl.signal, idle), { status })
    assert.equal(test.calls.length, 1)
  }
  const persistent = fixture([502, 502, 502, ok])
  await assert.rejects(persistent.read(ctrl.signal, idle), /HTTP 502/)
  assert.equal(persistent.calls.length, 3)
  await assert.rejects(fixture(['Bad Gateway']).read(ctrl.signal, idle), /门户数据不完整/)
  const cancelled = fixture([503, ok])
  await assert.rejects(cancelled.read(ctrl.signal, () => ctrl.abort()), { name: 'AbortError' })
  assert.equal(cancelled.calls.length, 1)
  console.log('PASS CMS reads: transient recovery, retry cap, auth, cancellation and invalid body')
}
main().catch(err => { console.error(err); process.exitCode = 1 })
