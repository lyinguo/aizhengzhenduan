const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),modules=path.join(root,'apps/web/node_modules'),ts=require(path.join(modules,'typescript')),React=require(path.join(modules,'react'))
const {renderToStaticMarkup}=require(path.join(modules,'react-dom/server'))
function compile(file,imports={}){
 const scope={exports:{},URLSearchParams,require:name=>Object.hasOwn(imports,name)?imports[name]:require(path.join(modules,name))}
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,scope)
 return scope.exports
}
const helper=compile('apps/web/src/lib/datasetInput.ts')
const datasetPreview=compile('apps/web/src/lib/datasetPreview.ts',{'./datasetInput':helper})
const {previewEntries}=datasetPreview
const preview=previewEntries('tumor_heatmap',['input/train/tumor/a.PNG','input/train/other/b.jpg','input/test/tumor/c.tif'])
assert.equal(preview.labels.join(','),'other,tumor')
assert.equal(preview.counts.get('tumor').join(','),'1,0,1')
assert.equal(preview.counts.get('other').join(','),'1,0,0')
assert.throws(()=>previewEntries('tissue_semantic',['train/only.png']))
assert.throws(()=>previewEntries('tissue_semantic',['train/ tumor/b.png']))
assert.equal(previewEntries('nuclei_segmentation',['train/images/001.png']).labels,undefined)
const spec={kind:'tissue_semantic',version:'V2',data_type:'image',classes:['tumor','stroma'],samples:[{split:'train',label:'stroma'}]}
const readSpec=data=>previewEntries('tissue_semantic',[],JSON.stringify({...spec,...data}))
assert.equal(readSpec({}).labels.join(','),'tumor,stroma')
assert.equal(readSpec({}).version,'V2')
assert.equal(readSpec({}).dataType,'image')
assert.equal(readSpec({}).counts.get('stroma').join(','),'1,0,0')
assert.throws(()=>readSpec({kind:'tumor_heatmap'}))
assert.throws(()=>readSpec({classes:['tumor']}),/stroma.*classes/)
assert.throws(()=>readSpec({samples:[{image:'path/001.png',split:'train'}]}),/001.png.*label/)
assert.throws(()=>previewEntries('tissue_semantic',['train/abc.jpg']),/abc.jpg.*类别标注/)
assert.equal(readSpec({classes:undefined,samples:[{split:'train',label:'上皮'},{split:'val',label:'间质'}]}).labels.join(','),'上皮,间质')
assert.throws(()=>readSpec({data_type:'invalid'}))
const draftInput={name:'Test',kind:'tissue_semantic',task:'classification',labels:'a\nb'}
const checkDraft=fields=>helper.validateDatasetDraft({...draftInput,...fields})
assert.equal(Object.keys(checkDraft({}).issues).length,0)
assert.equal(checkDraft({labels:'',deferLabels:true}).issues.labels,undefined)
for(const key of ['name','labels']) assert.ok(checkDraft({[key]:'  '}).issues[key])
const existing=[{name:' test ',id:'first',state:'ready',kind:'tissue_semantic'}]
assert.match(checkDraft({datasets:existing}).issues.name,/已存在/)
assert.equal(helper.datasetNameError('Test',existing,'tissue_semantic','first'),'')
assert.equal(checkDraft({datasets:existing,kind:'tumor_heatmap'}).issues.name,undefined)
assert.equal(checkDraft({datasets:existing,kind:'fine_tissue'}).issues.name,undefined)
const both=[...existing,{...existing[0],id:'second',kind:'tumor_heatmap'}]
assert.match(helper.datasetNameError('Test',both,'tumor_heatmap'),/已存在/)
assert.equal(helper.datasetNameError('Test',both,'tumor_heatmap','second'),'')
assert.equal(helper.datasetNameError('Test',[{...existing[0],kind:'virtual_shg'}],'virtual_her2'),'')
for(const [state,word] of [['deleted','回收站'],['archived','归档']])
 assert.ok(helper.datasetNameError('TEST',[{...existing[0],state}],'tissue_semantic').includes(word))
