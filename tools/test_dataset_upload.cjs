const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),modules=path.join(root,'apps/web/node_modules'),ts=require(path.join(modules,'typescript')),React=require(path.join(modules,'react'))
const {renderToStaticMarkup}=require(path.join(modules,'react-dom/server'))
function compile(file,imports={}){
 const scope={exports:{},URLSearchParams,require:name=>Object.hasOwn(imports,name)?imports[name]:require(path.join(modules,name))}
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,scope)
 return scope.exports
}
const helper=compile('apps/web/src/lib/datasetInput.ts')
assert.equal(JSON.stringify(helper.parseDatasetLabels(' 脂肪\n肿瘤，间质 ')),JSON.stringify(['脂肪','肿瘤','间质']))
assert.equal(JSON.stringify(helper.parseDatasetLabels('[0,1,2]')),JSON.stringify(['0','1','2']))
assert.equal(helper.parseDatasetLabels('[{"key":"a","name":"Class A"}]')[0].name,'Class A')
for(const bad of ['a\na','[{}]','[""]','["'+ 'x'.repeat(65)+'"]'])assert.throws(()=>helper.parseDatasetLabels(bad))
const link=new URL(helper.datasetTrainingLink('fine_tissue','revision id','model id'),'http://example.test')
assert.equal(link.pathname,'/console/training');assert.equal(link.searchParams.get('dataset_revision_id'),'revision id');assert.equal(link.searchParams.get('model_id'),'model id')
assert.match(helper.datasetValidationMessage('GROUP_SPLIT_LEAKAGE'),/同一来源/)
const i18n={t:x=>x,useI18n:()=>({locale:'zh'})},ui=compile('apps/web/src/components/ui.tsx',{'../lib/i18n':i18n})
const Upload=compile('apps/web/src/components/console/DatasetImageUpload.tsx',{'../../lib/api':{api:{post:()=>assert.fail('Rendering must not upload')}},'../../lib/i18n':i18n,'../ui':ui,'../../lib/datasetInput':helper}).default
const html=renderToStaticMarkup(React.createElement(Upload,{datasetId:'engineering',labels:['a','b'],disabled:false,onUploaded:async()=>{},onBusyChange:()=>{}}))
assert.match(html,/type="file"[^>]*multiple/);assert.match(html,/来源分组（患者或切片编号）/);assert.match(html,/上传数据划分/)
assert.match(html,/512 MiB/);assert.match(html,/<button[^>]*disabled[^>]*>[\s\S]*上传所选图片/)
assert.match(html,/value="a"/);assert.match(html,/value="test"/)
console.log('PASS: custom labels, duplicate validation, immutable training links and actual React multi-image upload controls with source groups')
