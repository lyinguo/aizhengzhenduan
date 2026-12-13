const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),modules=path.join(root,'apps/web/node_modules'),ts=require(path.join(modules,'typescript')),React=require(path.join(modules,'react'))
const {renderToStaticMarkup}=require(path.join(modules,'react-dom/server'))
function compile(file,imports={}){
 const scope={exports:{},URLSearchParams,require:name=>Object.hasOwn(imports,name)?imports[name]:require(path.join(modules,name))}
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,scope)
 return scope.exports
}

const steps=compile('apps/web/src/lib/releaseSteps.ts')

const {StaticRouter}=require(path.join(modules,'react-router-dom/server'))
const router=require(path.join(modules,'react-router-dom'))
const i18n={t:v=>v,useI18n:()=>({locale:'zh'})}
const contract={training_modes:['head','full'],input_size:224,normalization:'imagenet'}
const preset={name:'默认模型',kind:'tissue_semantic',model_id:'base',version_id:'base-v1',version:'V1'}
const catalog=['base','custom'].map(id=>({name:id,id,kind:preset.kind,adapter:'resnet18',contract,
 versions:[{id:id+'-v1',version:'V1',weights_state:'verified-local',source:'trained'}]}))
const revision={id:'rev',kind:preset.kind,version:'V1',state:'ready',validation:{state:'ready'},preprocess:contract}
const data=[{name:'用户数据',revisions:[revision]}]
const rows=[{id:'passed',model_version_id:'custom-v1',state:'passed',result:{metrics:{accuracy:.96}},policy:{request_sequence:2}}]
function view(file,location,state,params={}){
 let i=0
 const component=compile('apps/web/src/pages/console/'+file+'.tsx',{
  react:{...React,useEffect:()=>{},useState:v=>[state[i++]??v,()=>{}]},'react-router-dom':{...router,useParams:()=>params},
  '../../lib/api':{},'../../lib/i18n':i18n,'../../lib/releaseSteps':steps,
  '../../components/ui':compile('apps/web/src/components/ui.tsx',{'../lib/i18n':i18n}),
  '../../lib/lifecycleState':compile('apps/web/src/lib/lifecycleState.ts'),
  '../../components/console/data-format':{formatDateTime:()=>''},
  '../../components/console/FineTuneReport':compile('apps/web/src/components/console/FineTuneReport.tsx',{'../../lib/i18n':i18n})
 }).default
 return renderToStaticMarkup(React.createElement(StaticRouter,{location},React.createElement(component)))
}
const train=(query='')=>view('TrainingCenter','/console/training'+query,{0:[preset],2:catalog,3:data,5:{cpu:{available:true}}})
assert.doesNotMatch(train(),/学习率|训练任务名称/)
assert.match(train('/new'),/训练任务名称/)
const user=train('?kind=tissue_semantic&model_id=custom&dataset_revision_id=rev')
assert.match(user,/value="custom" selected=/)
assert.match(user,/value="rev" selected=/)
assert.doesNotMatch(user,/value="base" selected=/)
const report=id=>view('EvaluationCenter','/console/evaluations/'+id,{0:catalog,1:data,2:rows},{evaluationId:id})
assert.match(report('passed'),/releases\?version=custom-v1/)
rows.push({...rows[0],id:'failed',state:'rejected',policy:{request_sequence:3}})
assert.doesNotMatch(report('passed'),/申请上架/)
assert.match(report('passed'),/最新评估/)
assert.doesNotMatch(report('failed'),/申请上架/)
console.log('PASS: training overview, revision and model handoff, latest independent evaluation and release link')
