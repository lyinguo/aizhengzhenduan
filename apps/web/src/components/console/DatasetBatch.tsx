import { useEffect, useState } from 'react'
import { DatasetFiles, PackageFeedback, usePackagePreview } from './DatasetFiles'
import { customClasses } from '../../lib/datasetPreview'
import { Link } from 'react-router-dom'
import { trainingLabel, compareFamilies } from '../../lib/clinicalPresentation'
import { api, apiFetch } from '../../lib/api'
import { packageTemplate, importDatasetFiles } from '../../lib/datasetUpload'
import { t } from '../../lib/i18n'
import { Button, Card, ErrorNotice } from '../ui'

export function BatchProgress({progress}: {progress: number}) {
  return <div role="status" className="space-y-1 text-sm text-pine-700">
    <span>{progress < 100 ? t('上传中') + ' ' + progress + '%' : t('文件已传输，正在校验')}</span>
    <progress aria-label={t('上传进度')} className="block w-full accent-pine-600" max={100} value={progress}/>
  </div>
}

export function DatasetPackage({detail, disabled, setBusy, refresh}: {
  detail:any, disabled:boolean, setBusy:(value:boolean)=>void, refresh:()=>Promise<void>
}) {
  const [files,setFiles]=useState<File[]>([])
  const [progress,setProgress]=useState<number>()
  const [saved,setSaved]=useState<any>()
  const [error,setError]=useState<unknown>()
  const manifest=packageTemplate(detail)
  const preview=usePackagePreview(detail.kind, files)
  const inspect=customClasses(detail.kind) && detail.source_info?.format_version === 2
  const download=()=>{
    const url=URL.createObjectURL(new Blob([JSON.stringify(manifest,null,2)],{type:'application/json'}))
    const a=document.createElement('a')
    a.download='manifest.json';a.href=url;a.click()
    window.setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
  const submit=async()=>{
    if(!files.length || disabled || (inspect && preview.inspecting)) return
    setBusy(true);setError(undefined);setSaved(undefined)
    try {
      const result=await importDatasetFiles(files,{dataset_id:detail.id},setProgress)
      setSaved(result);setFiles([])
      await refresh()
    } catch(e){setError(e)} finally{setBusy(false);setProgress(undefined)}
  }
  return <section className="space-y-3 rounded-xl border border-sand-300 bg-sand-50 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{t('批量上传数据集')}</h3>
      <Button size="sm" variant="secondary" onClick={download}>{t('下载清单模板')}</Button>
    </div>
    <DatasetFiles kind={detail.kind} dataType={detail.data_type} classes={manifest.classes} files={files}
      onChange={batch=>{setFiles(batch);setError(null);setSaved(undefined)}} disabled={disabled}/>
    {inspect && <PackageFeedback {...preview} append={detail.item_count > 0} />}
    <details className="text-xs"><summary className="cursor-pointer text-pine-700">{t('使用清单导入（可选）')}</summary><p className="text-xs leading-5 text-ink-500">{t('将 manifest.json 放在 ZIP 根目录。请替换示例编号及文件路径，同一患者使用相同的去标识化分组。解压后最多 512 MiB、5000 个文件。')}</p>

      <pre className="mt-2 max-h-56 overflow-auto rounded-lg bg-white p-3">{JSON.stringify({...manifest,samples:manifest.samples.slice(0,1)},null,2)}</pre>
      {detail.task_type==='instance' && <pre className="mt-2 overflow-auto">{JSON.stringify({sample_id:manifest.samples[0].id,instances:[{type:manifest.classes[0],points:[[1,1],[8,1],[6,8]]}]},null,2)}</pre>}
    </details>
    <div className="flex flex-wrap items-center gap-3">
      <Button disabled={disabled||!files.length||(inspect && preview.inspecting)} onClick={()=>void submit()}>{t('上传并校验')}</Button>
    </div>
    {progress!==undefined && <BatchProgress progress={progress}/>}
    {saved && <p role="status" className="text-sm text-pine-700">{t('上传完成')} · {saved.created} {t('样本')} · {saved.validation.state==='ready'?t('数据校验通过'):t('已保存，需补充数据')}</p>}
    {error ? <div role="alert" className="whitespace-pre-line break-all"><ErrorNotice error={error}/></div> : null}
  </section>
}

function Preview({path,alt}:{path:string,alt:string}) {
  const [src,setSrc]=useState('')
  useEffect(()=>{
    const controller=new AbortController()
    let url=''
    setSrc('')
    apiFetch<Response>(path,{raw:true,signal:controller.signal}).then(r=>r.blob()).then(blob=>{
      if(!controller.signal.aborted){url=URL.createObjectURL(blob);setSrc(url)}
    }).catch(()=>{if(!controller.signal.aborted)setSrc('failed')})
    return ()=>{controller.abort();if(url)URL.revokeObjectURL(url)}
  },[path])
  return src && src!=='failed'? <img src={src} className="h-32 min-w-0 flex-1 rounded-md bg-sand-50 object-contain" alt={alt}/> :
    <span className="grid h-32 flex-1 place-items-center bg-sand-50">{src?t('无法预览'):t('加载中…')}</span>
}

const parts:Record<string,string>={train:'训练集',val:'验证集',test:'测试集'}
export function SampleBrowser({detail}:{detail:any}) {
  const [offset,setOffset]=useState(0)
  const [items,setItems]=useState<any[]>([])
  const [error,setError]=useState<unknown>()
  const url='/lifecycle/datasets/'+detail.id+'/samples'
  useEffect(()=>{
    let current=true
    setItems([]);setError(undefined)
    api.get<any>(url,{offset,limit:12}).then(page=>{if(current)setItems(page.items)}).catch(e=>{if(current)setError(e)})
    return ()=>{current=false}
  },[url,offset,detail])
  return <Card className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{t('样本与标注')} · {detail.item_count}</h3>
      {detail.item_count>12 && <div className="flex items-center gap-2 text-sm">
        <Button size="sm" variant="secondary" disabled={!offset} onClick={()=>setOffset(offset-12)}>{t('上一页')}</Button>
        {offset/12+1} / {Math.ceil(detail.item_count/12)}
        <Button size="sm" variant="secondary" disabled={offset+12>=detail.item_count} onClick={()=>setOffset(offset+12)}>{t('下一页')}</Button>
      </div>}
    </div>
    {error?<ErrorNotice error={error}/>:null}
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {items.map(item=>{
        const path=url+'/'+item.id+'/preview'
        return <article key={item.id} className="min-w-0 space-y-1 rounded-lg border border-sand-300 p-3 text-xs">
          <div className="mb-2 flex gap-1"><Preview path={path} alt={item.filename}/>
            {item.annotation && <Preview path={path+'?annotated=true'} alt={item.target || t('标注')}/>}</div>
          <div className="flex items-center justify-between gap-1">
            <strong className="truncate">{item.label || (item.annotation?t('已标注'):t('无标签'))}</strong>
            <span className="shrink-0 text-pine-700">{t(parts[item.split] || item.split)}</span>
          </div>
          {item.instances!=null && <p>{item.instances} {t('个细胞核')}</p>}
          <details className="break-all text-ink-500"><summary className="cursor-pointer">{t('样本信息')}</summary>
            <p>{item.filename}</p><p>{t('编号')} · {item.sample_id}</p>
            <p>{t('来源分组')} · {item.group} {item.width ? ' · '+item.width+' × '+item.height : ''}</p>
            {item.target && <p>{item.target}</p>}
          </details>
        </article>
      })}
    </div>
  </Card>
}

export function ModelMatch({match}:{match:any}) {
  if(!match) return null
  const common=match.reasons || []
  return <Card className="space-y-2 text-sm">
    <h3 className="font-semibold">{t('模型匹配')} · {t(match.can_train?'可准备训练版本':'暂不可训练')}</h3>
    {common.map((message:string)=><p key={message} className="text-coral-600">{t(message)}</p>)}
    {match.models.slice().sort(compareFamilies).map((model:any)=><div className="flex flex-wrap justify-between gap-2 border-t border-sand-200 pt-2" key={model.id}>
      <Link className="text-pine-700" to={'/console/catalog/'+model.id}>{trainingLabel(match.kind, model.family, t)}</Link>
      <span className="text-xs text-ink-500">{model.trainable ? t('匹配') :
        model.reasons.filter((message:string)=>!common.includes(message)).map((reason:string)=>t(reason)).join(' · ')||t('待校验')}</span>
    </div>)}
  </Card>
}
