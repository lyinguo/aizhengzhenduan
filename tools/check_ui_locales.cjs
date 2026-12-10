// Validate static interface translations without changing user-authored CMS content.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..', 'apps', 'web')
const ts = require(path.join(root, 'node_modules', 'typescript'))
const dictionary = JSON.parse(fs.readFileSync(path.join(root, 'src/lib/locales/en.json'), 'utf8'))
const missing = new Set()
const checked = new Set()
function scan(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) { scan(file); continue }
    if (!file.endsWith('.tsx') || file.endsWith('i18n.tsx')) continue
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    function visit(node) {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 't' && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) {
        const value = node.arguments[0].text
        if (/[\u4e00-\u9fff]/.test(value)) {
          checked.add(value)
          if (!dictionary[value] || /[\u4e00-\u9fff]/.test(dictionary[value])) missing.add(value)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
}
scan(path.join(root, 'src'))
assert.equal(missing.size, 0, `Missing English interface translations:\n${[...missing].join('\n')}`)
console.log(`PASS: ${checked.size} static interface strings, ${Object.keys(dictionary).length} English dictionary entries`)
