const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..'), ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const sandbox = { exports: {} }
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'apps/web/src/viewer/shortcuts.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, sandbox)
const resolve = sandbox.exports.viewerShortcut
const context = { editing: false, interactive: false, dialog: false }
for (const event of [{key:'Delete'},{key:'Backspace'},{key:'z',ctrlKey:true},{key:'Z',metaKey:true}]) {
  assert.equal(resolve(event,context),event.key.toLowerCase()==='z'?'undoRoi':'clearRoi')
  for (const guard of ['editing','dialog']) assert.equal(resolve(event,{...context,[guard]:true}),null)
  assert.equal(resolve({...event,shiftKey:true},context),null)
}
for (const [key, expected] of [[' ', 'play'], ['b', 'roi'], ['B', 'roi'], ['R', 'home'], ['0', 'home'], ['+', 'in'], ['=', 'in'], ['-', 'out'], ['_', 'out'], ['x', null]]) assert.equal(resolve({ key }, context), expected)
for (const key of [' ', 'b', 'r', '+']) {
  for (const flag of ['repeat', 'metaKey', 'ctrlKey', 'altKey']) assert.equal(resolve({ key, [flag]: true }, context), null)
  assert.equal(resolve({ key }, { ...context, editing: true }), null)
  assert.equal(resolve({ key }, { ...context, dialog: true }), null)
}
assert.equal(resolve({ key: ' ' }, { ...context, interactive: true }), null)
assert.equal(resolve({ key: 'Escape' }, { editing: true, interactive: true, dialog: true }), 'escape')
console.log('PASS: keys, editing/dialog guards, modifier/repeat suppression and native button Space')
