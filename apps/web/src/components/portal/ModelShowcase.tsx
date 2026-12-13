import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowUpRight } from 'lucide-react'
import { EmptyState } from '../ui'
import { analysisName, analysisSummary } from '../../lib/clinicalPresentation'
import { type PortalDemoSlide, type PortalSection, type PortalShowcaseModel, slideThumbnailUrl } from './types'
import { t, useI18n } from '../../lib/i18n'

function SlideRow({slide, modelKey}: {slide: PortalDemoSlide; modelKey: string}) {
  const [failed, setFailed] = useState(false)
  const title = slide.title || slide.name || slide.slide_id
  const saved = slide.result_kinds?.length || 0
  const synthetic = slide.tags?.includes('合成示例') || slide.tags?.includes('synthetic')
  return <li><Link to={'/viewer/' + slide.slide_id + '?' + new URLSearchParams({model: modelKey})} aria-label={t('打开阅片器：') + title}
    className="group flex items-center gap-4 rounded-xl border border-sand-300 bg-white p-4 hover:border-pine-600">
    <div className="flex h-20 w-28 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-sand-200">
      {failed ? <span className="text-xs text-ink-400">{t('缩略图暂不可用')}</span> : <img src={slideThumbnailUrl(slide.slide_id)} alt={title}
        loading="lazy" onError={() => setFailed(true)} className="h-full w-full object-cover" />}
    </div>
    <div className="min-w-0 flex-1"><h3 className="truncate text-sm font-medium text-ink">{title}</h3>
      <p className="mt-2 text-xs text-ink-500">{t(synthetic ? '合成示例' : '公开研究切片')} · {saved}{t('类已有结果')}</p></div>
    <ArrowUpRight className="h-4 w-4 shrink-0 text-pine-600" />
  </Link></li>
}

function savedModel(slide: PortalDemoSlide, model?: PortalShowcaseModel) {
  if (!model?.kind) return null
  const kinds = slide.result_kinds || []
  if (kinds.includes(model.kind)) return model.key
  // Tissue variants share a tab, but must open their own saved result.
  if (model.kind === 'tissue_semantic') {
    return kinds.find(kind => kind === 'fine_tissue' || kind === 'lung_segmentation') || null
  }
  return null
}

export function ModelShowcase({models, slides}: {models: PortalShowcaseModel[]; slides: PortalDemoSlide[]; section?: PortalSection; index?: string}) {
  useI18n()
  const [modelKey, setModelKey] = useState('')
  const current = models.find(model => model.key === modelKey) ||
    models.find(model => slides.some(slide => savedModel(slide, model))) || models[0]
  const examples = slides.flatMap(slide => {
    const key = savedModel(slide, current)
    return key ? [{ slide, key }] : []
  })
  return <section id="models" className="lamina-container scroll-mt-20 py-6">
    <h2 className="text-sm font-semibold text-ink">{t('模型类别')}</h2>
    <div role="group" aria-label={t('模型类别')} className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      {models.map(model => <button key={model.key} type="button" aria-pressed={current?.key === model.key} onClick={() => setModelKey(model.key)}
        className={'rounded-xl border px-3 py-3 text-sm font-medium ' + (current?.key === model.key ? 'border-pine-600 bg-pine-50 text-pine-700' : 'border-sand-300 bg-white text-ink-500 hover:border-pine-600')}>
        {t(analysisName(model.kind || '', model.title))}
      </button>)}
    </div>
    {current ? <p className="mt-3 text-xs text-ink-500">{t(analysisSummary(current.kind || ''))}</p> : <EmptyState title={t('暂无可用模型')} />}
    <div className="mb-3 mt-7 flex items-center justify-between"><h2 className="text-sm font-semibold">{t('预置演示切片')}</h2><span className="text-xs text-ink-400">{examples.length}{t('张')}</span></div>
    {examples.length ? <ul className="grid gap-3 lg:grid-cols-2">{examples.map(({ slide, key }) => <SlideRow key={slide.slide_id} slide={slide} modelKey={key} />)}</ul> : <EmptyState title={t('暂无演示结果')} />}
  </section>
}
