// Client-side session races and transport tests. The API suite verifies actual JWT revocation.
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const web = path.resolve(__dirname, '../apps/web')
const ts = require(path.join(web, 'node_modules/typescript'))
const source = fs.readFileSync(path.join(web, 'src/lib/api.ts'), 'utf8')
  .replace('import.meta.env.VITE_API_BASE', 'undefined')
const storage = new Map(), events = []
let handle
const scope = {
  exports: {}, FormData, Blob, ArrayBuffer, URLSearchParams, Event, AbortController,
  localStorage: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  },
  window: {setTimeout, clearTimeout, dispatchEvent: e => events.push(e.type)},
  fetch: (...args) => handle(...args),
}
const cache = {exports: {}}
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(web,'src/lib/pageCache.ts'),'utf8'), {
  compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}
}).outputText, cache)
scope.require = name => { assert.equal(name,'./pageCache'); return cache.exports }
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
}).outputText, scope)
const {api, login, logout, tokenStore, userStore} = scope.exports
const denied = () => Response.json({error: {message: 'expired'}}, {status: 401})

async function exercise() {
  let timeout
  scope.window.setTimeout = (fn, delay) => {
    assert.equal(delay, 15000)
    timeout = fn
    return 1
  }
  handle = (_, request) => new Promise((_, reject) => {
    request.signal.addEventListener('abort', () => reject(request.signal.reason))
  })
  const stalled = login('reader', 'test-only')
  timeout()
  await assert.rejects(stalled, /登录超时/)
  assert.equal(tokenStore.get(), null)
  scope.window.setTimeout = setTimeout
  handle = (url, request) => {
    assert.equal(url, '/api/v1/auth/login')
    assert.equal(request.headers.Authorization, undefined)
    return Response.json({access_token: 'one', user: {username: 'reader'}})
  }
  await login('reader', 'test-only')
  assert.equal(userStore.get().username, 'reader')
  assert.equal(events.at(-1), 'lamina-auth-changed')

  let respond
  handle = (url, request) => {
    assert.equal(request.headers.Authorization, 'Bearer one')
    return new Promise(resolve => { respond = resolve })
  }
  const pending = api.get('/portal')
  tokenStore.set('two')
  respond(denied())
  await assert.rejects(pending, {status: 401})
  assert.equal(tokenStore.get(), 'two', 'a delayed 401 cannot sign out a new session')

  const chunk = new ArrayBuffer(3)
  handle = (url, request) => {
    assert.equal(request.body, chunk)
    assert.equal(request.headers['X-Chunk-SHA256'], 'digest')
    assert.equal(request.headers.Authorization, 'Bearer two')
    return denied()
  }
  await assert.rejects(api.putBinary('/chunk', chunk, {'X-Chunk-SHA256': 'digest'}), {status: 401})
  assert.equal(tokenStore.get(), null)
  assert.equal(userStore.get(), null)

  tokenStore.set('three')
  handle = (url, request) => {
    assert.equal(url, '/api/v1/auth/logout')
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.Authorization, 'Bearer three')
    throw new Error('offline')
  }
  await assert.rejects(logout(), /offline/)
  assert.equal(tokenStore.get(), null)
  assert.equal(events.at(-1), 'lamina-auth-changed')
  console.log('PASS: session changes, stale 401, authenticated file chunks and offline sign-out')
}
exercise().catch(err => { console.error(err); process.exitCode = 1 })
