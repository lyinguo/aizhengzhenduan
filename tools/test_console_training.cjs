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
  '../../lib/evaluationProgress':compile('apps/web/src/lib/evaluationProgress.ts'),
  '../../lib/evaluationSelection':compile('apps/web/src/lib/evaluationSelection.ts'),
  '../../lib/clinicalPresentation':compile('apps/web/src/lib/clinicalPresentation.ts'),
  '../../lib/datasetInput':compile('apps/web/src/lib/datasetInput.ts'),
  '../../lib/trainingData':compile('apps/web/src/lib/trainingData.ts')
}

const {StaticRouter}=require(path.join(modules,'react-router-dom/server'))
const router=require(path.join(modules,'react-router-dom'))
const i18n={t:v=>v,useI18n:()=>({locale:'zh'})}
helpers['../../components/console/EvaluationReport']=compile('apps/web/src/components/console/EvaluationReport.tsx',{
 ...helpers,'../../lib/i18n':i18n,'./data-format':{formatDateTime:()=>''}
})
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
  ...helpers,react:{...React,useEffect:()=>{},useState:initial=>{const v=typeof initial==='function'?initial():initial;return [state[i++]??v,()=>{}]}},'react-router-dom':{...router,useParams:()=>params,
    Navigate:({to,replace})=>React.createElement('a',{href:to,'data-replace':replace})},
  '../../lib/api':{api:{trainingSnapshot:()=>undefined}},'../../lib/i18n':i18n,'../../lib/releaseSteps':steps,
  '../../components/portal/ModelShowcase': {ModelShowcase:()=>React.createElement('div',null,'model-cards')},
  '../../components/ui':compile('apps/web/src/components/ui.tsx',{'../lib/i18n':i18n}),
  '../../lib/lifecycleState':compile('apps/web/src/lib/lifecycleState.ts'),
  '../../components/console/data-format':{formatDateTime:()=>''},
  '../../components/console/FineTuneReport':compile('apps/web/src/components/console/FineTuneReport.tsx',{...helpers,'../../lib/i18n':i18n})
 }).default
 return renderToStaticMarkup(React.createElement(StaticRouter,{location},React.createElement(component)))
}
const train=(query='')=>view('TrainingCenter','/console/training'+query,{0:[preset],1:catalog,2:options,4:{cpu:{available:true}}})
assert.doesNotMatch(train(),/学习率|训练任务名称|管理训练数据|href="\/console\/data-center"/)
assert.match(train(),/训练任务/)
assert.match(train('/new'),/训练任务名称/)
const finished={id:'done',state:'succeeded',model_version_id:'custom-v1',config:{dataset_revision_id:'rev',task_kind:preset.kind}}
const runPage=(run)=>view('TrainingCenter','/console/training',{3:[run]})
assert.match(runPage(finished),/evaluations\?version=custom-v1&amp;dataset_revision_id=rev/)
assert.doesNotMatch(runPage({...finished,state:'running'}),/前往模型评估/)
const user=view('TrainingCenter','/console/training?kind=tissue_semantic&model_id=custom&dataset_revision_id=rev',
 {0:[preset],1:catalog,2:options,4:{cpu:{available:true}},10:'custom-v1'})
assert.match(user,/value="custom" selected=/)
assert.match(user,/value="rev" selected=/)
assert.doesNotMatch(user,/value="base" selected=/)
// Local training packages are verified independently of inference registry files.
const installed={...preset,sha256:'a'.repeat(64)}
const core={...catalog[0],versions:[
  {...catalog[0].versions[0],number:'V1',weights_state:'hash-mismatch'},
  {id:'second',number:'V2',weights_state:'verified-local',source:'trained'},
  {id:'broken',number:'V3',weights_state:'missing',source:'trained'},
]}
const baseQuery=trainingDataQuery('base',preset.kind,'head',installed.version_id,true)
const baseForm=(id,query)=>view('TrainingCenter','/console/training/new',
  {0:[installed],1:[core],2:{query,items:[revision]},4:{cuda:{available:true}},10:id})
