import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { DatasetPackage,ModelMatch,SampleBrowser } from '../../components/console/DatasetBatch'
import { issueText } from '../../lib/datasetUpload'
import { api } from '../../lib/api'
import { Button, Card, ErrorNotice, SectionTitle } from '../../components/ui'
import { t, useI18n } from '../../lib/i18n'
import DatasetImageUpload from '../../components/console/DatasetImageUpload'
import {parseDatasetLabels,datasetTrainingLink} from '../../lib/datasetInput'

const input='w-full rounded-lg border border-sand-300 bg-white p-2 text-sm'
export default function DatasetCenter() {
  useI18n()
  const {datasetId}=useParams();const navigate=useNavigate()
  const [items,setItems]=useState<any[]>([]),[categories,setCategories]=useState<any[]>([]),[detail,setDetail]=useState<any>(null)
  const [error,setError]=useState<unknown>(null),[busy,setBusy]=useState(false),[usage,setUsage]=useState<any>(null)
  const [name,setName]=useState(''),[kind,setKind]=useState('tissue_semantic'),[source,setSource]=useState(''),[license,setLicense]=useState(''),[labels,setLabels]=useState('')
  const [description,setDescription]=useState(''),[draft,setDraft]=useState('v1')
  const [version,setVersion]=useState('v1'),[size,setSize]=useState('28'),[patch,setPatch]=useState(''),[normalization,setNormalization]=useState('minus_one_one')
  const [query,setQuery]=useState(''),[filter,setFilter]=useState('')
  const [trash,setTrash]=useState(false),[dataType,setDataType]=useState('patch'),[slides,setSlides]=useState<any[]>([])
  const [augment,setAugment]=useState('flips'),[mapping,setMapping]=useState('{}')
  const [extract,setExtract]=useState<any>({slide_id:'',label:'',group_id:'',split:'train',x:0,y:0,width:512,height:512,patch_size:256})
  const [models,setModels]=useState<any[]>([]),[preprocessModel,setPreprocessModel]=useState('')
  const load=useCallback(async()=>{
    const [list,kinds,sourceSlides,catalog]=await Promise.all([api.get<any>('/lifecycle/datasets'),api.get<any>('/lifecycle/categories'),api.get<any>('/lifecycle/source-slides'),api.get<any>('/lifecycle/catalog')])
    setModels(catalog.items)
    setSlides(sourceSlides.items)
    setItems(list.items);setCategories(kinds.items)
    if(datasetId){
      const [row, history]=await Promise.all([api.get('/lifecycle/datasets/'+datasetId),api.get('/lifecycle/datasets/'+datasetId+'/usage')])
      setDetail(row);setUsage(history)
    }
    else {setDetail(null);setUsage(null)}
  },[datasetId])
  useEffect(()=>{void load().catch(setError)},[load])
  const target=categories.find(c=>c.kind===kind)
  const needsLabels=target && ['classification','segmentation','instance'].includes(target.task)
  const chooseKind=(value:string)=>{
    setKind(value)
    const classes=categories.find(c=>c.kind===value)?.classes || []
    setLabels(classes.join('\n'))
  }
  const compatible=models.filter(model=>(model.kind===detail?.kind||(detail?.kind==='tumor_heatmap'&&model.kind==='tissue_semantic'))&&model.contract.training_modes.length)
  const choosePreprocess=(id:string)=>{setPreprocessModel(id);const model=models.find(m=>m.id===id);if(model){setSize(String(model.contract.input_size));setNormalization(model.contract.normalization)}}
  useEffect(()=>{
    if(compatible.length&&!compatible.some(m=>m.id===preprocessModel))choosePreprocess(compatible[0].id)
    if(detail&&!compatible.length){setPreprocessModel('');setSize('');setPatch('');setNormalization('none');setAugment('none')}
  },[detail?.id,models])
  useEffect(()=>{setError(null);setMapping('{}');setPatch('')},[datasetId])
  useEffect(()=>{if(detail){const v=detail.source_info.draft_version||'v1';setVersion(detail.revisions.some((r:any)=>r.version===v)?'v'+(detail.revisions.length+1):v)}},[detail?.id,detail?.revisions.length,detail?.source_info.draft_version])
  const run=async(fn:()=>Promise<unknown>,refresh=true)=>{setBusy(true);setError(null);try{await fn();if(refresh)await load()}catch(e){setError(e)}finally{setBusy(false)}}
  const apiFetchDraft=(f:FormData)=>api.patch('/lifecycle/datasets/'+datasetId,{name:String(f.get('name')),kind:detail.kind,data_type:detail.data_type,description:String(f.get('description')),version:detail.source_info.draft_version?String(f.get('version')):undefined,source_info:{...detail.source_info,source:String(f.get('source')),license:String(f.get('license'))},label_schema:parseDatasetLabels(String(f.get('labels')))})
  return <div className="space-y-5">
    <SectionTitle title={t('数据集管理中心')} description={t('按模型上传样本、核对标注并管理训练版本。')} />
    <div className="flex gap-4 text-sm"><Link to="/console/data-center">{t('数据集列表')}</Link></div>
    {error ? <ErrorNotice error={error}/> : null}
    {datasetId && detail?.id!==datasetId ? <p>{t("加载中…")}</p> : !datasetId ? <>
      <Card className="space-y-3"><h2>{t('创建数据集')}</h2>
        <div className="grid gap-3 md:grid-cols-2">
          <label>{t('数据集名称')}<input aria-label={t('数据集名称')} className={input} value={name} onChange={e=>setName(e.target.value)}/></label>
          <label>{t('功能类别')}<select aria-label={t('功能类别')} className={input} value={kind} onChange={e=>chooseKind(e.target.value)}>{categories.map(c=><option value={c.kind} key={c.kind}>{t(c.name)}</option>)}</select></label>
          <label>{t('数据来源及授权链接')}<input aria-label={t('数据来源及授权链接')} className={input} value={source} onChange={e=>setSource(e.target.value)}/></label>
          <label>{t('数据许可证')}<input aria-label={t('数据许可证')} className={input} value={license} onChange={e=>setLicense(e.target.value)}/></label>
          <label>{t('数据集版本')}<input aria-label={t('数据集版本')} value={draft} onChange={e=>setDraft(e.target.value)} maxLength={64} className={input}/></label>
          <label>{t('数据类型')}<select className={input} aria-label={t('数据类型')} value={dataType} onChange={e=>setDataType(e.target.value)}>{['patch','wsi','image','annotation'].map(x=><option key={x} value={x}>{t(({patch:"图块",wsi:"全切片",image:"图片",annotation:"带标注图片"} as Record<string,string>)[x])}</option>)}</select></label>
        </div>
        <label className="block">{t('数据集说明')}<textarea aria-label={t('数据集说明')} value={description} onChange={e=>setDescription(e.target.value)} rows={2} className={input}/></label>
        {needsLabels && <><label className="block">{t('类别标签（每行一个，也支持JSON数组）')}<textarea aria-label={t('类别标签（每行一个，也支持JSON数组）')} className={input} value={labels} onChange={e=>setLabels(e.target.value)}/></label>
        <p className="text-xs">{t('自定义分类标签可使用组织分类类别；九类结直肠模型要求其固定九类标签。')}</p>
        {target?.classes?.length?<Button variant="secondary" onClick={()=>setLabels(target.classes.join('\n'))}>{t('填入预置模型标签')}</Button>:null}</>}
        <p className="text-xs text-ink-500">{t('请填写名称、来源、授权与版本。创建后可下载本任务的上传模板。')}</p>
        <Button disabled={busy||!name.trim()||!license.trim()||!source.trim()||!draft.trim()||(needsLabels&&!labels.trim())} onClick={()=>void run(async()=>{const row=await api.post<any>('/lifecycle/datasets',{name,kind,description,version:draft.trim(),data_type:dataType,source_info:{source:source.trim(),license:license.trim(),synthetic:false},label_schema:parseDatasetLabels(labels)});navigate('/console/data-center/'+row.id)},false)}>{t('创建数据集')}</Button>
      </Card>
      <div className="flex gap-3"><input aria-label={t('搜索数据集')} className={input} value={query} onChange={e=>setQuery(e.target.value)} placeholder={t('搜索数据集')}/><select className={input} aria-label={t('筛选功能类别')} value={filter} onChange={e=>setFilter(e.target.value)}><option value="">{t('全部类别')}</option>{categories.map(c=><option key={c.kind} value={c.kind}>{t(c.name)}</option>)}</select></div>
      <label className="text-sm"><input type="checkbox" checked={trash} onChange={e=>setTrash(e.target.checked)}/>{t('查看回收站')}</label>
      {items.filter(x=>(trash?x.state==='deleted':x.state!=='deleted')&&(!filter||x.kind===filter)&&x.name.toLowerCase().includes(query.toLowerCase())).map(row=><Card key={row.id}><Link className="font-semibold text-pine-700" to={'/console/data-center/'+row.id}>{row.name}</Link> <span className="text-xs text-ink-500">{row.source_info.draft_version}</span><p className="text-sm">{t(categories.find(c=>c.kind===row.kind)?.name||row.kind)} · {row.item_count} · {t(row.state)} · {row.revisions.length} {t('版本')}</p><p className="text-xs text-ink-500">{row.source_info?.source} · {row.source_info?.license}</p></Card>)}
    </> : <>
      <Card className="space-y-3"><h2 className="font-semibold">{detail.name} · {detail.source_info.draft_version || t('草稿')}</h2>
        <p className="break-all text-sm text-ink-500">{detail.description}</p><p>{t('功能类别')}：{t(categories.find(c=>c.kind===detail.kind)?.name||detail.kind)} · {t(detail.state)} · {detail.item_count} {t('样本')}</p>
        <details><summary>{t('编辑数据草稿信息')}</summary><form key={detail.id+detail.name} className="space-y-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void run(()=>apiFetchDraft(f))}}>
          <label>{t('数据集名称')}<input name="name" aria-label={t('编辑数据集名称')} className={input} defaultValue={detail.name}/></label>
          <label>{t('数据来源及授权链接')}<input name="source" className={input} defaultValue={detail.source_info?.source}/></label>
          <label>{t('数据许可证')}<input name="license" className={input} defaultValue={detail.source_info?.license}/></label>
          <label>{t('数据集说明')}<textarea name="description" className={input} defaultValue={detail.description}/></label>
          {detail.source_info.draft_version && <label>{t('数据集版本')}<input name="version" className={input} defaultValue={detail.source_info.draft_version}/></label>}
          <label>{t('标签定义（JSON数组）')}<textarea name="labels" className={input} defaultValue={JSON.stringify(detail.label_schema)}/></label>
          <Button disabled={busy||['archived','deleted'].includes(detail.state)}>{t('保存草稿信息')}</Button><p className="text-xs">{t('只更新草稿；已冻结版本和训练记录保持原始快照。')}</p>
        </form></details>
        <p className="text-sm">{detail.source_info?.source} · {detail.source_info?.license}</p><p className="break-all font-mono text-xs">{detail.storage_path}</p>
        <DatasetPackage key={detail.id} detail={detail} disabled={busy||['archived','deleted'].includes(detail.state)} setBusy={setBusy} refresh={load}/>
        {detail.task_type==='classification' && ['patch','image'].includes(detail.data_type) && <DatasetImageUpload key={'images'+detail.id} datasetId={detail.id} labels={detail.label_schema} disabled={busy||['archived','deleted'].includes(detail.state)} onBusyChange={setBusy} onUploaded={load}/>}
        <div className="flex flex-wrap gap-3"><Button disabled={busy||['archived','deleted'].includes(detail.state)} onClick={()=>void run(()=>api.post('/lifecycle/datasets/'+datasetId+'/validate',{}))}>{t('校验数据集')}</Button><Button variant="secondary" disabled={busy||['archived','deleted'].includes(detail.state)} onClick={()=>void run(()=>api.post('/lifecycle/datasets/'+datasetId+'/split',{train:.7,val:.15,test:.15,seed:42}))}>{t('按来源分组划分')}</Button><Button variant="secondary" disabled={busy} onClick={()=>void run(()=>api.post('/lifecycle/datasets/'+datasetId+'/archive',{archived:detail.state!=='archived'}))}>{t(detail.state==='archived'?'恢复数据集':'归档数据集')}</Button></div>
        <Button variant="secondary" disabled={busy} onClick={()=>void run(()=>api.post('/lifecycle/datasets/'+datasetId+'/trash',{archived:detail.state!=='deleted'}))}>{t(detail.state==='deleted'?'从回收站恢复':'移入回收站')}</Button>
        {detail.validation?.errors?.length?<div role="status" className="text-sm text-coral-600">{detail.validation.errors.map((item:any,index:number)=><p key={index}>{t(issueText(item))}</p>)}</div>:null}
        {detail.validation?.warnings?.map((msg:string)=><p className="text-xs text-ink-500" key={msg}>{t(msg)}</p>)}
        <details><summary>{t('查看完整校验记录')}</summary><pre className="max-h-64 overflow-auto rounded bg-sand-100 p-3 text-xs">{JSON.stringify(detail.validation,null,2)}</pre></details>
      </Card>
      <ModelMatch match={detail.matching}/>
      {detail.item_count>0 && <SampleBrowser key={detail.id} detail={detail}/>}
      {detail.task_type==='classification'?<Card className="space-y-3"><h3>{t('从已有切片提取分类图块')}</h3><p className="text-xs">{t('标签由管理员提供，不会把未标注区域自动当作真实标签；相同切片或患者应使用相同来源分组。')}</p><label>{t('来源切片')}<select className={input} aria-label={t('来源切片')} value={extract.slide_id} onChange={e=>setExtract((p:any)=>({...p,slide_id:e.target.value}))}><option value="">—</option>{slides.map(s=><option key={s.id} value={s.id}>{s.name} · {s.width}×{s.height}</option>)}</select></label>
      <div className="grid gap-3 md:grid-cols-3">{['label','group_id','x','y','width','height','patch_size'].map(key=><label key={key}>{key}<input className={input} aria-label={'extract-'+key} type={['label','group_id'].includes(key)?'text':'number'} value={extract[key]} onChange={e=>setExtract((p:any)=>({...p,[key]:['label','group_id'].includes(key)?e.target.value:Number(e.target.value)}))}/></label>)}<label>{t('划分')}<select className={input} value={extract.split} onChange={e=>setExtract((p:any)=>({...p,split:e.target.value}))}><option>train</option><option>val</option><option>test</option></select></label></div>
      <Button disabled={busy||!extract.slide_id||!extract.label||!extract.group_id||['archived','deleted'].includes(detail.state)} onClick={()=>void run(()=>api.post('/lifecycle/datasets/'+datasetId+'/import-slide',extract))}>{t('提取真实图块')}</Button></Card>:null}
      <Card className="space-y-3"><h3>{t('冻结数据集版本')}</h3>
        {compatible.length>0 ? <><label>{t('按训练模型设置预处理')}<select className={input} aria-label={t('按训练模型设置预处理')} value={preprocessModel} onChange={e=>choosePreprocess(e.target.value)}><option value="">—</option>{compatible.map(model=><option key={model.id} value={model.id}>{model.name} · {model.contract.input_size}px · {model.contract.normalization}</option>)}</select></label>
        <div className="grid gap-3 md:grid-cols-4">
        <label>{t('版本号')}<input aria-label={t('版本号')} className={input} value={version} onChange={e=>setVersion(e.target.value)}/></label>
        <label>{t('图像尺寸')}<input aria-label={t('图像尺寸')} className={input} type="number" value={size} onChange={e=>setSize(e.target.value)}/></label>
        <label>Patch<input aria-label="Patch" className={input} type="number" value={patch} onChange={e=>setPatch(e.target.value)}/></label>
        <label>{t('归一化')}<select aria-label={t('归一化')} className={input} value={normalization} onChange={e=>setNormalization(e.target.value)}><option>minus_one_one</option><option>imagenet</option><option>unit</option><option>none</option></select></label></div>
        <p className="text-xs">{t('尺寸与归一化必须符合所选模型契约；增强在训练时执行。冻结版本不会随草稿修改而变化。')}</p>
        <label>{t('数据增强')}<select className={input} value={augment} onChange={e=>setAugment(e.target.value)}><option>flips</option><option>none</option></select></label><label>{t('标签映射（JSON对象）')}<input className={input} aria-label={t('标签映射（JSON对象）')} value={mapping} onChange={e=>setMapping(e.target.value)}/></label>
        </> : <p className="text-xs">{t('保留原始尺寸及标注，当前仅可保存数据版本。')}</p>}
        <Button disabled={busy||detail.validation?.contains_wsi||detail.validation?.state!=='ready'||['archived','deleted'].includes(detail.state)} onClick={()=>void run(()=>api.post('/lifecycle/datasets/'+datasetId+'/revisions',{version,preprocess:compatible.length?{input_size:Number(size)||0,patch_size:Number(patch)||0,normalization,augment,label_mapping:JSON.parse(mapping)}:{}}))}>{t('校验并冻结版本')}</Button>
        {detail.validation?.state!=='ready'?<p className="text-xs">{t('请先上传样本并校验通过，再冻结训练版本。')}</p>:null}
        {detail.revisions.map((rev:any)=><div className="rounded border border-sand-300 p-3 text-sm" key={rev.id}><strong>{rev.version}</strong> · {rev.validation.samples} · {t(rev.state)}<p className="break-all font-mono text-xs">{rev.id}<br/>{rev.manifest_sha256}</p><p>{JSON.stringify(rev.validation.splits)} · {rev.created_at}</p>{rev.training_models?.length&&!['archived','deleted'].includes(detail.state)?<Link className="text-pine-700 underline" to={datasetTrainingLink(detail.kind,rev.id,rev.training_models.includes(preprocessModel)?preprocessModel:rev.training_models[0])}>{t('使用此数据版本训练')}</Link>:<span>{t('暂无匹配的训练配置')}</span>}</div>)}
      </Card>
      <Card className="space-y-2 text-sm"><h3 className="font-semibold">{t('数据集使用追溯')}</h3>
        {!usage?.training_runs.length&&!usage?.model_versions.length && <p className="text-ink-500">{t('暂无使用记录')}</p>}
        {usage?.training_runs.map((r:any)=><div key={r.id} className="border-t border-sand-200 pt-2">
          <Link className="text-pine-700" to={'/console/training/'+r.id}>{r.name}</Link> · {detail.revisions.find((v:any)=>v.id===r.revision_id)?.version || t('未记录版本')} · {t(r.state)}
          <p className="text-xs text-ink-500">{models.find(m=>m.id===r.model_id)?.name} · {r.created_at}</p>
        </div>)}
        {usage?.model_versions.map((v:any)=><p key={v.id}>{t('模型版本')} · {v.version} · {t(v.status)}</p>)}
      </Card>
    </>}
  </div>
}
