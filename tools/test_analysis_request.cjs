const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..'), ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const moduleScope = {exports:{}}
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'apps/web/src/viewer/analysisRequest.ts'), 'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,moduleScope)
const {analysisRegion, analysisIssue, analysisBody, analysisStatus, isAnalysisBusy, savedAnalysisRegion} = moduleScope.exports
const slide={width:87647,height:74788,mpp_x:.2527,mpp_y:.2527}
const nuclei={kind:'nuclei_segmentation',target_mpp:.5,max_inference_pixels:8000000,max_region_pixels:32000000,supports_whole_slide_streaming:true}
const large={width:129479,height:70141,mpp_x:.2527,mpp_y:.2527}
const region=analysisRegion('whole_slide',null,large)
assert.equal(analysisIssue(nuclei,region,large,'whole_slide'),null)
assert.match(analysisIssue(nuclei,region,large,'rect'),/上限/)
assert.equal(analysisIssue({...nuclei,supports_roi_streaming:true},region,large,'rect'),null)
assert.equal(analysisIssue({...nuclei,supports_roi_streaming:true},null,large,'rect').includes('ROI'),true)
assert.match(analysisIssue({...nuclei,supports_whole_slide_streaming:false},region,large,'whole_slide'),/上限/)
const shg={kind:'virtual_shg',max_region_pixels:16000000}
assert.equal(analysisRegion('rect',null,slide),null)
assert.match(analysisIssue(shg,null,slide),/ROI/)
const roi={x:100.2,y:200.8,width:2499.2,height:2499.2}
const r=analysisRegion('rect',roi,slide)
assert.equal(JSON.stringify(r),JSON.stringify({x:100,y:200,width:2500,height:2500}))
assert.equal(analysisIssue(shg,r,slide),null) // > old 4MP threshold, no cropping
assert.match(analysisIssue(shg,analysisRegion('whole_slide',null,slide),slide),/上限/)
// A normal image and an image over the old 4MP UI cutoff need no ROI.
for(const image of [{width:768,height:768},{width:3000,height:2000},{width:4000,height:4000}]){
  const whole=analysisRegion('whole_slide',null,image)
  assert.equal(whole.width*whole.height,image.width*image.height)
  assert.equal(analysisIssue(shg,whole,image,'whole_slide'),null)
  assert.equal(analysisBody('virtual_shg','whole_slide',whole).scope.type,'whole_slide')
  assert.equal(analysisBody('virtual_shg','whole_slide',whole).device,'cuda')
}
assert.match(analysisIssue(shg,analysisRegion('whole_slide',null,slide),slide,'whole_slide'),/整张切片.*未启动任务/)
assert.match(analysisIssue(shg,{x:0,y:0,width:4001,height:4000},slide,'rect'),/选区超过/)
assert.equal(analysisIssue({...shg,supports_roi_streaming:true},{x:11,y:2,width:6001,height:5501},slide,'rect'),null)
const body=analysisBody('virtual_shg','rect',r)
assert.equal(body.device,'cuda')
assert.equal(body.scope.geometry.max_x,2600); assert.equal(body.scope.geometry.max_y,2700)
assert.equal(body.scope.geometry.min_x,100); assert.equal(body.scope.geometry.min_y,200)
assert.equal(analysisRegion('rect',{x:-2,y:-3,width:10,height:10},slide).width,8)
assert.match(analysisIssue(shg,{x:1,y:2,width:NaN,height:2},slide),/无效/)
assert.match(analysisIssue({...shg,target_mpp:.5,max_inference_pixels:1000},r,slide),/尺度/)
assert.equal(analysisIssue({...shg,target_mpp:.5,max_inference_pixels:2000000},r,slide),null)
assert.equal(analysisStatus(null,'virtual_shg',null,false),'尚未开始识别')
assert.equal(analysisStatus({kind:'nuclei_segmentation',state:'queued',requested_device:'cuda',memory_wait:{}},'nuclei_segmentation',null,false),'等待主机内存')
assert.equal(analysisStatus({kind:'virtual_shg',state:'running'},'virtual_shg',null,false),'识别中')
assert.equal(analysisStatus({kind:'virtual_her2',state:'succeeded'},'virtual_shg',null,false),'尚未开始识别')
assert.equal(analysisStatus({kind:'virtual_shg',state:'failed'},'virtual_shg',null,false),'识别失败')
assert.ok(isAnalysisBusy({state:'queued'})); assert.ok(isAnalysisBusy({state:'cancel_requested'})); assert.ok(!isAnalysisBusy({state:'failed'}))
assert.ok(isAnalysisBusy({state:'waiting_resources'}))
assert.equal(analysisStatus({kind:'virtual_shg',state:'waiting_resources'},'virtual_shg',null,false),'等待磁盘空间')
assert.equal(savedAnalysisRegion({summary:{scope:body.scope}},slide).width,2500)
assert.equal(savedAnalysisRegion({summary:{scope:{type:'whole_slide'}}},slide).width,slide.width)
assert.equal(savedAnalysisRegion({summary:{}},slide),null) // don't invent full-slide coverage
console.log('PASS: exact ROI submission, large-region validation, model-scale bounds, task states and truthful saved coverage')