const original=baseForm('',baseQuery)
const preview=view('TrainingCenter','/console/training/new',
  {0:[installed],1:[core],2:{query:baseQuery,items:[revision],refreshing:true},4:{cuda:{available:true}},12:'test'})
assert.match(preview,/正在核验文件/)
assert.match(preview,/<select[^>]*aria-label="训练数据集"[^>]*><option value="rev" selected=/)
assert.doesNotMatch(preview,/<select[^>]*aria-label="训练数据集"[^>]*disabled/)
assert.match(preview,/<button[^>]*disabled[^>]*>提交微调任务/)
assert.match(original,/value="base-v1" selected="">组织分析 · V1 · 预置模型/)
assert.match(original,/value="second">组织分析 · V2 · 训练版本/)
assert.doesNotMatch(original,/broken/)
assert.match(original,/value="rev" selected=/)
const historyQuery=trainingDataQuery('base',preset.kind,'head','second',false)
assert.doesNotMatch(historyQuery,/preset_kind/)
assert.match(baseForm('second',historyQuery),/value="second" selected=/)
assert.match(baseForm('second',historyQuery),/value="rev" selected=/)
assert.doesNotMatch(baseForm('second',baseQuery),/value="rev" selected=/)
assert.doesNotMatch(trainingDataQuery('base',preset.kind,'scratch','base-v1',true),/preset_kind|base_version_id/)
for(const adapter of ['hovernext','bci_generator','shg_generator']){
  const dense={...core,adapter,versions:[{...core.versions[0],source:'pretrained',weights_state:'remote-service'}]}
  const pick=p=>trainingBases([dense],dense,preset.kind,p)
  assert.equal(pick(installed)[0].original,true)
  assert.equal(pick({...installed,kind:'different'}).length,0)
  assert.equal(pick({...installed,version_id:'other'}).length,0)
  assert.equal(pick({...installed,sha256:''}).length,0)
  assert.equal(pick({...installed,error:'unavailable'}).length,0)
  dense.versions[0].status='archived'
  assert.equal(pick(installed).length,0)
}
console.log('PASS: verified original package path, history, archived and unavailable weights')
const report=id=>view('EvaluationCenter','/console/evaluations/'+id,{
  4:rows.filter(r=>r.id===id).map(r=>({...r,latest_id:rows.findLast(x=>x.model_version_id===r.model_version_id).id})),
  12:true
},{evaluationId:id})
assert.match(report('passed'),/releases\?version=custom-v1/)
assert.match(report('passed'),/导出评估报告/)
rows.push({...rows[0],id:'running',model_version_id:'other',state:'running',result:{}})
assert.doesNotMatch(report('running'),/导出评估报告|申请上架/)
for (const state of ['rejected','completed']) {
  rows.push({...rows[0],id:state,state,policy:{request_sequence:3,accuracy:.7},result:{
    metrics:{accuracy:.1,macro_f1:0},baseline:{accuracy:.5,macro_f1:.4},gates:{accuracy:false}}})
  const markup=report(state)
  assert.match(markup,/申请上架/)
  assert.match(markup,/10\.00%/)
  assert.match(markup,/0\.00%/)
  assert.doesNotMatch(markup,/评估标准|达标线|通过|允许下降/)
}
rows.push({...rows[0],id:'failed',state:'failed',result:{},policy:{request_sequence:4}})
assert.doesNotMatch(report('passed'),/申请上架/)
assert.match(report('passed'),/最新评估/)
assert.doesNotMatch(report('failed'),/申请上架/)
console.log('PASS: training overview, revision and model handoff, latest independent evaluation and release link')

