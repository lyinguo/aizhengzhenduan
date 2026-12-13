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
const train=(query='')=>view('TrainingCenter','/console/training'+query,{0:[preset],2:catalog,3:data,5:{cpu:{available:true}}})
assert.doesNotMatch(train(),/学习率|训练任务名称/)
assert.match(train('/new'),/训练任务名称/)
const user=train('?kind=tissue_semantic&model_id=custom&dataset_revision_id=rev')
assert.match(user,/value="custom" selected=/)
assert.match(user,/value="rev" selected=/)
assert.doesNotMatch(user,/value="base" selected=/)
const report=id=>view('EvaluationCenter','/console/evaluations/'+id,{0:true,1:true,2:catalog,3:data,4:rows,11:true},{evaluationId:id})
assert.match(report('passed'),/releases\?version=custom-v1/)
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
const fixture=[[
 {id:'fine-set',kind:fine.kind,name:'结直肠样本',revisions:[saved]},
 {id:'empty',name:'空集',kind:preset.kind,item_count:0,revisions:[]},
 {id:'ready',name:'已上传',kind:preset.kind,item_count:8,revisions:[]},
 {id:'old',name:'归档',kind:fine.kind,state:'archived',revisions:[{...saved,id:'hidden'}]}
],[...catalog,fine],[preset]]
const {trainingChoices,matchesTrainingVersion}=helpers['../../lib/trainingData']
assert.equal(matchesTrainingVersion(saved,preset.kind,catalog[0]),false)
assert.equal(matchesTrainingVersion({...saved,validation:{...saved.validation,split_labels:{train:['a'],val:['a'],test:['b']}}},fine.kind,fine),false)
assert.equal(matchesTrainingVersion({...saved,preprocess:{...fine.contract,input_size:224}},fine.kind,fine),false)
const options=trainingChoices(...fixture,preset.kind,catalog[0])
assert.equal(options.alternatives.length,1)
assert.equal(options.drafts.length,2)
assert.equal(options.matching.length,0)
async function exercise([sets,models,presets]){
 const initial=presets.find(p=>p.kind==='tissue_semantic')
 const values=[presets,false,models,sets,[],{cpu:{available:true}}]
 let cursor=0,submitted
 const hooks={...React,useEffect:()=>{},useState:initial=>{
   const i=cursor++
   if(!(i in values))values[i]=initial
   return [values[i],v=>{values[i]=typeof v==='function'?v(values[i]):v}]
 }}
 const Page=compile('apps/web/src/pages/console/TrainingCenter.tsx',{
   ...helpers, react:hooks, 'react-router-dom':{...router,useLocation:()=>({pathname:'/console/training/new'}),
   useSearchParams:()=>[new URLSearchParams()],useNavigate:()=>()=>{},useParams:()=>({})},
   '../../components/console/FineTuneReport':{},'../../lib/lifecycleState':{},'../../lib/i18n':i18n,
   '../../components/ui':compile('apps/web/src/components/ui.tsx',{'../lib/i18n':i18n}),
   '../../lib/api':{api:{post:async(path,body)=>{submitted={path,body};return path.endsWith('/revisions')?{...revision,preprocess:body.preprocess}:{id:'task'}},get:async()=>({items:[]})}}
 }).default
 function render(){
  const nodes=[]
  function walk(n){
   if(Array.isArray(n))return n.forEach(walk)
   if(!React.isValidElement(n))return
   nodes.push(n);walk(n.props.children)
  }
  cursor=0;walk(Page())
  return nodes.map(n=>n.props)
 }
 const control=label=>render().find(p=>p['aria-label']===label)
 const button=text=>render().find(p=>p.children===text)
 const select=id=>control('训练数据集').onChange({target:{value:id}})
 const empty=sets.find(d=>!d.item_count&&!d.revisions.length)
 if(empty){
   select('draft:'+empty.id)
   assert.ok(button('上传样本'))
   assert.ok(button('提交微调任务').disabled)
 }
 const draft=sets.find(d=>d.id==='ready')
 if(draft){
   select('draft:'+draft.id)
   const save=render().find(p=>Array.isArray(p.children)&&p.children[0]==='校验并保存版本')
   save.onClick()
   await new Promise(resolve=>setImmediate(resolve))
   assert.equal(submitted.path,'/lifecycle/datasets/ready/revisions')
   assert.equal(submitted.body.preprocess.input_size,contract.input_size)
   assert.equal(submitted.body.preprocess.normalization,contract.normalization)
   assert.equal(control('训练数据集').value,revision.id)
 }
 const target=models.find(m=>m.kind==='fine_tissue'&&m.versions.some(v=>v.source==='pretrained'))
 const original=target.versions.find(v=>v.source==='pretrained')
 const revisions=sets.filter(d=>d.kind==='fine_tissue'&&d.state!=='archived').flatMap(d=>d.revisions)
 assert.ok(initial.model_id&&revisions.length)
 for(const r of revisions)assert.ok(render().some(p=>p.value===r.id))
 select(revisions[0].id)
 assert.ok(button('提交微调任务').disabled)
 button('切换模型并使用此版本').onClick()
 assert.equal(control('训练数据集').value,revisions[0].id)
 assert.equal(control('选择预置模型').value,target.id)
 assert.equal(control('基础权重版本').value,original.id)
 control('训练任务名称').onChange({target:{value:'选择器验证'}})
 assert.equal(control('训练设备').value,'cpu')
 values[5]={cuda:{available:true},cpu:{available:true}}
 assert.equal(control('训练设备').value,'cuda')
 control('训练设备').onChange({target:{value:'cpu'}})
 assert.equal(control('训练设备').value,'cpu')
 control('训练设备').onChange({target:{value:'cuda'}})
 assert.equal(button('提交训练任务').disabled,false)
 button('提交训练任务').onClick()
 assert.equal(submitted.path,'/lifecycle/training')
 assert.equal(submitted.body.device,'cuda')
 assert.equal(submitted.body.model_id,target.id)
 assert.equal(submitted.body.base_version_id,original.id)
 assert.equal(submitted.body.dataset_revision_id,revisions[0].id)
 assert.equal(submitted.body.preset_kind,null)
 console.log('PASS: dialog selects',revisions.length,'compatible revision(s), switches with confirmation and submits matching base')
}
exercise(fixture)
