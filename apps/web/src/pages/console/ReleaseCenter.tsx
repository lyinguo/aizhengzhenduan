import {lifecycleState} from '../../lib/lifecycleState'
import {useEffect,useState} from 'react'
import {Link,useSearchParams} from 'react-router-dom'
import {api} from '../../lib/api'
import {Button,Card,ErrorNotice,SectionTitle} from '../../components/ui'
import {t,useI18n} from '../../lib/i18n'
const input='w-full rounded-lg border border-sand-300 bg-white p-2 text-sm'
export default function ReleaseCenter(){
 useI18n();const [search]=useSearchParams()
 const [models,setModels]=useState<any[]>([]),[evaluations,setEvaluations]=useState<any[]>([]),[rows,setRows]=useState<any[]>([]),[bindings,setBindings]=useState<any[]>([]),[error,setError]=useState<unknown>(null),[busy,setBusy]=useState(false)
 const [slides,setSlides]=useState<any[]>([]),[slide,setSlide]=useState('')
 const requestedKind=search.get('kind')||''
 const [version,setVersion]=useState(search.get('version')||''),[environment,setEnvironment]=useState(search.get('environment')==='production'?'production':'portal_demo'),[use,setUse]=useState('research'),[notes,setNotes]=useState(''),[selected,setSelected]=useState('')
 const load=async()=>{const [a,b,c]=await Promise.all([api.get<any>('/lifecycle/catalog'),api.get<any>('/lifecycle/evaluations'),api.get<any>('/lifecycle/releases')]);setModels(a.items);setEvaluations(b.items);setRows(c.items);setBindings(c.bindings);setSlides(c.slides)}
 useEffect(()=>{void load().catch(setError)},[])
 const versions=models.flatMap(m=>m.versions.map((v:any)=>({...v,model:m,kind:v.params?.lifecycle_kind||m.kind}))).filter(v=>!requestedKind||v.kind===requestedKind),target=versions.find(v=>v.id===version)
 const latest=evaluations.find(e=>e.model_version_id===version),detail=rows.find(r=>r.id===selected)
 const portalOnly=(kind:string)=>['virtual_shg','virtual_her2','nuclei_segmentation'].includes(kind)
 const binding=(row:any)=>bindings.find(b=>b.kind===row.kind&&b.environment===row.environment)
 const act=async(fn:()=>Promise<unknown>)=>{setBusy(true);setError(null);try{await fn();await load()}catch(e){setError(e);await load().catch(setError)}finally{setBusy(false)}}
 const perform=(row:any,action:string)=>void act(async()=>{await api.post('/lifecycle/releases/'+row.id+'/'+action,['publish','rollback'].includes(action)?{expected_generation:binding(row)?.generation||0}:{})})
 return <div className="space-y-5"><SectionTitle eyebrow="模型发布" title={t('模型上架与门户切换')} description={t('独立评估、管理员审核、真实加载烟测通过后，才替换选定环境；原版本保留以便回滚。')}/>
 <div className="flex gap-4"><Link to="/console/evaluations">{t('独立模型评估')}</Link><Link to="/console/catalog">{t('预置模型库')}</Link></div>{error?<ErrorNotice error={error}/>:null}
 {requestedKind?<p className="text-sm">{t('功能类别')}：{t(requestedKind)} · {t('训练完成不等于已上架；这里只列出同类且独立评估通过的版本。')}</p>:null}
 <Card className="space-y-3"><h3>{t('申请发布')}</h3><div className="grid gap-3 md:grid-cols-2">
 <label>{t('模型版本')}<select className={input} aria-label={t('模型版本')} value={version} onChange={e=>{setVersion(e.target.value);setEnvironment('portal_demo')}}><option value="">—</option>{versions.filter(v=>evaluations.find(e=>e.model_version_id===v.id)?.state==='passed'&&v.status!=='archived').map(v=><option key={v.id} value={v.id}>{t(v.kind)} · {v.model.name} · {v.version}</option>)}</select></label>
 <label>{t('发布环境')}<select className={input} aria-label={t('发布环境')} value={environment} onChange={e=>setEnvironment(e.target.value)}><option value="portal_demo">{t('门户演示')}</option><option disabled={portalOnly(target?.kind)} value="production">{t('正式部署')}</option></select></label>
 {environment==='portal_demo'&&<label>{t('预置演示切片')}<select className={input} value={slide} onChange={e=>setSlide(e.target.value)}><option value="">{slides[0]?.title||t('暂无演示结果')}</option>{slides.slice(1).map(s=><option key={s.id} value={s.id}>{s.title}</option>)}</select></label>}
 <label>{t('使用范围')}<select className={input} aria-label={t('使用范围')} value={use} onChange={e=>setUse(e.target.value)}><option value="research">{t('科研教学')}</option><option value="commercial">{t('商业使用（需许可证允许）')}</option></select></label>
 <label>{t('发布说明')}<input className={input} aria-label={t('发布说明')} value={notes} onChange={e=>setNotes(e.target.value)}/></label></div>
 <p className="text-xs">{target&&t(target.kind)} · {target?.model.license} · {latest&&t(lifecycleState(latest.state))} {latest?.result?.metrics&&Object.entries(latest.result.metrics).filter(([,v])=>typeof v==='number').map(([k,v])=><span key={k} className="ml-3">{t(k)} {Number(v).toFixed(3)}</span>)}</p>
 <Button disabled={busy||!target||(environment==='portal_demo'&&!slides.length)||latest?.state!=='passed'} onClick={()=>void act(async()=>{const row=await api.post<any>('/lifecycle/releases',{kind:target.kind,demo_slide_id:environment==='portal_demo'?slide||slides[0]?.id:null,model_version_id:version,evaluation_id:latest.id,environment,intended_use:use,notes});setSelected(row.id)})}>{t('创建发布申请')}</Button></Card>
 {detail?<Card className="space-y-3"><h3>{detail.model_name} · {detail.version} · {t(lifecycleState(detail.state))}</h3><div className="flex flex-wrap gap-3">
 <Button disabled={busy||detail.state!=='pending_review'} onClick={()=>perform(detail,'check')}>{t('发布前真实烟测')}</Button>
 <Button disabled={busy||detail.state!=='pending_review'} onClick={()=>perform(detail,'approve')}>{t('审核通过')}</Button>
 <Button disabled={busy||detail.state!=='approved'} onClick={()=>perform(detail,'list')}>{t('上架模型')}</Button>
 <Button disabled={busy||detail.state!=='listed'} onClick={()=>perform(detail,'publish')}>{t(detail.environment==='portal_demo'?'切换门户演示':'发布并替换当前模型')}</Button>
 {detail.environment==='portal_demo'&&binding(detail)?.current?.release_id===detail.id&&<Link className="self-center underline" to="/#models">{t('查看模型效果')}</Link>}
 {detail.state==='published'&&!portalOnly(detail.kind)?<Link className="self-center text-pine-700 underline" to={'/console/slides?'+new URLSearchParams({model:detail.kind,model_version_id:detail.model_version_id,model_environment:detail.environment}).toString()}>{t('使用此模型识别自己的图片')}</Link>:null}
 <Button variant="secondary" disabled={busy||binding(detail)?.current?.release_id!==detail.id} onClick={()=>perform(detail,'rollback')}>{t('恢复上一版本')}</Button>
  </div>
 <p className="text-sm">{detail.checks.publish_error|| (detail.checks.verified_generation?t('切换验证通过')+' · #'+detail.checks.verified_generation:detail.checks.publish_smoke?t('模型加载与试推理通过'):detail.checks.preflight?t('加载验证通过'):'')}</p>
 <details><summary>{t('查看详情')}</summary><pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(detail,null,2)}</pre></details></Card>:null}
 <Card><h3>{t('发布历史')}</h3>{rows.filter(r=>!requestedKind||r.kind===requestedKind).map(r=><button className="block w-full border-b border-sand-300 p-3 text-left text-sm" key={r.id} onClick={()=>setSelected(r.id)}>{r.model_name} · {r.version} · {t(r.kind)} · {t(r.environment==='portal_demo'?'门户演示':'正式部署')} · {t(lifecycleState(r.state))}</button>)}</Card>
 <Card className="space-y-3"><h3>{t(environment==='portal_demo'?'当前演示模型':'正式部署')}</h3>{bindings.filter(b=>b.environment===environment&&(!requestedKind||b.kind===requestedKind)&&(!portalOnly(b.kind)||environment==='portal_demo')).map(b=><div className="rounded border border-sand-300 p-3 text-sm" key={b.environment+b.kind}>{t(b.kind)} · {t(b.environment==='portal_demo'?'门户演示':'正式部署')} · #{b.generation}<p>{b.current?b.current.model_name+' · '+b.current.version:t('原始配置')}</p><p className="break-all font-mono text-xs">{b.current?.weights_sha256}</p></div>)}</Card>
 </div>
}