// Names can repeat. The version ID must determine the label, link and test split.
const evaluationEditions=[
  {version_id:'custom-v1',task:'test-v1',kind:preset.kind,number:'V6',revision_id:'rev',status:'pending_evaluation',created_at:'2026-12-14'},
  {version_id:'other',task:'test-v1',kind:'tumor_heatmap',number:'V2',revision_id:'rev2',status:'pending_evaluation',created_at:'2026-12-13'},
  {version_id:'old',task:'archived-test',kind:preset.kind,number:'V5',revision_id:'oldrev',status:'archived'},
]
const namedCatalog=[{...catalog[1],versions:[{...catalog[1].versions[0],number:'V6',training_name:'test-v1',weights_state:'registered-local',params:{dataset_revision_id:'rev'},status:'pending_evaluation'}]}]
const evalPage=(suffix,records=[],params={})=>view('EvaluationCenter','/console/evaluations'+suffix,
  {0:true,1:true,2:namedCatalog,3:data,4:params.evaluationId ? records.map(r=>({
    ...r,kind:preset.kind,model_identity:evaluationEditions.find(v=>v.version_id===r.model_version_id)
  })) : records,12:true,13:evaluationEditions},params)
const waiting=evalPage('')
assert.match(waiting,/组织分析 · V6 · test-v1/)
assert.match(waiting,/肿瘤分析 · V2 · test-v1/)
assert.doesNotMatch(waiting,/archived-test/)
assert.match(waiting,/version=custom-v1&amp;dataset_revision_id=rev"/)
const picker=evalPage('?version=custom-v1&dataset_revision_id=rev')
assert.doesNotMatch(picker,/评估标准|最低准确率|最低测试样本数|最低宏平均/)
assert.match(picker,/selected="">组织分析 · V6 · test-v1/)
assert.match(picker,/value="rev" selected=/)
assert.doesNotMatch(evalPage('',rows),/前往评估/)
assert.doesNotMatch(evalPage('',rows),/申请上架/)
assert.match(evalPage('',rows),/重新评估/)
assert.match(evalPage('',[rows[0]]),/releases\?version=custom-v1/)
assert.match(evalPage('',rows),/肿瘤分析 · V2 · test-v1/)
assert.match(evalPage('/passed',rows,{evaluationId:'passed'}),/组织分析 · V6 · test-v1/)
console.log('PASS: named training versions, pending queue, selection and assessment history')

// Exercise the rendered controls. The harness intercepts submission, never starts a real training task.
const fine={...catalog[1],id:'fine',kind:'fine_tissue',adapter:'pathmnist_resnet18',
 family:{role:'preset',index:1},
 contract:{...contract,input_size:28,normalization:'minus_one_one',labels:['a','b']},
 versions:[{id:'initial',source:'pretrained',weights_state:'verified-local',version:'v1'}]}
const saved={...revision,id:'saved',kind:fine.kind,preprocess:fine.contract,
 validation:{state:'ready',task:'classification',labels:{a:4,b:4}}}
saved.dataset_id='public-set'
saved.splits={train:107,val:111,test:127}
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
  {0:[preset],1:[...catalog,fine],2:{query,items:rowsForModel},4:{cuda:{available:true}}})
const form=fineForm(query)
assert.doesNotMatch(form,/查看结直肠九分类训练数据|返回五款预置模型|选择其他模型/)
assert.match(form,/aria-label="组织分析类型"/)
assert.match(form,/aria-pressed="true"[^>]*><strong>组织分析<\/strong>/)
assert.match(form,/aria-pressed="true"[^>]*>结直肠九分类<\/button>/)
assert.match(form,/提交微调任务/)
assert.doesNotMatch(form,/从头训练|value="base-v1"/)
const customFine={...fine,id:'custom-fine',family:{role:'custom',index:1}}
const subForm=(kind)=>view('TrainingCenter','/console/training?kind='+kind,
  {0:[installed,{...preset,kind:'tumor_heatmap'}],1:[...catalog,customFine,fine],2:{query,items:rowsForModel}})
