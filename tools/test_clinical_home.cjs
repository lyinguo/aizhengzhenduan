// Presentation tests use constructed catalog records, not pathology predictions.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),modules=path.join(root,'apps/web/node_modules')
const ts=require(path.join(modules,'typescript')),React=require(path.join(modules,'react'))
const {renderToStaticMarkup}=require(path.join(modules,'react-dom/server')),{StaticRouter}=require(path.join(modules,'react-router-dom/server'))
function compile(file,imports={}){
 const scope={exports:{},URLSearchParams,require:n=>Object.hasOwn(imports,n)?imports[n]:require(path.join(modules,n))}
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'apps/web/src',file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,scope)
 return scope.exports
}
const i18n={t:v=>v,useI18n:()=>({locale:'zh'}),registerContentTranslations:()=>{}}
const labels=compile('lib/clinicalPresentation.ts'),ui=compile('components/ui.tsx',{'../lib/i18n':i18n})
// CMS shows only explicitly public results, never the entire candidate catalog.
const titles=compile('lib/portalTitles.ts')
const cms=compile('components/console/PortalContent.tsx',{
  '../../lib/clinicalPresentation':labels, '../../lib/branding':compile('lib/branding.ts'),
  '../../lib/portalTitles':titles, '../../lib/api':{}, '../../lib/i18n':i18n, '../ui':ui, './utils':{},
})
function renderCms(component,props) {
  return renderToStaticMarkup(React.createElement(StaticRouter,{},React.createElement(component,props)))
}
const raw={settings:{brand:{name_zh:'名称测试',tagline:'隐藏设置'},footer:{copyright:'测试页脚'}},
  sections:[{id:'1',key:'coverage',visible:true,title:'看见覆盖，也看见积累'},
    {id:'2',key:'annotations',visible:true,title:'有效标注实例',subtitle:'副标题测试'}],
  demo_slides:[{slide_id:'candidate',visible:true}]}
const published=renderCms(cms.PublishedExamples,{data:{raw,demo_slides:[
  {slide_id:'public',title:'公开演示',result_kinds:['tissue_semantic','tissue_mask']},
]}})
assert.match(published,/viewer\/public\?model=tissue_semantic/)
assert.doesNotMatch(published,/candidate|model=tissue_mask|model=virtual_shg/)
assert.equal((published.match(/暂无结果/g)||[]).length,4)
assert.match(renderCms(cms.PublishedExamples,{data:{raw,demo_slides:[]}}),/暂无公开切片/)
const portalText=renderCms(cms.PortalText,{raw})
assert.match(portalText,/名称测试/);assert.match(portalText,/测试页脚/)
assert.doesNotMatch(portalText,/隐藏设置|tagline|name_zh/)
const overview=renderCms(cms.OverviewText,{raw})
assert.match(overview,/器官、癌种与可浏览切片/)
assert.match(overview,/标注实例分布（配置统计）/);assert.match(overview,/副标题测试/)
assert.equal(titles.portalTitle('coverage','自定义名称'),'自定义名称')
const slides=JSON.parse(fs.readFileSync(path.join(root,'services/backend/app/services/gdc_catalog.json'),'utf8'))
const InfoBar=compile('viewer/InfoBar.tsx',{'../lib/clinicalPresentation':labels,'../lib/i18n':i18n,'../components/ui':ui}).default
const shortTitles=slides.map(s=>labels.slideLabel(s.file_name,['TCGA-'+s.cohort]))
assert.equal(new Set(shortTitles).size,slides.length)
assert.equal(labels.slideLabel('自定义名称.svs'),'自定义名称.svs')
for (const [i,s] of slides.entries()) {
  assert.equal(shortTitles[i],labels.slideLabel(s.title))
  const slide={id:s.file_id,name:s.file_name,tags:['TCGA-'+s.cohort]}
  const props={mode:'project',slide,slideOptions:slides.map(x=>({id:x.file_id,title:x.title}))}
  const html=renderToStaticMarkup(React.createElement(StaticRouter,{},React.createElement(InfoBar,props)))
  assert(!/TCGA-|\.svs/i.test(html))
  assert(html.includes(shortTitles[i]))
  assert.doesNotMatch(html,/切换切片|选择切片|<select/)
}
assert(shortTitles.includes('膀胱切片 · A0F0'))
const types=compile('components/portal/types.ts',{'../../lib/api':{apiUrl:p=>'/api/v1'+p,withToken:p=>p}})
const {ModelGrid}=compile('components/portal/ModelShowcase.tsx',{'../../lib/clinicalPresentation':labels,'../ui':ui,'../../lib/i18n':i18n,'../../lib/api':{},'./types':types,'./LocalPreset':compile('components/portal/LocalPreset.tsx',{'../../lib/clinicalPresentation':labels,'../ui':ui,'../../lib/i18n':i18n,'../../lib/api':{}})})
const kinds=['tissue_semantic','virtual_shg','nuclei_segmentation','virtual_her2','tumor_heatmap']
const items=kinds.map((kind,i)=>({kind,model_id:'id-'+i,version:'actual-'+i,number:'V'+(i+1),status:'on_demand',
  examples:[{slide_id:'slide-'+i,job_id:'job-'+i,current:i!==3}]}))
