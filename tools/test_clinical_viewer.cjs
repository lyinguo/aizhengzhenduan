// UI interaction fixtures only. This test does not evaluate a pathology model.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),modules=path.join(root,'apps/web/node_modules')
const ts=require(path.join(modules,'typescript')),React=require(path.join(modules,'react'))
function compile(file,imports={},globals={}){
 const scope={...globals,exports:{},require:n=>Object.hasOwn(imports,n)?imports[n]:require(path.join(modules,n))}
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'apps/web/src',file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,scope)
 return scope.exports
}
const i18n={t:v=>v,useI18n:()=>({locale:'zh'})},ui=compile('components/ui.tsx',{'../lib/i18n':i18n})
let slots=[],cursor=0
const hooks={...React,useEffect:()=>{},useState:initial=>{const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value}]}}
const logic=compile('viewer/analysisRequest.ts'),geometry=compile('viewer/overlayGeometry.ts')
const Panel=compile('viewer/ProjectPanel.tsx',{'../lib/clinicalPresentation':compile('lib/clinicalPresentation.ts',{}),'react':hooks,'../components/ui':ui,'../lib/i18n':i18n,'./analysisRequest':logic,'./overlayGeometry':geometry}).default
function walk(node,includeClosed=false,rows=[]){
 if(Array.isArray(node)){node.forEach(child=>walk(child,includeClosed,rows));return rows}
 if(!React.isValidElement(node))return rows
 rows.push(node)
 if(node.type==='details'&&!node.props.open&&!includeClosed){React.Children.toArray(node.props.children).filter(child=>child.type==='summary').forEach(child=>walk(child,includeClosed,rows))}
 else walk(node.props.children,includeClosed,rows)
 return rows
}
const submissions=[],kind={kind:'virtual_shg',label:'Virtual SHG fixture',supports_roi:true,supports_whole_slide_streaming:true,available_devices:['cpu'],model_versions:[{model_version_id:'installed-1',model_name:'Real model identity fixture',version:'v1',origin:'installed',weights_sha256:'a'.repeat(64)}],current_model:{version:'v1'},model_environment:'portal_demo'}
const props={kinds:[kind],defaultKind:kind.kind,roi:null,slide:{id:'fixture',width:2048,height:1024},creating:false,pendingJob:null,result:null,exporting:false,canExport:false,onCreateJob:body=>submissions.push(body),onExportJob:()=>{}}
function render(extra={}){cursor=0;return Panel({...props,...extra})}
let tree=render(),visible=walk(tree),all=walk(tree,true)
assert.equal(submissions.length,0,'rendering never starts inference')
assert.deepEqual(visible.filter(row=>row.type===ui.Select).map(row=>row.props['aria-label']),['识别范围','模型版本'])
assert.equal(visible.filter(row=>row.type===ui.Button).length,1,'only the start action is primary')
assert.ok(!all.some(row=>row.type===ui.Select&&row.props['aria-label']==='设备'),'no CPU override')
assert.ok(!all.some(row=>row.type===ui.Select&&row.props['aria-label']==='选择模型'),'no hidden task selector')
const types=compile('viewer/types.ts')
const selection=compile('viewer/modelSelection.ts',{'./types':types})
const ModelTabs=compile('viewer/ModelTabs.tsx',{'../lib/clinicalPresentation':compile('lib/clinicalPresentation.ts'),'../lib/i18n':i18n,'./modelSelection':selection,'./overlayGeometry':geometry}).default
for(const mode of ['demo','project']){
 const selected=[]
 const elements=walk(ModelTabs({models:types.ANALYSIS_MODELS,activeKey:'fine',results:[{kind:'fine_tissue'},{kind:'lung_segmentation'}],source:{mode},onSelect:key=>selected.push(key)}))
 const tabs=elements.filter(e=>e.props.role==='tab')
 assert.equal(tabs.length,5)
 assert.equal(elements.some(e=>e.type==='select'),false)
 assert.deepEqual(tabs.map(row=>row.props.children.props.children[0].props.children),['组织分析','虚拟SHG成像','细胞核分析','HER2虚拟染色','肿瘤分析'])
 assert.equal(tabs[0].props.disabled,mode==='demo')
 if(mode==='project'){
  tabs.forEach(tab=>tab.props.onClick())
  assert.deepEqual(selected,['semantic','shg','nuclei','her2','tumor'])
 }
}

