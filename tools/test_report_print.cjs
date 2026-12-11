const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),ts=require(path.join(root,'apps/web/node_modules/typescript'))
const sandbox={exports:{}}
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'apps/web/src/viewer/reportPrint.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,sandbox)
const {reportPrintUrl,printReportFrame}=sandbox.exports
assert.equal(reportPrintUrl('real-id','en'),'/report-print/real-id?language=en')
assert.equal(reportPrintUrl('real-id'),'/report-print/real-id?language=original')
assert.equal(reportPrintUrl('id?/&','bogus'),'/report-print/id%3F%2F%26?language=original')
let printed=0,focused=0
const frame={contentDocument:{readyState:'complete'},contentWindow:{focus(){focused++},print(){printed++}}}
printReportFrame(frame);assert.equal(printed,1);assert.equal(focused,1)
assert.throws(()=>printReportFrame(null),/未加载/)
frame.contentDocument.readyState='loading';assert.throws(()=>printReportFrame(frame),/未加载/);assert.equal(printed,1)
frame.contentDocument.readyState='complete';frame.contentWindow.print=()=>{throw Error('browser print unavailable')}
assert.throws(()=>printReportFrame(frame),/unavailable/)
console.log('PASS: ordinary authenticated route, safe report IDs, explicit language/original, print only after content ready, native print invocation and unsupported-browser errors')
