const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),modules=path.join(root,'apps/web/node_modules')
const ts=require(path.join(modules,'typescript')),React=require(path.join(modules,'react'))
const {renderToStaticMarkup}=require(path.join(modules,'react-dom/server'))
const {StaticRouter}=require(path.join(modules,'react-router-dom/server'))
function compile(file,imports={}) {
 const scope={exports:{},require:n=>Object.prototype.hasOwnProperty.call(imports,n)?imports[n]:require(path.join(modules,n))}
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'apps/web/src',file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,scope)
 return scope.exports
}
const geometry=compile('viewer/overlayGeometry.ts'),selection=compile('viewer/modelSelection.ts',{'./types':compile('viewer/types.ts')})
const {savedResultCoverage,savedResultLabel,resultClipBounds,showSavedResult}=geometry
const slide={id:'public-shape',width:95615,height:74462}
// The actual saved run's geometry and label counts, without source image/patient data.
const result={job_id:'saved-fine-roi',kind:'fine_tissue',summary:{region:{x:46838,y:35420,width:722,height:721},scope:{type:'rectangle'},grid:{width:2,height:2}},overlay:{type:'classes',width:2,height:2,downsample:443,origin_x:46838,origin_y:35420,default_opacity:.55,legend:[]}}
const original=JSON.stringify(result),coverage=savedResultCoverage(result,slide)
assert.equal((coverage.fraction*100).toFixed(4),'0.0073')
assert.equal(coverage.partial,true);assert.equal(savedResultLabel(result,slide),'局部结果已保存')
assert.equal(JSON.stringify(resultClipBounds(result,slide,null)),JSON.stringify(result.summary.region))
const clipped=resultClipBounds(result,slide,{x:47000,y:35500,width:1000,height:1000})
assert.deepEqual(JSON.parse(JSON.stringify(clipped)),{x:47000,y:35500,width:560,height:641})
const outside=resultClipBounds(result,slide,{x:0,y:0,width:100,height:100})
assert.equal(outside.width,0);assert.equal(outside.height,0)
assert.equal(savedResultCoverage({...result,summary:{}},slide),null) // Grid extent is not confirmed coverage.
assert.equal(savedResultLabel({...result,summary:{}},slide),'结果已保存（范围未确认）')
const full={...result,summary:{scope:{type:'whole_slide'}}}
assert.equal(savedResultLabel(full,slide),'整片结果已保存')
assert.equal(savedResultLabel({...full,summary:{...full.summary,overview:{mode:'overview-v1'}}},slide),'整片概览（旧版）')
assert.equal(savedResultCoverage({...result,summary:{region:{x:Infinity,y:0,width:4,height:4}}},slide),null)
const calls=[]
const controls={roi:null,stopPlayback:()=>calls.push('stop'),stopDrawing:()=>calls.push('end-draw'),resetFilters:opacity=>calls.push(['filters',opacity]),showOverlay:()=>calls.push('overlay'),fitRect:r=>calls.push(['fit',r])}
assert.equal(showSavedResult(result,slide,controls),true)
assert.equal(JSON.stringify(calls),JSON.stringify(['stop','end-draw',['filters',55],'overlay',['fit',result.summary.region]]))
assert.equal(JSON.stringify(result),original)
calls.length=0;assert.equal(showSavedResult(null,slide,controls),false);assert.equal(calls.length,0)
// Focus the selected box even when only part (or none) of it has saved predictions.
const roi=Object.freeze({x:47000,y:35500,width:1000,height:1000})
for(const saved of [full,{...full,kind:'nuclei_segmentation'},result,{...result,summary:{region:{x:0,y:0,width:80,height:80}}}]){
 calls.length=0
 assert.equal(showSavedResult(saved,slide,{...controls,roi}),true)
 assert.deepEqual(calls,['stop','end-draw',['filters',55],'overlay',['fit',roi]])
}
assert.equal(JSON.stringify(result),original)
// An already visible full stain must still respond to each explicit click.
const stainSlide={width:6001,height:4503}
const stain={kind:'virtual_shg',job_id:'shg',overlay:{...stainSlide,type:'rgb',default_opacity:1}}
for(let click=0;click<2;click++){
 calls.length=0
 assert.equal(showSavedResult(stain,stainSlide,controls),true)
 assert.deepEqual(JSON.parse(JSON.stringify(calls)),['stop','end-draw',['filters',100],'overlay',['fit',{x:0,y:0,...stainSlide}]])
}
const i18n={t:v=>v,useI18n:()=>({locale:'zh'})}
const Tabs=compile('viewer/ModelTabs.tsx',{'../lib/clinicalPresentation':compile('lib/clinicalPresentation.ts'),'../lib/i18n':i18n,'./modelSelection':selection,'./overlayGeometry':geometry}).default
const catalog=compile('viewer/types.ts').ANALYSIS_MODELS
const markup=renderToStaticMarkup(React.createElement(Tabs,{models:catalog,activeKey:'fine',results:[result],slide,source:null,onSelect:()=>assert.fail('Rendering a saved result must not navigate or run inference')}))
assert.doesNotMatch(markup,/局部结果已保存|九类结直肠组织分类/,'a specialist result cannot impersonate the base model')
assert.match(markup,/组织分析/);assert.equal(markup.match(/role="tab"/g).length,5)
const ui=compile('components/ui.tsx',{'../lib/i18n':i18n})
const Panel=compile('viewer/ProjectPanel.tsx',{'../lib/clinicalPresentation':compile('lib/clinicalPresentation.ts',{}),'../components/ui':ui,'../lib/i18n':i18n,'./analysisRequest':compile('viewer/analysisRequest.ts'),'./overlayGeometry':geometry}).default
const panel=renderToStaticMarkup(React.createElement(StaticRouter,{location:'/'},React.createElement(Panel,{kinds:[{kind:'fine_tissue',label:'Nine-class classification',max_region_pixels:16000000,supports_roi:true}],defaultKind:'fine_tissue',slide,roi:null,result,creating:false,pendingJob:null,exporting:false,canExport:true,onCreateJob:()=>assert.fail('No automatic inference'),onExportJob:()=>{},onUseSavedRegion:()=>{}})))
assert.match(panel,/局部结果已保存/);assert.doesNotMatch(panel,/722 × 721/);assert.match(panel,/0\.0073/)
assert.match(panel,/沿用上次范围/)
assert.match(panel,/历史局部结果/)
assert.match(panel,/下次识别范围/)
assert.doesNotMatch(panel,/查看已保存结果（定位并叠加）|框选识别区域|重新框选区域/)
const Toolbar=compile('viewer/Toolbar.tsx',{
 '../lib/i18n':i18n,'./viewportStore':{useViewportInfo:()=>null},'./format':compile('viewer/format.ts')
}).default
const toolbar=renderToStaticMarkup(React.createElement(Toolbar,{viewMode:'overlay',hasRoi:true,fullscreen:false}))
const pinned=renderToStaticMarkup(React.createElement(Toolbar,{viewMode:'overlay',hasRoi:false,fullscreen:false,onExitPartial:()=>{},onToggleAnnotations:()=>{}}))
assert.match(pinned,/退出局部结果/)
assert.match(pinned,/显示标注/)
assert.doesNotMatch(pinned,/删除选区/)
assert.doesNotMatch(toolbar,/适应窗口|更多工具|<details/)
for (const name of ['复位到全片视野（R / 0）','使用指南','全屏查看','框选 ROI（Esc 退出）']) {
 assert.equal(toolbar.split('aria-label="'+name+'"').length-1,1,name)
}
const viewer=fs.readFileSync(path.join(root,'apps/web/src/pages/portal/ViewerPage.tsx'),'utf8')
assert.equal(viewer.split('查看已保存结果（定位并叠加）').length-1,1,'keep one locator beside the saved result')
console.log('PASS: saved partial/full/unknown coverage, explicit view action, class-grid clipping and real React result labels')
