/** Real public API -> production data adapter -> React component smoke. No browser automation. */
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),modules=path.join(root,'apps/web/node_modules')
const ts=require(path.join(modules,'typescript')),React=require(path.join(modules,'react'))
const {renderToStaticMarkup}=require(path.join(modules,'react-dom/server'))
const origin=process.env.LAMINA_VERIFY_URL||'http://127.0.0.1:18080'
const apiBase=origin.replace(/\/$/,'')+'/api/v1'
const slideId=process.env.LAMINA_VERIFY_SLIDE_ID||'db4ad7c1-3814-58c7-abef-9f3d4dea4d33'
const expected=process.env.LAMINA_VERIFY_JOB_ID
function compile(file,imports={}) {
 const scope={exports:{},require:n=>Object.prototype.hasOwnProperty.call(imports,n)?imports[n]:require(path.join(modules,n))}
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'apps/web/src',file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,scope)
 return scope.exports
}
function apiUrl(p,query={}){const u=new URL(apiBase+p);for(const [k,v] of Object.entries(query))if(v!==undefined)u.searchParams.set(k,String(v));return u.href}
const api={async get(p,query){const r=await fetch(apiUrl(p,query));assert.equal(r.status,200,`Public read failed: ${p}`);return r.json()}}
const types=compile('viewer/types.ts'),selection=compile('viewer/resultSelection.ts')
const sources=compile('viewer/sources.ts',{'../lib/api':{api:{...api,artifact:api.get},apiUrl,withToken:u=>u},'./types':types,'./resultSelection':selection})
const geometry=compile('viewer/overlayGeometry.ts'),modelsHelper=compile('viewer/modelSelection.ts',{'./types':types})
const i18n={t:v=>v,useI18n:()=>({locale:'zh'})}
const Tabs=compile('viewer/ModelTabs.tsx',{'../lib/i18n':i18n,'./modelSelection':modelsHelper,'./overlayGeometry':geometry}).default
;(async()=>{
 const source=sources.createDemoSource(slideId)
 const [slide,models,results,history]=await Promise.all([source.getSlide(),source.getModels(),source.getResults(),source.getResultHistory()])
 const result=results.find(r=>r.kind==='fine_tissue');assert.ok(result)
 if(expected)assert.equal(result.job_id,expected)
 assert.equal(result.summary.scope.type,'whole_slide')
 const coverage=geometry.savedResultCoverage(result,slide)
 assert.equal(coverage.fraction,1);assert.equal(coverage.partial,false)
 assert.equal(result.summary.valid_cells,result.summary.grid.width*result.summary.grid.height)
 assert.equal(result.summary.analyzed_source_pixels,slide.width*slide.height)
 const active=modelsHelper.resolveModel(models,'fine');assert.equal(active.kind,'fine_tissue')
 const markup=renderToStaticMarkup(React.createElement(Tabs,{models,activeKey:active.key,results,source,slide,onSelect:()=>assert.fail('Rendering must not submit inference')}))
 assert.match(markup,/整片结果已保存/)
 const preview=source.overlayUrl(result.job_id,Math.min(result.overlay.max_level,7),0,0,[])
 assert.ok(markup.includes(preview.replace(/&/g,'&amp;')))
 const r=await fetch(preview);assert.equal(r.status,200)
 const png=Buffer.from(await r.arrayBuffer());assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
 const old=history.find(h=>h.kind==='fine_tissue'&&h.summary?.scope?.type!=='whole_slide')
 if(old){source.selectResult(old.job_id);assert.equal((await source.getResults()).find(x=>x.kind==='fine_tissue').job_id,old.job_id);source.selectResult(null);assert.equal((await source.getResults()).find(x=>x.kind==='fine_tissue').job_id,result.job_id)}
 console.log(JSON.stringify({status:'passed',validation:'real public API, production source adapter and real React model cards; no native browser click',job_id:result.job_id,scope:result.summary.scope,coverage:coverage.fraction,source_size:[slide.width,slide.height],grid:result.summary.grid,patches:result.summary.valid_cells,preview_status:r.status,preview_size:[png.readUInt32BE(16),png.readUInt32BE(20)],old_roi_history_preserved:Boolean(old)}))
})().catch(e=>{console.error(e);process.exitCode=1})
