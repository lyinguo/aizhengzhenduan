const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const source = fs.readFileSync(path.join(root, 'apps/web/src/viewer/format.ts'), 'utf8')
const sandbox = { exports: {} }
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, sandbox)
const label = sandbox.exports.savedModelLabel
assert.equal(label({ model: 'SAM ViT-B' }, 'HoVer-NeXt'), 'SAM ViT-B')
assert.equal(label({ model: { name: 'HoVer-NeXt PanNuke tiny fold 1' } }), 'HoVer-NeXt PanNuke tiny fold 1')
assert.equal(label({ model: { weights_sha256: 'hash-without-name' } }, 'Saved result'), 'Saved result')
assert.equal(label(null), '—')
const displayName = sandbox.exports.modelDisplayName
let translationCalls = 0
const translate = text => { translationCalls++; return 'Translated: ' + text }
assert.equal(displayName({ model: { name: 'UW-LOCI residual SHG generator' } }, 'Fallback', translate), 'UW-LOCI residual SHG generator')
assert.equal(displayName({ model: 'BCI released attention_unet_32' }, 'Fallback', translate), 'BCI released attention_unet_32')
assert.equal(translationCalls, 0)
assert.equal(displayName({ model: '经典分水岭' }, 'Fallback', translate), 'Translated: 经典分水岭')
assert.equal(displayName(null, '结果面板', translate), 'Translated: 结果面板')
console.log('PASS: saved SAM and HoVer-NeXt results retain their actual model identity')
