const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),ts=require(path.join(root,'apps/web/node_modules/typescript'))
class ApiError extends Error{constructor(code){super(code);this.code=code}}
const sandbox={exports:{},require:()=>({ApiError})}
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'apps/web/src/viewer/reportLoading.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,sandbox)
const {loadReportLanguage}=sandbox.exports
;(async()=>{
 let requested=[]
 const data={state:'succeeded',result:{engine:'llm:real',narrative:'Saved original',measurements:[{value:13.1609}]}}
 const loaded=await loadReportLanguage(async language=>{requested.push(language);if(language)throw new ApiError('TRANSLATION_VALIDATION_FAILED');return data},'zh')
 assert.deepEqual(requested,['zh',undefined]);assert.equal(loaded.data,data);assert.equal(loaded.originalFallback,true)
 const normal=await loadReportLanguage(async()=>data,'en');assert.equal(normal.originalFallback,false)
 requested=[]
 for(const code of ['FORBIDDEN','NOT_FOUND','REPORT_EXPIRED'])await assert.rejects(loadReportLanguage(async()=>{requested.push(code);throw new ApiError(code)},'en'),new RegExp(code))
 assert.equal(requested.length,3,'authorization failures must never retry as anonymous or hide errors')
 await assert.rejects(loadReportLanguage(async()=>{throw Error('network')},'en'),/network/)
 await assert.rejects(loadReportLanguage(async()=>{throw new ApiError('TRANSLATION_VALIDATION_FAILED')}),/TRANSLATION/)
 console.log('PASS: translation failure restores exact saved original; normal localization, auth/expiry/network failures and original errors remain explicit')
})().catch(e=>{console.error(e);process.exitCode=1})
