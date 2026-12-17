import { useEffect, useState } from 'react'
import { customClasses, previewPackage, type PackagePreview } from '../../lib/datasetPreview'
import { Download, ExternalLink, FolderOpen, FileArchive } from 'lucide-react'
import { apiFetch } from '../../lib/api'
import { t } from '../../lib/i18n'
import { presetTitles } from '../../lib/clinicalPresentation'
import { Button, ErrorNotice } from '../ui'

export function usePackagePreview(kind: string, files: File[]) {
  const [preview, setPreview] = useState<{ files: File[]; info?: PackagePreview; error?: string }>()
  const info = preview?.files === files ? preview.info : undefined
  const inspecting = files.length > 0 && !info
  useEffect(() => {
    if (!files.length) {
      setPreview(undefined)
      return
    }
    let active = true
    previewPackage(kind, files).then(
      result => { if (active) setPreview({ files, info: result }) },
      err => {
        if (active) setPreview({ files, error: err instanceof Error && /[\u4e00-\u9fff]/.test(err.message)
          ? err.message : '文件无法读取，请检查 ZIP 和标注清单。' })
      },
    )
    return () => { active = false }
  }, [files, kind])
  return { info, inspecting, error: preview?.files === files ? preview.error : undefined }
}

export function PackageFeedback({ info, inspecting, error, labelError, append }: {
  info?: PackagePreview; inspecting: boolean; error?: string; labelError?: string; append?: boolean
}) {
  return <>
  {inspecting && (error
    ? <p role="alert" className="text-coral-600">{t(error)}</p>
    : <p role="status">{t('正在读取样本目录…')}</p>)}
  {info?.dataType === 'wsi' && <p>{t('已识别为全切片，需提取图块后才能训练。')}</p>}
  {info && info.counts.size > 0 && <div className="rounded-xl border border-sand-200 p-3">
    <b>{t(info.fromManifest ? '已读取清单标注' : '已按文件夹名称识别标注')} · {info.counts.size} {t('类')}</b>
    <div className="mt-2 max-h-44 overflow-auto">
      <table className="w-full text-right text-xs tabular-nums">
        <thead><tr><th className="text-left">{t('类别')}</th><th>{t('训练')}</th><th>{t('验证')}</th><th>{t('测试')}</th></tr></thead>
        <tbody>{Array.from(info.counts, ([label, counts]) =>
          <tr key={label} className="border-t border-sand-100">
            <td translate="no" className="py-1 text-left break-all">{label}</td>
            {counts.map((n,i) => <td key={i} className={n ? '' : 'text-coral-600'}>{n}</td>)}
          </tr>)}</tbody>
      </table>
    </div>
    {!append && info.counts.size < 2 && <p className="mt-2 text-xs text-coral-600">{t('分类训练至少需要两个类别。')}</p>}
    {!append && ['训练集', '验证集', '测试集'].map((part, index) => {
      const missing = Array.from(info.counts).filter(([, row]) => !row[index]).map(([key]) => key)
      return missing.length > 0 && <p key={part} className="mt-1 text-xs text-coral-600">
        {t(part)}{t('缺少类别')} <span translate="no">{missing.join('、')}</span>
      </p>
    })}
    {append && <p className="mt-1 text-xs text-ink-500">{t('以上为本批次，保存后将合并已有样本校验。')}</p>}
    {labelError && <p role="alert" id="dataset-error-labels" className="text-coral-600">{t(labelError)}</p>}
  </div>}
  </>
}

export const packageRules: Record<string, string> = {
  tissue_semantic:'按自己的类别建立文件夹，文件夹名就是图片标签。无需沿用示例类别。',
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
  const classify = customClasses(kind)
  const first = kind === 'tumor_heatmap' ? 'tumor' : classes[0] || t('类别A')
  const second = classes.find(c => c !== first) || (first === 'tumor' ? 'other' : t('类别B'))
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
  const annotationTool = <a href="https://qupath.github.io/" target="_blank" rel="noopener noreferrer"
    className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-sand-300 bg-white px-3 text-xs font-medium text-pine-700 hover:border-pine-600">
    {t('下载标注工具 QuPath')}<ExternalLink size={14} aria-hidden="true"/>
  </a>
  return <div className="space-y-3 text-sm">
    {simple && <div className="space-y-2 rounded-xl bg-sand-100 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <b>{t('样本格式')}</b>
        <div className="flex flex-wrap items-center gap-2">
          {annotationTool}
          <Button type="button" size="sm" variant="secondary" icon={<Download size={15}/>} disabled={disabled}
            loading={loading} onClick={download}>{t('下载示例 ZIP')}</Button>
        </div>
      </div>
      <p>{t(packageRules[kind])}</p>
      {kind === 'nuclei_segmentation' && <p className="text-xs text-ink-500">
        {t('QuPath 导出的 GeoJSON 需按示例转换为细胞核 JSON，不能直接上传。')}
      </p>}
      <p translate="no" className="whitespace-pre-line break-all font-mono text-xs text-pine-700">{example}</p>
      <p className="text-xs text-ink-500">{t('示例为合成图，只能校验格式。训练请换用自己的标注样本。')}</p>
        <details className="text-xs leading-5">
        <summary className="cursor-pointer text-pine-700">{t('如何换成自己的图片？')}</summary>
        <p>{t('保留 train（训练）、val（验证）、test（测试）三个目录，替换全部示例文件。使用 RGB 图片，按示例放置即可，无需写清单。')}</p>
        <p>{t('文件名用唯一匿名编号。同一来源的多张图用 case001__01、case001__02，必须放在同一划分。')}</p>
          <p>{t('每批最多 5000 个文件、512 MiB，请分批上传。')}</p>
        {classify && <p>{t('类别名可以自定义。每类可放多张图片，训练、验证、测试都要有该类的独立样本。')}</p>}
        <a href="https://qupath.readthedocs.io/en/stable/docs/starting/annotating.html"
          target="_blank" rel="noopener noreferrer" className="text-pine-700 underline">{t('QuPath 标注教程（英文）')}</a>
      </details>
    </div>}
    {!simple && annotationTool}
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
