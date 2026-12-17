// In-memory navigation, not a pathology accuracy test.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const assert = require('node:assert/strict')
const web = path.resolve(__dirname, '../apps/web')
const ts = require(path.join(web, 'node_modules/typescript'))
let now = 1, downloads = 0, errors = 0
const events = {}
const window = {addEventListener: (type, callback) => { events[type] = callback }}
function compile(file, imports = {}, globals = {}) {
  const scope = {exports:{}, window, Date:{now:()=>now}, require:name=>imports[name], ...globals}
  const source = fs.readFileSync(path.join(web,'src',file+'.ts'),'utf8').replace('import.meta.env.VITE_API_BASE','undefined')
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022}
  }).outputText, scope)
  return scope.exports
}
const cache = compile('lib/pageCache')
const {api} = compile('lib/api', {'./pageCache':cache}, {FormData, Blob, ArrayBuffer, URLSearchParams,
  fetch: async url => Response.json({url, version:++downloads})})
class Image {
  set src(url) {
    this.naturalWidth = this.naturalHeight = 256
    downloads++
    queueMicrotask(() => { if (errors) { errors--; this.onerror() } else this.onload() })
  }
}
class TileSource { constructor(props) { Object.assign(this, props) } }
const tiles = compile('viewer/tileSources', {openseadragon:{default:{TileSource}}, '../lib/pageCache':cache}, {Image})
const slide = {width:512,height:512,levels:{zmax:9,tile_size:254,overlap:1}}
const source = {tileUrl:(z,x,y)=>'/slide/'+[z,x,y].join('/'),overlayUrl:(...args)=>JSON.stringify(args)}
const base = () => tiles.createBaseTileSource(source,slide)
const overlay = (job,classes,range) => tiles.createOverlayTileSource(source,job,{},classes,range)
function read(layer) {
  return new Promise((resolve,reject) => layer.downloadTileStart({src:layer.getTileUrl(8,0,1),
    userData:{},finish:(img,request,error)=> error ? reject(new Error(error)) : resolve(img)}))
}
async function test() {
  const [first, second] = await Promise.all([api.get('/portal'),api.get('/portal')])
  assert.equal(first,second)
  assert.equal(downloads,1)
  assert.equal(api.snapshot('/portal'),first)
  assert.notEqual(await api.get('/portal'),first,'revalidate snapshots on return')
  const list='/lifecycle/training?compact=true'
  const [runs,duplicate]=await Promise.all([api.trainingRead(list),api.trainingRead(list)])
  assert.equal(runs,duplicate)
  assert.equal(api.trainingSnapshot(list),runs)
  assert.notEqual(await api.trainingRead(list),runs,'refresh training progress')
  api.invalidateTraining()
  assert.equal(api.trainingSnapshot(list),undefined)
  for (const path of ['/notifications/jobs','/projects/p/jobs','/projects/p/kinds','/projects/p/slides/s/annotations']) {
    assert.notEqual((await api.get(path)).version,(await api.get(path)).version)
  }
  const artifact='/projects/p/jobs/a/vector'
  const vector=await api.artifact(artifact)
  assert.equal(await api.artifact(artifact),vector)
  assert.notEqual(await api.artifact('/projects/p/jobs/b/vector'),vector)
  const start=downloads
  const [a,b]=await Promise.all([read(base()),read(base())])
  assert.equal(a,b)
  assert.equal(a,await read(base()))
  assert.equal(downloads-start,1,'deduplicate concurrent and reopened tiles')
  const firstLayer=await read(overlay('a',['tumor'],null))
  assert.equal(firstLayer,await read(overlay('a',['tumor'],null)))
  assert.notEqual(firstLayer,await read(overlay('b',['tumor'],null)))
  assert.notEqual(firstLayer,await read(overlay('a',['stroma'],null)))
  assert.notEqual(firstLayer,await read(overlay('a',['tumor'],[0,50])))
  const cancelled={src:'shared',userData:{},finish:()=>assert.fail('aborted consumer')}
  const layer=base()
  layer.downloadTileStart(cancelled)
  layer.downloadTileAbort(cancelled)
  await new Promise(resolve=>layer.downloadTileStart({src:'shared',userData:{},finish:resolve}))
  now+=301000
  assert.equal(api.snapshot('/portal'),undefined)
  errors=1
  await assert.rejects(read(base()),/Tile unavailable/)
  assert.notEqual(a,await read(base()),'expired and failed tiles must refetch')
  let resolveOld
  const old=cache.resultCache.load('late',()=>new Promise(resolve=>{resolveOld=resolve}),()=>1)
  events['lamina-auth-changed']()
  resolveOld('old-user')
  await old
  assert.equal(cache.resultCache.peek('late'),undefined,'old session cannot refill cache')
  const before=await read(base())
  events.storage({key:'lamina_token'})
  assert.notEqual(before,await read(base()))
  const load=key=>cache.thumbnailCache.load(key,async()=>key,()=>3*1024*1024)
  await load('1');await load('2');await load('1');await load('3')
  assert.equal(cache.thumbnailCache.peek('2'),undefined,'evict least recently used')
  assert.equal(cache.thumbnailCache.peek('1'),'1')
  const client = compile('lib/api', {'./pageCache':cache}, {
    FormData,Blob,ArrayBuffer,URLSearchParams,localStorage:{getItem:()=>'test-user'},
    fetch:async url=>Response.json({url,items:[++downloads]})}).api
  const versionsUrl='/lifecycle/version-history?compact=true'
  const fresh=await client.get(versionsUrl)
  assert.equal(client.recent(versionsUrl),fresh)
  assert.notEqual(await client.get(versionsUrl),fresh,'visits must revalidate')
  const stats='/projects/a/slides/s/statistics'
  const body={job_ids:['job'],scope:{type:'whole_slide'}}
  const result=await client.post(stats,body)
  assert.equal(await client.post(stats,body),result)
  assert.notEqual(await client.post(stats,{...body,scope:{type:'roi'}}),result)
  await client.post('/lifecycle/evaluations',{})
  assert.equal(client.recent(versionsUrl),undefined)
  events.pagehide()
  assert.notEqual(await client.post(stats,body),result)
  assert.equal(cache.thumbnailCache.peek('1'),undefined)
  console.log('PASS: portal revalidation, fresh jobs, viewer reuse, filters, errors, logout races, eviction')
}
test().catch(e=>{console.error(e);process.exitCode=1})
