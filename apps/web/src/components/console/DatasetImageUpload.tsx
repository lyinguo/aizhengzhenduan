import {useRef,useState} from 'react'
import {uploadDataset} from '../../lib/datasetUpload'
import {BatchProgress} from './DatasetBatch'
import {Button,ErrorNotice} from '../ui'
import {t,useI18n} from '../../lib/i18n'

export default function DatasetImageUpload({datasetId,labels,disabled,onUploaded,onBusyChange}: {
  datasetId:string;labels:any[];disabled:boolean;onUploaded:()=>Promise<void>;onBusyChange:(value:boolean)=>void
}) {
  useI18n()
  const [files,setFiles]=useState<File[]>([]),[label,setLabel]=useState(''),[group,setGroup]=useState(''),[split,setSplit]=useState('train')
  const [busy,setBusy]=useState(false),[error,setError]=useState<unknown>(null),[saved,setSaved]=useState<any>(null)
  const [progress,setProgress]=useState(0)
  const inputRef=useRef<HTMLInputElement>(null)
  const options=labels.map(item=>({key:String(typeof item==='object'?item.key:item),name:String(typeof item==='object'?(item.name||item.key):item)}))
  const total=files.reduce((sum,file)=>sum+file.size,0)
  const valid=files.length>0&&files.length<=500&&total<=512*1024**2&&label.trim()&&group.trim()
  const field='w-full rounded-lg border border-sand-300 bg-white p-2 text-sm'
  const submit=async()=>{
    if (!valid || disabled || busy) return
    setBusy(true);onBusyChange(true);setError(null);setSaved(null)
    try {
      const form=new FormData();form.append('label',label.trim());form.append('group_id',group.trim());form.append('split',split)
      files.forEach(file=>form.append('files',file))
      const result=await uploadDataset('/lifecycle/datasets/'+datasetId+'/images',form,setProgress)
      setSaved(result);setFiles([]);if(inputRef.current)inputRef.current.value=''
      await onUploaded()
    } catch(err){setError(err)} finally{setBusy(false);onBusyChange(false)}
  }
  return <section aria-label={t('直接上传分类图片')} className="space-y-4 rounded-xl border border-sand-300 bg-white p-5 text-sm">
    <p className="text-ink-500">{t('每批选择同一类别、同一来源的图片。来源分组请填写去标识化编号。')}</p>
    <div className="grid gap-3 md:grid-cols-3">
      <label>{t('类别标签')}{options.length?<select aria-label={t('上传类别标签')} className={field} value={label} disabled={disabled||busy} onChange={e=>setLabel(e.target.value)}><option value="">—</option>{options.map(option=><option value={option.key} key={option.key}>{t(option.name)}</option>)}</select>:<input aria-label={t('上传类别标签')} className={field} value={label} disabled={disabled||busy} onChange={e=>setLabel(e.target.value)}/>}</label>
      <label>{t('来源分组（患者或切片编号）')}<input aria-label={t('来源分组（患者或切片编号）')} className={field} value={group} disabled={disabled||busy} onChange={e=>setGroup(e.target.value)}/></label>
      <label>{t('数据划分')}<select aria-label={t('上传数据划分')} className={field} value={split} disabled={disabled||busy} onChange={e=>setSplit(e.target.value)}><option value="train">{t('训练集')}</option><option value="val">{t('验证集')}</option><option value="test">{t('测试集')}</option></select></label>
    </div>
    <input className="w-full rounded-xl border border-dashed border-sand-300 bg-sand-50 p-4 file:mr-3 file:rounded-lg file:border-0 file:bg-pine-100 file:px-3 file:py-2 file:text-pine-700" ref={inputRef} aria-label={t('选择分类图片')} type="file" accept=".png,.jpg,.jpeg,.tif,.tiff,.bmp,.webp" multiple disabled={disabled||busy} onChange={e=>{setFiles(Array.from(e.target.files||[]));setSaved(null);setError(null)}}/>
    <p className="text-xs">{t('每批最多500张、合计512 MiB，可分批上传。')}{files.length?` ${files.length} · ${(total/1024**2).toFixed(1)} MiB`:''}</p>
    <Button disabled={disabled||busy||!valid} loading={busy} onClick={()=>void submit()}>{t(busy?'正在上传并校验图片':'上传所选图片')}</Button>
    {busy && !saved && <BatchProgress progress={progress}/>}
    {error?<div role="alert" className="whitespace-pre-line break-all"><ErrorNotice error={error}/></div>:null}
    {saved?<div role="status" className="text-sm text-pine-700"><p>{t('图片已实际保存')}：{saved.created} · {t('当前样本总数')}：{saved.item_count}</p></div>:null}
  </section>
}
