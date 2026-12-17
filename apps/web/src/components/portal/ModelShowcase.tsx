import { useEffect, useState } from 'react'
import { modelLabel, presetTitles } from '../../lib/clinicalPresentation'
import { LocalPreset } from './LocalPreset'
import { Link } from 'react-router-dom'
import { ArrowRight, Boxes, CircleDot, Droplets, Layers, Radio, ScanLine } from 'lucide-react'
import { api } from '../../lib/api'
import { ErrorNotice, Modal, Spinner } from '../ui'
import { t, useI18n } from '../../lib/i18n'

const presentation = {
  tissue_semantic: { title: presetTitles.tissue_semantic, summary: '查看组织分区与各类组织的面积占比。', icon: Layers, color: 'bg-blue-50 text-blue-700' },
  virtual_shg: { title: presetTitles.virtual_shg, summary: '查看 H&E 切片的虚拟 SHG 图像与亮度分布。', icon: Radio, color: 'bg-violet-50 text-violet-700' },
  nuclei_segmentation: { title: presetTitles.nuclei_segmentation, summary: '查看细胞核轮廓、分型和数量统计。', icon: Boxes, color: 'bg-sky-50 text-sky-700' },
  virtual_her2: { title: presetTitles.virtual_her2, summary: '对照原图查看 HER2 虚拟染色预测。', icon: Droplets, color: 'bg-amber-50 text-amber-800' },
  tumor_heatmap: { title: presetTitles.tumor_heatmap, summary: '通过热图查看模型预测的肿瘤区域分布。', icon: ScanLine, color: 'bg-rose-50 text-rose-700' },
}

const statuses = {
  load_verified: '加载验证通过', online: '服务可用', on_demand: '按需加载',
  not_loaded: '未加载', error: '异常', published: '已上架',
}

interface Example {
  slide_id: string
  job_id: string
  title: string
  current: boolean
}

interface ModelCard {
  release_id?: string
  kind: keyof typeof presentation
  model_id: string | null
  training_name?: string
  number?: string | null
  preset?: boolean
  model_name: string | null
  version: string | null
  status: keyof typeof statuses
  indication: string | null
  examples: Example[]
}

function resultLink(kind: string, example: Example) {
  const query = new URLSearchParams({ model: kind })
  return '/viewer/' + encodeURIComponent(example.slide_id) + '?' + query
}

function SavedPreview({ id }: { id: string }) {
  const [result,setResult] = useState<any>(null)
  const [error,setError] = useState<unknown>(null)
  useEffect(() => {
    let current = true
    api.get('/portal/preview/'+id).then(r => { if(current) setResult(r) }).catch(e => { if(current) setError(e) })
    return () => { current = false }
  }, [id])
  if(error) return <ErrorNotice error={error} />
  if(!result) return <Spinner label={t('正在读取模型版本…')} />
  return <div className="mb-5 space-y-3 text-sm">
    <p>{result.title} · {result.synthetic && t('合成示例')+' · '}{result.size} × {result.size} px · ({result.x}, {result.y})</p>
    <div className="flex flex-wrap gap-4">
      <figure className="min-w-32 flex-1"><img className="w-full rounded-lg" src={result.image} alt={t('原图')} /><figcaption>{t('原图')}</figcaption></figure>
      {result.prediction && <figure className="min-w-32 flex-1"><img className="w-full rounded-lg" src={result.prediction} alt={t('局部预测')} /><figcaption>{t('局部预测')}</figcaption></figure>}
      {!!result.scores.length && <div className="min-w-44 flex-1 space-y-2">
        <strong>{t(result.prediction?'像素占比':'图块类别概率')}</strong>
        {result.scores.map((s:{label:string;value:number;color?:string})=><div key={s.label}>
          <div className="flex justify-between gap-2 text-xs"><span>{t(s.label)}</span><span>{(s.value*100).toFixed(2)}%</span></div>
          <div className="mt-1 h-1.5 rounded bg-sand-100"><div className="h-full rounded bg-pine-600" style={{width:s.value*100+'%',backgroundColor:s.color}} /></div>
        </div>)}
      </div>}
    </div>
  </div>
}

const managementAction = 'inline-flex min-h-9 min-w-0 items-center justify-center rounded-lg border border-sand-300 bg-white px-1 py-2 text-center text-xs font-semibold leading-4 text-pine-700 transition-colors hover:border-pine-500 hover:bg-pine-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-pine-600'

