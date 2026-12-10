/** Capability cards use saved overlay tiles or measured vector counts. */
import { Layers, Microscope, Clock3 } from 'lucide-react'
import type { ShowcaseModel, JobResult, ViewerSource } from './types'
import { t, useI18n } from '../lib/i18n'

interface ModelTabsProps {
  models: ShowcaseModel[]
  activeKey: string
  results: JobResult[]
  source: ViewerSource | null
  onSelect: (key: string) => void
}

export default function ModelTabs({ models, activeKey, results, source, onSelect }: ModelTabsProps) {
  useI18n()
  return <div role="tablist" aria-label={t('模型结果切换')} className="grid shrink-0 grid-cols-2 gap-2 border-b border-sand-300 bg-pine-50/60 p-3 sm:grid-cols-3 xl:grid-cols-5">
    {models.map(model => {
      const result = results.find(row => row.kind === model.kind)
      const overlay = result?.overlay
      const preview = overlay && source && result ? source.overlayUrl(result.job_id, Math.min(overlay.max_level, 7), 0, 0, []) : null
      const active = model.key === activeKey
      return <button key={model.key} type="button" role="tab" aria-selected={active} onClick={() => onSelect(model.key)}
        className={`min-w-0 overflow-hidden rounded-xl border text-left transition-colors ${active ? 'border-pine-600 bg-white shadow-card' : 'border-white bg-white/60 hover:border-pine-500'}`}>
        <div className="flex h-10 items-center justify-center overflow-hidden bg-pine-100 text-pine-600">
          {preview ? <img src={preview} alt={t('已保存结果缩略图')} className="h-full w-full object-contain" loading="lazy" /> : result ? <><Microscope className="mr-2 h-5 w-5" /><span className="text-xs">{result.summary?.total_nuclei ?? t('矢量结果')}</span></> : <Clock3 className="h-4 w-4 opacity-60" />}
        </div>
        <div className="p-2">
          <span className="block text-xs font-semibold leading-snug text-pine-700">{t(model.title)}</span>
          <span className="mt-1 flex items-center gap-1 text-[10px] text-ink-400"><Layers className="h-3 w-3 shrink-0" />{t(result ? '结果已保存' : '暂无已保存结果')}</span>
        </div>
      </button>
    })}
  </div>
}
