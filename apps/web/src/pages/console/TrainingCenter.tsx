import {lifecycleState} from '../../lib/lifecycleState'
import {useEffect,useState} from 'react'
import {Link,useParams,useSearchParams} from 'react-router-dom'
import {api} from '../../lib/api'
import {Button,Card,ErrorNotice,SectionTitle} from '../../components/ui'
import {t,useI18n} from '../../lib/i18n'
const input='w-full rounded-lg border border-sand-300 bg-white p-2 text-sm'
export default function TrainingCenter(){
 useI18n();const {runId}=useParams();const [search]=useSearchParams();const requestedKind=search.get('kind')||'fine_tissue'
 const [models,setModels]=useState<any[]>([]),[datasets,setDatasets]=useState<any[]>([]),[runs,setRuns]=useState<any[]>([]),[devices,setDevices]=useState<any>({}),[error,setError]=useState<unknown>(null),[busy,setBusy]=useState(false)
 const requestedModel=search.get('model_id')||'',requestedRevision=search.get('dataset_revision_id')||''
 const [kind,setKind]=useState(requestedKind),[modelId,setModelId]=useState(requestedModel),[revisionId,setRevisionId]=useState(requestedRevision),[baseId,setBaseId]=useState(''),[mode,setMode]=useState('full'),[name,setName]=useState(''),[selected,setSelected]=useState('')
 useEffect(()=>{setKind(requestedKind);setModelId(requestedModel);setRevisionId(requestedRevision);setBaseId('')},[requestedKind,requestedModel,requestedRevision])
 const [config,setConfig]=useState<any>({epochs:3,batch_size:8,learning_rate:.0001,weight_decay:.0001,optimizer:'adamw',validation_frequency:1,early_stopping:3,augment:'flips',device:'cpu',seed:42})
 const load=async()=>setRuns((await api.get<any>('/lifecycle/training')).items)
 useEffect(()=>{void Promise.all([api.get<any>('/lifecycle/catalog'),api.get<any>('/lifecycle/datasets'),api.get<any>('/lifecycle/training-options')]).then(([a,b,c])=>{setModels(a.items);setDatasets(b.items);setDevices(c.devices)}).catch(setError);void load().catch(setError);const timer=setInterval(()=>void load().catch(setError),2000);return()=>clearInterval(timer)},[])
 const action=async(fn:()=>Promise<unknown>)=>{setBusy(true);setError(null);try{await fn();await load()}catch(e){setError(e)}finally{setBusy(false)}}
 const model=models.find(m=>m.id===modelId),detail=runs.find(r=>r.id===(runId||selected))
 const trainable=models.filter(m=>m.kind===kind&&m.contract.training_modes.length)
 const revisions=datasets.flatMap(d=>['archived','deleted'].includes(d.state)?[]:d.revisions.filter((r:any)=>r.kind===kind&&r.state==='ready').map((r:any)=>({...r,dataset_name:d.name})))
 const bases=models.filter(m=>m.kind===kind&&m.adapter===model?.adapter).flatMap(m=>m.versions.filter((v:any)=>v.weights_state==='verified-local'&&v.status!=='archived').map((v:any)=>({...v,model_name:m.name})))
 const field=(key:string,value:any)=>setConfig((c:any)=>({...c,[key]:value}))
 return <div className="space-y-5"><SectionTitle eyebrow="模型训练" title={t('版本化模型训练')} description={t('训练绑定真实数据版本与基础权重；验证集选择最佳检查点，测试集保留给独立评估。')}/>
 <div className="flex flex-wrap gap-4 text-sm"><Link to="/console/data-center">{t('数据集管理中心')}</Link><Link to="/console/catalog">{t('预置模型库')}</Link><Link to="/console/evaluations">{t('独立模型评估')}</Link></div>
 {error?<ErrorNotice error={error}/>:null}
 {!runId&&models.length&&!trainable.length?<Card><p role="status">{t('当前类别尚无可训练适配：预置权重可用于识别，不代表平台已经支持训练该模型。请查看本类模型中的具体阻塞说明。')}</p><Link className="mt-2 inline-block text-pine-700 underline" to={'/console/catalog?kind='+encodeURIComponent(kind)}>{t('本类模型与训练能力')}</Link></Card>:null}
 {!runId?<Card className="space-y-3"><div className="grid gap-3 md:grid-cols-2">
 <label>{t('训练任务名称')}<input className={input} aria-label={t('训练任务名称')} value={name} onChange={e=>setName(e.target.value)}/></label>
 <label>{t('功能类别')}<select className={input} aria-label={t('功能类别')} value={kind} onChange={e=>{setKind(e.target.value);setModelId('');setRevisionId('');setBaseId('')}}>{[...new Set(models.map(m=>m.kind))].map(k=><option key={k} value={k}>{t(k)}</option>)}</select></label>
 <label>{t('选择预置模型')}<select className={input} aria-label={t('选择预置模型')} value={modelId} onChange={e=>{setModelId(e.target.value);setBaseId('')}}><option value="">—</option>{trainable.map(m=><option key={m.id} value={m.id}>{m.name} · {m.adapter}</option>)}</select></label>
 <label>{t('不可变数据版本')}<select className={input} aria-label={t('不可变数据版本')} value={revisionId} onChange={e=>setRevisionId(e.target.value)}><option value="">—</option>{revisions.map(r=><option key={r.id} value={r.id}>{r.dataset_name} · {r.version} · {r.manifest_sha256.slice(0,10)}</option>)}</select></label>
 <label>{t('训练方式')}<select className={input} aria-label={t('训练方式')} value={modelId?mode:''} disabled={!modelId} onChange={e=>setMode(e.target.value)}><option value="" disabled>{t('请先选择可训练模型')}</option>{(model?.contract.training_modes||[]).map((m:string)=><option key={m}>{m}</option>)}</select></label>
 <label>{t('基础权重版本')}<select className={input} aria-label={t('基础权重版本')} value={baseId} disabled={mode==='scratch'} onChange={e=>setBaseId(e.target.value)}><option value="">—</option>{bases.map(v=><option key={v.id} value={v.id}>{v.model_name} · {v.version} · {v.weights_sha256.slice(0,10)}</option>)}</select></label>
 {['epochs','batch_size','learning_rate','weight_decay','validation_frequency','early_stopping','seed'].map(key=><label key={key}>{key}<input className={input} aria-label={key} type="number" step={key.includes('rate')||key.includes('decay')?'any':'1'} value={config[key]} onChange={e=>field(key,Number(e.target.value))}/></label>)}
 <label>Optimizer<select className={input} aria-label="Optimizer" value={config.optimizer} onChange={e=>field('optimizer',e.target.value)}><option>adamw</option><option>sgd</option></select></label>
 <label>{t('数据增强')}<select className={input} aria-label={t('数据增强')} value={config.augment} onChange={e=>field('augment',e.target.value)}><option>flips</option><option>none</option></select></label>
 <label>{t('设备')}<select className={input} aria-label={t('设备')} value={config.device} onChange={e=>field('device',e.target.value)}><option value="cpu" disabled={!devices.cpu?.available}>CPU</option><option value="cuda" disabled={!devices.cuda?.available}>CUDA</option></select></label>
 </div><p className="text-xs">{t('模型输入契约')}：{model?.contract.input_size} · {model?.contract.normalization} · {model?.license}</p>
 <Button disabled={busy||!modelId||!revisionId||!name||(mode!=='scratch'&&!baseId)} onClick={()=>void action(async()=>{const row=await api.post<any>('/lifecycle/training',{...config,name,model_id:modelId,dataset_revision_id:revisionId,base_version_id:mode==='scratch'?null:baseId,mode});setSelected(row.id)})}>{t('创建真实训练任务')}</Button>
 </Card>:null}
 <Card><h3>{t('训练任务监控')}</h3><div className="max-h-64 overflow-auto">{runs.map(r=><button className="block w-full border-b border-sand-300 p-3 text-left text-sm" key={r.id} onClick={()=>setSelected(r.id)}><Link to={'/console/training/'+r.id}>{r.name}</Link> · {t(lifecycleState(r.state))} · Epoch {r.epoch}/{r.total_epochs}<progress className="ml-3" value={r.progress||0} max={1}/></button>)}</div></Card>
 {detail?<Card className="space-y-3"><h3>{detail.name} · {t(lifecycleState(detail.state))}</h3><p className="font-mono text-xs">{detail.id} · {detail.phase} · {detail.artifact_dir}</p>
 <div className="flex gap-3">{['pause','resume','cancel'].map(actionName=><Button key={actionName} variant="secondary" disabled={busy||!(actionName==='pause'?['queued','running']:actionName==='resume'?['paused','failed']:['queued','running','paused']).includes(detail.state)} onClick={()=>void action(()=>api.post('/lifecycle/training/'+detail.id+'/'+actionName,{}))}>{t(actionName==='pause'?'暂停训练':actionName==='resume'?'恢复训练':'取消训练')}</Button>)}</div>
 {detail.model_version_id?<Link to={'/console/evaluations?version='+detail.model_version_id+'&dataset_revision_id='+detail.config.dataset_revision_id}>{t('开始独立评估')}</Link>:null}
 {detail.error?<p role="alert" className="text-coral-600">{detail.error}</p>:null}<pre className="max-h-64 overflow-auto text-xs">{JSON.stringify({config:detail.config,metrics:detail.metrics,model_version_id:detail.model_version_id},null,2)}</pre>
 <table className="w-full text-sm"><thead><tr><th>Epoch</th><th>Steps</th><th>Loss</th><th>{t('验证指标')}</th></tr></thead><tbody>{detail.history.map((h:any)=><tr key={h.epoch}><td>{h.epoch}</td><td>{h.steps}</td><td>{h.train_loss?.toFixed(6)}</td><td><pre>{JSON.stringify(h.validation)}</pre></td></tr>)}</tbody></table><pre className="max-h-48 overflow-auto text-xs">{detail.logs}</pre>
 </Card>:null}</div>
}