// The five cards switch models and show status. Only the version-aware panel launches a job.
const cardSwitches=[]
for(const model of types.DEFAULT_MODELS){
 const cardProps={models:types.ANALYSIS_MODELS,activeKey:model.key,source:{mode:'project'},
  results:[{kind:model.kind}],onSelect:key=>cardSwitches.push(key),
  statusFor:k=>k===model.kind?'GPU 识别中 · 11%':undefined}
 const cards=walk(ModelTabs(cardProps))
 const tabs=cards.filter(e=>e.type==='button')
 assert.equal(tabs.length,5)
 assert.equal(tabs.filter(e=>e.props['aria-selected']).length,1)
 assert.ok(cards.some(e=>React.Children.toArray(e.props.children).includes('GPU 识别中 · 11%')))
 tabs.forEach(e=>e.props.onClick())
 const panel={kinds:[{...kind,kind:model.kind}],defaultKind:model.kind}
 const primary=extra=>walk(render({...panel,...extra})).filter(e=>e.type===ui.Button).map(e=>e.props.children)
 assert.deepEqual(primary({}),['开始整片识别'])
 assert.deepEqual(primary({result:{kind:model.kind}}),['开始整片识别'])
}
for (const [kind,index,key] of [['lung_segmentation',4,'lung'],['fine_tissue',0,'fine']]) {
 const selected=[]
 const tabs=walk(ModelTabs({models:types.ANALYSIS_MODELS,activeKey:'shg',source:{mode:'project'},results:[],
  onSelect:k=>selected.push(k),statusFor:k=>k===kind?'GPU 排队中':undefined})).filter(e=>e.type==='button')
 assert.ok(walk(tabs[index]).some(e=>React.Children.toArray(e.props.children).includes('GPU 排队中')))
 tabs[index].props.onClick()
 assert.deepEqual(selected,[key])
}
assert.deepEqual(cardSwitches,Array(5).fill(Array.from(types.DEFAULT_MODELS,m=>m.key)).flat())
assert.equal(submissions.length,0)
visible.find(row=>row.type===ui.Select&&row.props['aria-label']==='模型版本').props.onChange({target:{value:'installed-1'}})
tree=render();walk(tree).find(row=>row.type===ui.Button).props.onClick()
assert.equal(submissions.length,1)
assert.equal(submissions[0].reuse_existing,true,'normal analysis prefers a matching saved result')
assert.equal(submissions[0].model_version_id,'installed-1');assert.equal(submissions[0].scope.type,'whole_slide')
assert.equal(submissions[0].device,'cuda');assert.equal(submissions[0].params.whole_slide_streaming,true)
kind.streaming_devices=['cpu','cuda']
walk(render()).find(row=>row.type===ui.Button).props.onClick()
assert.equal(submissions[1].device,'cuda')
{
 let viewed=0, confirmed=false
 const calls=[]
 const rerunPanel=compile('viewer/ProjectPanel.tsx',{'../lib/clinicalPresentation':compile('lib/clinicalPresentation.ts'),'react':hooks,'../components/ui':ui,'../lib/i18n':i18n,'./analysisRequest':logic,'./overlayGeometry':geometry},
   {window:{confirm:()=>confirmed}}).default
 const result={kind:kind.kind,model_version_id:'installed-1',summary:{scope:{type:'whole_slide'}}}
 const actions=()=>{
   cursor=0
   return walk(rerunPanel({...props,result,onViewResult:()=>viewed++,onCreateJob:b=>calls.push(b)}))
 }
 const controls=actions()
 controls.find(e=>e.props.children==='查看结果').props.onClick()
 assert.equal(viewed,1)
 const again=controls.find(e=>e.type===ui.Button&&e.props.children==='重新识别')
 again.props.onClick()
 assert.equal(calls.length,0,'view and canceled rerun must not create jobs')
 confirmed=true
 again.props.onClick()
 assert.equal(calls.length,1)
 assert.equal(calls[0].reuse_existing,false)
 controls.find(e=>e.props['aria-label']==='整片分片数量').props.onChange({target:{value:'1'}})
 actions().find(e=>e.props.children==='开始整片识别').props.onClick()
 assert.equal(calls[1].reuse_existing,true,'new parameters still look for reusable jobs')
 assert.equal(calls[1].params.partition_count,1)
 controls.find(e=>e.props['aria-label']==='整片分片数量').props.onChange({target:{value:'2'}})
}
const queued=walk(render({pendingJob:{id:'waiting',kind:kind.kind,state:'queued',requested_device:'cuda'},onCancelJob:()=>{}}))
assert.ok(queued.some(row=>row.props.children==='GPU 排队中'))
assert.ok(queued.some(row=>row.props.label?.includes?.('资源就绪')))
const lowRam=walk(render({pendingJob:{id:'waiting',kind:kind.kind,state:'queued',requested_device:'cuda',
 memory_wait:{available_bytes:1700*1024**2,required_bytes:2*1024**3}}}))
