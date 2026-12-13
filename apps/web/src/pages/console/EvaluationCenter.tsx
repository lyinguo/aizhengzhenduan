import {Comparison} from '../../components/console/FineTuneReport'
import {lifecycleState} from '../../lib/lifecycleState'
import {useEffect,useState} from 'react'
import {Link,useParams,useSearchParams} from 'react-router-dom'
import {api,apiFetch} from '../../lib/api'
import {Button,Card,ErrorNotice,SectionTitle} from '../../components/ui'
import {t,useI18n} from '../../lib/i18n'
const input='w-full rounded-lg border border-sand-300 bg-white p-2 text-sm'
export default function EvaluationCenter(){
 useI18n();const {evaluationId}=useParams();const [search]=useSearchParams()
 const [models,setModels]=useState<any[]>([]),[datasets,setDatasets]=useState<any[]>([]),[rows,setRows]=useState<any[]>([]),[error,setError]=useState<unknown>(null),[busy,setBusy]=useState(false)
 const [version,setVersion]=useState(search.get('version')||''),[revision,setRevision]=useState(search.get('dataset_revision_id')||''),[selected,setSelected]=useState('')
 const [policy,setPolicy]=useState<any>({psnr:20,max_mae:.15,typed_pixel_accuracy:.5,accuracy:.7,macro_f1:.6,mean_iou:.5,mean_dice:.6,min_samples:30,min_class_support:1,max_regression:.05})
 const load=async()=>setRows((await api.get<any>('/lifecycle/evaluations')).items)
 useEffect(()=>{void Promise.all([api.get<any>('/lifecycle/catalog'),api.get<any>('/lifecycle/datasets')]).then(([a,b])=>{setModels(a.items);setDatasets(b.items)}).catch(setError);void load().catch(setError);const timer=setInterval(()=>void load().catch(setError),2000);return()=>clearInterval(timer)},[])
 const versions=models.filter(m=>m.contract.training_modes.length).flatMap(m=>m.versions.filter((v:any)=>v.weights_state==='verified-local'&&v.status!=='archived'&&(!['shg_generator','bci_generator','hovernext'].includes(m.adapter)||v.source==='trained')).map((v:any)=>({...v,model:m})))
 const target=versions.find(v=>v.id===version),detail=rows.find(r=>r.id===(evaluationId||selected))
 const revisions=datasets.flatMap(d=>['archived','deleted'].includes(d.state)?[]:d.revisions.filter((r:any)=>r.kind===(target?.params?.lifecycle_kind||target?.model.kind)&&r.preprocess?.input_size===target?.model.contract.input_size&&r.preprocess?.normalization===target?.model.contract.normalization).map((r:any)=>({...r,dataset_name:d.name})))
 const pair=['shg_generator','bci_generator'].includes(target?.model.adapter)
 const cells=target?.model.adapter==='hovernext'
 const thresholds=pair?['psnr','max_mae']:cells?['mean_iou','mean_dice','typed_pixel_accuracy']:target?.model.adapter==='lung_unet'?['mean_iou','mean_dice']:['accuracy','macro_f1']
 const captions:Record<string,string>={psnr:'最低峰值信噪比 (dB)',max_mae:'最大平均绝对误差',mean_iou:'最低 IoU',mean_dice:'最低 Dice',typed_pixel_accuracy:'最低分型像素准确率',min_samples:'最低测试样本数',min_class_support:'每类最低样本或像素数',max_regression:pair?'允许信噪比下降 (dB)':'允许主指标下降',accuracy:'最低准确率',macro_f1:'最低宏平均 F1'}
 const gates:Record<string,string>={psnr:'峰值信噪比',mae:'平均绝对误差',dice:'前景 Dice',iou:'前景 IoU',typed_pixel_accuracy:'分型像素准确率',class_support:'每类样本或像素数',baseline_regression:'相对初始模型的退步幅度',accuracy:'准确率',macro_f1:'宏平均 F1',mean_iou:'平均 IoU',mean_dice:'平均 Dice'}
 const failed=Object.keys(detail?.result?.gates||{}).filter(key=>!detail.result.gates[key])
 const action=async(fn:()=>Promise<unknown>)=>{setBusy(true);setError(null);try{await fn();await load()}catch(e){setError(e)}finally{setBusy(false)}}
 const download=async()=>{const response=await apiFetch<Response>('/lifecycle/evaluations/'+detail.id+'/export',{raw:true});const url=URL.createObjectURL(await response.blob());const a=document.createElement('a');a.href=url;a.download='evaluation-'+detail.id+'.json';a.click();URL.revokeObjectURL(url)}
 return <div className="space-y-5"><SectionTitle eyebrow="独立评估" title={t('独立模型评估')} description={t('仅使用保留测试集，保存原始权重对照、验收阈值和追溯信息。')}/><Link to="/console/training">{t('训练中心')}</Link>{error?<ErrorNotice error={error}/>:null}
 {!evaluationId?<Card className="space-y-4"><label>{t('模型版本')}<select aria-label={t('模型版本')} className={input} value={version} onChange={e=>{setVersion(e.target.value);setRevision('')}}><option value="">—</option>{versions.map(v=><option key={v.id} value={v.id}>{v.model.name} · {v.number||v.version} · {v.status}</option>)}</select></label>
 <label>{t('不可变数据版本')}<select aria-label={t('不可变数据版本')} className={input} value={revision} onChange={e=>setRevision(e.target.value)}><option value="">—</option>{revisions.map(r=><option key={r.id} value={r.id}>{r.dataset_name} · {r.version}</option>)}</select></label>
 <div className="grid grid-cols-2 gap-3 md:grid-cols-3">{thresholds.concat(pair?['min_samples','max_regression']:['min_samples','min_class_support','max_regression']).map(key=><label key={key}>{t(captions[key])}<input className={input} aria-label={key} type="number" step="any" value={policy[key]} onChange={e=>setPolicy((p:any)=>({...p,[key]:Number(e.target.value)}))}/></label>)}</div>
 <p className="text-sm">{t('测试集不得参与训练；本次评估不构成临床有效性证明。')}</p><Button disabled={busy||!target||!revisions.some(r=>r.id===revision)} onClick={()=>void action(async()=>{const row=await api.post<any>('/lifecycle/evaluations',{...policy,model_version_id:version,dataset_revision_id:revision,device:'cpu'});setSelected(row.id)})}>{t('开始独立评估')}</Button></Card>:null}
 <Card><h3>{t('评估记录')}</h3>{rows.map(r=><Link className="block border-b border-sand-300 py-3 text-sm" key={r.id} to={'/console/evaluations/'+r.id}>{r.model_version_id.slice(0,8)} · {t(lifecycleState(r.state))} · {r.created_at}</Link>)}</Card>
 {detail?<Card className="space-y-3"><h3>{t('评估结果')} · {t(lifecycleState(detail.state))}</h3>{detail.error?<p role="alert">{detail.error}</p>:null}
 <div className="flex flex-wrap gap-3"><Button onClick={()=>void action(download)}>{t('导出评估报告')}</Button>{detail.state==='passed'&&['macro_f1','mean_iou'].includes(detail.result?.score_key)&&<Link to={'/console/releases?version='+detail.model_version_id}>{t('模型上架管理')}</Link>}</div>
 {failed.length>0&&<p className="text-coral-600">{t('未通过项目')} · {failed.map(k=>t(gates[k]||k)).join('、')}</p>}
 {detail.result?.baseline?<Comparison metrics={detail.result}/>:<div className="overflow-auto"><table className="w-full text-sm"><thead><tr><th>{t('指标')}</th><th>{t('当前版本')}</th><th>{t('基础权重对照')}</th></tr></thead><tbody>{['accuracy','macro_precision','macro_recall','macro_f1','auc','mean_iou','mean_dice','samples'].filter(k=>detail.result?.metrics?.[k]!=null).map(k=><tr key={k}><td>{k}</td><td>{detail.result.metrics[k]}</td><td>{detail.result.baseline?.[k]??'—'}</td></tr>)}</tbody></table></div>}
 <details><summary>{t("评估详情")}</summary><pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(detail,null,2)}</pre></details></Card>:null}</div>
}

