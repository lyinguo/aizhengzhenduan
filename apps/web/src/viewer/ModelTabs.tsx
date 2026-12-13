/** Capability cards use saved overlay tiles or measured vector counts. */
import { Layers } from 'lucide-react'
import { analysisName } from '../lib/clinicalPresentation'
import type { ShowcaseModel, JobResult, ViewerSource, ViewerSlide } from './types'
import { savedResultLabel } from './overlayGeometry'
import { t, useI18n } from '../lib/i18n'
import { primaryModels } from './modelSelection'

interface ModelTabsProps {
  models: ShowcaseModel[]
  activeKey: string
  results: JobResult[]
  source: ViewerSource | null
  slide?: Pick<ViewerSlide,'width'|'height'> | null
  onSelect: (key: string) => void
}

export default function ModelTabs({ models, activeKey, results, source, slide=null, onSelect }: ModelTabsProps) {
  useI18n()
  const selected = models.find(model => model.key === activeKey)
  const demo = source?.mode === 'demo'
  return <div role="tablist" aria-label={t('模型结果切换')} className="grid shrink-0 grid-cols-2 gap-2 border-b border-sand-300 bg-pine-50/60 p-3 sm:grid-cols-3 xl:grid-cols-5">
    {primaryModels(models).map(model => {
      const result = results.find(row => row.kind === model.kind)
      const active = selected?.kind === model.kind
      return <button key={model.kind} type="button" role="tab" aria-selected={active} disabled={demo && !result} onClick={() => onSelect(model.key)}
        className={`min-w-0 overflow-hidden rounded-xl border text-left transition-colors ${active ? 'border-pine-600 bg-white shadow-card' : 'border-white bg-white/60 hover:border-pine-500'}`}>
        <div className="p-2">
          <span className="block text-xs font-semibold leading-snug text-pine-700">{t(analysisName(model.kind, model.title))}</span>
          <span className="mt-1 flex items-center gap-1 text-[10px] text-ink-400"><Layers className="h-3 w-3 shrink-0" />{t(result ? savedResultLabel(result,slide) : demo ? '暂无演示结果' : model.model_available === false ? '未配置模型' : '待分析')}</span>
        </div>
      </button>
    })}
  </div>
}