for(const labels of ['[]','a\na','[bad','，']) assert.ok(checkDraft({labels}).issues.labels)
for(const task of ['segmentation','instance']) assert.ok(checkDraft({task,labels:''}).issues.labels)
assert.ok(checkDraft({kind:'tumor_heatmap'}).issues.labels)
assert.ok(!checkDraft({kind:'tumor_heatmap',labels:'normal\ntumor'}).issues.labels)
const pair=checkDraft({kind:'virtual_her2',task:'paired_image',labels:''})
assert.equal(pair.schema.length,0)
assert.equal(Object.keys(pair.issues).length,0)
assert.equal(JSON.stringify(helper.parseDatasetLabels(' 脂肪\n肿瘤，间质 ')),JSON.stringify(['脂肪','肿瘤','间质']))
assert.equal(JSON.stringify(helper.parseDatasetLabels('[0,1,2]')),JSON.stringify(['0','1','2']))
assert.equal(helper.parseDatasetLabels('[{"key":"a","name":"Class A"}]')[0].name,'Class A')
for(const bad of ['a\na','[{}]','[""]','["'+ 'x'.repeat(65)+'"]'])assert.throws(()=>helper.parseDatasetLabels(bad))
const link=new URL(helper.datasetTrainingLink('fine_tissue','revision id','model id'),'http://example.test')
assert.equal(link.pathname,'/console/training');assert.equal(link.searchParams.get('dataset_revision_id'),'revision id');assert.equal(link.searchParams.get('model_id'),'model id')
assert.match(helper.datasetValidationMessage('GROUP_SPLIT_LEAKAGE'),/同一来源/)
const i18n={t:x=>x,useI18n:()=>({locale:'zh'})},ui=compile('apps/web/src/components/ui.tsx',{'../lib/i18n':i18n})
const uploader=compile('apps/web/src/lib/datasetUpload.ts',{'./api':{},'./datasetInput':helper})
for(const [kind,task,key] of [['tissue_semantic','classification','label'],['tumor_heatmap','classification','label'],['nuclei_segmentation','instance','annotation'],['virtual_her2','paired_image','paired_image'],['virtual_shg','paired_image','paired_image']]){
 const manifest=uploader.packageTemplate({kind,task_type:task,label_schema:['negative','tumor'],source_info:{source:'test',license:'test',draft_version:'trial-v1'},data_type:'patch'})
 assert.equal(manifest.version,'trial-v1')
 assert.equal(manifest.schema_version,2)
 assert.equal(new Set(manifest.samples.map(x=>x.id)).size,manifest.samples.length)
 assert.ok(manifest.samples.every(x=>x[key]&&x.group_id&&x.image))
 assert.equal(new Set(manifest.samples.map(x=>x.split)).size,3)
}
const display=compile('apps/web/src/lib/clinicalPresentation.ts')
const deps={'../../lib/datasetPreview':datasetPreview,'../../lib/clinicalPresentation':display,'../../lib/api':{},'../../lib/i18n':i18n,'../ui':ui,'../../lib/datasetUpload':uploader}
const files=compile('apps/web/src/components/console/DatasetFiles.tsx',deps)
for(const kind of ['tissue_semantic','tumor_heatmap','virtual_her2','virtual_shg','nuclei_segmentation','lung_segmentation']){
 const form=renderToStaticMarkup(React.createElement(files.DatasetFiles,{kind,classes:[],files:[],dataType:'patch'}))
 assert.equal(form.split('https://qupath.github.io/').length,2)
 assert.match(form,/href="https:\/\/qupath\.github\.io\/" target="_blank" rel="noopener noreferrer"/)
 assert.equal(form.includes('GeoJSON'),kind==='nuclei_segmentation')
 if(kind!=='lung_segmentation'){
  assert.match(form,/下载示例 ZIP/)
  assert.match(form,/qupath\.readthedocs\.io\/en\/stable\/docs\/starting\/annotating\.html/)
 }
}
const labelPanel=renderToStaticMarkup(React.createElement(files.PackageFeedback,{info:preview,inspecting:false}))
assert.match(labelPanel,/验证集.*缺少类别.*tumor、other/)
assert.doesNotMatch(labelPanel,/adipose|necrosis/)
const batch=compile('apps/web/src/components/console/DatasetBatch.tsx',{...deps,'./DatasetFiles':files})
const {BatchProgress}=batch
assert.match(renderToStaticMarkup(React.createElement(BatchProgress,{progress:46})),/46%/)
assert.match(renderToStaticMarkup(React.createElement(BatchProgress,{progress:100})),/正在校验/)
const Upload=compile('apps/web/src/components/console/DatasetImageUpload.tsx',{'../../lib/datasetUpload':uploader,'./DatasetBatch':{BatchProgress},'../../lib/api':{api:{post:()=>assert.fail('Rendering must not upload')}},'../../lib/i18n':i18n,'../ui':ui,'../../lib/datasetInput':helper}).default
const html=renderToStaticMarkup(React.createElement(Upload,{datasetId:'engineering',labels:['a','b'],disabled:false,onUploaded:async()=>{},onBusyChange:()=>{}}))
assert.match(html,/type="file"[^>]*multiple/);assert.match(html,/来源分组（患者或切片编号）/);assert.match(html,/上传数据划分/)
assert.match(html,/512 MiB/);assert.match(html,/<button[^>]*disabled[^>]*>[\s\S]*上传所选图片/)
assert.match(html,/value="a"/);assert.match(html,/value="test"/)
console.log('PASS: custom labels, duplicate validation, immutable training links and actual React multi-image upload controls with source groups')

