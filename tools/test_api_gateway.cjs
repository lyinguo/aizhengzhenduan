// Exercise the real client with controlled transport failures, without a live account.
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const web = path.resolve(__dirname, '../apps/web')
const ts = require(path.join(web, 'node_modules/typescript'))
let handle, beforeRetry
const calls = [], storage = new Map()
const scope = {
  exports: {}, FormData, Blob, ArrayBuffer, URLSearchParams, Event, TypeError, DOMException,
  localStorage: {
    getItem: k => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, v),
    removeItem: k => storage.delete(k),
  },
  window: {
    dispatchEvent() {},
    setTimeout(fn) {
      if (beforeRetry) queueMicrotask(beforeRetry)
      return setTimeout(fn, 0)
    },
    clearTimeout,
  },
  require(name) {
    assert.equal(name, './pageCache')
    return { clearPageCaches() {} }
  },
  fetch(url, init) {
    calls.push([url, init.method, init.headers.Authorization])
    return handle()
  },
}
const source = fs.readFileSync(path.join(web, 'src/lib/api.ts'), 'utf8')
  .replace('import.meta.env.VITE_API_BASE', 'undefined')
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, scope)
const { api, apiFetch, tokenStore } = scope.exports
const gateway = (status = 502) => new Response('Bad Gateway', { status, statusText: 'Bad Gateway' })

async function exercise() {
  tokenStore.set('one')
  for (const url of ['/projects', '/lifecycle/training', '/auth/me']) {
    calls.length = 0
    handle = () => {
      if (calls.length === 1) throw new TypeError('Failed to fetch')
      return calls.length === 2 ? gateway(504) : Response.json({ count: 5 })
    }
    assert.equal((await api.get(url, { page: 2 })).count, 5)
    assert.deepEqual(calls, Array(3).fill(['/api/v1' + url + '?page=2', 'GET', 'Bearer one']))
  }
  calls.length = 0
  handle = () => gateway()
  await assert.rejects(api.get('/auth/me'), { status: 502, message: /服务暂时不可用.*502/ })
  assert.equal(calls.length, 3)
  assert.equal(tokenStore.get(), 'one')
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    calls.length = 0
    await assert.rejects(apiFetch('/jobs', { method }), /避免重复提交/)
    assert.equal(calls.length, 1)
  }
  for (const options of [{ raw: true }, { retryRead: false }]) {
    calls.length = 0
    await assert.rejects(apiFetch('/test', options), { status: 502 })
    assert.equal(calls.length, 1)
  }
  calls.length = 0
  handle = () => Response.json({ error: { message: '权重缺失', code: 'MODEL_MISSING', request_id: 'abc' } }, { status: 503 })
  await assert.rejects(api.get('/models'), { status: 503, code: 'MODEL_MISSING', requestId: 'abc' })
  assert.equal(calls.length, 1)
  calls.length = 0
  handle = () => gateway(503)
  const controller = new AbortController()
  beforeRetry = () => controller.abort()
  await assert.rejects(apiFetch('/auth/me', { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(calls.length, 1)
  beforeRetry = () => tokenStore.set('two')
  await assert.rejects(api.get('/projects'), { name: 'AbortError' })
  assert.equal(calls.length, 2)
  assert.equal(tokenStore.get(), 'two')
  beforeRetry = undefined
  for (const status of [400, 403, 500, 401]) {
    calls.length = 0
    handle = () => new Response(null, { status })
    await assert.rejects(api.get('/auth/me'), { status })
    assert.equal(calls.length, 1)
  }
  assert.equal(tokenStore.get(), null)
  console.log('PASS bounded gateway recovery, abort, session isolation and no write replay')
}
exercise().catch(err => { console.error(err); process.exitCode = 1 })
