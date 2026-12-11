import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api } from '../../lib/api'
import { Button, Card, ErrorNotice, SectionTitle } from '../../components/ui'
import { t, useI18n } from '../../lib/i18n'

const input='w-full rounded-lg border border-sand-300 bg-white p-2 text-sm'
export default function DatasetCenter() {
  useI18n()
  const {datasetId}=useParams();const navigate=useNavigate()
  const [items,setItems]=useState<any[]>([]),[categories,setCategories]=useState<any[]>([]),[detail,setDetail]=useState<any>(null)
  const [error,setError]=useState<unknown>(null),[busy,setBusy]=useState(false),[usage,setUsage]=useState<any>(null)
  const [name,setName]=useState(''),[kind,setKind]=useState('tissue_semantic'),[source,setSource]=useState(''),[license,setLicense]=useState(''),[labels,setLabels]=useState('[]')
  const [version,setVersion]=useState('v1'),[size,setSize]=useState('28'),[patch,setPatch]=useState(''),[normalization,setNormalization]=useState('minus_one_one')
  const [query,setQuery]=useState(''),[filter,setFilter]=useState('')
  const [trash,setTrash]=useState(false),[dataType,setDataType]=useState('patch'),[slides,setSlides]=useState<any[]>([])
  const [augment,setAugment]=useState('flips'),[mapping,setMapping]=useState('{}')
  const [extract,setExtract]=useState<any>({slide_id:'',label:'',group_id:'',split:'train',x:0,y:0,width:512,height:512,patch_size:256})
  const load=useCallback(async()=>{
    const [list,kinds,sourceSlides]=await Promise.all([api.get<any>('/lifecycle/datasets'),api.get<any>('/lifecycle/categories'),api.get<any>('/lifecycle/source-slides')])
    setSlides(sourceSlides.items)
    setItems(list.items);setCategories(kinds.items)
    if(datasetId){setDetail(await api.get('/lifecycle/datasets/'+datasetId));setUsage(await api.get('/lifecycle/datasets/'+datasetId+'/usage'))}
    else {setDetail(null);setUsage(null)}
  },[datasetId])
  useEffect(()=>{void load().catch(setError)},[load])
  const run=async(fn:()=>Promise<unknown>)=>{setBusy(true);setError(null);try{await fn();await load()}catch(e){setError(e)}finally{setBusy(false)}}
  const apiFetchDraft=(f:FormData)=>api.patch('/lifecycle/datasets/'+datasetId,{name:String(f.get('name')),kind:detail.kind,data_type:detail.data_type,description:detail.description,source_info:{...detail.source_info,source:String(f.get('source')),license:String(f.get('license'))},label_schema:JSON.parse(String(f.get('labels')))})
  return <div className="space-y-5">
    <SectionTitle eyebrow="数据寿命周期" title={t('数据集管理中心')} description={t('校验真实文件、隔离来源分组、冻结不可变版本，再用于训练。')} />
    <div className="flex gap-4 text-sm"><Link to="/console/data-center">{t('数据集列表')}</Link></div>
    {error ? <ErrorNotice error={error}/> : null}
    {!detail ? <>
      <Card className="space-y-3"><h2>{t('创建数据集')}</h2>
        <div className="grid gap-3 md:grid-cols-2">
          <label>{t('数据集名称')}<input aria-label={t('数据集名称')} className={input} value={name} onChange={e=>setName(e.target.value)}/></label>
          <label>{t('功能类别')}<select aria-label={t('功能类别')} className={input} value={kind} onChange={e=>setKind(e.target.value)}>{categories.map(c=><option value={c.kind} key={c.kind}>{t(c.name)}</option>)}</select></label>
          <label>{t('数据来源及授权链接')}<input aria-label={t('数据来源及授权链接')} className={input} value={source} onChange={e=>setSource(e.target.value)}/></label>
          <label>{t('数据许可证')}<input aria-label={t('数据许可证')} className={input} value={license} onChange={e=>setLicense(e.target.value)}/></label>
          <label>{t('数据类型')}<select className={input} aria-label={t('数据类型')} value={dataType} onChange={e=>setDataType(e.target.value)}>{['patch','wsi','image','annotation'].map(x=><option key={x}>{x}</option>)}</select></label>
        </div>
        <label className="block">{t('标签定义（JSON数组）')}<textarea aria-label={t('标签定义（JSON数组）')} className={input} value={labels} onChange={e=>setLabels(e.target.value)}/></label>
        <Button disabled={busy||!name.trim()} onClick={()=>void run(async()=>{const row=await api.post<any>('/lifecycle/datasets',{name,kind,data_type:dataType,source_info:{source,license,synthetic:false},label_schema:JSON.parse(labels)});navigate('/console/data-center/'+row.id)})}>{t('创建数据集')}</Button>
      </Card>
      <div className="flex gap-3"><input aria-label={t('搜索数据集')} className={input} value={query} onChange={e=>setQuery(e.target.value)} placeholder={t('搜索数据集')}/><select className={input} aria-label={t('筛选功能类别')} value={filter} onChange={e=>setFilter(e.target.value)}><option value="">{t('全部类别')}</option>{categories.map(c=><option key={c.kind} value={c.kind}>{t(c.name)}</option>)}</select></div>
      <label className="text-sm"><input type="checkbox" checked={trash} onChange={e=>setTrash(e.target.checked)}/>{t('查看回收站')}</label>
      {items.filter(x=>(trash?x.state==='deleted':x.state!=='deleted')&&(!filter||x.kind===filter)&&x.name.toLowerCase().includes(query.toLowerCase())).map(row=><Card key={row.id}><Link className="font-semibold text-pine-700" to={'/console/data-center/'+row.id}>{row.name}</Link><p className="text-sm">{t(categories.find(c=>c.kind===row.kind)?.name||row.kind)} · {row.item_count} · {t(row.state)} · {row.revisions.length} {t('版本')}</p><p className="text-xs text-ink-500">{row.source_info?.source} · {row.source_info?.license}</p></Card>)}
    </> : <>
      <Card className="space-y-3"><h2 className="font-semibold">{detail.name}</h2><p>{t('功能类别')}：{t(categories.find(c=>c.kind===detail.kind)?.name||detail.kind)} · {t(detail.state)} · {detail.item_count} {t('样本')}</p>
        <details><summary>{t('编辑数据草稿信息')}</summary><form key={detail.id+detail.name} className="space-y-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void run(()=>apiFetchDraft(f))}}>
          <label>{t('数据集名称')}<input name="name" aria-label={t('编辑数据集名称')} className={input} defaultValue={detail.name}/></label>
          <label>{t('数据来源及授权链接')}<input name="source" className={input} defaultValue={detail.source_info?.source}/></label>
          <label>{t('数据许可证')}<input name="license" className={input} defaultValue={detail.source_info?.license}/></label>
          <label>{t('标签定义（JSON数组）')}<textarea name="labels" className={input} defaultValue={JSON.stringify(detail.label_schema)}/></label>
          <Button disabled={busy||['archived','deleted'].includes(detail.state)}>{t('保存草稿信息')}</Button><p className="text-xs">{t('只更新草稿；已冻结版本和训练记录保持原始快照。')}</p>
        </form></details>
        <p className="text-sm">{detail.source_info?.source} · {detail.source_info?.license}</p><p className="break-all font-mono text-xs">{detail.storage_path}</p>
        <label className="block">{t('导入ZIP数据包')}<input aria-label={t('导入ZIP数据包')} type="file" accept=".zip" disabled={busy||['archived','deleted'].includes(detail.state)} onChange={e=>{const file=e.target.files?.[0];if(file)void run(async()=>{const form=new FormData();form.append('file',file);await api.post('/lifecycle/datasets/'+datasetId+'/import',form)})}}/></label>
        <details className="text-xs"><summary>{t('查看导入格式')}</summary><pre className="overflow-auto">{JSON.stringify({samples:[{image:'images/a.png',label:'class_a',split:'train',group_id:'source-slide-or-patient-group',mask:'masks/a.png (segmentation only)',paired_image:'paired/a.png (paired tasks only)',annotation:'instances/a.json (instance tasks only)'}]},null,2)}</pre><p>{t('manifest.json位于ZIP根目录；每个来源分组只进入一个划分。示例字段仅说明格式。')}</p></details>
        <div className="flex flex-wrap gap-3"><Button disabled={busy||['archived','deleted'].includes(detail.state)} onClick={()=>void run(()=>api.post('/lifecycle/datasets/'+datasetId+'/validate',{}))}>{t('校验数据集')}</Button><Button variant="secondary" disabled={busy||['archived','deleted'].includes(detail.state)} onClick={()=>void run(()=>api.post('/lifecycle/datasets/'+datasetId+'/split',{train:.7,val:.15,test:.15,seed:42}))}>{t('按来源分组划分')}</Button><Button variant="secondary" disabled={busy} onClick={()=>void run(()=>api.post('/lifecycle/datasets/'+datasetId+'/archive',{archived:detail.state!=='archived'}))}>{t(detail.state==='archived'?'恢复数据集':'归档数据集')}</Button></div>
        <Button variant="secondary" disabled={busy} onClick={()=>void run(()=>api.post('/lifecycle/datasets/'+datasetId+'/trash',{archived:detail.state!=='deleted'}))}>{t(detail.state==='deleted'?'从回收站恢复':'移入回收站')}</Button>
        <pre className="max-h-64 overflow-auto rounded bg-sand-100 p-3 text-xs">{JSON.stringify(detail.validation,null,2)}</pre>
      </Card>
      {detail.task_type==='classification'?<Card className="space-y-3"><h3>{t('从已有切片提取分类图块')}</h3><p className="text-xs">{t('标签由管理员提供，不会把未标注区域自动当作真实标签；相同切片或患者应使用相同来源分组。')}</p><label>{t('来源切片')}<select className={input} aria-label={t('来源切片')} value={extract.slide_id} onChange={e=>setExtract((p:any)=>({...p,slide_id:e.target.value}))}><option value="">—</option>{slides.map(s=><option key={s.id} value={s.id}>{s.name} · {s.width}×{s.height}</option>)}</select></label>
      <div className="grid gap-3 md:grid-cols-3">{['label','group_id','x','y','width','height','patch_size'].map(key=><label key={key}>{key}<input className={input} aria-label={'extract-'+key} type={['label','group_id'].includes(key)?'text':'number'} value={extract[key]} onChange={e=>setExtract((p:any)=>({...p,[key]:['label','group_id'].includes(key)?e.target.value:Number(e.target.value)}))}/></label>)}<label>{t('划分')}<select className={input} value={extract.split} onChange={e=>setExtract((p:any)=>({...p,split:e.target.value}))}><option>train</option><option>val</option><option>test</option></select></label></div>
      <Button disabled={busy||!extract.slide_id||!extract.label||!extract.group_id||['archived','deleted'].includes(detail.state)} onClick={()=>void run(()=>api.post('/lifecycle/datasets/'+datasetId+'/import-slide',extract))}>{t('提取真实图块')}</Button></Card>:null}
      <Card className="space-y-3"><h3>{t('冻结数据集版本')}</h3><div className="grid gap-3 md:grid-cols-4">
        <label>{t('版本号')}<input aria-label={t('版本号')} className={input} value={version} onChange={e=>setVersion(e.target.value)}/></label>
        <label>{t('图像尺寸')}<input aria-label={t('图像尺寸')} className={input} type="number" value={size} onChange={e=>setSize(e.target.value)}/></label>
        <label>Patch<input aria-label="Patch" className={input} type="number" value={patch} onChange={e=>setPatch(e.target.value)}/></label>
        <label>{t('归一化')}<select aria-label={t('归一化')} className={input} value={normalization} onChange={e=>setNormalization(e.target.value)}><option>minus_one_one</option><option>imagenet</option><option>unit</option><option>none</option></select></label></div>
        <p className="text-xs">{t('尺寸与归一化必须符合所选模型契约；增强在训练时执行。冻结版本不会随草稿修改而变化。')}</p>
        <label>{t('数据增强')}<select className={input} value={augment} onChange={e=>setAugment(e.target.value)}><option>flips</option><option>none</option></select></label><label>{t('标签映射（JSON对象）')}<input className={input} aria-label={t('标签映射（JSON对象）')} value={mapping} onChange={e=>setMapping(e.target.value)}/></label>
        <Button disabled={busy||['archived','deleted'].includes(detail.state)} onClick={()=>void run(()=>api.post('/lifecycle/datasets/'+datasetId+'/revisions',{version,preprocess:{input_size:Number(size)||0,patch_size:Number(patch)||0,normalization,augment,label_mapping:JSON.parse(mapping)}}))}>{t('校验并冻结版本')}</Button>
        {detail.revisions.map((rev:any)=><div className="rounded border border-sand-300 p-3 text-sm" key={rev.id}><strong>{rev.version}</strong> · {rev.validation.samples} · {t(rev.state)}<p className="break-all font-mono text-xs">{rev.id}<br/>{rev.manifest_sha256}</p><p>{JSON.stringify(rev.validation.splits)} · {rev.created_at}</p></div>)}
      </Card>
      <Card><h3>{t('数据集使用追溯')}</h3><pre className="overflow-auto text-xs">{JSON.stringify(usage,null,2)}</pre></Card>
    </>}
  </div>
}