assert.match(subForm('fine_tissue'),/value="saved" selected=/)
assert.match(subForm('tissue_semantic'),/aria-pressed="true"[^>]*>通用组织分类<\/button>/)
assert.doesNotMatch(subForm('tissue_semantic'),/value="initial"|value="saved"|查看结直肠九分类训练数据/)
for (const kind of ['tumor_heatmap','tissue_semantic']) {
  assert.doesNotMatch(subForm(kind),/选择其他模型|返回五款预置模型|aria-label="训练模型"/)
  assert.match(subForm(kind),/基础权重版本/)
}
assert.doesNotMatch(train('/new'),/选择其他模型/)
assert.doesNotMatch(subForm('tumor_heatmap'),/结直肠九分类|组织分析类型|value="saved"/)
const customLink=view('TrainingCenter','/console/training?kind=fine_tissue&model_id=custom-fine',
  {0:[preset],1:[...catalog,customFine,fine]})
assert.match(customLink,/value="custom-fine" selected=/)
assert.match(customLink,/返回五款预置模型/)
assert.doesNotMatch(customLink,/aria-label="组织分析类型"/)
assert.match(form,/value="initial" selected=/)
assert.match(form,/value="saved" selected=/)
assert.match(form,/训练 107 · 验证 111 · 测试 127/)
assert.match(form,/href="\/console\/data-center\/public-set"/)
const rejected = view('TrainingCenter','/console/training?kind=fine_tissue&model_id=fine',
  {0:[preset],1:[...catalog,fine],2:{query,items:[],problems:['不可变版本文件缺失或已改变']}})
assert.match(rejected,/不可变版本文件缺失或已改变/)
assert.match(rejected,/新建匹配数据集/)
assert.doesNotMatch(rejected,/value="saved"/)
assert.doesNotMatch(form,/切换模型并使用此版本|待上传|版本不匹配|未保存版本/)
assert.doesNotMatch(fineForm(query+'-stale'),/value="saved"/)
console.log('PASS: verified local weights, default eligible data, explicit choice and stale response isolation')


