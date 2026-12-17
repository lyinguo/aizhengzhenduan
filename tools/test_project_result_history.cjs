const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..'), ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const compile = name => ts.transpileModule(fs.readFileSync(path.join(root, 'apps/web/src/viewer', name+'.ts'), 'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
const types = {exports:{}}; vm.runInNewContext(compile('types'), types)
let listCalls=0, detailCalls=[], unavailable=false
const jobs = Array.from({length:106}, (_,i)=>({id:'job-'+i,slide_id:'slide',kind:'virtual_shg',state:'succeeded',created_at:String(200-i),input:{roi:{type:'rect',geometry:{min_x:i,min_y:0,max_x:i+1,max_y:1}}}}))
jobs.splice(1,0,{id:'cells',slide_id:'slide',kind:'nuclei_segmentation',state:'succeeded'})
const api={async get(url, query){
  if(url==='/projects/p/jobs'){listCalls++;assert.equal(query.slide_id,'slide'); assert.equal(query.state,'succeeded');return {items:jobs.slice(query.offset,query.offset+query.limit),total:jobs.length}}
  if(url.endsWith('/result')) {const id=url.split('/').at(-2);detailCalls.push(id);if(unavailable&&id==='job-105')throw Error('not ready');return {job_id:id,kind:jobs.find(j=>j.id===id)?.kind||'virtual_shg',summary:{run:id},overlay:null}}
  if(url.endsWith('/foreign'))return {id:'foreign',slide_id:'another-slide'}
  throw Error(url)
}}
api.artifact=api.get
const source={exports:{},AbortSignal,require:name=>name==='../lib/api'?{api,apiFetch:(url,options)=>api.get(url,options.query)}:name==='./types'?types.exports:{}}
vm.runInNewContext(compile('sources'),source)
;(async()=>{
  const s=source.exports.createProjectSource('p','slide','job-105')
  const [results,history]=await Promise.all([s.getResults(),s.getResultHistory()])
  assert.equal(listCalls,2);assert.equal(history.length,107)
  assert.equal(results.find(x=>x.kind==='virtual_shg').job_id,'job-105')
  assert.equal(results.find(x=>x.kind==='nuclei_segmentation').job_id,'cells')
  assert.equal(history.find(x=>x.job_id==='job-105').summary.scope.geometry.min_x,105)
  assert.equal(detailCalls.length,2,'history loads lightweight metadata, not every artifact')
  s.selectResult(null);assert.ok(!(await s.getResults()).some(x=>x.kind==='virtual_shg'),'ROI-only history must not become the whole-slide default')
  s.selectResult('foreign');assert.ok(!(await s.getResults()).some(x=>x.kind==='virtual_shg'))
  await assert.rejects(s.getJob('foreign'),/不属于/)
  s.selectResult('job-105');unavailable=true;await assert.rejects(s.getResults(),/not ready/)
  s.invalidate();await s.getResultHistory();assert.equal(listCalls,4)
  jobs.unshift({id:'fine-whole-new',slide_id:'slide',kind:'fine_tissue',state:'succeeded',input:{scope:{type:'whole_slide'}}},{id:'fine-roi-old',slide_id:'slide',kind:'fine_tissue',state:'succeeded',input:{scope:{type:'rect'}}})
  s.invalidate();s.selectResult(null)
  assert.equal((await s.getResults()).find(x=>x.kind==='fine_tissue').job_id,'fine-whole-new','completed whole-slide result replaces the previous default ROI without manual tile management')
  s.selectResult('fine-roi-old');assert.equal((await s.getResults()).find(x=>x.kind==='fine_tissue').job_id,'fine-roi-old','explicit history remains accessible')
  for(const kind of ['nuclei_segmentation','virtual_shg','virtual_her2','tissue_semantic','tumor_heatmap','fine_tissue','lung_segmentation']){
    const row={slide_id:'slide',kind,state:'succeeded'}
    const scope={type:'rect',geometry:{min_x:1533,min_y:1129,max_x:3520,max_y:2827}}
    jobs.unshift({...row,id:kind+'-crop',input:{scope,roi:{...scope,type:'rectangle'}}},
      {...row,id:kind+'-whole',input:{scope:{type:'whole_slide'},roi:null}})
    const viewer=source.exports.createProjectSource('p','slide')
    const current=async()=> (await viewer.getResults()).find(x=>x.kind===kind)
    assert.equal((await current()).job_id,kind+'-whole')
    viewer.selectResult(kind+'-crop')
    assert.equal((await current()).summary.scope.geometry.min_x,1533)
    viewer.selectResult(null)
    assert.equal((await current()).job_id,kind+'-whole')
  }
  const tissue=(id,params={},scope={type:'whole_slide'})=>({id,kind:'tissue_semantic',slide_id:'slide',state:'succeeded',input:{scope,params}})
  jobs.unshift(tissue('local',{}, {type:'rect'}),tissue('overview',{partition_mode:'overview-v1'}),
    {...tissue('old-plan'),input:{streaming_plan:{mode:'overview-v1'}}},
    {...tissue('old-algorithm'),algorithm_version:'tissue_semantic@overview-v1'},
    tissue('demo',{model_environment:'portal_demo'}),tissue('complete'),tissue('reused'))
  const workbench=source.exports.createProjectSource('p','slide')
  const show=async (id,expected,source=workbench)=>{
    source.selectResult(id)
    const selected=(await source.getResults()).find(x=>x.kind==='tissue_semantic')
    assert.equal(selected.job_id,expected)
  }
  await show(null,'complete')
  await show('local','local')
  await show(null,'complete')
  await show('overview','overview')
  await show(null,'complete')
  assert.equal((await workbench.getResultHistory()).find(x=>x.job_id==='overview').summary.overview,true)
  await show('reused','reused')
  workbench.invalidate()
  await show(null,'reused')
  await show('local','local')
  await show(null,'reused')
  await show(null,'demo',source.exports.createProjectSource('p','slide',null,'portal_demo'))
  jobs.unshift(tissue('next'))
  workbench.invalidate()
  await show(null,'next')
  console.log('PASS: paginated history, scope, environment, retired overviews, reused whole results, newer jobs and failed selection')
})().catch(e=>{console.error(e);process.exitCode=1})
