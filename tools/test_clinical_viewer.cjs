// UI interaction fixtures only. This test does not evaluate a pathology model.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),modules=path.join(root,'apps/web/node_modules')
const ts=require(path.join(modules,'typescript')),React=require(path.join(modules,'react'))
function compile(file,imports={}){
 const scope={exports:{},require:n=>Object.hasOwn(imports,n)?imports[n]:require(path.join(modules,n))}
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'apps/web/src',file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,scope)
 return scope.exports
}
const i18n={t:v=>v,useI18n:()=>({locale:'zh'})},ui=compile('components/ui.tsx',{'../lib/i18n':i18n})
let slots=[],cursor=0
const hooks={...React,useEffect:()=>{},useState:initial=>{const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value}]}}
const logic=compile('viewer/analysisRequest.ts'),geometry=compile('viewer/overlayGeometry.ts')
const Panel=compile('viewer/ProjectPanel.tsx',{'react':hooks,'../components/ui':ui,'../lib/i18n':i18n,'./analysisRequest':logic,'./overlayGeometry':geometry}).default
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
assert.ok(all.some(row=>row.type===ui.Select&&row.props['aria-label']==='选择模型'),'all backend task types remain accessible')
visible.find(row=>row.type===ui.Select&&row.props['aria-label']==='模型版本').props.onChange({target:{value:'installed-1'}})
tree=render();walk(tree).find(row=>row.type===ui.Button).props.onClick()
assert.equal(submissions.length,1)
assert.equal(submissions[0].model_version_id,'installed-1');assert.equal(submissions[0].scope.type,'whole_slide')
assert.equal(submissions[0].device,'cuda');assert.equal(submissions[0].params.whole_slide_streaming,true)
kind.streaming_devices=['cpu','cuda']
walk(render()).find(row=>row.type===ui.Button).props.onClick()
assert.equal(submissions[1].device,'cuda')
const queued=walk(render({pendingJob:{id:'waiting',kind:kind.kind,state:'queued',requested_device:'cuda'},onCancelJob:()=>{}}))
assert.ok(queued.some(row=>row.props.children==='GPU 排队中'))
assert.ok(queued.some(row=>row.props.label?.includes?.('等待可用 GPU')))
assert.ok(queued.some(row=>row.type===ui.Button&&row.props.children==='取消当前任务'))
const busy=walk(render({pendingJob:{id:'busy',kind:kind.kind,state:'running',done_units:2,total_units:10},onCancelJob:()=>{}}))
assert.equal(busy.find(row=>row.type===ui.Button).props.disabled,true)
assert.ok(busy.some(row=>row.props.role==='progressbar'&&row.props['aria-valuenow']===20))
assert.ok(busy.some(row=>row.type===ui.Button&&row.props.children==='取消当前任务'))
const source=fs.readFileSync(path.join(root,'apps/web/src/viewer/RightPanel.tsx'),'utf8')
assert.match(source,/tab === 'layers' \|\| tab === 'stats'/,'legacy statistics navigation shares the result tab')
assert.match(source,/key: 'analysis', label: isProject \? '历史与导出' : '结果历史'/)
console.log('PASS: compact visible controls, advanced capability retention, explicit whole-slide/version submission, busy progress and cancellation')
