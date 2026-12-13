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
const types=compile('components/portal/types.ts',{'../../lib/api':{apiUrl:p=>'/api/v1'+p,withToken:p=>p}})
const Showcase=compile('components/portal/ModelShowcase.tsx',{'../ui':ui,'../../lib/i18n':i18n,'../../lib/clinicalPresentation':labels,'./types':types}).ModelShowcase
const models=[{key:'custom-semantic',kind:'tissue_semantic',title:'组织语义分割',subtitle:'ResNet18',badge:'SEMANTIC SEGMENTATION',description:'Long promotional description'},
 {key:'shg',kind:'virtual_shg',title:'SHG',subtitle:'technical model build'}]
const slides=[{slide_id:'catalog-1',title:'公开切片甲',result_kinds:['tissue_semantic','virtual_shg']},{slide_id:'catalog-2',title:'公开切片乙',result_kinds:[]},{slide_id:'catalog-3',title:'公开切片丙',result_kinds:['fine_tissue']},{slide_id:'catalog-4',result_kinds:['virtual_shg']}]
const html=renderToStaticMarkup(React.createElement(StaticRouter,{location:'/'},React.createElement(Showcase,{models,slides})))
assert.match(html,/模型类别/);assert.match(html,/预置演示切片/);assert.match(html,/组织分析/)
assert.match(html,/model=custom-semantic/);assert.match(html,/catalog-1/);assert.match(html,/catalog-3\?model=fine_tissue/);assert.doesNotMatch(html,/catalog-2|catalog-4/)
assert.match(html,/2类已有结果/);assert.doesNotMatch(html,/待分析|开始识别|重新识别|上传切片/)
const empty=renderToStaticMarkup(React.createElement(StaticRouter,{location:'/'},React.createElement(Showcase,{models,slides:[slides[1]]})))
assert.match(empty,/暂无演示结果/);assert.doesNotMatch(empty,/\/viewer\//)
assert.doesNotMatch(html,/SEMANTIC SEGMENTATION|ResNet18|Long promotional description|SLIDES/)
assert.equal((html.match(/<button/g)||[]).length,2,'model selection is a single set of controls')
const Bar=compile('viewer/InfoBar.tsx',{'../components/ui':ui,'../lib/i18n':i18n,'../lib/clinicalPresentation':labels,'./format':{deviceLabel:v=>v}}).default
const renderBar=mode=>renderToStaticMarkup(React.createElement(StaticRouter,{location:'/'},
  React.createElement(Bar,{mode,slide:{name:'preset'},slideOptions:[]})))
const demoBar=renderBar('demo'), projectBar=renderBar('project')
assert.match(demoBar,/保存当前视图/)
assert.doesNotMatch(demoBar,/快速解读|登录并分析|开始识别/)
assert.match(projectBar,/快速解读/);assert.match(projectBar,/href="\/console\/slides"/)
const PortalLink=compile('components/portal/PortalLink.tsx',{'../../lib/i18n':i18n,'../../lib/portalNavigation':compile('lib/portalNavigation.ts')}).PortalLink
const layoutImports={'../components/SessionGate':{AccountControls:()=>null},'../lib/api':{},'../lib/branding':compile('lib/branding.ts'),'../components/TaskNotifications':{default:()=>null},'../components/portal/PortalLink':{PortalLink},'../lib/i18n':i18n}
const Layout=compile('layouts/PortalLayout.tsx',layoutImports).default
const layout=renderToStaticMarkup(React.createElement(StaticRouter,{location:'/'},React.createElement(Layout)))
assert.match(layout,/模型演示/);assert.match(layout,/数据概况/);assert.match(layout,/后台工作台/)
assert.doesNotMatch(layout,/Switch to English|在线演示已就绪|LanguageToggle/)
assert.doesNotMatch(layout,/<footer|仅供科研使用/,'omit the empty footer while CMS settings load')
const footer={copyright:'© 2026 癌症AI平台',disclaimer:'本站输出仅供科研与教学使用，不构成诊断意见。'}
const LoadedLayout=compile('layouts/PortalLayout.tsx',{...layoutImports,react:{...React,
  useState:initial=>React.useState(typeof initial==='object'?{footer}:initial)}}).default
const loaded=renderToStaticMarkup(React.createElement(StaticRouter,{location:'/viewer'},React.createElement(LoadedLayout)))
assert.match(loaded,/© 2026 癌症AI平台/)
assert.doesNotMatch(loaded,/仅供科研|不构成诊断意见/)
const login=fs.readFileSync(path.join(root,'apps/web/src/pages/console/LoginPage.tsx'),'utf8')
assert.doesNotMatch(login,/仅供科研使用|不构成诊断意见|默认账号|超级管理员|showAccounts/)
assert.match(login,/用户登录/)
const ConsoleShell=compile('layouts/ConsoleLayout.tsx',{
  '../lib/i18n':i18n,'../lib/branding':compile('lib/branding.ts'),
  '../components/TaskNotifications':{default:()=>null},
  '../components/SessionGate':{useIdentity:()=>({username:'reader'}),AccountControls:()=>React.createElement('button',null,'退出登录')},
}).default
for(const location of ['/console','/console/viewer']){
  const shell=renderToStaticMarkup(React.createElement(StaticRouter,{location},React.createElement(ConsoleShell)))
  assert.match(shell,/<header[^>]*>[\s\S]*退出登录[\s\S]*<\/header>/,'keep sign-out clear of lower-left translation notices')
}
const home=fs.readFileSync(path.join(root,'apps/web/src/pages/portal/HomePage.tsx'),'utf8')
assert.doesNotMatch(home,/StatsBand|ClosingCta|WorkflowSteps|HeroSection/)
assert.match(home,/<details id="data"/);assert.match(home,/if \(location.hash === '#workspace'\) return <ViewerPage/)
const locale=fs.readFileSync(path.join(root,'apps/web/src/lib/i18n-runtime.tsx'),'utf8')
assert.match(locale,/function initialLocale\(\): Locale \{\s*return 'zh'/)
console.log('PASS: compact Chinese home, real catalog counts and slide links, no repeated promotion, retained data disclosure and viewer route')
