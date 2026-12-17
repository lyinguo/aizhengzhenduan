const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),modules=path.join(root,'apps/web/node_modules')
const ts=require(path.join(modules,'typescript')),React=require(path.join(modules,'react'))
const {renderToStaticMarkup}=require(path.join(modules,'react-dom/server'))
const {StaticRouter}=require(path.join(modules,'react-router-dom/server'))
function compile(file,imports){
 const scope={exports:{},require:n=>Object.prototype.hasOwnProperty.call(imports,n)?imports[n]:require(path.join(modules,n))}
 const source=ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText
 vm.runInNewContext(source,scope);return scope.exports
}
const i18n={t:v=>v,useI18n:()=>({locale:'zh'})}
const ui=compile('apps/web/src/components/ui.tsx',{'../lib/i18n':i18n})
const logic=compile('apps/web/src/viewer/analysisRequest.ts',{})
const geometry=compile('apps/web/src/viewer/overlayGeometry.ts',{})
const Panel=compile('apps/web/src/viewer/ProjectPanel.tsx',{'../lib/clinicalPresentation':compile('apps/web/src/lib/clinicalPresentation.ts',{}),'../components/ui':ui,'../lib/i18n':i18n,'./analysisRequest':logic,'./overlayGeometry':geometry}).default
function page(kind,slide,extra={}){
 return renderToStaticMarkup(React.createElement(StaticRouter,{location:'/'},React.createElement(Panel,{
 kinds:[kind],defaultKind:kind.kind,slide,roi:null,creating:false,pendingJob:null,result:null,
 exporting:false,canExport:false,onCreateJob:()=>assert.fail('Choosing a model must not submit a task'),onExportJob:()=>{},onViewResult:()=>{},...extra
 })))
}
const shg={kind:'virtual_shg',label:'SHG engineering fixture',supports_roi:true,max_region_pixels:32000000,model_environment:'portal_demo',model_versions:[]}
const streamShg={...shg,supports_whole_slide_streaming:true,streaming_devices:['cuda']}
const wideSlide={id:'odd-pyramid',width:87647,height:74788}
const scaledPlan={downsample:32,width:2739,height:2338,chunks:4,inference_mode:'shg-direct-v1'}
const inProgress=page(streamShg,wideSlide,{pendingJob:{id:'active',kind:shg.kind,state:'running',phase:'compute',
  input:{params:{partition_count:8,shg_downsample:32},streaming_plan:scaledPlan}}})
const hiddenScale = /输入与输出尺度|整片输出|下采样|降采样|原尺度|修改片数会自动调整尺度|改选下采样/
assert.doesNotMatch(inProgress,hiddenScale)
assert.match(inProgress,/aria-label="整片分片数量"[^>]*value="8"/)
assert.match(inProgress,/8 片 · 每片整图推理一次/)
assert.doesNotMatch(inProgress,/原尺度分批识别/)
const historical=page(streamShg,wideSlide,{pendingJob:{id:'legacy',kind:shg.kind,state:'waiting_resources',
  input:{params:{partition_count:8},streaming_plan:{downsample:1,chunks:1628}}}})
assert.doesNotMatch(historical,hiddenScale)
assert.match(historical,/旧任务沿用滑窗识别/)
const scaledResult={kind:shg.kind,summary:{partition_count:8,streaming:scaledPlan},
  overlay:{...scaledPlan,type:'rgb',origin_x:0,origin_y:0}}
