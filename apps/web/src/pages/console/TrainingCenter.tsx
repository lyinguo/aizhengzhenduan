import FineTuneReport from '../../components/console/FineTuneReport'
import {lifecycleState} from '../../lib/lifecycleState'
import {useEffect,useState} from 'react'
import {Link,useParams,useSearchParams} from 'react-router-dom'
import {api} from '../../lib/api'
import {Button,Card,ErrorNotice,SectionTitle} from '../../components/ui'
import {t,useI18n} from '../../lib/i18n'
const input='w-full rounded-lg border border-sand-300 bg-white p-2 text-sm'
const phaseNames:Record<string,string>={pending_queue:'队列暂不可用，等待自动重试',cpu_busy:'等待 CPU 空闲',memory_busy:'等待可用内存',gpu_busy:'等待可用显存',worker_busy:'等待前序任务完成'}
function trainingState(run:any){
 const label=t(run.state==='running'?'训练中':run.state==='queued'?'排队中':lifecycleState(run.state))
 return ['pending_queue','queued'].includes(run.state)&&phaseNames[run.phase]?label+' · '+t(phaseNames[run.phase]):label
}
export default function TrainingCenter(){
 useI18n();const {runId}=useParams();const [search]=useSearchParams();const requestedKind=search.get('kind')||'tissue_semantic'
 const [presets,setPresets]=useState<any[]>([])
 const [advanced,setAdvanced]=useState(false)
 const [models,setModels]=useState<any[]>([]),[datasets,setDatasets]=useState<any[]>([]),[runs,setRuns]=useState<any[]>([]),[devices,setDevices]=useState<any>({}),[error,setError]=useState<unknown>(null),[busy,setBusy]=useState(false)
 const requestedModel=search.get('model_id')||'',requestedRevision=search.get('dataset_revision_id')||''
 const [kind,setKind]=useState(requestedKind),[modelId,setModelId]=useState(requestedModel),[revisionId,setRevisionId]=useState(requestedRevision),[baseId,setBaseId]=useState(''),[mode,setMode]=useState('head'),[name,setName]=useState(''),[selected,setSelected]=useState('')
 useEffect(()=>{setAdvanced(false);setKind(requestedKind);setModelId(requestedModel);setRevisionId(requestedRevision);setBaseId('')},[requestedKind,requestedModel,requestedRevision])
 const [config,setConfig]=useState<any>({epochs:3,batch_size:2,learning_rate:.0001,weight_decay:.0001,optimizer:'adamw',validation_frequency:1,early_stopping:3,augment:'flips',device:'cpu',seed:42})
 const load=async()=>setRuns((await api.get<any>('/lifecycle/training')).items)
 useEffect(()=>{void Promise.all([api.get<any>('/lifecycle/catalog'),api.get<any>('/lifecycle/datasets'),api.get<any>('/lifecycle/training-options')]).then(([a,b,c])=>{setModels(a.items);setDatasets(b.items);setDevices(c.devices);setPresets(c.presets)}).catch(setError);void load().catch(setError);const timer=setInterval(()=>void load().catch(setError),2000);return()=>clearInterval(timer)},[])
 const action=async(fn:()=>Promise<unknown>)=>{setBusy(true);setError(null);try{await fn();await load()}catch(e){setError(e)}finally{setBusy(false)}}
 const preset=presets.find(p=>p.kind===kind)
 const simple=!!preset&&!advanced&&(!requestedModel||!modelId||!!requestedRevision||modelId===preset.model_id)
 const activeId=simple?preset.model_id:modelId
 const model=models.find(m=>m.id===activeId),detail=runs.find(r=>r.id===(runId||selected))
 const trainable=models.filter(m=>m.kind===(kind==='tumor_heatmap'?'tissue_semantic':kind)&&m.contract.training_modes.length)
 const maxBatch=model?.contract.max_batch_size||128
 const activeMode=simple?(mode==='full'&&model?.contract.training_modes.includes('full')?'full':'head'):mode
 const activeBase=simple?preset.version_id:baseId
 const classes=Array.from(new Set([...presets.map(p=>p.kind),...models.map(m=>m.kind)]))
 const fields:Record<string,string>={epochs:'训练轮次',batch_size:'每批样本数',learning_rate:'学习率',weight_decay:'权重衰减',validation_frequency:'验证间隔',early_stopping:'早停耐心值',seed:'随机种子'}
 const modes:Record<string,string>={head:'仅微调输出层',full:'全量微调',scratch:'从头训练'}
 const field=(key:string,value:any)=>setConfig((c:any)=>({...c,[key]:value}))
 useEffect(()=>{if(config.batch_size>maxBatch)field('batch_size',maxBatch)},[maxBatch])
 const revisions=datasets.flatMap(d=>['archived','deleted'].includes(d.state)?[]:d.revisions.filter((r:any)=>r.kind===kind&&r.state==='ready'&&r.validation?.state==='ready'&&r.preprocess?.input_size===model?.contract.input_size&&r.preprocess?.normalization===model?.contract.normalization).map((r:any)=>({...r,dataset_name:d.name})))
 const validRevision=revisions.some(r=>r.id===revisionId)
 const bases=models.filter(m=>m.kind===model?.kind&&m.adapter===model?.adapter).flatMap(m=>m.versions.filter((v:any)=>v.weights_state==='verified-local'&&v.status!=='archived'&&(!preset||v.source==='trained'||!['hovernext','bci_generator','shg_generator'].includes(model?.adapter))).map((v:any)=>({...v,model_name:m.name})))
 return <div className="space-y-5"><SectionTitle eyebrow="模型训练" title={t('预置模型微调')} description={t('训练绑定真实数据版本与基础权重；验证集选择最佳检查点，测试集保留给独立评估。')}/>
 <div className="flex flex-wrap gap-4 text-sm"><Link to="/console/data-center">{t('数据集管理中心')}</Link><Link to="/console/catalog">{t('预置模型库')}</Link><Link to="/console/evaluations">{t('独立模型评估')}</Link></div>
 {error?<ErrorNotice error={error}/>:null}
 {!runId&&models.length&&!trainable.length?<Card><p role="status">{t('当前类别尚无可训练适配：预置权重可用于识别，不代表平台已经支持训练该模型。请查看本类模型中的具体阻塞说明。')}</p><Link className="mt-2 inline-block text-pine-700 underline" to={'/console/catalog?kind='+encodeURIComponent(kind)}>{t('本类模型与训练能力')}</Link></Card>:null}
 {!runId?<Card className="space-y-3">
 <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">{presets.map(p=><button key={p.kind} aria-pressed={simple&&kind===p.kind}
 className={'rounded-lg border px-3 py-4 text-left text-sm '+(simple&&kind===p.kind?'border-pine-600 bg-pine-50 text-pine-700':'border-sand-300')}
 onClick={()=>{setAdvanced(false);setKind(p.kind);setModelId('');setBaseId('');setRevisionId('');setMode('head')}}>
 <strong>{t(p.name)}</strong><span className="mt-1 block truncate text-xs" title={p.version}>{p.version||t('待加载')}</span></button>)}</div>
 {simple&&preset.error&&<p role="alert" className="text-coral-600">{preset.error}</p>}
 {simple&&model&&<p className="break-all text-sm">{model.name} · {preset.version} · SHA-256 {preset.sha256?.slice(0,12)}</p>}
 <label className="flex gap-2 text-sm"><input type="checkbox" checked={!simple} onChange={e=>{setAdvanced(e.target.checked);setModelId(e.target.checked?activeId||'':'');setMode('head');setBaseId('');if(!e.target.checked&&!preset)setKind('tissue_semantic')}}/>{t('高级模型与版本选择')}</label>
 <div className="grid gap-3 md:grid-cols-2">
 <label>{t('训练任务名称')}<input className={input} aria-label={t('训练任务名称')} value={name} onChange={e=>setName(e.target.value)}/></label>
 {!simple&&<><label>{t('功能类别')}<select className={input} aria-label={t('功能类别')} value={kind} onChange={e=>{setKind(e.target.value);setModelId('');setRevisionId('');setBaseId('')}}>{classes.map(k=><option key={k} value={k}>{t(k)}</option>)}</select></label>
 <label>{t('选择预置模型')}<select className={input} aria-label={t('选择预置模型')} value={modelId} onChange={e=>{setModelId(e.target.value);setBaseId('');setMode('head')}}><option value="">—</option>{trainable.map(m=><option key={m.id} value={m.id}>{m.name} · {m.adapter}</option>)}</select></label>
 </>}
 <label>{t('不可变数据版本')}<select className={input} aria-label={t('不可变数据版本')} value={validRevision?revisionId:''} onChange={e=>setRevisionId(e.target.value)}><option value="">—</option>{revisions.map(r=><option key={r.id} value={r.id}>{r.dataset_name} · {r.version} · {r.manifest_sha256.slice(0,10)}</option>)}</select></label>
 <label>{t('训练方式')}<select className={input} aria-label={t('训练方式')} value={activeId?activeMode:''} disabled={!activeId} onChange={e=>setMode(e.target.value)}><option value="" disabled>{t('请先选择可训练模型')}</option>{(model?.contract.training_modes||[]).filter((m:string)=>!simple||m!=='scratch').map((m:string)=><option key={m} value={m}>{t(modes[m])}</option>)}</select></label>
 {!simple&&<label>{t('基础权重版本')}<select className={input} aria-label={t('基础权重版本')} value={baseId} disabled={mode==='scratch'} onChange={e=>setBaseId(e.target.value)}><option value="">—</option>{bases.map(v=><option key={v.id} value={v.id}>{v.model_name} · {v.number||v.version} · {v.weights_sha256.slice(0,10)}</option>)}</select></label>
 }
 {Object.keys(fields).filter(k=>!simple||['epochs','batch_size','learning_rate'].includes(k)).map(key=><label key={key}>{t(fields[key])}<input max={key==='batch_size'?maxBatch:undefined} className={input} aria-label={key} type="number" step={key.includes('rate')||key.includes('decay')?'any':'1'} min={key==="learning_rate"?0.00000001:["epochs","batch_size","validation_frequency"].includes(key)?1:0} value={config[key]} onChange={e=>field(key,Number(e.target.value))}/></label>)}
 {!simple&&<label>Optimizer<select className={input} aria-label="Optimizer" value={config.optimizer} onChange={e=>field('optimizer',e.target.value)}><option>adamw</option><option>sgd</option></select></label>}
 <label>{t('数据增强')}<select className={input} aria-label={t('数据增强')} value={config.augment} onChange={e=>field('augment',e.target.value)}><option>flips</option><option>none</option></select></label>
 <label>{t('设备')}<select className={input} aria-label={t('设备')} value={config.device} onChange={e=>field('device',e.target.value)}><option value="cpu" disabled={!devices.cpu?.available}>CPU</option><option value="cuda" disabled={!devices.cuda?.available}>CUDA</option></select></label>
 </div><p className="text-xs">{t('模型输入契约')}：{model?.contract.input_size} · {model?.contract.normalization} · {model?.license}</p>
 {simple&&kind==='tumor_heatmap'&&<p className="text-xs">{t('肿瘤分析与组织分析共用分类器，使用含 tumor 标签的肿瘤分析数据版本。')}</p>}
 {activeId&&!revisions.length&&<p className="text-sm">{t('暂无匹配的数据版本，请按模型输入要求校验并冻结数据集。')} <Link className="underline" to="/console/data-center">{t('数据集管理中心')}</Link></p>}
 {maxBatch<128&&<p className="text-xs">{t('每批样本上限')} · {maxBatch}</p>}
 <Button disabled={busy||!model||!validRevision||!name.trim()||config.batch_size>maxBatch||!model.contract.training_modes.includes(activeMode)||(activeMode!=='scratch'&&!activeBase)} onClick={()=>void action(async()=>{const row=await api.post<any>('/lifecycle/training',{...config,name,model_id:activeId,dataset_revision_id:revisionId,base_version_id:activeMode==='scratch'?null:activeBase,mode:activeMode,preset_kind:simple?kind:null});setSelected(row.id)})}>{t(simple?'提交微调任务':'提交训练任务')}</Button>
 </Card>:null}
 <Card><h3>{t('训练任务监控')}</h3><div className="max-h-64 overflow-auto">{runs.map(r=><Link className="block w-full border-b border-sand-300 p-3 text-left text-sm" key={r.id} to={'/console/training/'+r.id}>{r.config?.version_number&&<strong>{r.config.version_number} · </strong>}{r.name} · {trainingState(r)} · Epoch {r.epoch}/{r.total_epochs}<progress className="ml-3" value={r.progress||0} max={1}/></Link>)}</div></Card>
 {detail?<Card className="space-y-3"><h3>{detail.name} · {trainingState(detail)}</h3><p className="text-sm">{t(presets.find(p=>p.kind===detail.config.task_kind)?.name||detail.config.adapter||detail.phase)} · {t(modes[detail.config.mode]||detail.config.mode)}</p>
 <Link className="text-sm text-pine-700" to={'/console/model-versions?model_id='+detail.model_id}>{t('模型版本管理')}</Link>
 <FineTuneReport run={detail}/>
 <div className="flex gap-3">{['pause','resume','cancel'].map(actionName=><Button key={actionName} variant="secondary" disabled={busy||!(actionName==='pause'?['pending_queue','queued','running']:actionName==='resume'?['paused','failed']:['pending_queue','queued','running','paused']).includes(detail.state)} onClick={()=>void action(()=>api.post('/lifecycle/training/'+detail.id+'/'+actionName,{}))}>{t(actionName==='pause'?'暂停训练':actionName==='resume'?'恢复训练':'取消训练')}</Button>)}</div>
 {detail.model_version_id?<Link to={'/console/evaluations?version='+detail.model_version_id+'&dataset_revision_id='+detail.config.dataset_revision_id}>{t('开始独立评估')}</Link>:null}
 {detail.error?<p role="alert" className="text-coral-600">{detail.error}</p>:null}<details><summary>{t('训练参数与追溯')}</summary><pre className="max-h-64 overflow-auto text-xs">{JSON.stringify({config:detail.config,metrics:detail.metrics,model_version_id:detail.model_version_id},null,2)}</pre>
 <table className="w-full text-sm"><thead><tr><th>Epoch</th><th>Steps</th><th>Loss</th><th>{t('验证指标')}</th></tr></thead><tbody>{(detail.history||[]).map((h:any)=><tr key={h.epoch}><td>{h.epoch}</td><td>{h.steps}</td><td>{h.train_loss?.toFixed(6)}</td><td><pre>{JSON.stringify(h.validation)}</pre></td></tr>)}</tbody></table><pre className="max-h-48 overflow-auto text-xs">{detail.logs}</pre></details>
 </Card>:null}</div>
}
