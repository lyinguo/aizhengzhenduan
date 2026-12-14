/** 顶部信息条：切片信息、合成示例徽标、当前模型与设备、切片切换与全局操作。 */
import { Link } from 'react-router-dom'
import { ArrowLeft, Download, PanelRightOpen, FileText } from 'lucide-react'
import { Badge, Button, Select } from '../components/ui'
import { deviceLabel } from './format'
import { analysisName, modelLabel, slideLabel } from '../lib/clinicalPresentation'
import type { JobResult, ShowcaseModel, SlideOption, ViewerMode, ViewerSlide } from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


interface InfoBarProps {
  mode: ViewerMode
  slide: ViewerSlide | null
  slideOptions: SlideOption[]
  onSlideChange: (slideId: string) => void
  model: ShowcaseModel | null
  result: JobResult | null
  onInterpret: () => void
  interpreting: boolean
  onSaveView: () => void
  saving: boolean
  onTogglePanel: () => void
  extraActions?: React.ReactNode
}

export default function InfoBar({
  mode,
  slide,
  slideOptions,
  onSlideChange,
  model,
  result,
  onInterpret,
  interpreting,
  onSaveView,
  saving,
  onTogglePanel,
  extraActions,
}: InfoBarProps) {
  useI18n()
  const isDemoSlide = (slide?.tags || []).includes('合成示例')

  return (
    <div className="flex min-h-16 shrink-0 items-center gap-3 border-b border-sand-300 bg-white/75 px-4 text-ink">
      <Link
        to={mode === 'project' ? '/console/slides' : '/'}
        aria-label={t(mode === 'project' ? '返回切片库' : '返回首页')}
        className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-pine-700 hover:bg-pine-50"
      >
        <ArrowLeft className="h-4 w-4" />
        <span className="hidden sm:inline">{t(mode === 'project' ? '返回切片库' : '返回首页')}</span>
      </Link>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-medium">{t(slide ? slideLabel(slide.name, slide.tags) : '加载中…')}</span>
          {t(isDemoSlide ? (
            <Badge tone="coral" className="shrink-0">
              {t("合成示例")}</Badge>
          ) : null)}
        </div>
        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-ink-400">
          <span className="truncate" translate="no" title={result?.model_identity ? modelLabel(result.kind, result.model_identity, t) : undefined}>
            {result?.model_identity ? modelLabel(result.kind, result.model_identity, t)
              : t(analysisName(result?.kind || model?.kind || '', model?.title || '未选择模型'))}
          </span>
        </div>
      </div>

      {t(slideOptions.length > 1 ? (
        <Select
          aria-label={t("切换切片")}
          className="h-8 w-40 shrink-0 border-sand-300 bg-white py-1 text-xs text-ink"
          value={slide?.id || ''}
          onChange={(event) => onSlideChange(event.target.value)}
        >
          {t(slideOptions.map((option) => (
            <option key={option.id} value={option.id} className="bg-white text-ink">
              {t(slideLabel(option.title))}
            </option>
          )))}
        </Select>
      ) : null)}

      <details className="relative shrink-0 text-xs text-ink-500">
        <summary className="cursor-pointer rounded-lg border border-sand-300 px-3 py-2">{t('切片操作')}</summary>
        <div className="absolute right-0 top-full z-30 mt-1 w-64 space-y-2 rounded-xl border border-sand-300 bg-white p-3 shadow-panel">
          {extraActions}
          {slide ? <p className="text-[11px]">{slide.width} × {slide.height} px{slide.mpp_x ? ` · ${slide.mpp_x} µm/px` : ''}{slide.objective_power ? ` · ${slide.objective_power}×` : ''}</p> : null}
          {result ? <p className="break-all text-[11px]">{result.algorithm_version} · {deviceLabel(result.device)}</p> : null}
      {mode === 'project' && <Button
        size="sm"
        variant="secondary"
        onClick={onInterpret}
        loading={interpreting}
        disabled={!slide}
        icon={<FileText className="h-3.5 w-3.5" />}
        aria-label={t("快速解读")}
      >
        {t("快速解读")}
      </Button>}

      <Button
        size="sm"
        variant="secondary"
        onClick={onSaveView}
        loading={saving}
        disabled={!slide}
        icon={<Download className="h-3.5 w-3.5" />}
        aria-label={t("保存当前视图")}
        className="border-sand-300 bg-white text-pine-700 hover:border-pine-500"
      >
        {t("保存当前视图")}
      </Button>
        </div>
      </details>

      <button
        type="button"
        onClick={onTogglePanel}
        aria-label={t("打开结果面板")}
        className="rounded-lg p-2 text-pine-700 hover:bg-pine-50 lg:hidden"
      >
        <PanelRightOpen className="h-4 w-4" />
      </button>
    </div>
  )
}
