const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..'), ts = require(path.join(root, 'apps/web/node_modules/typescript'))
const compile = name => ts.transpileModule(fs.readFileSync(path.join(root, 'apps/web/src/viewer', name + '.ts'), 'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
const types = {exports:{}}; vm.runInNewContext(compile('types'), types)
const selection = {exports:{}}; vm.runInNewContext(compile('resultSelection'), selection)
let allowed = true, detailCalls = 0, posted = 0, subject = 'slide', submitted=[]
const whole = {job_id:'whole',kind:'virtual_shg',summary:{scope:{type:'whole_slide'}}}
const roi = {job_id:'roi',kind:'virtual_shg',summary:{scope:{type:'rectangle'}}}
const api = {
  async get(url,query) {
    if(url==='/lifecycle/portal-models'){assert.equal(query.environment,'portal_demo');return {items:[{kind:'virtual_shg',current:{version:'reviewed-version'},versions:[]}]}}
    if (url === '/projects/project/kinds') { if (!allowed) throw new Error('access denied'); return {project_id:'project',items:[{kind:'virtual_shg',supports_roi:true}]} }
    if (url === '/portal/demo/slides/slide') { detailCalls++; return {slide:{id:'slide',width:100,height:200},results:[whole,roi]} }
    if (url === '/projects/project/jobs/job') return {id:'job',slide_id:subject,state:'succeeded'}
    if (url === '/projects/project/jobs') { assert.equal(query.active_only,true);assert.equal(query.slide_id,'slide');assert.equal(query.kind,'virtual_shg');return {items:[{id:'job',slide_id:subject,kind:'virtual_shg',state:'running'}]} }
    throw new Error('unexpected GET '+url)
  },
  async post(url, body) {
    if (url === '/portal/demo/slides/slide/statistics') return {items:[{job_id:body.job_ids[0]}]}
    assert.equal(url,'/projects/project/slides/slide/jobs'); assert.equal(body.kind,'virtual_shg');assert.equal(body.params.model_environment,'portal_demo');submitted.push(body); posted++; return {id:'job',slide_id:'slide',state:'queued'} }
}
api.artifact=api.get
const apiFetch = (url, options) => {
  if (options.method === 'POST') return api.post(url, options.body)
  assert.equal(options.cache, 'no-store')
  assert.ok(options.signal instanceof AbortSignal)
  return api.get(url, options.query)
}
const sourceModule = {exports:{}, AbortSignal, require(name) {
  return name === '../lib/api' ? {api, apiFetch} : name === './types' ? types.exports : name === './resultSelection' ? selection.exports : assert.fail(name)
}}
vm.runInNewContext(compile('sources'), sourceModule)
;(async () => {
  const s = sourceModule.exports.createDemoSource('slide','roi')
  assert.equal((await s.getResults())[0].job_id,'roi')
  assert.equal((await s.getSlide()).width,100); assert.equal(detailCalls,1)
  assert.equal((await s.getResultHistory()).length,2)
  for (const key of ['projectId','getKinds','createJob','getActiveJob','getJob','exportJob','createAnnotation','interpret']) {
    assert.equal(key in s,false,'public source cannot expose '+key)
  }
  assert.equal((await s.statistics({job_ids:['roi']})).items[0].job_id,'roi')
  s.invalidate(); assert.equal((await s.getResults())[0].job_id,'roi'); assert.equal(detailCalls,2)
  s.selectResult(null); assert.equal((await s.getResults())[0].job_id,'whole')
  assert.equal(posted,0)
  const project = sourceModule.exports.createProjectSource('project','slide',null,'portal_demo')
  assert.equal((await project.getKinds())[0].current_model.version,'reviewed-version'); assert.equal(project.projectId,'project')
  assert.equal((await project.createJob({kind:'virtual_shg',model_version_id:'published-test-version',scope:{type:'whole_slide'}})).id,'job'); assert.equal(posted,1)
  assert.equal(submitted[0].model_version_id,'published-test-version');assert.equal(submitted[0].scope.type,'whole_slide')
  assert.equal(submitted[0].reuse_existing,true,'quick actions should reuse published results')
  assert.equal((await project.getJob('job')).id,'job')
  assert.equal((await project.getActiveJob('virtual_shg')).id,'job');assert.equal(posted,1,'recovering a task must never submit another task')
  subject='another-slide'; await assert.rejects(project.getJob('job'),/不属于当前切片/)
  assert.equal(await project.getActiveJob('virtual_shg'),null)
  allowed=false; await assert.rejects(project.getKinds(),/access denied/)
  assert.equal(posted,1)
  await project.createJob({kind:'virtual_shg',scope:{type:'whole_slide'},reuse_existing:false})
  assert.equal(submitted[1].reuse_existing,false,'an explicit rerun must bypass reuse')
  console.log('PASS: read-only preset history and statistics, authenticated project jobs, permissions and slide isolation')
})().catch(error => { console.error(error); process.exitCode=1 })
