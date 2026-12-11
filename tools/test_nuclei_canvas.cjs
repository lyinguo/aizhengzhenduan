const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..'), ts = require(path.join(root, 'apps/web/node_modules/typescript'))
let parsed = 0, groupsBuilt = 0
class NativePath {
  constructor(d) { this.parts = d ? [d] : []; d ? parsed++ : groupsBuilt++ }
  addPath(p) { this.parts.push(...p.parts) }
}
const modules = {}
function mod(name) {
  if (modules[name]) return modules[name]
  const s = {exports:{}, Path2D:NativePath, performance:{now:()=>1}, require:n=>mod(n.replace('./',''))}
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'apps/web/src/viewer',name+'.ts'),'utf8'),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,s)
  return modules[name]=s.exports
}
const {createNucleiPainter,bindNucleiCanvas}=mod('nucleiCanvas')
const cell=(type,x,score=1)=>({type,score,points:[[x,20],[x+10,20],[x+10,30],[x,30]]})
const vector={types:[{key:'blue',color:'#0000ff'},{key:'red',color:'#ff0000'}],instances:[cell('blue',100),cell('red',500),cell('blue',900)]}
const operations=[], ctx={
  save(){operations.push(['save'])},restore(){operations.push(['restore'])},
  setTransform(...v){operations.push(['transform',...v])},beginPath(){},rect(...v){operations.push(['rect',...v])},clip(){operations.push(['clip'])},
  fill(p){operations.push(['fill',this.fillStyle,this.globalAlpha,p.parts.join('')])},
  stroke(p){operations.push(['stroke',this.strokeStyle,this.globalAlpha,this.lineWidth,p.parts.join('')])}
}
let frame={bounds:{x:0,y:0,width:1000,height:500},cssWidth:800,pixelWidth:1600,pixelHeight:800}
let options={classes:['blue','red'],roi:null,compare:false,split:50}
const painter=createNucleiPainter(vector)
assert.equal(parsed,3)
let r=painter.paint(ctx,frame,options)
assert.equal(r.count,3);assert.equal(r.truncated,false);assert.equal(r.types.blue,2)
assert.ok(operations.find(op=>op[0]==='fill'&&op[1]==='#0000ff'&&op[2]===.16&&op[3].includes('M100,20L110,20')))
assert.ok(operations.find(op=>op[0]==='stroke'&&op[2]===1&&op[3]===1.375)) // 1.1 CSS px at 2x DPR
const cachedGroups=groupsBuilt
// Same visible cells reuse native paths even while camera matrices change.
for(let i=0;i<120;i++) painter.paint(ctx,{...frame,bounds:{x:-i,y:-i,width:1000+i*2,height:500+i*2}},options)
assert.equal(parsed,3);assert.equal(groupsBuilt,cachedGroups)
Object.defineProperty(vector.instances[0],'points',{get(){throw Error('Contours must not be read during zoom')}})
operations.length=0
r=painter.paint(ctx,frame,{...options,classes:['blue'],roi:{x:95,y:15,width:30,height:25},compare:true,split:25})
assert.equal(r.count,1)
assert.equal(JSON.stringify(operations.filter(x=>x[0]==='rect')),JSON.stringify([['rect',400,0,1200,800],['rect',95,15,30,25]]))
assert.ok(operations.find(op=>op[0]==='transform'&&op[1]===1.6))
assert.equal(painter.paint(ctx,frame,{...options,roi:{x:2000,y:0,width:50,height:50}}).count,0)
assert.equal(painter.paint(ctx,{...frame,cssWidth:0},options),null)
assert.equal(painter.paint(ctx,frame,{...options,classes:[]}).count,0)
const many={types:vector.types,instances:Array.from({length:5000},(_,i)=>cell('blue',i,i/5000))}
const manyPainter=createNucleiPainter(many)
const full={...frame,bounds:{x:0,y:0,width:6000,height:100}}
assert.equal(manyPainter.paint(ctx,full,options).count,3000)
assert.equal(manyPainter.paint(ctx,full,options).truncated,true)
assert.equal(manyPainter.paint(ctx,full,{...options,roi:{x:0,y:15,width:20,height:20}}).count,21)
assert.equal(many.instances.length,5000)

const handlers=new Map(), attrs=new Map(), changes=[]
let redraws=0
const canvas={width:1600,height:800,getContext:kind=>{assert.equal(kind,'2d');return ctx},setAttribute:(k,v)=>attrs.set(k,v),removeAttribute:k=>attrs.delete(k)}
const viewer={drawer:{canvas},viewport:{getBounds:current=>{assert.equal(current,true);return frame.bounds},getContainerSize:()=>({x:800,y:400})},
  addHandler:(name,handler)=>handlers.set(name,handler),removeHandler:(name,handler)=>{assert.equal(handlers.get(name),handler);handlers.delete(name)},forceRedraw:()=>redraws++}
const bound=bindNucleiCanvas(viewer,painter,()=>options,value=>changes.push(value))
assert.equal(handlers.size,1);assert.ok(handlers.has('update-viewport'));assert.equal(redraws,1)
for(let i=0;i<120;i++){
  frame={...frame,bounds:{x:i/10,y:0,width:1000-i,height:500-i/2}}
  operations.length=0;operations.push(['base-frame',i])
  handlers.get('update-viewport')()
  assert.equal(operations[0][0],'base-frame');assert.equal(operations[1][0],'save')
  assert.equal(attrs.get('data-nuclei-camera'),`${frame.bounds.x} 0 ${frame.bounds.width} ${frame.bounds.height}`)
  assert.equal(attrs.get('data-nuclei-renderer'),'same-canvas-v2')
}
assert.equal(changes.length,1) // no React state writes on every frame
options={...options,classes:['red']};handlers.get('update-viewport')()
assert.equal(JSON.parse(attrs.get('data-nuclei-types')).red,1)
bound.dispose();assert.equal(handlers.size,0);assert.equal(attrs.size,0);assert.equal(redraws,2)
console.log('PASS: one-canvas frame ordering, 120 camera frames, cached native contours, CSS stroke/DPR, ROI+compare clipping, filters, cap and lifecycle cleanup')