assert.ok(lowRam.some(row=>row.props.children==='等待主机内存'))
assert.ok(lowRam.some(row=>row.props.role==='status' && row.props.children.includes(1700)))
assert.ok(queued.some(row=>row.type===ui.Button&&row.props.children==='取消当前任务'))
const busy=walk(render({pendingJob:{id:'busy',kind:kind.kind,state:'running',done_units:2,total_units:10},onCancelJob:()=>{}}))
assert.equal(busy.find(row=>row.type===ui.Button).props.disabled,true)
assert.ok(busy.some(row=>row.props.role==='progressbar'&&row.props['aria-valuenow']===20))
assert.ok(busy.some(row=>row.type===ui.Button&&row.props.children==='取消当前任务'))
const stainJob={kind:'virtual_shg',id:'tiles',state:'running',phase:'compute',done_units:12,total_units:30,progress_unit:'partition',progress_percent:41}
const progressLabel=job=>walk(render({pendingJob:job})).flatMap(row=>React.Children.toArray(row.props.children)).filter(x=>typeof x==='string').join(' ')
assert.match(progressLabel(stainJob),/分片进度 12\/30 · 41%/)
assert.match(progressLabel({...stainJob,progress_unit:'batch'}),/处理批次 12\/30/)
assert.doesNotMatch(progressLabel({...stainJob,phase:'pyramid',total_units:592}),/592|分片进度/)
for(const phase of ['assemble','pyramid']){
 const post={...stainJob,phase,done_units:30,progress_percent:21,input:{streaming_plan:{chunks:30}}}
 assert.match(progressLabel(post),/21% · 识别完成 30\/30 片/)
 assert.equal(walk(render({pendingJob:post})).find(e=>e.props['aria-label']==='整片分片数量').props.value,30)
}
assert.doesNotMatch(progressLabel({...stainJob,total_units:30000,progress_unit:undefined}),/30000/)
const stopped=walk(render({pendingJob:{id:'old',kind:kind.kind,state:'canceled',done_units:2215,total_units:2240},onCancelJob:()=>{}}))
{
 const original=slots
 slots=[]
 const nuclei={...kind,kind:'nuclei_segmentation',target_mpp:.5,max_region_pixels:32000000,max_inference_pixels:8000000}
 const sent=[]
 const controls=(extra={})=>walk(render({kinds:[nuclei],defaultKind:nuclei.kind,
   slide:{id:'qa',width:6001,height:4503,mpp_x:.25,mpp_y:.25},onCreateJob:b=>sent.push(b),...extra}))
 const input=()=>controls().find(e=>e.props['aria-label']==='整片分片数量')
 const start=()=>controls().find(e=>e.props.children==='开始整片识别').props.onClick()
 assert.equal(input().props.value,6)
 input().props.onChange({target:{value:'3'}})
 const wide=controls().find(e=>e.props.type==='checkbox')
 assert.equal(wide.props.checked,true)
 start()
 assert.equal(sent[0].params.partition_mode,undefined)
 assert.equal(sent[0].params.nuclei_adaptive,true)
 assert.equal(sent[0].params.partition_count,3)
 wide.props.onChange({target:{checked:false}})
 start()
 assert.equal(sent[1].params.nuclei_adaptive,undefined)
 assert.equal(sent[1].params.partition_mode,undefined)
 assert.equal(sent[1].params.partition_count,3)
 const running=controls({pendingJob:{kind:nuclei.kind,state:'running',input:{params:{partition_count:2},streaming_plan:{feature_downsample:2}}}})
 assert.equal(running.find(e=>e.props.type==='checkbox').props.checked,true)
 controls().find(e=>e.type==='button'&&e.props.children[0]==='使用推荐值').props.onClick()
 start()
 assert.equal(sent[2].params.partition_count,undefined)
 assert.equal(sent[2].params.nuclei_adaptive,undefined)
 slots=original
}
assert.ok(stopped.some(row=>row.props.children==='识别已取消'))
assert.ok(stopped.some(row=>row.type===ui.Button&&row.props.children==='重新识别'&&!row.props.disabled))
assert.ok(!stopped.some(row=>row.props.role==='progressbar'||row.props.children==='取消当前任务'))
const stopping=walk(render({pendingJob:{id:'old',kind:kind.kind,state:'cancel_requested',lease_expired:true},onCancelJob:()=>{}}))
assert.ok(stopping.some(row=>row.type===ui.Button&&row.props.children==='取消中'&&row.props.disabled))
assert.ok(!stopping.some(row=>row.props.children==='取消当前任务'))
const stale=walk(render({pendingJob:{id:'old',kind:kind.kind,state:'running',lease_expired:true},onCancelJob:()=>{}}))
assert.ok(stale.some(row=>row.type===ui.Button&&row.props.children==='重新识别'&&!row.props.disabled))
assert.ok(stale.some(row=>row.props.children==='取消当前任务'))
const source=fs.readFileSync(path.join(root,'apps/web/src/viewer/RightPanel.tsx'),'utf8')
assert.match(source,/tab === 'layers' \|\| tab === 'stats'/,'legacy statistics navigation shares the result tab')
assert.match(source,/key: 'analysis', label: isProject \? '历史与导出' : '结果历史'/)
const base={model_version_id:'seed',version:'seed-1.0',origin:'installed',model_name:'Classifier'}
const published={model_version_id:'approved',version:'v2',origin:'published',state:'published',model_name:'Classifier'}
const tissue={...kind,kind:'tissue_semantic',current_model:base,model_versions:[base,base,published,{...published,model_version_id:'retired',state:'rolled_back'}]}
const tissueProps={defaultKind:tissue.kind,kinds:[tissue,kind]}
const versionField=node=>walk(node).find(r=>r.props['aria-label']==='模型版本')
const versions=versionField(render(tissueProps))
assert.equal(versions.props.value,'seed')
assert.equal(versions.props.disabled,false)
assert.deepEqual(walk(versions).filter(e=>e.type==='option').map(o=>o.props.value),['seed','approved'])
versions.props.onChange({target:{value:'approved'}})
walk(render(tissueProps)).find(row=>row.type===ui.Button).props.onClick()
assert.equal(submissions.at(-1).kind,'tissue_semantic')
assert.equal(submissions.at(-1).model_version_id,'approved')
walk(render()).find(row=>row.type===ui.Button).props.onClick()
assert.equal(submissions.at(-1).model_version_id,undefined,'do not carry a trained version across tabs')
const listed={...published,model_version_id:'listed-id',training_name:'test-v1',version:'V6',state:'listed',environment:'portal_demo'}
const trialProps={...tissueProps,kinds:[{...tissue,model_environment:'production',model_versions:[base,listed]}]}
versions.props.onChange({target:{value:'seed'}})
const trialSelect=versionField(render(trialProps))
assert.deepEqual(walk(trialSelect).filter(e=>e.type==='option').map(o=>o.props.value),['seed','listed-id'])
trialSelect.props.onChange({target:{value:'listed-id'}})
walk(render(trialProps)).find(row=>row.type===ui.Button).props.onClick()
assert.equal(submissions.at(-1).model_version_id,'listed-id')
assert.equal(submissions.at(-1).params.model_environment,'portal_demo')
const lost=walk(render(tissueProps)).find(row=>row.type===ui.Button)
assert.ok(lost.props.disabled)
const before=submissions.length
lost.props.onClick()
assert.equal(submissions.length,before,'a withdrawn version must not silently use the default')
trialSelect.props.onChange({target:{value:'seed'}})
walk(render(trialProps)).find(row=>row.type===ui.Button).props.onClick()
assert.equal(submissions.at(-1).model_version_id,'seed')
assert.equal(submissions.at(-1).params.model_environment,'production')