assert.equal(geometry.stainCoverage(scaledResult,wideSlide).fraction,1)
assert.equal(geometry.overlayDisplayWidth(scaledResult.overlay,wideSlide),2739*32)
const exportText=page(streamShg,wideSlide,{exportOnly:true,result:scaledResult})
assert.match(exportText,/TIFF 覆盖全片，分辨率低于原图/)
assert.doesNotMatch(exportText,hiddenScale)
for (const task of ['virtual_shg','virtual_her2']) {
  const plan={...scaledPlan,inference_mode:task==='virtual_shg'?'shg-direct-v1':'her2-direct-v1'}
  const saved=page({...streamShg,kind:task},wideSlide,{result:{...scaledResult,kind:task,summary:{
    partition_count:8,streaming:plan,model:{forward_calls:8}}}})
  assert.doesNotMatch(saved,hiddenScale)
  assert.match(saved,/实际推理 8 次/)
}
assert.doesNotMatch(exportText,/所有原分辨率预测像素/)
const small=page(shg,{id:'small',width:3000,height:2000})
const range=small.match(/<select[^>]*aria-label="识别范围"[^>]*>([\s\S]*?)<\/select>/)[1]
assert.match(range,/<option[^>]*value="whole_slide"[^>]*selected/)
assert.ok(!small.includes('请先在组织上框选 ROI'))
const start=[...small.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].find(b=>b[2].replace(/<[^>]*>/g,'')==='开始整片识别')
assert.ok(start);assert.doesNotMatch(start[1],/\sdisabled(?:=|\s|$)/)
assert.doesNotMatch(small,/\/console\/(catalog|training|releases)|如何切换自己训练的模型/)
const large=page(shg,{id:'actual-shape-fixture',width:95615,height:74462},{showManagement:true})
assert.match(large,/整张切片超过当前模型单次处理上限/)
assert.match(large,/整片暂不可运行/)
assert.match(large,/<select[^>]*aria-label="模型版本"[^>]*disabled/)
assert.doesNotMatch(large,/\/console\/(catalog|training|releases)|如何切换自己训练的模型|微调版本目前只支持门户预览/)
const fine={...shg,kind:'fine_tissue',model_versions:[{model_version_id:'fixture-v1',model_name:'Fixture model',version:'v1',weights_sha256:'f'.repeat(64)}],current_model:{model_version_id:'fixture-v1',model_name:'Fixture model',version:'v1'}}
const trained=page(fine,{id:'small',width:1024,height:1024})
const versionSelect=trained.match(/<select[^>]*aria-label="模型版本"[^>]*>([\s\S]*?)<\/select>/)
assert.ok(versionSelect && versionSelect[0].split('>')[0].includes('disabled'))
assert.equal(versionSelect[1].match(/<option/g).length,1,'current version must not be listed twice')
assert.match(versionSelect[1],/value="fixture-v1"/)
assert.doesNotMatch(trained,/刷新可用版本|更多设置与模型信息|所选权重|本次范围/)
const installed=page({...fine,model_versions:[{...fine.model_versions[0],origin:'installed'}]},{id:'small',width:1024,height:1024},{showManagement:true})
assert.doesNotMatch(installed,/如何切换自己训练的模型|无需先训练|当前仅有一个可用于切片识别|本类模型与训练能力|评估通过后上架/)
assert.match(installed,/aria-label="模型版本"/)
assert.doesNotMatch(installed,/刷新可用版本/)
assert.doesNotMatch(installed,/暂无已上架训练版本/)
const streamed=page({...fine,supports_whole_slide_streaming:true},{id:'large',width:95615,height:74462})
assert.match(streamed,/整片分片数量/)
assert.doesNotMatch(streamed,/整片暂不可运行/)
assert.doesNotMatch(streamed,/自动识别整张切片的所有图块/)
assert.doesNotMatch(streamed,/输出完整 TIFF/)
const exported=page(shg,{id:'small',width:768,height:768},{exportOnly:true,canExport:true,result:{kind:'virtual_shg',summary:{streaming:{coverage:1}}}})
assert.match(exported,/导出完整整片结果（TIFF）/)
assert.doesNotMatch(exported,/导出分析结果（ZIP）/)
const waiting=page({...shg,supports_whole_slide_streaming:true},{id:'large',width:95615,height:74462},{
 pendingJob:{id:'waiting-job',kind:'virtual_shg',state:'waiting_resources',storage_status:{free_bytes:136*1024**3,requested_bytes:87*1024**3,reserved_remaining_bytes:100*1024**3,safety_reserve_bytes:10*1024**3,shortfall_bytes:61*1024**3,blocking_jobs:[]}},onCancelJob:()=>{},
})
assert.match(waiting,/等待磁盘空间/)
assert.match(waiting,/136\.0 GiB/)
assert.match(waiting,/87\.0 GiB/)
assert.match(waiting,/空间满足后自动开始/)
assert.match(waiting,/其他任务正在预留/)
const diskPage = shortage => page({...shg,supports_whole_slide_streaming:true},{id:'large',width:95615,height:74462},{
 pendingJob:{id:'old-job',kind:'virtual_shg',state:'waiting_resources',storage_status:{free_bytes:66.1*1024**3,requested_bytes:65.8*1024**3,reserved_remaining_bytes:0,safety_reserve_bytes:10*1024**3,shortfall_bytes:shortage,blocking_jobs:[]}},
})
const low=diskPage(9.7*1024**3)
assert.match(low,/56\.1 GiB/)
assert.match(low,/9\.7 GiB/)
assert.match(low,/请释放空间或扩容/)
assert.doesNotMatch(low,/其他任务正在预留|当前空间被后台任务预留|此模型在后台处理|等待空间，不会重复提交/)
assert.match(diskPage(1),/0\.1 GiB/)
assert.match(diskPage(0),/空间已满足/)
const cancel=[...waiting.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].find(b=>b[2].replace(/<[^>]*>/g,'')==='取消当前任务')
assert.ok(cancel);assert.doesNotMatch(cancel[1],/\sdisabled(?:=|\s|$)/)
const blocked=[...waiting.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].find(b=>b[2].replace(/<[^>]*>/g,'')==='等待磁盘空间')
assert.ok(blocked && /disabled/.test(blocked[1]))
assert.doesNotMatch(waiting,/任务处理中/)
const recovering=page(shg,{id:'small',width:768,height:768},{checkingJob:true})
assert.match(recovering,/正在查找运行中的任务/)
assert.match(recovering,/正在查询任务/)
assert.match(small,/尚未开始识别/)
const pair={...fine,model_versions:[...fine.model_versions,{...fine.model_versions[0],model_version_id:'fixture-v2',version:'v2',origin:'published'}]}
const requested=page(pair,{id:'small',width:512,height:512},{requestedVersion:'fixture-v2'})
assert.match(requested,/<option[^>]*value="fixture-v2"[^>]*selected/)
const foreign=page(pair,{id:'small',width:512,height:512},{requestedVersion:'another-task-version'})
assert.doesNotMatch(foreign,/<option[^>]*value="fixture-v2"[^>]*selected/)
assert.doesNotMatch(foreign,/<option[^>]*value="fixture-v1"[^>]*selected/)
assert.match(foreign,/<option[^>]*value="unavailable"[^>]*selected/)
assert.match(foreign,/所选版本不可用，请重新选择/)
console.log('PASS: real React controls render whole-image defaults, truthful size blocks, persistent model versions and category-specific publication links')

