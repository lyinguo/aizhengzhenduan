/** Capability cards use saved overlay tiles or measured vector counts. */
import { Layers } from 'lucide-react'
import { analysisName, modelCategory } from '../lib/clinicalPresentation'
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
  actionFor?: (kind: string) => { status?: string; start?: () => void }
}

export default function ModelTabs({ models, activeKey, results, source, slide=null, onSelect, actionFor }: ModelTabsProps) {
  useI18n()
  const selected = models.find(model => model.key === activeKey)
  const demo = source?.mode === 'demo'
  return <div role={demo || !actionFor ? 'tablist' : 'group'} aria-label={t('模型结果切换')} className="grid shrink-0 grid-cols-2 gap-2 border-b border-sand-300 bg-pine-50/60 p-3 sm:grid-cols-3 xl:grid-cols-5">
    {primaryModels(models).map(model => {
      const active = (source?.mode === 'project' ? modelCategory(selected?.kind || '') : selected?.kind) === model.kind
      const task = active && selected ? selected : model
      const result = results.find(row => row.kind === task.kind)
      const action = demo ? undefined : actionFor?.(task.kind)
      const title = t(analysisName(model.kind, model.title))
      return <div key={model.kind}
        className={`min-w-0 overflow-hidden rounded-xl border text-left transition-colors ${active ? 'border-pine-600 bg-white shadow-card' : 'border-white bg-white/60 hover:border-pine-500'}`}>
        <button type="button" role={demo || !actionFor ? 'tab' : undefined}
          aria-selected={demo || !actionFor ? active : undefined} aria-pressed={!demo && actionFor ? active : undefined}
          disabled={demo && !result} onClick={() => onSelect(model.key)} className="block w-full text-left">
          <span className="block p-2">
            <span className="block text-xs font-semibold leading-snug text-pine-700">{title}</span>
            <span className="mt-1 flex items-center gap-1 text-[10px] text-ink-400"><Layers className="h-3 w-3 shrink-0" />{task.kind !== model.kind ? t(analysisName(task.kind)) + ' · ' : ''}{action?.status || t(result ? savedResultLabel(result,slide) : demo ? '暂无演示结果' : model.model_available === false ? '未配置模型' : '待分析')}</span>
          </span>
        </button>
        {!active && action?.start ? <button type="button" onClick={action.start}
          className="block w-full border-t border-sand-200 px-2 py-1.5 text-left text-xs font-medium text-pine-700 hover:bg-pine-50"
          title={t('默认版本整片识别')} aria-label={title + ' · ' + t('默认版本整片识别')}>{t(result ? '整片识别（优先复用）' : '开始整片识别')}</button> : null}
      </div>
    })}
  </div>
}