// A specialist is a separate task with its own version and history, under one of five cards.
const fineBase={...base,model_version_id:'fine-base'}
const fineTrial={...listed,model_version_id:'fine-v2'}
const fineKind={...tissue,kind:'fine_tissue',current_model:fineBase,model_versions:[fineBase,fineTrial]}
const switches=[]
const grouped={...trialProps,kinds:[...trialProps.kinds,fineKind,kind],onChooseVersion:(...args)=>switches.push(args)}
const selector=versionField(render(grouped))
assert.deepEqual(walk(selector).filter(x=>x.type==='option').map(x=>x.props.value),['seed','listed-id','fine-base','fine-v2'])
const countBefore=submissions.length
selector.props.onChange({target:{value:'fine-v2'}})
assert.deepEqual(switches,[['fine_tissue','fine-v2']])
assert.equal(submissions.length,countBefore)
const fineView=render({...grouped,defaultKind:'fine_tissue',requestedVersion:'fine-v2'})
walk(fineView).find(x=>x.type===ui.Button).props.onClick()
assert.equal(submissions.at(-1).kind,'fine_tissue')
assert.equal(submissions.at(-1).params.model_environment,'portal_demo')
assert.equal(submissions.at(-1).model_version_id,'fine-v2')
assert.ok(walk(render({...grouped,defaultKind:'fine_tissue',requestedVersion:'listed-id'})).find(x=>x.type===ui.Button).props.disabled)
slots=[]
if(process.env.LIVE_MODEL_BINDINGS){
 const kinds=JSON.parse(process.env.LIVE_MODEL_BINDINGS)
 for(const entry of types.DEFAULT_MODELS){
  const cur=kinds.find(v=>v.kind===entry.kind)
  assert.ok(cur.current_model)
  const field=versionField(render({defaultKind:entry.kind,kinds}))
  assert.equal(field.props.value,cur.current_model.model_version_id)
  const options=walk(field).filter(e=>e.type==='option')
  assert.equal(field.props.disabled,options.length===1)
  assert.equal(new Set(options.map(o=>o.props.value)).size,options.length)
 }
 console.log('PASS: five production cards expose distinct compatible versions')
}
console.log('PASS: five fixed primary tabs, version-only selection, explicit whole-slide/version submission, busy progress and cancellation')