const lungWSI=page({kind:'lung_segmentation',label:'肺腺癌区域分割',max_region_pixels:16000000,
 supports_whole_slide_streaming:true,streaming_devices:['cuda'],supports_roi:true},
 {id:'large-lung',width:101184,height:74432})
assert.match(lungWSI,/原精度/)
assert.doesNotMatch(lungWSI,/整张切片超过当前模型单次处理上限|整片暂不可运行/)

assert.match(lungWSI,/推荐边长 2032 px/)
assert.match(lungWSI,/50 × 37 = 1,850 块/)
assert.doesNotMatch(small,/分片边长/)
const lungShape={width:101184,height:74432}
const tumor={...fine,kind:'tumor_heatmap',scope_note:'TCGACancerMaps',available_devices:['cuda']}
const full={kind:tumor.kind,model_version_id:'fixture-v1',summary:{direct_inputs:{mode:'direct-input-v1'},scope:{type:'whole_slide'},model:{training_data:{demo_only:true}}}}
const compact=page(tumor,{id:'whole',width:848,height:560},{result:full,onUseSavedRegion:()=>{}})
assert.match(compact,/整片结果已保存/)
assert.match(compact,/覆盖全片 100%/)
assert.match(compact,/演示权重/)
assert.match(compact,/查看结果/)
assert.match(compact,/重新识别/)
assert.doesNotMatch(compact,/TCGACancerMaps|沿用上次范围|更多设置|刷新可用版本|本次范围|474,880|100\.0000|优先复用/)
const switched=page(tumor,{id:'whole',width:848,height:560},{result:{...full,model_version_id:'other'}})
assert.match(switched,/开始整片识别/)
assert.match(switched,/其他版本的历史结果/)
assert.equal(logic.lungGrid(lungShape,1024,true).count,7227)
assert.equal(logic.lungGrid(lungShape,1024,true).scale,2)
assert.equal(logic.lungGrid(lungShape,2032,true).scale,4)
assert.equal(logic.lungGrid(lungShape,2032,false).scale,1)
assert.equal(logic.lungGrid({width:530,height:250},undefined,true).recommended,544)
assert.equal(logic.lungGrid({width:530,height:250},undefined,true).scale,1)
for(const bad of [0,511,521,3073,512.5,NaN]) assert.equal(logic.lungGrid(lungShape,bad,true),null)

for(const n of [4096,4097,10296,65536]){
 const g=logic.directGrid({width:46336,height:44288},n,false)
 const lines=logic.partitionLines(g,n).match(/M/g)
 assert.ok(lines.length>0)
 if(n>4096)assert.ok(lines.length<=400)
}
assert.equal(logic.directRecommendation(46336,44288,224,65536),40986)
assert.ok(logic.directRecommendation(46336,44288,224,1000)<=1000)
const tissueGrid=logic.classifierGrid(lungShape,64)
assert.deepEqual([tissueGrid.cols,tissueGrid.rows,tissueGrid.recommended],[1581,1163,1850])
for(const n of [1,7,100,1850,2001])assert.equal((logic.partitionLines(tissueGrid,n).match(/M/g)||[]).length,n-1)
for(const key of ['tissue_semantic','tumor_heatmap']){
 const item={...fine,kind:key,model_versions:[{...fine.model_versions[0],patch_size_level0:64}]}
 const html=page(item,{id:'whole',...lungShape})
 assert.match(html,/aria-label="整片分片数量"[^>]*value="37742"/)
 assert.match(html,/使用推荐值 · 37,742 片/)
 assert.doesNotMatch(html,/动态特征下采样/)
}