export function ModelGrid({ items, manage = false }: { items: ModelCard[]; manage?: boolean }) {
  const [local, setLocal] = useState<ModelCard | null>(null)
  const [selected, setSelected] = useState<ModelCard | null>(null)
  return <>
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {items.map(card => {
        const { title, summary, icon: Icon, color } = presentation[card.kind]
        const first = card.examples[0]
        // Public cards open the published slide directly, even for trained releases.
        // Keep the release preview in management and as a fallback when no slide exists.
        const preview = card.release_id && (manage || !first)
        // Tissue and tumor can share a checkpoint. The clicked task determines the version tab.
        const versions = '/console/model-versions?kind=' + encodeURIComponent(card.kind)
        const warning = card.status === 'error' || card.status === 'not_loaded'
        return <article key={card.kind} aria-label={t(title)}
          className="group relative flex min-w-0 flex-col rounded-2xl border border-sand-300 bg-white p-5 transition hover:border-pine-500 hover:shadow-card focus-within:border-pine-600">
          <div className="flex items-center gap-3">
            <span className={'grid h-10 w-10 shrink-0 place-items-center rounded-xl ' + color}><Icon size={22} aria-hidden /></span>
            <h2 className="grow text-base font-semibold text-ink">{t(title)}</h2>
            <span className={'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[11px] ' +
              (warning ? 'bg-coral-100 text-coral-600' : 'bg-pine-50 text-pine-700')}>
              <CircleDot size={12} aria-hidden />{t(statuses[card.status])}
            </span>
          </div>
          <p className="mb-4 mt-3 grow text-sm leading-6 text-ink-500">{t(summary)}</p>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs leading-5">
            <dt className="text-ink-400">{t('适用疾病')}</dt><dd>{card.indication || t('待确认')}</dd>
            <dt className="text-ink-400">{t('当前版本')}</dt>
            <dd className="break-words">{card.number || t(card.version ? '版本未登记' : '未绑定')}{card.number && ' · ' + ((manage && card.training_name) || t(card.release_id ? '训练版本' : '预置模型'))}</dd>
          </dl>
          <div className="mt-4 flex items-center justify-between gap-2 border-t border-sand-200 pt-3 text-sm">
            {preview ? <button type="button" aria-label={t(title)+' · '+t('查看模型效果')} className="inline-flex items-center gap-1.5 font-medium text-pine-700 after:absolute after:inset-0" onClick={()=>setSelected(card)}>
              {t('查看模型效果')}<ArrowRight size={15} aria-hidden /></button> : first ? <Link to={resultLink(card.kind, first)} aria-label={t(title) + ' · ' + t(first.current ? '查看模型效果' : '查看历史效果')}
              className="inline-flex items-center gap-1.5 font-medium text-pine-700 after:absolute after:inset-0 after:rounded-2xl focus-visible:underline">
              {t(first.current ? '查看模型效果' : '查看历史效果')}<ArrowRight size={15} aria-hidden />
            </Link> : <span className="text-ink-400">{t('暂无演示结果')}</span>}
          </div>
          {manage && <div role="group" aria-label={t(title)} className="relative z-10 mt-3 grid grid-cols-3 gap-2">
            <button type="button" aria-label={t(title) + ' · ' + t('本地加载')} className={managementAction}
              onClick={() => setLocal(card)}>{t('本地加载')}</button>
            <Link to={'/console/training?kind=' + encodeURIComponent(card.kind)} className={managementAction}>{t('微调训练')}</Link>
            <Link to={versions} className={managementAction}>{t('模型版本')}</Link>
          </div>}
        </article>
      })}
    </div>
    {manage && local && <LocalPreset kind={local.kind} title={t(presentation[local.kind].title)} close={() => setLocal(null)} />}
    {selected && <Modal open title={t(presentation[selected.kind].title) + ' · ' + t('预置演示切片')} onClose={() => setSelected(null)}>
      {selected.release_id && <><h3 className="mb-2 font-semibold">{modelLabel(selected.kind, selected, t)}</h3><SavedPreview key={selected.release_id} id={selected.release_id} /></>}
      {selected.examples[0] && <Link className="text-sm text-pine-700 underline"
        to={resultLink(selected.kind, selected.examples[0])}>
        {t(selected.examples[0].current ? '查看模型效果' : '查看历史效果')}
      </Link>}
    </Modal>}
  </>
}

function orderedCards(data: {items: ModelCard[]}) {
  const ordered = Object.keys(presentation).map(kind => data.items.find(item => item.kind === kind))
  return ordered.every(item => item) ? ordered as ModelCard[] : null
}

export function ModelShowcase({ manage = false }: { manage?: boolean }) {
  useI18n()
  const endpoint = manage ? '/lifecycle/model-cards' : '/portal/model-cards'
  const [items, setItems] = useState<ModelCard[] | null>(() => {
    const cached = manage ? api.recent?.<{items:ModelCard[]}>(endpoint) : api.snapshot<{items: ModelCard[]}>('/portal/model-cards')
    return cached ? orderedCards(cached) : null
  })
  const [error, setError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (manage) return
    const refresh = (event: StorageEvent) => {
      if (event.key === 'portal-examples-updated') {
        setError(null)
        setAttempt(n => n + 1)
      }
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [manage])
  useEffect(() => {
    let active = true
    api.get<{ items: ModelCard[] }>(endpoint).then(data => {
      const ordered = orderedCards(data)
      if (!ordered) throw new Error(t('模型清单不完整'))
      if (active) setItems(ordered)
    }).catch(err => { if (active) setError(err) })
    return () => { active = false }
  }, [attempt, endpoint])
  return <section id="models" aria-label={t('预置模型库')} className="scroll-mt-20">
    {error ? <ErrorNotice error={error} onRetry={() => { setError(null); setAttempt(n => n + 1) }} />
      : items ? <ModelGrid items={items} manage={manage} /> : <Spinner label={t('正在读取模型版本…')} />}
  </section>
}