const slide576={width:129479,height:70141}
assert.equal(logic.classifierGrid(slide576).recommended,576)
assert.equal(geometry.overlayDisplayWidth({type:'classes',width:253,height:137,downsample:512},slide576),253*512)
const grid8=logic.sampledGrid(slide576,512,8,224)
assert.deepEqual([grid8.cols,grid8.rows,grid8.ds],[31,17,4257])
assert.equal(logic.partitionLines(grid8,8).match(/M/g).length,7)
for (const kindName of ['tissue_semantic','tumor_heatmap']){
 slots=[]
 const config={...kind,kind:kindName,current_model:{model_version_id:'installed-1'},model_versions:[{...kind.model_versions[0],patch_size_level0:64}]}
 const panel=(extra={})=>walk(render({kinds:[config],defaultKind:kindName,slide:{id:'s',width:101184,height:74432},...extra}))
 const field=()=>panel().find(e=>e.props['aria-label']==='整片分片数量')
 const launch=()=>panel().find(e=>e.type===ui.Button)
 assert.equal(field().props.value,1850)
 for(const bad of ['0','1.5','65537','']){
  field().props.onChange({target:{value:bad}})
  assert.ok(launch().props.disabled)
 }
 field().props.onChange({target:{value:'105'}})
 launch().props.onClick()
 assert.equal(submissions.at(-1).params.partition_count,105)
 assert.equal(submissions.at(-1).params.partition_mode,'sampled-grid-v1')
 const method=()=>panel().find(e=>e.props['aria-label']==='识别方式')
 assert.equal(method().props.value,'sampled')
 method().props.onChange({target:{value:'native'}})
 launch().props.onClick()
 assert.equal(submissions.at(-1).params.partition_mode,undefined)
 assert.equal(submissions.at(-1).params.partition_count,105)
 assert.deepEqual(React.Children.toArray(method().props.children).map(o=>o.props.value),['sampled','native'])
 panel().find(e=>e.type==='button'&&e.props.children[0]==='使用推荐值').props.onClick()
 launch().props.onClick()
 assert.ok(!('partition_count' in submissions.at(-1).params))
 field().props.onChange({target:{value:'17'}})
 const scopeField=rows=>rows.find(e=>e.props['aria-label']==='识别范围')
 let selection=null,drawing=false
 const onScopeChange=scope=>{
   drawing=scope==='rect'
   if(!drawing)selection=null
 }
 const current=()=>panel({roi:selection,roiTool:drawing,onScopeChange})
 scopeField(current()).props.onChange({target:{value:'rect'}})
 assert.equal(scopeField(current()).props.value,'rect')
 assert.ok(current().find(e=>e.type===ui.Button).props.disabled,'no submission while waiting for a box')
 selection={x:10,y:10,width:10,height:10}
 drawing=false
 const roi=current()
 assert.ok(!roi.some(e=>e.props['aria-label']==='整片分片数量'))
 roi.find(e=>e.type===ui.Button).props.onClick()
 assert.ok(!('partition_count' in submissions.at(-1).params))
 assert.equal(submissions.at(-1).scope.type,'rect')
 slots=[] // Switch away and back. The canvas still owns the active box.
 assert.equal(scopeField(current()).props.value,'rect')
 scopeField(current()).props.onChange({target:{value:'whole_slide'}})
 assert.equal(selection,null)
 slots=[]
 assert.equal(scopeField(current()).props.value,'whole_slide')
 assert.ok(current().some(e=>e.props['aria-label']==='整片分片数量'))
 current().find(e=>e.type===ui.Button).props.onClick()
 assert.equal(submissions.at(-1).scope.type,'whole_slide')
 assert.ok(!('geometry' in submissions.at(-1).scope))
}

