import { modelLabel } from '../../lib/clinicalPresentation'
import { metricChange, repeatsMae } from '../../lib/evaluationProgress'
import {t} from '../../lib/i18n'

const labels:Record<string,string>={accuracy:'准确率',macro_f1:'宏平均 F1',macro_precision:'宏平均精确率',macro_recall:'宏平均召回率',
  mean_iou:'平均 IoU',mean_dice:'平均 Dice',dice:'前景 Dice',iou:'前景 IoU',typed_pixel_accuracy:'细胞分型像素准确率',
  mae:'平均绝对误差',psnr:'峰值信噪比 (dB)',loss:'损失'}
const fmt=(v:number)=>Number.isFinite(v)?v.toFixed(5):'—'

export function Comparison({metrics}:{metrics:any}){
  const final=metrics?.validation || metrics?.metrics
  if(!metrics?.baseline||!final)return null
  return <div className="space-y-2">
    {metrics.best_epoch && <h4 className="font-semibold">{t('验证集对照')} · {t('最佳轮次')} {metrics.best_epoch}</h4>}
    {(metrics.head_changed||metrics.base_head_reinitialized)&&<p>{t('新增类别使用新初始化的输出层参数，对照值来自适配后的初始模型。')}</p>}
    <table className="w-full text-left text-sm"><thead><tr><th>{t('指标')}</th><th>{t('微调前')}</th><th>{t('微调后')}</th><th>{t('变化')}</th></tr></thead>
      <tbody>{Object.keys(labels).filter(k=>Number.isFinite(final[k])&&Number.isFinite(metrics.baseline[k])
        && !(k==='loss' && repeatsMae(final) && repeatsMae(metrics.baseline))).map(key=>{
        const { delta, label }=metricChange(key,final[key],metrics.baseline[key])!
        return <tr key={key} className="border-t border-sand-200"><td className="py-2">{t(labels[key])}</td>
          <td>{fmt(metrics.baseline[key])}</td><td>{fmt(final[key])}</td><td>{t(label)} {delta!==0 && (delta>0?'+':'')+fmt(delta)}</td></tr>
      })}</tbody>
    </table>
    {metrics.validation && <p className="text-xs text-ink-500">{t('验证集用于选择训练轮次，上架评估另用独立测试集。')}</p>}
  </div>
}

export default function FineTuneReport({run}:{run:any}){
  const info=run.metrics||{}, cfg=run.config||{}
  const kind=run.kind || cfg.task_kind || cfg.lifecycle_kind
  const history=run.history || []
  const losses=history.map((h:any)=>h.train_loss)
  const high=Math.max(...losses,1e-9)
  const points=losses.map((loss:number,i:number)=>[10+580*i/Math.max(1,losses.length-1),135-120*loss/high])
  return <div className="space-y-3">
    <div className="grid gap-3 rounded-xl bg-sand-50 p-4 text-sm md:grid-cols-2">
      <div>{t('初始版本')} · {run.base_identity ? modelLabel(kind, run.base_identity, t) : t(cfg.mode === 'scratch' ? '从头训练' : '未登记')}</div>
      <div>{t('数据集')} · {cfg.dataset_name||run.dataset_id} · {cfg.dataset_version||cfg.dataset_revision_id}</div>
      <div>{t('训练步数')} · {info.steps||0} · Loss {fmt(info.loss)}</div>
      <div>{t('训练耗时')} · {info.elapsed_seconds||0} s · {cfg.device}</div>
      <div>{t('训练轮次')} {run.epoch}/{run.total_epochs} · {Math.round((run.progress||0)*100)}%</div>
      <div>{t('新版本')} · {modelLabel(kind, run, t)}</div>
      {info.weights_path&&<details className="break-all md:col-span-2"><summary className="cursor-pointer text-xs">{t('查看权重路径')}</summary>{info.weights_path}</details>}
    </div>
    {losses.length>0&&<figure className="rounded-xl border border-sand-300 p-3">
      <figcaption className="text-sm">{t('训练损失曲线')} · {fmt(losses[0])} → {fmt(losses[losses.length-1])}</figcaption>
      <svg role="img" aria-label={t('训练损失曲线')} viewBox="0 0 600 150" className="max-h-52 w-full">
        <path d="M10 15V135H590" stroke="#b7c6da" fill="none"/>
        <polyline points={points.map((p:number[])=>p.join(',')).join(' ')} stroke="#315cc7" strokeWidth="2" fill="none"/>
        {points.map(([x,y]:number[],index:number)=><circle key={index} cx={x} cy={y} r={points.length>80?1:3} fill="#315cc7"><title>Epoch {index+1} · {fmt(losses[index])}</title></circle>)}
      </svg>
    </figure>}
    <Comparison metrics={info}/>
  </div>
}
