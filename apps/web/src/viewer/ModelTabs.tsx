/** Capability cards use saved overlay tiles or measured vector counts. */
import { Layers, Microscope, Clock3 } from 'lucide-react'
import type { ShowcaseModel, JobResult, ViewerSource, ViewerSlide } from './types'
import { savedResultLabel } from './overlayGeometry'
import { t, useI18n } from '../lib/i18n'
import { primaryModels, primaryKind, groupModel } from './modelSelection'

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
  const selectedGroup = primaryKind(selected?.kind || '')
  const variants = models.filter(model => primaryKind(model.kind) === selectedGroup)
  return <div>
  <div role="tablist" aria-label={t('模型结果切换')} className="grid shrink-0 grid-cols-2 gap-2 border-b border-sand-300 bg-pine-50/60 p-3 sm:grid-cols-3 xl:grid-cols-5">
    {primaryModels(models).map(primary => {
      const model = groupModel(models, results, primary.kind, activeKey)
      const result = results.find(row => row.kind === model.kind)
      const overlay = result?.overlay
      const preview = overlay && source && result ? source.overlayUrl(result.job_id, Math.min(overlay.max_level, 7), 0, 0, []) : null
      const active = selectedGroup === primary.kind
      return <button key={primary.kind} type="button" role="tab" aria-selected={active} onClick={() => onSelect(model.key)}
        className={`min-w-0 overflow-hidden rounded-xl border text-left transition-colors ${active ? 'border-pine-600 bg-white shadow-card' : 'border-white bg-white/60 hover:border-pine-500'}`}>
        <div className="flex h-10 items-center justify-center overflow-hidden bg-pine-100 text-pine-600">
          {preview ? <img src={preview} alt={t('已保存结果缩略图')} className="h-full w-full object-contain" loading="lazy" /> : result ? <><Microscope className="mr-2 h-5 w-5" /><span className="text-xs">{result.summary?.total_nuclei ?? t('矢量结果')}</span></> : <Clock3 className="h-4 w-4 opacity-60" />}
        </div>
        <div className="p-2">
          <span className="block text-xs font-semibold leading-snug text-pine-700">{t(model.title)}</span>
          <span className="mt-1 flex items-center gap-1 text-[10px] text-ink-400"><Layers className="h-3 w-3 shrink-0" />{t(result ? savedResultLabel(result,slide) : model.model_available ? '模型已接入，本片暂无结果' : model.model_available === false ? '未配置模型' : '暂无已保存结果')}</span>
        </div>
      </button>
    })}
  </div>
  {variants.length > 1 ? <div className="flex flex-wrap items-center gap-2 border-b border-sand-300 px-3 py-2 text-xs text-ink-500">
    <label htmlFor="viewer-analysis-model">{t('当前分析模型')}</label>
    <select id="viewer-analysis-model" aria-label={t('当前分析模型')} value={activeKey} onChange={event => onSelect(event.target.value)} className="min-w-0 rounded-lg border border-sand-300 bg-white px-2 py-1.5">
      {variants.map(model => <option key={model.key} value={model.key}>{t(model.title)}</option>)}
    </select>
  </div> : null}
  </div>
}