// The preview belongs to the slide. A model allowlist in ViewerPage used to drop the image.
const viewerPage=fs.readFileSync(path.join(root,'apps/web/src/pages/portal/ViewerPage.tsx'),'utf8')
assert.match(viewerPage,/<ProjectPanel\s+[^<]*thumbnailUrl=\{source\?\.thumbnailUrl\(\)\}/)
for (const [kindName, recommended] of [['virtual_shg',9],['virtual_her2',30],
  ['nuclei_segmentation',6],['fine_tissue',4],['lung_segmentation',9]]) {
 slots=[]
 const item={...kind,kind:kindName,target_mpp:.5,max_region_pixels:32000000,max_inference_pixels:8000000}
 const thumbnailUrl='/projects/p/slides/six/thumbnail?access_token=fixture'
 const panel=(extra={})=>walk(render({kinds:[item],defaultKind:kindName,thumbnailUrl,
   slide:{id:'six',width:6001,height:4503,mpp_x:.25,mpp_y:.25},...extra}),true)
 const field=(extra)=>panel(extra).find(e=>e.props['aria-label']==='整片分片数量')
 const launch=()=>panel().find(e=>e.type===ui.Button)
 assert.equal(field().props.value,recommended)
 assert.equal(field({result:{kind:kindName,summary:{partition_count:12}}}).props.value,12)
 const historical={result:{kind:kindName,summary:{overview:{},partition_count:2}}}
 assert.equal(field(historical).props.value,recommended)
 panel(historical).find(e=>e.type===ui.Button).props.onClick()
 assert.equal(submissions.at(-1).params.partition_mode,undefined)
 assert.equal(submissions.at(-1).params.partition_count,kindName==='virtual_shg'?recommended:undefined)
 assert.equal(field({pendingJob:{kind:kindName,state:'running',input:{params:{partition_count:4}}}}).props.disabled,true)
 field().props.onChange({target:{value:'0'}})
 assert.ok(launch().props.disabled)
 field().props.onChange({target:{value:'13'}})
 const beforePreview=submissions.length
 const image=()=>panel().find(e=>e.type==='image')
 assert.equal(image().props.href,thumbnailUrl)
 panel().find(e=>e.type==='details' && e.props.onToggle).props.onToggle({currentTarget:{open:true}})
 assert.equal(image().props.href,thumbnailUrl)
 assert.equal(panel().find(e=>e.type==='path').props.d.match(/M/g).length,12)
 field().props.onChange({target:{value:'1'}})
 assert.equal(panel().find(e=>e.type==='path').props.d,'')
 assert.equal(image().props.href,thumbnailUrl)
 image().props.onError()
 assert.equal(image(),undefined)
 panel().find(e=>e.type==='button' && e.props.children==='重试').props.onClick()
 assert.equal(image().props.href,thumbnailUrl)
 assert.equal(submissions.length,beforePreview)
 if (kindName==='virtual_shg') {
   const scale=()=>panel().find(e=>e.props['aria-label']==='输入与输出尺度')
   assert.equal(scale().props.value,4)
   launch().props.onClick()
   assert.equal(submissions.at(-1).params.shg_downsample,4)
   assert.equal(submissions.at(-1).params.partition_count,1)
   scale().props.onChange({target:{value:'2'}})
   assert.equal(field().props.value,'4')
   launch().props.onClick()
   assert.equal(submissions.at(-1).params.shg_downsample,2)
   const lung={width:87647,height:74788}
   const out=logic.shgOutput(lung,item,8)
   assert.equal(out.scale,32)
   assert.equal(out.fits,true)
   assert.equal(logic.shgOutput(lung,item,8,2).fits,false)
   assert.equal(out.preview.ds,32)
   assert.equal(out.preview.cols,2739)
   assert.equal(out.preview.rows,2338)
   assert.equal(out.preview.width,lung.width)
   assert.equal(logic.partitionLines(out.preview,8).match(/M/g).length,7)
   assert.equal(logic.shgOutput(lung,item,1628).bytes,37699595601)
   assert.equal(logic.shgOutput(lung,item,418).scale,2)
   assert.equal(logic.shgOutput(lung,item,110).scale,4)
 }
 field().props.onChange({target:{value:'13'}})
 launch().props.onClick()
 assert.equal(submissions.at(-1).params.shg_downsample,undefined)
 assert.equal(submissions.at(-1).params.partition_count,13)
 assert.equal(submissions.at(-1).params.partition_mode,undefined)
 assert.equal(submissions.at(-1).params.lung_adaptive,kindName==='lung_segmentation'?false:undefined)
 assert.ok(!panel().some(e=>e.props['aria-label']==='快速概览'||e.props.value==='quick'))
 panel().find(e=>e.props['aria-label']==='识别范围').props.onChange({target:{value:'rect'}})
 const roi=panel({roi:{x:5,y:6,width:50,height:60}})
 assert.ok(!roi.some(e=>e.props['aria-label']==='整片分片数量'))
 roi.find(e=>e.type===ui.Button).props.onClick()
 assert.ok(!('partition_count' in submissions.at(-1).params))
}

