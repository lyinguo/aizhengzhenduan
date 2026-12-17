import { useState } from 'react'
import { Download, FolderOpen, FileArchive } from 'lucide-react'
import { apiFetch } from '../../lib/api'
import { t } from '../../lib/i18n'
import { presetTitles } from '../../lib/clinicalPresentation'
import { Button, ErrorNotice } from '../ui'

export const packageRules: Record<string, string> = {
  tissue_semantic:'文件夹名就是组织标签。每张图只标一类，无需另传标注文件。',
  tumor_heatmap:'文件夹名就是图片标签。肿瘤图放入 tumor，至少再放一类非肿瘤图。',
  virtual_shg:'每张 H&E 原图配一张同尺寸、已配准的单通道 SHG 强度图。',
  virtual_her2:'每张 H&E 原图配一张同尺寸、已配准的 RGB HER2 目标图。',
  nuclei_segmentation:'每张图配同名 JSON，填写细胞类别和轮廓坐标，sample_id 与原图文件名（不含扩展名）一致。',
}

export function DatasetFiles({kind, dataType, classes, files, onChange, disabled}: {
  kind: string, dataType: string, classes: string[], files: File[], onChange: (f: File[]) => void, disabled: boolean
}) {
  const [error,setError] = useState<unknown>()
  const [loading,setLoading] = useState(false)
  const simple = !!presetTitles[kind] && ['image','patch'].includes(dataType)
  const classify = ['tissue_semantic','tumor_heatmap'].includes(kind)
  const first = kind === 'tumor_heatmap' ? 'tumor' : classes[0] || 'normal'
  const second = classes.find(c => c !== first) || (first === 'tumor' ? 'other' : 'tumor')
  const example = classify ? `train/${first}/case001.png → ${first}\ntrain/${second}/case004.png → ${second}`
    : 'train/images/case001.png + train/' + (kind==='nuclei_segmentation'?'annotations/case001.json':'targets/case001.png')
  async function download() {
    setLoading(true)
    setError(null)
    try {
      const response=await apiFetch<Response>('/lifecycle/dataset-examples/'+kind,{raw:true})
      const url=URL.createObjectURL(await response.blob())
      const link=document.createElement('a')
      link.href=url
      link.download=kind+'-example.zip'
      link.click()
      window.setTimeout(()=>URL.revokeObjectURL(url),2000)
    } catch (e) {setError(e)} finally {setLoading(false)}
  }
  function select(input: HTMLInputElement) {
    const batch = Array.from(input.files || [])
    input.value=''
    if(!batch.length)return
    onChange([])
    setError(null)
    if(batch.length>5000 || batch.reduce((sum,f)=>sum+f.size,0)>512*1024**2)
      return setError(new Error(t('每批最多 5000 个文件、512 MiB，请分批上传。')))
    if(!batch[0].webkitRelativePath && !/\.zip$/i.test(batch[0].name))
      return setError(new Error(t('请选择 ZIP 压缩包或使用文件夹上传。')))
    onChange(batch)
  }
  return <div className="space-y-3 text-sm">
    {simple && <div className="space-y-2 rounded-xl bg-sand-100 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <b>{t('样本格式')}</b>
        <Button type="button" size="sm" variant="secondary" icon={<Download size={15}/>} disabled={disabled}
          loading={loading} onClick={download}>{t('下载示例 ZIP')}</Button>
      </div>
        <p>{t(packageRules[kind])}</p>
      <p translate="no" className="whitespace-pre-line break-all font-mono text-xs text-pine-700">{example}</p>
      <p className="text-xs text-ink-500">{t('示例为合成图，只能校验格式。训练请换用自己的标注样本。')}</p>
        <details className="text-xs leading-5">
        <summary className="cursor-pointer text-pine-700">{t('如何换成自己的图片？')}</summary>
        <p>{t('保留 train（训练）、val（验证）、test（测试）三个目录，替换全部示例文件。使用 RGB 图片，按示例放置即可，无需写清单。')}</p>
        <p>{t('文件名用唯一匿名编号。同一来源的多张图用 case001__01、case001__02，必须放在同一划分。')}</p>
          <p>{t('每批最多 5000 个文件、512 MiB，请分批上传。')}</p>
        {classify && <p>{t('类别名可以自定义。每类可放多张图片，训练、验证、测试都要有该类的独立样本。')}</p>}
      </details>
    </div>}
    {!simple && !files.length && <p className="text-ink-500">{t('请上传包含 manifest.json 的数据包，也可先创建后下载清单模板。')}</p>}
    <div className="flex flex-wrap items-center gap-2">
      {['folder','zip'].map(mode=>{
        const folder=mode==='folder'
        const label=t(folder?'选择文件夹':'选择 ZIP')
        return <label key={mode} className="relative flex cursor-pointer items-center gap-2 overflow-hidden rounded-lg border border-sand-300 bg-white px-3 py-2 text-pine-700 focus-within:ring-2">
          {folder?<FolderOpen size={16}/>:<FileArchive size={16}/>} {label}
          <input type="file" aria-label={label} disabled={disabled} className="absolute inset-0 w-full cursor-pointer opacity-0"
            {...(folder?{webkitdirectory:'',multiple:true}:{accept:'.zip'})} onChange={e=>select(e.currentTarget)}/>
        </label>
      })}
      {files.length>0 && <button className="text-xs text-ink-500 underline" disabled={disabled} type="button" onClick={()=>onChange([])}>{t('移除')}</button>}
    </div>
    {files.length>0 && <p role="status" className="break-all text-xs text-pine-700">
      {files[0].webkitRelativePath ? <>{files[0].webkitRelativePath.split('/')[0]} · {files.length} {t('个文件')}</> : files[0].name}
    </p>}
    {error?<ErrorNotice error={error}/>:null}
  </div>
}
