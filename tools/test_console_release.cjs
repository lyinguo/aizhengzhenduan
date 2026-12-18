const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),modules=path.join(root,'apps/web/node_modules'),ts=require(path.join(modules,'typescript')),React=require(path.join(modules,'react'))
const {renderToStaticMarkup}=require(path.join(modules,'react-dom/server'))
function compile(file,imports={}){
 const scope={exports:{},URLSearchParams,require:name=>Object.hasOwn(imports,name)?imports[name]:require(path.join(modules,name))}
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,scope)
 return scope.exports
}

const steps=compile('apps/web/src/lib/releaseSteps.ts')
for(const kind of ['tissue_semantic','tumor_heatmap','fine_tissue','lung_segmentation']){
 assert.equal(steps.canAnalyze(kind),true)
 assert.equal(steps.pendingRelease({kind,state:'listed'}),false)
 assert.equal(steps.pendingRelease({kind,state:'approved'}),true)
}
for(const kind of ['nuclei_segmentation','virtual_shg','virtual_her2']){
 assert.equal(steps.canAnalyze(kind),false)
 assert.equal(steps.pendingRelease({kind,state:'listed'}),false)
 assert.equal(steps.releaseAction({kind,state:'listed'}),'publish')
}
const requested={id:'new',state:'pending_review',number:'V2'}
const afterCreate=steps.mergeRelease([{id:'other',state:'approved'}],requested)
assert.equal(afterCreate.filter(steps.pendingRelease).length,2)
const checked=steps.mergeRelease(afterCreate,{id:'new',checks:{preflight:{api_smoke:true}}})
assert.equal(checked[0].number,'V2')
assert.equal(steps.releaseAction(checked[0]),'approve')
const listed=steps.mergeRelease(checked,{id:'new',state:'listed'})
assert.equal(listed.length,2)
assert.equal(listed.filter(steps.pendingRelease).length,1)
assert.equal(steps.releaseAction(listed[0]),'publish')
const model = {name:'模型 A',kind:'tissue_semantic',versions:[
 {id:'a',weights_state:'verified-local',version:'v2',number:'V6',training_name:'test-v1'}, {id:'b',weights_state:'missing'},
 {id:'c',weights_state:'verified-local',status:'archived'}]}
const results=['a','b','c'].map(model_version_id=>({model_version_id,state:'passed',policy:{request_sequence:1}}))
assert.equal(steps.candidates([model],results,'portal_demo').length,1)
assert.equal(steps.candidates([{...model,kind:'virtual_her2'}],results,'production').length,0)
for (const state of ['completed','rejected','running','failed','queued']) {
 const matches=steps.candidates([model],[...results,{model_version_id:'a',state,policy:{request_sequence:2}}],'portal_demo')
 assert.equal(matches.length,['completed','rejected'].includes(state)?1:0)
}
for(const [state,action] of [['pending_review','check'],['approved','list'],['listed','publish'],['published','rollback'],['rolled_back',null],['failed',null]]) {
 assert.equal(steps.releaseAction({id:'one',state},'one'),action)
}
assert.equal(steps.releaseAction({id:'other',state:'published'},'one'),null)
assert.equal(steps.releaseAction({state:'pending_review',checks:{preflight:{api_smoke:true}}}),'approve')
for(const a of ['publish','rollback'])assert.equal(steps.actionBody(a,3).expected_generation,3)
assert.equal(steps.actionBody('approve',3).expected_generation,undefined)
const i18n={t:v=>v,useI18n:()=>({locale:'zh'})},ui=compile('apps/web/src/components/ui.tsx',{'../lib/i18n':i18n})
const {StaticRouter}=require(path.join(modules,'react-router-dom/server'))
const scope={items:[],bindings:[{kind:model.kind,environment:'portal_demo',current:{model_name:'当前模型',version:'v1',weights_sha256:'raw-secret-hash',origin:'installed'}}],slides:[],models:[model],evaluations:[],loaded:true}
let tab,slot
const hooks={...React,useEffect:()=>{},useState:initial=>{const v=typeof initial==='function'?initial():initial;return [v===null&&++slot===1?scope:v==='current'?tab:v,()=>{}]}}
const Page=compile('apps/web/src/pages/console/ReleaseCenter.tsx',{
 '../../lib/evaluationSelection':compile('apps/web/src/lib/evaluationSelection.ts'),
 react:hooks,'../../lib/api':{api:{recent:()=>undefined}},'../../components/ui':ui,'../../lib/i18n':i18n,
 '../../lib/lifecycleState':compile('apps/web/src/lib/lifecycleState.ts'),
 '../../components/console/data-format':{},'../../lib/releaseSteps':steps,
 '../../lib/clinicalPresentation':compile('apps/web/src/lib/clinicalPresentation.ts')
}).default
function show(value,query=''){
 slot=0;tab=value
 return renderToStaticMarkup(React.createElement(StaticRouter,{location:'/console/releases'+query},React.createElement(Page)))
}
assert.match(show('current'),/<details[^>]*><summary[^>]*>版本详情<\/summary>[^]*?当前模型/)
assert.doesNotMatch(show('current').replace(/<details[^>]*>[^]*?<\/details>/g,''),/当前模型|v1/)
assert.match(show('current'),/预置模型/)
assert.doesNotMatch(show('current'),/raw-secret-hash|发布说明|审核通过|恢复上一版本/)
assert.match(show('apply'),/去评估/)
scope.evaluations=results
assert.match(show('apply'),/组织分析 · V6 · test-v1/)
for(const env of ['portal_demo','production']){
 const form=show('apply','?version=a&environment='+env)
 assert.match(form,/提交上架申请/)
 assert.doesNotMatch(form,/使用范围|科研教学|商业使用/)
 assert.equal(form.includes('演示切片'),env==='portal_demo')
}
assert.match(show('todo'),/没有待处理/)
console.log('PASS: release navigation, version eligibility, sequential actions, isolated environments, guarded rollback')