// UI fixtures exercise empty legacy drafts and saved versions without issuing writes.
const {StaticRouter}=require(path.join(modules,'react-router-dom/server'))
let row, slot, panel
const hooks={...React,useState:value=>{
 const n=slot++
 return [n===0?row:n===4?panel:value,()=>{}]
}}
const page=compile('apps/web/src/pages/console/DatasetWorkspace.tsx',{
 '../../components/console/DatasetSplit':compile('apps/web/src/components/console/DatasetSplit.tsx',{'../../lib/api':{},'../../lib/i18n':i18n,'../ui':ui}),
 react:hooks,'../../lib/api':{},'../../lib/i18n':i18n,'../../components/ui':ui,'../../lib/datasetUpload':uploader,
 '../../lib/datasetInput':helper,'../../components/console/DatasetBatch':batch,
 '../../components/console/DatasetImageUpload':{default:Upload},'../../lib/clinicalPresentation':display,'../../lib/lifecycleState':compile('apps/web/src/lib/lifecycleState.ts'),
 '../../components/console/data-format':{formatDateTime:()=>''}
})
function show(data,tab=''){
 row=data;slot=0;panel=tab
 return renderToStaticMarkup(React.createElement(StaticRouter,{},React.createElement(page.default,{datasetId:data.id})))
}
const draft={id:'empty',state:'ready',item_count:0,kind:'tissue_semantic',name:'示例',task_type:'classification',data_type:'patch',
 source_info:{synthetic:true},label_schema:[],revisions:[],validation:{},storage_path:'internal/path'}
const empty=show(draft)
assert.match(empty,/待上传/)
assert.match(empty,/上传所选图片/)
assert.match(empty,/new=1/)
assert.doesNotMatch(empty,/internal\/path|暂无匹配|归档数据集|技术信息|校验通过|使用此版本训练/)
assert.equal(page.datasetState({...draft,item_count:4}),'待校验')
assert.equal(page.datasetState({...draft,item_count:4,validation_state:'invalid'}),'需修正')
const ready={...draft,item_count:6,validation:{state:'ready',splits:{train:2,val:2,test:2}},
 revisions:[{id:'frozen',version:'v1',validation:{samples:6},training_models:['classifier']}]}
assert.match(show(ready),/dataset_revision_id=frozen&amp;model_id=classifier/)
assert.match(show(ready,'versions'),/使用此版本训练/)
assert.doesNotMatch(show({...ready,state:'archived'}),/配置训练|添加样本|重新划分/)
assert.match(show(draft,'settings'),/归档数据集/)
assert.match(show(draft,'settings'),/服务器存储目录.*internal\/path/)
assert.doesNotMatch(show(draft,'settings'),/许可证或授权说明|name="license"/)
console.log('PASS: empty, invalid, trainable and archived dataset views, training handoff and separate management actions')
