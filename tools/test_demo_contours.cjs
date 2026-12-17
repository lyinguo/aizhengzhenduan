const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm'), assert=require('node:assert/strict')
const web=path.resolve(__dirname,'../apps/web')
const ts=require(path.join(web,'node_modules/typescript'))
const calls=[]
const original={types:[{key:'cell'}],instances:[{id:7,score:0.23456,type:'cell',
  centroid:[10.05,14.091],points:[[8.123,15.07],[18.102,14.101],[8.123,15.07]],area_um2:null}]}
const packed={format:'nuclei-delta-v1',meta:{types:original.types},
  columns:{id:[7],score:[0.23456],type:['cell'],area_um2:[null]},
  centers:[10050,14091],offsets:[[-1927,979,8052,10,-1927,979]]}
const scope={exports:{},require:n=>n==='../lib/api'?{api:{artifact:async p=>{calls.push(p);return original}}}:{},
  fetch:async path=>{calls.push(path);return {ok:true,json:async()=>path==='/demo-static/contours.json'?{source:'compact',packed}:path==='compact'?packed:path==='original'?original:{}}}}
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(web,'src/viewer/sources.ts'),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,scope)
const {createDemoSource,unpackNuclei}=scope.exports
const plain=x=>JSON.parse(JSON.stringify(x))
assert.deepEqual(plain(unpackNuclei(packed)),original)
assert.throws(()=>unpackNuclei({...packed,centers:[]}))
assert.throws(()=>unpackNuclei({...packed,offsets:[[1]]}))
async function check(){
  const demo=createDemoSource('slide',null,{vectors:{a:'original',b:'original',c:'original'},compact_vectors:{a:'compact',b:'bad'}})
  const both=await Promise.all([demo.getVector('a'),demo.getVector('a')])
  assert.equal(both[0],both[1])
  assert.deepEqual(plain(both[0]),original)
  await demo.getVector('a')
  assert.deepEqual(calls,['compact'])
  assert.equal(await demo.getVector('b'),original)
  assert.equal(await demo.getVector('c'),original)
  assert.deepEqual(calls,['compact','bad','original','original'])
  for (const url of ['compact','bad']) {
    const source=createDemoSource('slide',null,{vectors:{a:'original'},compact_vectors:{a:url},first_contours:url})
    assert.deepEqual(plain(await source.getVector('a')),original)
  }
  assert.deepEqual(calls.slice(4),['/demo-static/contours.json','/demo-static/contours.json','bad','original'])
  demo.invalidate()
  await demo.getVector('a')
  assert.equal(calls.at(-1),'/portal/demo/jobs/a/vector')
  if(process.argv[2]){
    const actual=JSON.parse(fs.readFileSync(process.argv[2],'utf8'))
    const encoded=JSON.parse(fs.readFileSync(process.argv[3],'utf8'))
    assert.deepEqual(plain(unpackNuclei(encoded)),actual)
    console.log('Exact round trip for',actual.instances.length,'published contours')
  }
  console.log('PASS static demo, cache, fallback and invalidation')
}
check().catch(e=>{ console.error(e.message.slice(0,240));process.exitCode=1 })
