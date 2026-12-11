const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const sandbox = { exports: {} }
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'apps/web/src/viewer/fullscreen.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, sandbox)
const { requestViewerFullscreen } = sandbox.exports
;(async () => {
  assert.equal(await requestViewerFullscreen({}, {}), false)
  let calls = 0
  const disabled = { requestFullscreen: async () => { calls++ } }
  assert.equal(await requestViewerFullscreen(disabled, { fullscreenEnabled: false }), false)
  assert.equal(calls, 0)
  assert.equal(await requestViewerFullscreen({ requestFullscreen: async () => { throw Error('iframe denied') } }, {}), false)
  const document = { fullscreenEnabled: true, fullscreenElement: null }
  const target = { requestFullscreen: async () => { document.fullscreenElement = target } }
  assert.equal(await requestViewerFullscreen(target, document), true)
  assert.equal(await requestViewerFullscreen({ requestFullscreen: async () => {} }, document), false)
  console.log('PASS: native success, unsupported API, disabled policy, rejected promise and wrong target')
})().catch(error => { console.error(error); process.exitCode = 1 })
