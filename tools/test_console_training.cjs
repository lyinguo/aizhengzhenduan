const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),modules=path.join(root,'apps/web/node_modules'),ts=require(path.join(modules,'typescript')),React=require(path.join(modules,'react'))
const {renderToStaticMarkup}=require(path.join(modules,'react-dom/server'))
function compile(file,imports={}){
 const scope={exports:{},URLSearchParams,require:name=>Object.hasOwn(imports,name)?imports[name]:require(path.join(modules,name))}
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,scope)
 return scope.exports
}

const steps=compile('apps/web/src/lib/releaseSteps.ts')
const helpers={
  '../../lib/evaluationSelection':compile('apps/web/src/lib/evaluationSelection.ts'),
  '../../lib/clinicalPresentation':compile('apps/web/src/lib/clinicalPresentation.ts'),
  '../../lib/datasetInput':compile('apps/web/src/lib/datasetInput.ts'),
  '../../lib/trainingData':compile('apps/web/src/lib/trainingData.ts')
}

const {StaticRouter}=require(path.join(modules,'react-router-dom/server'))
const router=require(path.join(modules,'react-router-dom'))
const i18n={t:v=>v,useI18n:()=>({locale:'zh'})}
const contract={training_modes:['head','full'],input_size:224,normalization:'imagenet'}
const preset={name:'默认模型',kind:'tissue_semantic',model_id:'base',version_id:'base-v1',version:'V1'}
const catalog=['base','custom'].map(id=>({name:id,id,kind:preset.kind,adapter:'resnet18',contract,
 versions:[{id:id+'-v1',version:'V1',weights_state:'verified-local',source:'trained'}]}))
const revision={id:'rev',kind:preset.kind,version:'V1',state:'ready',validation:{state:'ready'},preprocess:contract}
const data=[{name:'用户数据',revisions:[revision]}]
const {trainingDataQuery, preferredRevision, trainingBases}=helpers['../../lib/trainingData']
const options={query:trainingDataQuery('custom',preset.kind,'head','custom-v1',false),items:[revision]}
const rows=[{id:'passed',model_version_id:'custom-v1',state:'passed',result:{metrics:{accuracy:.96}},policy:{request_sequence:2}}]
function view(file,location,state,params={}){
 let i=0
 const component=compile('apps/web/src/pages/console/'+file+'.tsx',{
  ...helpers,react:{...React,useEffect:()=>{},useState:v=>[state[i++]??v,()=>{}]},'react-router-dom':{...router,useParams:()=>params},
  '../../lib/api':{},'../../lib/i18n':i18n,'../../lib/releaseSteps':steps,
  '../../components/ui':compile('apps/web/src/components/ui.tsx',{'../lib/i18n':i18n}),
  '../../lib/lifecycleState':compile('apps/web/src/lib/lifecycleState.ts'),
  '../../components/console/data-format':{formatDateTime:()=>''},
  '../../components/console/FineTuneReport':compile('apps/web/src/components/console/FineTuneReport.tsx',{'../../lib/i18n':i18n})
 }).default
 return renderToStaticMarkup(React.createElement(StaticRouter,{location},React.createElement(component)))
}
const train=(query='')=>view('TrainingCenter','/console/training'+query,{0:[preset],2:catalog,3:options,5:{cpu:{available:true}}})
assert.doesNotMatch(train(),/学习率|训练任务名称/)
assert.match(train('/new'),/训练任务名称/)
const user=view('TrainingCenter','/console/training?kind=tissue_semantic&model_id=custom&dataset_revision_id=rev',
 {0:[preset],2:catalog,3:options,5:{cpu:{available:true}},11:'custom-v1'})
assert.match(user,/value="custom" selected=/)
assert.match(user,/value="rev" selected=/)
assert.doesNotMatch(user,/value="base" selected=/)
const report=id=>view('EvaluationCenter','/console/evaluations/'+id,{0:true,1:true,2:catalog,3:data,4:rows,11:true},{evaluationId:id})
assert.match(report('passed'),/releases\?version=custom-v1/)
assert.match(report('passed'),/导出评估报告/)
rows.push({...rows[0],id:'running',model_version_id:'other',state:'running',result:{}})
assert.doesNotMatch(report('running'),/导出评估报告|申请上架/)
rows.push({...rows[0],id:'failed',state:'rejected',policy:{request_sequence:3}})
assert.doesNotMatch(report('passed'),/申请上架/)
assert.match(report('passed'),/最新评估/)
assert.doesNotMatch(report('failed'),/申请上架/)
console.log('PASS: training overview, revision and model handoff, latest independent evaluation and release link')

// Exercise the rendered controls. The harness intercepts submission, never starts a real training task.
const fine={...catalog[1],id:'fine',kind:'fine_tissue',adapter:'pathmnist_resnet18',
 contract:{...contract,input_size:28,normalization:'minus_one_one',labels:['a','b']},
 versions:[{id:'initial',source:'pretrained',weights_state:'verified-local',version:'v1'}]}
const saved={...revision,id:'saved',kind:fine.kind,preprocess:fine.contract,
 validation:{state:'ready',task:'classification',labels:{a:4,b:4}}}
const rowsForModel=[{...saved,synthetic:true,id:'demo'},saved,{...saved,id:'older'}]
assert.equal(preferredRevision(rowsForModel,''),'saved')
assert.equal(preferredRevision(rowsForModel,'older'),'older')
assert.equal(preferredRevision(rowsForModel,'incompatible'),'')
assert.equal(preferredRevision([rowsForModel[0]],''),'')
assert.equal(trainingDataQuery('fine',fine.kind,'head','',false),'')
assert.equal(trainingDataQuery('fine',fine.kind,'scratch','ignored',false),'/lifecycle/training-data?model_id=fine&kind=fine_tissue')
const base=fine.versions[0]
const mixed={...fine,versions:[base,{...base,id:'old',status:'archived'},{...base,id:'missing',weights_state:'missing'},
  {...base,id:'another',params:{lifecycle_kind:'tissue_semantic'}},{...base,id:'wrong-scale',params:{input_size:224}}]}
assert.deepEqual([...trainingBases([mixed],fine,fine.kind)].map(v=>v.id),['initial'])
const query=trainingDataQuery('fine',fine.kind,'head',base.id,false)
const fineForm=(query)=>view('TrainingCenter','/console/training?kind=fine_tissue&model_id=fine',
  {0:[preset],2:[...catalog,fine],3:{query,items:rowsForModel},5:{cuda:{available:true}}})
const form=fineForm(query)
assert.match(form,/value="initial" selected=/)
assert.match(form,/value="saved" selected=/)
assert.doesNotMatch(form,/切换模型并使用此版本|待上传|版本不匹配|未保存版本/)
assert.doesNotMatch(fineForm(query+'-stale'),/value="saved"/)
console.log('PASS: verified local weights, default eligible data, explicit choice and stale response isolation')
