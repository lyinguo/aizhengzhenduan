/** 顶部信息条：切片信息、合成示例徽标、当前模型与设备、切片切换与全局操作。 */
import { Link } from 'react-router-dom'
import { ArrowLeft, Download, PanelRightOpen, Sparkles } from 'lucide-react'
import { Badge, Button, Select } from '../components/ui'
import { deviceLabel } from './format'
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
}: InfoBarProps) {
  useI18n()
  const demoTraining = result?.summary?.model?.training_data?.demo_only
  const isDemoSlide = (slide?.tags || []).includes('合成示例')

  return (
    <div className="flex min-h-16 shrink-0 items-center gap-3 border-b border-sand-300 bg-white/75 px-4 text-ink">
      <Link
        to="/"
        aria-label={t("返回首页")}
        className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-pine-700 hover:bg-pine-50"
      >
        <ArrowLeft className="h-4 w-4" />
        <span className="hidden sm:inline">{t("返回首页")}</span>
      </Link>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-medium">{t(slide?.name || '加载中…')}</span>
          {demoTraining ? <Badge tone="coral">{t('样例训练模型：未验证真实病理能力')}</Badge> : null}
          {t(isDemoSlide ? (
            <Badge tone="coral" className="shrink-0">
              {t("合成示例")}</Badge>
          ) : null)}
          {t(slide ? (
            <span className="hidden font-mono text-[11px] tabular-nums text-ink-400 md:inline">
              {t(slide.width)}×{t(slide.height)} px
              {t(slide.mpp_x ? ` · ${slide.mpp_x} µm/px` : '')}
              {t(slide.objective_power ? ` · ${slide.objective_power}×` : '')}
            </span>
          ) : null)}
        </div>
        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-ink-400">
          <span className="truncate" title={result?.algorithm_version || undefined}>
            {t(result?.summary?.result_name || model?.title || '未选择模型')}
            {result?.algorithm_version ? ` · ${result.algorithm_version}` : ''}
            {result ? ` · ${deviceLabel(result.device)}` : ''}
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
              {t(option.title)}
            </option>
          )))}
        </Select>
      ) : null)}

      <Button
        size="sm"
        variant="accent"
        onClick={onInterpret}
        loading={interpreting}
        disabled={!slide}
        icon={<Sparkles className="h-3.5 w-3.5" />}
        aria-label={t("AI 辅助解读")}
        className="bg-pine-600 text-white hover:bg-pine-700"
      >
        <span className="hidden sm:inline">{t("AI 辅助解读")}</span>
      </Button>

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
        <span className="hidden sm:inline">{t("保存当前视图")}</span>
      </Button>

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