const renderCards=(items,manage=false)=>renderToStaticMarkup(React.createElement(StaticRouter,{location:'/'},
  React.createElement(ModelGrid,{items,manage})))
const html=renderCards(items)
assert.equal((html.match(/<article/g)||[]).length,5)
for (const label of ['组织分析','虚拟SHG成像','细胞核分析','HER2虚拟染色','肿瘤分析']) assert.ok(html.includes(label))
for(const [i,kind] of kinds.entries()){
  assert.ok(html.includes('/viewer/slide-'+i+'?model='+kind+'"'))
  assert.doesNotMatch(html,/analysis_job|张示例|预置演示切片/)
  assert.ok(!html.includes('actual-'+i))
  assert.ok(html.includes('V'+(i+1)+' · 预置模型'))
}
assert.match(html,/待确认/);assert.match(html,/按需加载/);assert.match(html,/查看历史效果/)
assert.doesNotMatch(html,/开始识别|重新识别|上传切片|管理模型|已加载|胃癌|甲状腺癌/)
const empty=renderCards([{...items[0],examples:[],status:'not_loaded',version:null}])
assert.match(empty,/暂无演示结果/);assert.match(empty,/未加载/);assert.doesNotMatch(empty,/\/viewer\//)
// A released model with a saved slide must not intercept the public card click.
const released=items.map((item,i)=>({...item,release_id:'release-'+i,examples:[{...item.examples[0],current:i!==0}]}))
const publicReleases=renderCards(released)
for(const [i,kind] of kinds.entries()) assert.ok(publicReleases.includes('href="/viewer/slide-'+i+'?model='+kind+'"'))
assert.match(publicReleases,/组织分析 · 查看历史效果/)
assert.doesNotMatch(publicReleases,/<button|analysis_job|预置演示切片/)
assert.match(renderCards(released,true),/<button[^>]+aria-label="组织分析 · 查看模型效果"/)
assert.match(renderCards([{...released[0],examples:[]}]),/<button[^>]+aria-label="组织分析 · 查看模型效果"/)
const consoleHtml=renderCards(items,true)
for(const kind of kinds)assert.ok(consoleHtml.includes('href="/console/model-versions?kind='+kind+'"'))
assert.doesNotMatch(consoleHtml,/管理模型|href="\/console\/catalog\//)
assert.doesNotMatch(html,/model-versions/)
const sharedCards=renderCards(items.map(item=>({...item,model_id:'shared'})),true)
assert.match(sharedCards,/model-versions\?kind=tumor_heatmap/)
assert.match(sharedCards,/model-versions\?kind=tissue_semantic/)
assert.equal((consoleHtml.match(/ · 本地加载/g)||[]).length,5)
const groups = [...consoleHtml.matchAll(/<div role="group"[^>]*grid-cols-3[^>]*>(.*?)<\/div>/g)]
assert.equal(groups.length,5)
for (const [index,group] of groups.entries()) {
  const controls=[...group[1].matchAll(/<(?:button|a)\b[^>]*class="([^"]+)"[^>]*>([^<]+)</g)]
  assert.deepEqual(controls.map(m=>m[2]),['本地加载','微调训练','模型版本'])
  assert.equal(new Set(controls.map(m=>m[1])).size,1)
  for(const route of ['training','model-versions']) assert.ok(group[1].includes('/console/'+route+'?kind='+kinds[index]+'"'))
}
assert.doesNotMatch(html,/本地加载|模型本地路径|微调训练|\/console\/model-versions/)
const renderBar=mode=>renderToStaticMarkup(React.createElement(StaticRouter,{location:'/'},
  React.createElement(InfoBar,{mode,slide:{name:'preset'},slideOptions:[]})))
for (const mode of ['demo','project']) {
  const result={kind:'tissue_semantic',algorithm_version:'sample-v1',device:'GPU',summary:{model:{training_data:{demo_only:true}}}}
  const bar=renderToStaticMarkup(React.createElement(StaticRouter,{},React.createElement(InfoBar,{
    mode,slide:{name:'preset',tags:['合成示例'],width:6001,height:4503,mpp_x:0.25,objective_power:40},slideOptions:[],result
  })))
  assert.doesNotMatch(bar,/样例训练模型|未验证真实病理能力/)
  assert.match(bar,/合成示例/)
  const menu=bar.match(/<details\b[\s\S]*?<\/details>/)[0]
  assert.doesNotMatch(menu,/6001|4503|µm\/px|40×|sample-v1|GPU|CPU/)
  assert.match(menu,/保存当前视图/)
  assert.equal(menu.includes('快速解读'),mode==='project')
}
const demoBar=renderBar('demo'), projectBar=renderBar('project')
assert.match(demoBar,/保存当前视图/)
assert.doesNotMatch(demoBar,/快速解读|登录并分析|开始识别/)
assert.match(projectBar,/快速解读/);assert.match(projectBar,/href="\/console\/slides"/)
const PortalLink=compile('components/portal/PortalLink.tsx',{'../../lib/i18n':i18n,'../../lib/portalNavigation':compile('lib/portalNavigation.ts')}).PortalLink
const layoutImports={'../components/SessionGate':{AccountControls:()=>null},'../lib/api':{},'../lib/branding':compile('lib/branding.ts'),'../components/TaskNotifications':{default:()=>null},'../components/portal/PortalLink':{PortalLink},'../lib/i18n':i18n}
const Layout=compile('layouts/PortalLayout.tsx',layoutImports).default
const layout=renderToStaticMarkup(React.createElement(StaticRouter,{location:'/'},React.createElement(Layout)))
assert.doesNotMatch(layout,/预置模型库|数据概况|后台工作台/,'do not flash a hidden menu before CMS data loads')
assert.doesNotMatch(layout,/Switch to English|在线演示已就绪|LanguageToggle/)
assert.doesNotMatch(layout,/<footer|仅供科研使用/,'omit the empty footer while CMS settings load')
const footer={copyright:'© 2026 癌症AI平台',disclaimer:'本站输出仅供科研与教学使用，不构成诊断意见。'}
const nav=[{label:'科室标注',href:'#annotations'},{label:'后台工作台',href:'/console',visible:false},{label:'切片概览',href:'#coverage'}]
const LoadedLayout=compile('layouts/PortalLayout.tsx',{...layoutImports,react:{...React,
  useState:initial=>React.useState(typeof initial==='object'?{footer,nav}:initial)}}).default
const loaded=renderToStaticMarkup(React.createElement(StaticRouter,{location:'/viewer'},React.createElement(LoadedLayout)))
assert.match(loaded,/© 2026 癌症AI平台/)
assert.match(loaded,/href="\/#annotations"[^>]*>科室标注[\s\S]*href="\/#coverage"[^>]*>切片概览/)
assert.doesNotMatch(loaded,/后台工作台|预置模型库|数据概况/)
assert.doesNotMatch(loaded,/仅供科研|不构成诊断意见/)
const login=fs.readFileSync(path.join(root,'apps/web/src/pages/console/LoginPage.tsx'),'utf8')
assert.doesNotMatch(login,/仅供科研使用|不构成诊断意见|默认账号|超级管理员|showAccounts/)
assert.match(login,/用户登录/)
let admin=true
const session={useIdentity:()=>({username:'reader',is_superuser:admin}),AccountControls:()=>React.createElement('button',null,'退出登录')}
const ConsoleShell=compile('layouts/ConsoleLayout.tsx',{
  '../lib/evaluationSelection':compile('lib/evaluationSelection.ts'),
  '../lib/i18n':i18n,'../lib/branding':compile('lib/branding.ts'),
  '../components/TaskNotifications':{default:()=>null},
  '../components/SessionGate':session,
}).default
for(const location of ['/console','/console/viewer']){
  const shell=renderToStaticMarkup(React.createElement(StaticRouter,{location},React.createElement(ConsoleShell)))
  assert.match(shell,/<header[^>]*>[\s\S]*退出登录[\s\S]*<\/header>/,'keep sign-out clear of lower-left translation notices')
  assert.match(shell,/<a href="\/" target="_blank" rel="noopener noreferrer"[^>]*>[\s\S]*?查看前台<\/a>/)
  assert.equal(shell.split('查看前台').length-1,1)
}
for (const location of ['/console/releases','/console/training/new','/console/portal-models','/console/cms','/console/users']) {
  const shell=renderToStaticMarkup(React.createElement(StaticRouter,{location},React.createElement(ConsoleShell)))
  const links=shell.match(/<nav[^>]*>([\s\S]*?)<\/nav>/)[1]
  for(const path of ['data-center','catalog','training','evaluations','model-versions','releases','cms','users']){
    assert.ok(links.includes('href="/console/'+path+'"'),path+' should be visible without expanding a menu')
  }
  assert.equal((links.match(/bg-pine-600 text-white/g)||[]).length,1)
  assert.doesNotMatch(links,/<details|其他管理|旧版训练台|旧版数据集|href="\/console\/(models|datasets)"/)
}
const {default:Dashboard,TaskWeights,ResultsDisk}=compile('pages/console/DashboardPage.tsx',{
  '../../components/SessionGate':session,
  '../../lib/clinicalPresentation':labels,
  '../../lib/api':{},'../../components/ui':ui,'../../lib/i18n':i18n,'../../components/console/utils':{}
})
const renderDisk=disk=>renderToStaticMarkup(React.createElement(StaticRouter,{location:'/console'},React.createElement(ResultsDisk,{disk})))
const GiB=1024**3
const volume={total_bytes:100*GiB,used_bytes:90*GiB,free_bytes:7*GiB,system_reserved_bytes:3*GiB,safety_reserve_bytes:5*GiB}
const low=renderDisk(volume)
for (const value of ['100.0 GiB','90.0 GiB','7.0 GiB','3.0 GiB','5.0 GiB','可用空间偏低','历史与导出','width:7%']) assert.ok(low.includes(value),value)
assert.doesNotMatch(renderDisk({...volume,used_bytes:37*GiB,free_bytes:60*GiB}),/可用空间偏低/)
assert.match(renderDisk({...volume,free_bytes:0,used_bytes:97*GiB}),/可用空间偏低/)
assert.match(renderDisk(null),/无法读取磁盘占用/)
const bindings=kinds.map((kind,i)=>({kind,current:{weights_sha256:'abcda'[i].repeat(64)}}))
const weights=rows=>renderToStaticMarkup(React.createElement(TaskWeights,{items:rows}))
const grouped=weights([{kind:'fine_tissue',current:{weights_sha256:'e'.repeat(64)}},...bindings.slice().reverse()])
assert.match(grouped,/5 类任务/)
assert.equal((grouped.match(/已配置/g)||[]).length,5)
assert.doesNotMatch(grouped,/共用权重|份默认权重/)
assert.equal((grouped.match(/<li /g)||[]).length,5)
for(const kind of kinds){
  assert(grouped.includes(labels.presetTitles[kind]))
  assert(grouped.includes(labels.analysisSummary(kind)))
}
const independent=weights([...bindings.slice(0,4),{kind:kinds[4],current:{weights_sha256:'f'.repeat(64)}}])
assert.equal(independent,grouped)
const partial=weights([{kind:kinds[0],current:null},...bindings.slice(1,4)])
assert.match(partial,/未绑定/);assert.match(partial,/权重待核实/)
assert.equal((partial.match(/已配置/g)||[]).length,3)
const invalid=weights([{kind:kinds[0],current:{weights_sha256:'bad'}},...bindings.slice(1)])
assert.match(invalid,/权重待核实/)
assert.equal((invalid.match(/已配置/g)||[]).length,4)
assert.doesNotMatch(partial,/份默认权重/)
const dashboardSource=fs.readFileSync(path.join(root,'apps/web/src/pages/console/DashboardPage.tsx'),'utf8')
assert.doesNotMatch(dashboardSource,/data_root|数据目录|caps\.models|caps\.kinds/)
assert.match(dashboardSource,/portal-models'.*environment: 'production'/)
const dashboard=renderToStaticMarkup(React.createElement(StaticRouter,{location:'/console'},React.createElement(Dashboard)))
assert.deepEqual(Array.from(dashboard.matchAll(/href="\/console\/([^"]+)"/g),m=>m[1]),['slides','jobs','data-center','training/new','evaluations','releases'])
assert.doesNotMatch(dashboard,/\/admin\/overview|正在加载平台统计/)
assert.match(dashboard,/平台统计与运行信息/)
admin=false
for (const component of [ConsoleShell,Dashboard]) {
  const member=renderToStaticMarkup(React.createElement(StaticRouter,{location:'/console'},React.createElement(component)))
  assert.match(member,/href="\/console\/slides"/)
  assert.match(member,/href="\/console\/jobs"/)
  assert.doesNotMatch(member,/训练与发布|平台统计与运行信息|数据集管理|模型上架|门户内容|用户与权限|\/console\/(catalog|data-center|training|evaluations|model-versions|releases|cms|users)/)
}
const home=fs.readFileSync(path.join(root,'apps/web/src/pages/portal/HomePage.tsx'),'utf8')
assert.doesNotMatch(home,/StatsBand|ClosingCta|WorkflowSteps|HeroSection/)
assert.match(home,/<details id="data"/);assert.match(home,/if \(location.hash === '#workspace'\) return <ViewerPage/)
const locale=fs.readFileSync(path.join(root,'apps/web/src/lib/i18n-runtime.tsx'),'utf8')
assert.match(locale,/function initialLocale\(\): Locale \{\s*return 'zh'/)
console.log('PASS: compact Chinese home, five model cards and pinned result links, no repeated promotion, retained data disclosure and viewer route')

const withTraining = [{...items[0],release_id:'trial',training_name:'test-v1',number:'V6'}, ...items.slice(1)]
assert.match(renderCards(withTraining,true),/V6 · test-v1/)
assert.doesNotMatch(renderCards(withTraining),/test-v1/)
assert.equal(labels.modelLabel('fine_tissue',{number:'V3',training_name:'复核-1'},v=>v),'组织分析 · 结直肠九分类 · V3 · 复核-1')
assert.equal(labels.modelLabel('virtual_shg',{version:'internal-cpu-123',preset:true},v=>v),'虚拟SHG成像 · 预置模型')