// Verify that the selected grid only travels with whole-slide lung jobs.
{
 slots=[]
 const tileKind={...kind,kind:'lung_segmentation'}
 const controls=(extra={})=>walk(render({kinds:[tileKind],defaultKind:tileKind.kind,...extra}),true)
 const edge=()=>controls().find(e=>e.props['aria-label']==='分片边长')
 const dynamic=()=>controls().find(e=>e.props.type==='checkbox')
 const start=()=>controls().find(e=>e.type===ui.Button)
 assert.equal(edge().props.value,2032)
 assert.equal(dynamic().props.checked,false)
 const count=submissions.length
 edge().props.onChange({target:{value:'513'}})
 assert.equal(start().props.disabled,true)
 start().props.onClick()
 assert.equal(submissions.length,count)
 edge().props.onChange({target:{value:'1024'}})
 dynamic().props.onChange({target:{checked:true}})
 start().props.onClick()
 assert.equal(submissions.at(-1).params.lung_tile_size,1024)
 assert.equal(submissions.at(-1).params.lung_adaptive,true)
 controls().find(e=>e.props['aria-label']==='识别范围').props.onChange({target:{value:'rect'}})
 const roi=controls({roi:{x:5,y:6,width:50,height:60}})
 assert.ok(!roi.some(e=>e.props['aria-label']==='分片边长'))
 roi.find(e=>e.type===ui.Button).props.onClick()
 assert.equal(submissions.at(-1).scope.type,'rect')
 assert.ok(!('lung_tile_size' in submissions.at(-1).params))
 assert.ok(!('lung_adaptive' in submissions.at(-1).params))
}

