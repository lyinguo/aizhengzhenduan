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
const types=compile('components/portal/types.ts',{'../../lib/api':{apiUrl:p=>'/api/v1'+p}})
const Showcase=compile('components/portal/ModelShowcase.tsx',{'../ui':ui,'../../lib/i18n':i18n,'../../lib/clinicalPresentation':labels,'./types':types}).ModelShowcase
const models=[{key:'custom-semantic',kind:'tissue_semantic',title:'组织语义分割',subtitle:'ResNet18',badge:'SEMANTIC SEGMENTATION',description:'Long promotional description'},
 {key:'shg',kind:'virtual_shg',title:'SHG',subtitle:'technical model build'}]
const slides=[{slide_id:'catalog-1',title:'公开切片甲',result_kinds:['tissue_semantic','virtual_shg']},{slide_id:'catalog-2',title:'公开切片乙',result_kinds:[]}]
const html=renderToStaticMarkup(React.createElement(StaticRouter,{location:'/'},React.createElement(Showcase,{models,slides})))
assert.match(html,/选择分析模型/);assert.match(html,/选择切片/);assert.match(html,/组织分析/)
assert.match(html,/model=custom-semantic/);assert.match(html,/catalog-1/);assert.match(html,/catalog-2/)
assert.match(html,/2类已有结果/);assert.match(html,/待分析/)
assert.doesNotMatch(html,/SEMANTIC SEGMENTATION|ResNet18|Long promotional description|SLIDES/)
assert.equal((html.match(/<button/g)||[]).length,2,'model selection is a single set of controls')
const PortalLink=compile('components/portal/PortalLink.tsx',{'../../lib/i18n':i18n,'../../lib/portalNavigation':compile('lib/portalNavigation.ts')}).PortalLink
const Layout=compile('layouts/PortalLayout.tsx',{'../lib/api':{},'../lib/branding':compile('lib/branding.ts'),'../components/TaskNotifications':{default:()=>null},'../components/portal/PortalLink':{PortalLink},'../lib/i18n':i18n}).default
const layout=renderToStaticMarkup(React.createElement(StaticRouter,{location:'/'},React.createElement(Layout)))
assert.match(layout,/切片分析/);assert.match(layout,/数据概况/);assert.match(layout,/后台工作台/)
assert.doesNotMatch(layout,/Switch to English|在线演示已就绪|LanguageToggle/)
const home=fs.readFileSync(path.join(root,'apps/web/src/pages/portal/HomePage.tsx'),'utf8')
assert.doesNotMatch(home,/StatsBand|ClosingCta|WorkflowSteps|HeroSection/)
assert.match(home,/<details id="data"/);assert.match(home,/if \(location.hash === '#workspace'\) return <ViewerPage/)
const locale=fs.readFileSync(path.join(root,'apps/web/src/lib/i18n-runtime.tsx'),'utf8')
assert.match(locale,/function initialLocale\(\): Locale \{\s*return 'zh'/)
console.log('PASS: compact Chinese home, real catalog counts and slide links, no repeated promotion, retained data disclosure and viewer route')
