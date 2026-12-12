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
 const requestedKind=search.get('kind')||''
 const [version,setVersion]=useState(search.get('version')||''),[environment,setEnvironment]=useState(search.get('environment')==='production'?'production':'portal_demo'),[use,setUse]=useState('research'),[notes,setNotes]=useState(''),[selected,setSelected]=useState('')
 const load=async()=>{const [a,b,c]=await Promise.all([api.get<any>('/lifecycle/catalog'),api.get<any>('/lifecycle/evaluations'),api.get<any>('/lifecycle/releases')]);setModels(a.items);setEvaluations(b.items);setRows(c.items);setBindings(c.bindings)}
 useEffect(()=>{void load().catch(setError)},[])
 const versions=models.filter(m=>!requestedKind||m.kind===requestedKind).flatMap(m=>m.versions.map((v:any)=>({...v,model:m}))),target=versions.find(v=>v.id===version)
 const latest=evaluations.find(e=>e.model_version_id===version),detail=rows.find(r=>r.id===selected)
 const binding=(row:any)=>bindings.find(b=>b.kind===row.kind&&b.environment===row.environment)
 const act=async(fn:()=>Promise<unknown>)=>{setBusy(true);setError(null);try{await fn();await load()}catch(e){setError(e)}finally{setBusy(false)}}
 const perform=(row:any,action:string)=>void act(async()=>{await api.post('/lifecycle/releases/'+row.id+'/'+action,['publish','rollback'].includes(action)?{expected_generation:binding(row)?.generation||0}:{})})
 return <div className="space-y-5"><SectionTitle eyebrow="模型发布" title={t('模型上架与门户切换')} description={t('独立评估、管理员审核、真实加载烟测通过后，才替换选定环境；原版本保留以便回滚。')}/>
 <div className="flex gap-4"><Link to="/console/evaluations">{t('独立模型评估')}</Link><Link to="/console/catalog">{t('预置模型库')}</Link></div>{error?<ErrorNotice error={error}/>:null}
 {requestedKind?<p className="text-sm">{t('功能类别')}：{t(requestedKind)} · {t('训练完成不等于已上架；这里只列出同类且独立评估通过的版本。')}</p>:null}
 <Card className="space-y-3"><h3>{t('申请发布')}</h3><div className="grid gap-3 md:grid-cols-2">
 <label>{t('模型版本')}<select className={input} aria-label={t('模型版本')} value={version} onChange={e=>setVersion(e.target.value)}><option value="">—</option>{versions.filter(v=>evaluations.find(e=>e.model_version_id===v.id)?.state==='passed'&&v.status!=='archived').map(v=><option key={v.id} value={v.id}>{v.model.name} · {v.version}</option>)}</select></label>
 <label>{t('发布环境')}<select className={input} aria-label={t('发布环境')} value={environment} onChange={e=>setEnvironment(e.target.value)}><option value="portal_demo">{t('门户演示')}</option><option value="production">{t('正式部署')}</option></select></label>
 <label>{t('使用范围')}<select className={input} aria-label={t('使用范围')} value={use} onChange={e=>setUse(e.target.value)}><option value="research">{t('科研教学')}</option><option value="commercial">{t('商业使用（需许可证允许）')}</option></select></label>
 <label>{t('发布说明')}<input className={input} aria-label={t('发布说明')} value={notes} onChange={e=>setNotes(e.target.value)}/></label></div>
 <p className="text-xs">{target?.model.kind} · {target?.model.license} · {latest?.state}</p>
 <Button disabled={busy||!target||latest?.state!=='passed'} onClick={()=>void act(async()=>{const row=await api.post<any>('/lifecycle/releases',{kind:target.model.kind,model_version_id:version,evaluation_id:latest.id,environment,intended_use:use,notes});setSelected(row.id)})}>{t('创建发布申请')}</Button></Card>
 <Card className="space-y-3"><h3>{t('当前演示与正式模型')}</h3>{bindings.filter(b=>!requestedKind||b.kind===requestedKind).map(b=><div className="rounded border border-sand-300 p-3 text-sm" key={b.environment+b.kind}>{t(b.kind)} · {t(b.environment==='portal_demo'?'门户演示':'正式部署')} · #{b.generation}<p>{b.current?b.current.model_name+' · '+b.current.version:t('原始配置')}</p><p className="break-all font-mono text-xs">{b.current?.weights_sha256}</p></div>)}</Card>
 <Card><h3>{t('发布历史')}</h3>{rows.filter(r=>!requestedKind||r.kind===requestedKind).map(r=><button className="block w-full border-b border-sand-300 p-3 text-left text-sm" key={r.id} onClick={()=>setSelected(r.id)}>{r.model_name} · {r.version} · {r.environment} · {t(lifecycleState(r.state))}</button>)}</Card>
 {detail?<Card className="space-y-3"><h3>{detail.model_name} · {detail.version} · {t(lifecycleState(detail.state))}</h3><div className="flex flex-wrap gap-3">
 <Button disabled={busy} onClick={()=>perform(detail,'check')}>{t('发布前真实烟测')}</Button>
 <Button disabled={busy||detail.state!=='pending_review'} onClick={()=>perform(detail,'approve')}>{t('审核通过')}</Button>
 <Button disabled={busy||detail.state!=='approved'} onClick={()=>perform(detail,'publish')}>{t('发布并替换当前模型')}</Button>
 {detail.state==='published'?<Link className="self-center text-pine-700 underline" to={'/console/slides?'+new URLSearchParams({model:detail.kind,model_version_id:detail.model_version_id,model_environment:detail.environment}).toString()}>{t('使用此模型识别自己的图片')}</Link>:null}
 <Button variant="secondary" disabled={busy||binding(detail)?.current?.release_id!==detail.id} onClick={()=>perform(detail,'rollback')}>{t('恢复上一版本')}</Button>
 </div><pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(detail,null,2)}</pre></Card>:null}</div>
}