// Follow asynchronous requests through the actual viewer hook and panel.
// No inference is performed. Requests and timers are controlled by this fixture.
async function checkIndependentTasks(){
 slots=[]
 let pendingEffects=[],timers=new Set(),finished=[],navigated=[],cancelled=[],records=[],defer
 const fakeWindow={setTimeout:fn=>{timers.add(fn);return fn},clearTimeout:fn=>timers.delete(fn)}
 const stateHooks={...hooks,
  useRef:value=>hooks.useState(()=>({current:value}))[0],
  useMemo(factory,deps){
   const i=cursor++
   if(!slots[i]||deps.some((v,j)=>v!==slots[i].deps[j]))slots[i]={deps,value:factory()}
   return slots[i].value
  },
  useEffect(fn,deps){
   const i=cursor++,prev=slots[i]
   if(!prev||deps.some((v,j)=>v!==prev.deps[j]))pendingEffects.push(()=>{prev?.cleanup?.();slots[i]={deps,cleanup:fn()}})
  }
 }
 const api={post:async path=>{
  const id=path.split('/').at(-2)
  cancelled.push(id)
  return {...records.find(r=>r.id===id),state:'cancel_requested'}
 }}
 const {useModelJobs}=compile('viewer/useModelJobs.ts',{
  react:stateHooks,'../lib/api':{api,ApiError:Error},'../components/ui':{pushToast(){}},
  '../lib/taskNotifications':{refreshTaskNotifications(){}},'./analysisRequest':logic
 },{window:fakeWindow})
 const slide={projectId:'project',getActiveJob:async kind=>records.find(r=>r.kind===kind&&logic.isAnalysisBusy(r))||null,
  getJob:async id=>({...records.find(r=>r.id===id)}),
  createJob:async body=>{
   const job={id:String(records.length),kind:body.kind,state:'queued'}
   records.push(job)
   if(records.length===1)await new Promise(resolve=>{defer=resolve})
   return {...job}
  }}
 const kinds=types.DEFAULT_MODELS.map(m=>m.kind)
 assert.equal(kinds.length,5)
 function show(k,requested=null){
  cursor=0
  const value=useModelJobs(slide,k,true,requested,id=>navigated.push(id),id=>finished.push(id))
  pendingEffects.splice(0).forEach(run=>run())
  return value
 }
 async function visit(k,requested=null){
  show(k,requested)
  await new Promise(resolve=>setImmediate(resolve))
  return show(k,requested)
 }
 const first=await visit(kinds[0])
 const late=first.submit({kind:kinds[0]})
 await first.submit({kind:kinds[0]})
 assert.equal(records.length,1,'double click cannot submit twice')
 show(kinds[0])
 for(const kind of kinds.slice(1)){
  const ready=await visit(kind)
  assert.equal(ready.checking,false)
  assert.equal(ready.creating,false)
  assert.equal(ready.job,null)
  await ready.submit({kind})
  assert.equal(show(kind).job.kind,kind)
 }
 defer()
 await late
 assert.deepEqual(navigated,['1','2','3','4'],'late submission must not change tabs')
 assert.equal(show(kinds[4]).job.id,'4')
 records[0].state='running'
 const tissue=await visit(kinds[0])
 assert.equal(tissue.job.id,'0')
 await tissue.submit({kind:kinds[0]})
 assert.equal(records.length,5)
 await (await visit(kinds[1])).cancel()
 assert.deepEqual(cancelled,['1'])
 assert.equal((await visit(kinds[0])).job.state,'running')
 await visit(kinds[3])
 records[0].state='succeeded'
 const again=await visit(kinds[0])
 assert.deepEqual(finished,['0'],'recover a result completed on another tab')
 await again.submit({kind:kinds[0]})
 assert.equal(records.length,6)
 assert.equal(show(kinds[0]).job.id,'5')
 records[2].state='cancel_requested'
 records[2].lease_expired=true
 const stopping=await visit(kinds[2])
 assert.equal(logic.isAnalysisBusy(stopping.job),true)
 await stopping.submit({kind:kinds[2]})
 assert.equal(records.length,6)
 records[2].state='canceled'
 records[2].lease_expired=false
 const poll=[...timers][0]
 timers.delete(poll)
 await poll()
 const canceled=show(kinds[2])
 assert.equal(canceled.job.state,'canceled')
 assert.equal(logic.isAnalysisBusy(canceled.job),false)
 await canceled.submit({kind:kinds[2]})
 assert.equal(records.length,7)
 assert.equal((await visit(kinds[4])).job.id,'4')
 assert.equal(timers.size,1)
 // Launch four other models directly without replacing the open job.
 records.length=0
 slots=[]
 records.push({id:'0',kind:kinds[0],state:'running'})
 const open=await visit(kinds[0])
 const unchanged=navigated.length
 const launches=kinds.slice(1).map(kind=>open.submit({kind},true))
 await open.submit({kind:kinds[1]},true)
 await Promise.all(launches)
 assert.equal(records.length,5)
 const refreshed=show(kinds[0])
 assert.equal(refreshed.job.id,'0')
 assert.equal(refreshed.job.state,'running')
 for(const kind of kinds.slice(1)){
  assert.equal(refreshed.cardRun(kind).job.state,'queued')
  await refreshed.submit({kind},true)
 }
 assert.equal(navigated.length,unchanged)
 assert.equal(records.length,5,'do not requeue an active model')
 records.push({id:'exact',kind:kinds[0],state:'running'})
 assert.equal((await visit(kinds[0],'exact')).job.id,'exact','a notification overrides the cached job of the same kind')
 assert.equal((await visit(kinds[0],'0')).job.id,'0')
 records.at(-1).state='succeeded'
 const historical=await visit(kinds[0],'exact')
 assert.equal(historical.job.id,'exact')
 assert.equal(historical.job.state,'succeeded')
 assert.equal(finished.at(-1),'exact')
 await historical.submit({kind:kinds[0]})
 assert.equal(navigated.at(-1),'0','return to the active run instead of creating a duplicate')
 assert.equal(records.length,6)
 assert.equal((await visit(kinds[0],'missing')).job,null)
 assert.equal((await visit(kinds[0],'1')).job,null,'a different model cannot appear as the requested run')
 // Starting elsewhere after the visible tab's initial empty lookup must revive its polling.
 slots=[]
 timers.clear()
 records.length=0
 slide.getActiveJobs=async()=>records.filter(logic.isAnalysisBusy).map(row=>({...row}))
 const idle=await visit(kinds[0])
 assert.equal(idle.job,null)
 records.push({id:'external',kind:kinds[0],state:'running',total_units:10,done_units:9})
 const tick=[...timers][0]
 timers.delete(tick)
 await tick()
 const live=await visit(kinds[0])
 assert.equal(live.job.id,'external')
 assert.equal(live.cardRun(kinds[0]).job.id,'external')
 assert.equal(logic.analysisStatus({...live.job,done_units:10},kinds[0],null,false),'正在整理结果')
 assert.equal(logic.analysisStatus({...live.job,phase:'pyramid'},kinds[0],null,false),'正在生成图层')
 records.push({id:'previous',kind:kinds[0],state:'succeeded'})
 const pinned=await visit(kinds[0],'previous')
 assert.equal(pinned.job.id,'previous')
 assert.equal(pinned.cardRun(kinds[0]).job.id,'external','pinned history must not hide an active attempt')
 console.log('PASS: one slide, five independent tabs, quick launches, late replies, scoped cancellation, resume, retry and repeat')
}
checkIndependentTasks().catch(err=>{console.error(err);process.exitCode=1})