// The feature picker must match the five cards even when two share a single checkpoint.
const editions = ['virtual_her2', 'virtual_shg', 'nuclei_segmentation', 'tissue_semantic'].map(kind => ({
  id:kind, kind, model_id:kind+'-model', model_name:'technical-'+kind, family:{role:'preset',index:1}, number:'V1',
  preset:true, status:'ready', metrics:{}, disease_tags:[], created_at:'2026-01-01T00:00:00Z',
  preset_kinds:kind==='tissue_semantic' ? [kind,'tumor_heatmap'] : [kind]
}))
editions.unshift({...editions[3],id:'trained10',number:'V10',preset:false,preset_kinds:[],task:'technical-job'})
editions.push({...editions[0],id:'trained',task:null,number:'V2',preset:false,preset_kinds:[],original:'technical-version'})
editions.push({...editions[1],number:'V1',id:'fine',kind:'fine_tissue',model_id:'fine',preset_kinds:[]})
editions.push({...editions[1],number:'V1',id:'lung',kind:'lung_segmentation',model_id:'lung',preset_kinds:[]})
editions.push({...editions[0],id:'fine-second',kind:'fine_tissue',model_id:'fine2',number:'V1',family:{role:'custom',index:1},preset_kinds:[]})
editions[0].weights_sha256=editions.find(r=>r.id==='trained').weights_sha256='a'.repeat(64)
editions.find(r=>r.id==='fine').weights_sha256='a'.repeat(64)
const history = query => view('VersionHistory','/console/model-versions'+query,{1:editions})
const all = history('')
const optionsHtml = all.split('role="group"')[1].split('</div>')[0].replace(/\s/g,'')
assert.equal(optionsHtml.match(/<button/g).length,5)
assert.doesNotMatch(optionsHtml,/technical-|结直肠/)
assert.doesNotMatch(all.replace(/<details[\s\S]*?<\/details>/g,''),/technical-/)
assert.match(all,/版本详情/)
assert.match(all,/technical-job/)
assert.match(all,/technical-version/)
assert.doesNotMatch(all,/其他历史版本|未分类模型|肺腺癌区域分割/)
assert.match(all,/组织分析 · V1 · 基础模型/)
assert.equal((all.match(/基础模型/g)||[]).length,1)
assert.match(all,/专项与自定义模型/)
assert.doesNotMatch(all.split('专项与自定义模型')[0],/结直肠九分类|自定义模型 1/)
assert.match(all,/区分组织类型，查看分布和占比/)
assert.match(all,/组织分析 · 结直肠九分类 · V1 · 原始权重/)
assert.match(all,/组织分析 · 结直肠九分类 · 自定义模型 1/)
assert.match(all,/training\?kind=fine_tissue&amp;model_id=fine/)
assert.match(all,/training\?kind=fine_tissue&amp;model_id=fine2/)
assert.doesNotMatch(all,/管理模型|href="\/console\/catalog\//)
assert.equal((all.match(/相同权重/g)||[]).length,1)
assert.match(all,/相同权重 · V2/)
assert.doesNotMatch(history('?kind=fine_tissue'),/基础模型|相同权重|专项与自定义模型/)
assert.doesNotMatch(history('?model_id=fine2'),/model_id=fine"/)
assert.ok(all.indexOf('组织分析 · V1 · 基础模型') < all.indexOf('组织分析 · V2 · 训练版本') && all.indexOf('组织分析 · V2 · 训练版本') < all.indexOf('组织分析 · V10 · technical-job'))
assert.match(history('?kind=fine_tissue'),/model_id=fine/)
const titles = ['组织分析','虚拟SHG成像','细胞核分析','HER2虚拟染色','肿瘤分析']
let previous = -1
for (const title of titles) {
  const position = optionsHtml.indexOf(title)
  assert.ok(position>previous, title)
  previous=position
}
assert.equal(all.match(/<article/g).length,5)
const tumor = history('?kind=tumor_heatmap')
assert.match(tumor,/共用/)
assert.match(tumor,/肺腺癌区域分割/)
assert.equal((tumor.match(/基础模型/g)||[]).length,1)
assert.doesNotMatch(tumor.split('专项与自定义模型')[0],/肺腺癌区域分割/)
assert.match(tumor,/training\?kind=lung_segmentation&amp;model_id=lung/)
assert.equal(tumor.match(/<article/g).length,2)
assert.doesNotMatch(tumor,/结直肠九分类/)
assert.doesNotMatch(history('?kind=lung_segmentation'),/基础模型|专项与自定义模型/)
assert.match(tumor,/肿瘤分析 · V1 · 基础模型/)
assert.doesNotMatch(tumor,/ · V2 · | · V10 · /)
assert.match(tumor,/training\?kind=tumor_heatmap/)
assert.match(tumor,/training\?kind=tumor_heatmap&amp;model_id=tissue_semantic-model/)
const shg = history('?model_id=virtual_shg-model')
assert.match(shg,/虚拟SHG成像 · V1 · 基础模型/)
assert.match(shg,/technical-virtual_shg/)
assert.doesNotMatch(shg,/technical-tissue_semantic/)
for (const key of ['virtual_shg','virtual_her2','nuclei_segmentation']) {
  editions.push({...editions.find(r=>r.kind===key),id:'old-'+key,number:'V2',preset_kinds:[]})
  const page=history('?kind='+key)
  assert.equal((page.match(/基础模型/g)||[]).length,1)
  assert.match(page,/历史权重[\s\S]*V2 · 原始权重/)
}
assert.match(history('?model_id=tissue_semantic-model&kind=tumor_heatmap'),/肿瘤分析 · V1 · 基础模型/)
assert.doesNotMatch(history('?model_id=tissue_semantic-model&kind=tumor_heatmap'),/technical-job/)
const tumorRun={...finished,model_id:'base',config:{...finished.config,task_kind:'tumor_heatmap',mode:'head'},history:[],metrics:{}}
assert.match(view('TrainingCenter','/console/training/done',{3:[tumorRun]},{runId:'done'}),/model-versions\?model_id=base&amp;kind=tumor_heatmap/)
console.log('PASS: one bound base per card, distinct training history, specialist and duplicate weights preserved')

// Provenance is keyed by version ID, including when the base belongs to another model.
const traceRecords = new Map([
  ['base-v1',{model_id:'base',number:'V1',preset:true,kind:preset.kind,family:{role:'preset',index:1}}],
  ['custom-v1',{model_id:'custom',number:'V1',task:'follow-up',dataset_name:'用户数据',dataset_version:'v2',
    config:{epochs:5,mode:'head'},base_version_id:'base-v1',created_at:'2026-01-01T00:00:00Z',
    evaluation:{id:'score-1',state:'passed'}}],
])
const traceRows = [...traceRecords].map(([id,row])=>({
  id,version_id:id,disease_tags:[],metrics:{},config:{},kind:preset.kind,...row
}))
const trace = view('VersionHistory','/console/model-versions?model_id=custom',{1:traceRows})
assert.match(trace,/follow-up/)
assert.match(trace,/用户数据 · v2/)
assert.match(trace,/组织分析 · V1 · 预置模型/)
assert.match(trace,/仅微调输出层/)
assert.match(trace,/设置轮数 · 5/)
assert.match(trace,/evaluations\/score-1/)
assert.match(trace,/模型技术信息/)
assert.doesNotMatch(trace,/管理模型|\/console\/catalog\//)
const library = view('ModelCatalogPage','/console/catalog',{})
assert.match(library,/model-cards/)
assert.doesNotMatch(library,/模型登记与技术检查|模型维护|从预置架构创建模型/)
assert.match(library,/href="\/console\/model-versions"[^>]*>模型版本管理/)
assert.doesNotMatch(library,/检查模型|全部模型与版本|版本与训练追溯|view=all/)
const oldLink = view('ModelCatalogPage','/console/catalog?view=all',{})
assert.match(oldLink,/href="\/console\/model-versions" data-replace="true"/)
assert.doesNotMatch(oldLink,/model-cards|技术检查/)
const filteredLink = view('ModelCatalogPage','/console/catalog?view=all&kind=tumor_heatmap&model_id=custom',{})
assert.match(filteredLink,/model-versions\?kind=tumor_heatmap&amp;model_id=custom/)
const records = [{...catalog[1],family:{role:'custom',index:1},name:'科室模型 A'},
  {...catalog[0],family:{role:'preset',index:1}},
  {...catalog[0],kind:'fine_tissue',id:'fine'},{...catalog[1],kind:'lung_segmentation',id:'lung'}]
const recordsState = {0:records,1:records,5:false}
const unselected = view('ModelCatalogPage','/console/catalog',recordsState)
assert.doesNotMatch(unselected,/检查模型|全部类别|view=all/)
const tissueLibrary = view('ModelCatalogPage','/console/catalog?kind=tissue_semantic',recordsState)
assert.match(tissueLibrary,/model-cards/)
assert.match(tissueLibrary,/model-versions\?kind=tissue_semantic/)
assert.doesNotMatch(tissueLibrary,/技术检查|检查模型|模型维护|从预置架构创建模型|筛选功能类别/)
const versionList = view('VersionHistory','/console/model-versions?kind=tissue_semantic',{1:traceRows})
assert.match(versionList,/catalog\?view=maintenance&amp;kind=tissue_semantic/)
const tissueChecks = view('ModelCatalogPage','/console/catalog?view=maintenance&kind=tissue_semantic',recordsState)
assert.doesNotMatch(tissueChecks,/model-cards/)
assert.match(tissueChecks,/模型维护[\s\S]*仅登记模型名称和架构/)
assert.match(tissueChecks,/model_id=base/)
assert.match(tissueChecks,/model_id=fine/)
assert.doesNotMatch(tissueChecks,/model_id=lung/)
assert.match(tissueChecks,/组织分析 · 预置模型[\s\S]*组织分析 · <span translate="no">科室模型 A<\/span>/)
assert.doesNotMatch(tissueChecks,/自定义模型 1/)
const technical = view('ModelCatalogPage','/console/catalog/custom',{0:catalog,5:false},{modelId:'custom'})
assert.match(technical,/检查模型/)
assert.match(technical,/model-versions\?model_id=custom/)
assert.doesNotMatch(technical,/版本与训练追溯|model_id=base|view=all/)
console.log('PASS: five model cards stay separate from maintenance and preserve scoped version links')
