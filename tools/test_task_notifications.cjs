const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),modules=path.join(root,'apps/web/node_modules'),ts=require(path.join(modules,'typescript'))
const scope={exports:{},window:{dispatchEvent(){},setTimeout,clearTimeout},Event,AbortController}
const source=ts.transpileModule(fs.readFileSync(path.join(root,'apps/web/src/lib/taskNotifications.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
vm.runInNewContext(source,scope)
const {notificationDelta,startTaskPolling,taskDestination}=scope.exports
const {formatRemaining}=scope.exports
assert.equal(formatRemaining(45,'zh'),'不到 1 分钟')
assert.equal(formatRemaining(61,'zh'),'2 分钟')
assert.equal(formatRemaining(3599,'zh'),'1 小时')
assert.equal(formatRemaining(3780,'zh'),'1 小时 3 分钟')
assert.equal(formatRemaining(7210,'en'),'2 h 1 min')
const row=(id,state='succeeded',read_at=null)=>({id,state,read_at,kind:'tissue_semantic',project_id:'p',viewer_url:'/viewer?project=p&slide=s&analysis_job='+id,tasks_url:'/console/jobs?project=p'})
const feed=items=>({user_id:'owner',items,unread_count:items.filter(x=>!x.read_at).length,active_count:0,active:[],server_time:new Date().toISOString()})
assert.equal(notificationDelta(feed([row('old')]),null).initial,true)
assert.equal(notificationDelta(feed([row('old'),row('new','failed'),row('read','succeeded','timestamp')]),['old']).fresh.length,1)
assert.equal(notificationDelta(feed(Array.from({length:1000},(_,i)=>row('job-'+i))),[]).seen.length,500)
assert.match(taskDestination(row('specific')),/analysis_job=specific/)

async function test(){
 let result=feed([]),saved=null,events=[],authorized=true,reject=false,resolvePending=null
 const options={fetchFeed:async()=>{if(reject)throw new Error('network');if(resolvePending==='wait')return new Promise(resolve=>{resolvePending=resolve});return result},authorized:()=>authorized,
  seen:()=>saved,remember:(user,ids)=>{assert.equal(user,'owner');saved=ids},onFeed:()=>events.push('feed'),onError:()=>events.push('error'),onNotice:item=>events.push(item.state+':'+item.id),onSummary:(count,initial)=>events.push('summary:'+count+':'+initial)}
 const controller=startTaskPolling(options)
 await controller.refresh()
 result=feed([row('real-result')]);await controller.refresh();await controller.refresh()
 assert.equal(events.filter(x=>x==='succeeded:real-result').length,1,'completion while away is announced once')
 result=feed([row('failure','failed'),row('real-result')]);reject=true;await controller.refresh();assert.ok(events.includes('error'))
 reject=false;await controller.refresh();assert.ok(events.includes('failed:failure'),'network hiccups do not lose completion notices')
 controller.stop()
 // A fresh page/session restores notification delivery state but still receives results produced while closed.
 events=[];result=feed([row('after-close'),row('failure','failed'),row('real-result')])
 const reopened=startTaskPolling(options);await reopened.refresh();assert.deepEqual(events,['succeeded:after-close','feed'])
 authorized=false;events=[];result=feed([row('private-to-old-user')]);await reopened.refresh();assert.deepEqual(events,[],'stale account responses never enter the next session')
 authorized=true;resolvePending='wait';const pending=reopened.refresh();reopened.stop();resolvePending(feed([row('late')]));await pending;assert.deepEqual(events,[],'unmounted provider does not publish late results')
 // The first visit summarizes historical notices once.
 saved=null;events=[];result=feed([row('history1'),row('history2','failed')]);resolvePending=null
 const initial=startTaskPolling(options);await initial.refresh();assert.deepEqual(events,['summary:2:true','feed']);initial.stop()
 let release, requests=0
 const inFlight=startTaskPolling({...options,fetchFeed:()=>++requests===1?new Promise(resolve=>{release=resolve}):Promise.resolve(feed([]))})
 const first=inFlight.refresh()
 await inFlight.refresh()
 await inFlight.refresh()
 release(feed([]))
 await first
 assert.equal(requests,2,'coalesce refresh requests without losing the latest status')
 inFlight.stop()
 // A half-open connection must not suppress every subsequent polling cycle.
 let expire, delay, stalled=0, recovered=0
 scope.window.setTimeout=(fn,ms)=>{expire=fn;delay=ms;return 1}
 scope.window.clearTimeout=()=>{}
 const flaky=startTaskPolling({...options,
  fetchFeed:signal=>stalled ? Promise.resolve(feed([])) : new Promise((_,reject)=>{
   signal.addEventListener('abort',()=>reject(signal.reason))
  }),
  onError:()=>stalled++,onFeed:()=>recovered++})
 const hanging=flaky.refresh()
 assert.equal(delay,8000)
 expire()
 await hanging
 assert.equal(stalled,1)
 await flaky.refresh()
 assert.equal(recovered,1)
 flaky.stop()
 Object.assign(scope.window,{setTimeout,clearTimeout})
 const app=fs.readFileSync(path.join(root,'apps/web/src/App.tsx'),'utf8')
 assert.ok(app.indexOf('<TaskNotificationProvider>')<app.indexOf('<Routes>')&&app.indexOf('</TaskNotificationProvider>')>app.indexOf('</Routes>'))
 const viewer=fs.readFileSync(path.join(root,'apps/web/src/pages/portal/ViewerPage.tsx'),'utf8')
 const jobs=fs.readFileSync(path.join(root,'apps/web/src/viewer/useModelJobs.ts'),'utf8')
 assert.match(jobs,/if \(!mounted.current \|\| current.current.source !== source\) return/)
 assert.doesNotMatch(viewer+jobs,/beforeunload|pagehide/,'navigation must never cancel server jobs')
 const React=require(path.join(modules,'react'))
 const {renderToStaticMarkup}=require(path.join(modules,'react-dom/server'))
 const {StaticRouter}=require(path.join(modules,'react-router-dom/server'))
 const {taskStateLabel}=scope.exports
 assert.equal(taskStateLabel('queued','cuda'),'GPU 排队中')
 assert.equal(taskStateLabel('running','cuda'),'GPU 识别中')
 let hook=0
 const uiFeed=feed([row('2bf4c1c7-0000-0000-0000-000000000001'),{...row('failed','failed'),error_message:'GDC_UNAVAILABLE: real upstream error'}])
 uiFeed.active=[
  {...row('b245ea81-0000-0000-0000-000000000002','running'),done_units:12,total_units:100,actual_device:'cpu',remaining_seconds:3780},
  {...row('other','running'),phase:'compute',done_units:0,total_units:0,actual_device:'cuda'},
  {...row('tiles','running'),phase:'pyramid',done_units:1,total_units:5},
  {...row('in-queue','queued'),requested_device:'cuda',remaining_seconds:900},
 ]
 for(const item of [...uiFeed.active,...uiFeed.items]) item.slide_name='TCGA-EXAMPLE.svs'
 let feedError=false
 uiFeed.active[0].created_at='2026-12-13T12:26:08Z'
 uiFeed.interrupted=[{...row('stalled','running'),kind:'virtual_shg',lease_expired:true}]
 const slideA='aaaaaaaa-0000-4000-8000-000000000001', slideB='bbbbbbbb-0000-4000-8000-000000000002'
 Object.assign(uiFeed.items[0],{kind:'virtual_her2',slide_id:slideA})
 Object.assign(uiFeed.items[1],{slide_id:slideB})
 Object.assign(uiFeed.active[0],{kind:'virtual_shg',slide_id:slideB})
 uiFeed.interrupted[0].slide_id=slideA
 Object.assign(uiFeed,{gpu_worker_limit:4,running_count:2,queued_count:1})
 uiFeed.active_count=uiFeed.active.length
 uiFeed.items[1].model_identity={number:'V6',training_name:'test-v1'}
 const labels={exports:{}}
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'apps/web/src/lib/clinicalPresentation.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,labels)
 const imports={'../lib/clinicalPresentation':labels.exports,react:{...React,useContext:()=>({feed:uiFeed,error:feedError,authenticated:true}),useState:initial=>[hook++===0?true:initial,()=>{}],useEffect:()=>{}},
  '../lib/api':{api:{},tokenStore:{get:()=>null}},'../lib/i18n':{t:value=>value,useI18n:()=>({locale:'zh'})},'./ui':{pushToast:()=>{}},'../lib/taskNotifications':scope.exports}
 const componentScope={exports:{},window:{isSecureContext:false},require:name=>Object.hasOwn(imports,name)?imports[name]:require(path.join(modules,name))}
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'apps/web/src/components/TaskNotifications.tsx'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,componentScope)
 const html=renderToStaticMarkup(React.createElement(StaticRouter,{location:'/'},React.createElement(componentScope.exports.default)))
 assert.doesNotMatch(html,/TCGA-EXAMPLE|\.svs/)
 assert.match(html,/预计识别还需 1 小时 3 分钟/);assert.match(html,/CPU 识别中/);assert.match(html,/GPU 识别中/)
 assert.match(html,/正在估算剩余时间/);assert.match(html,/正在生成图层/);assert.match(html,/GPU 排队中/)
 assert.equal(html.split("预计识别还需").length,2)
 assert.match(html,/12\/100/);assert.match(html,/GDC_UNAVAILABLE: real upstream error/)
 assert.ok(html.includes('analysis_job='+uiFeed.items[0].id))
 assert.ok(html.includes('analysis_job='+uiFeed.active[0].id))
 assert.match(html,/analysis_job=failed/)
 const visible=html.replace(/<[^>]+>/g,'')
 assert.doesNotMatch(visible,/2bf4c1c7|b245ea81|virtual_her2|virtual_shg|aaaaaaaa-0000|bbbbbbbb-0000/)
 assert.match(visible,/HER2虚拟染色 · 切片 aaaaaaaa/)
 assert.match(visible,/虚拟SHG成像 · 切片 aaaaaaaa/)
 assert.match(visible,/虚拟SHG成像 · 切片 bbbbbbbb/)
 assert.match(visible,/组织分析 · V6 · test-v1 · 切片 bbbbbbbb/)
 assert.equal(visible.split(' · 切片 ').length-1,4,'no fake slide label when slide_id is missing')
 assert.match(visible,/任务心跳已过期/)
 assert.match(visible,/提交时间/)
 assert.match(visible,/全机 GPU 并发上限 4/)
 assert.match(visible,/我的任务 · 识别中 2 · 排队中 1/)
 assert.match(html,/analysis_job=stalled/)
 hook=0
 feedError=true
 const offline=renderToStaticMarkup(React.createElement(StaticRouter,{location:'/'},React.createElement(componentScope.exports.default)))
 assert.match(offline,/暂时无法确认任务状态/)
 assert.doesNotMatch(offline,/GPU 识别中|CPU 识别中|任务心跳已过期|并发上限|我的任务/)
 // Keep the job ID out of visible text but preserve desktop grouping and click-through.
 const toasts=[],desktop=[],opened=[]
 imports['./ui'].pushToast=(message,type)=>toasts.push([message,type])
 componentScope.document={hidden:true}
 componentScope.window={focus(){},location:{assign:url=>opened.push(url)}}
 componentScope.Notification=class {
  static permission='granted'
  constructor(title,options){Object.assign(this,{title},options);desktop.push(this)}
  close(){}
 }
 for(const item of uiFeed.items){
  componentScope.announce(item)
  const notice=desktop.at(-1)
  const state=taskStateLabel(item.state)
  const title=item.state==='failed'?'组织分析 · V6 · test-v1 · 切片 bbbbbbbb':'HER2虚拟染色 · 切片 aaaaaaaa'
  assert.deepEqual(toasts.at(-1),[state+' · '+title,item.state==='failed'?'error':'success'])
  assert.equal(notice.title,state)
  assert.equal(notice.body,title)
  assert.equal(notice.tag,'lamina-job-'+item.id)
  notice.onclick()
  assert.equal(opened.at(-1),item.viewer_url)
 }
 assert.match(html,/全部标为已读/);assert.match(html,/完全关闭浏览器后/)
 assert.equal(taskStateLabel('failed'),'分析失败')
 console.log('PASS: global notification polling, real-state delivery, errors, persistence, account isolation and late unmount responses')
}
test().catch(error=>{console.error(error);process.exitCode=1})
