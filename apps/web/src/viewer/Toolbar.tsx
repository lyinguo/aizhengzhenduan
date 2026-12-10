/** 左侧工具条：视图模式、ROI 工具与缩放控件（图标 + 文字双标签）。窄屏改为横向滚动。 */
import {
  Columns2,
  Eraser,
  Home,
  Layers,
  Maximize2,
  Scan,
  ScanEye,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useViewportInfo } from './viewportStore'
import type { ViewMode } from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


interface ToolbarProps {
  viewMode: ViewMode
  onViewModeChange: (mode: ViewMode) => void
  roiTool: boolean
  onRoiToolToggle: () => void
  onClearRoi: () => void
  hasRoi: boolean
  onZoomIn: () => void
  onZoomOut: () => void
  onFitWindow: () => void
  onGoHome: () => void
  disabled?: boolean
}

interface ToolButtonProps {
  label: string
  hint?: string
  icon: React.ReactNode
  active?: boolean
  disabled?: boolean
  onClick: () => void
}

function ToolButton({ label, hint, icon, active, disabled, onClick }: ToolButtonProps) {
  useI18n()
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t(hint || label)}
      aria-pressed={active}
      disabled={disabled}
      title={t(hint || label)}
      className={`flex w-14 shrink-0 flex-col items-center gap-1 rounded-xl px-1 py-2 text-[10px] leading-tight transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        active ? 'bg-pine-600 text-white' : 'text-sand-200 hover:bg-white/10 hover:text-white'
      }`}
    >
      {t(icon)}
      <span>{t(label)}</span>
    </button>
  )
}

export default function Toolbar({
  viewMode,
  onViewModeChange,
  roiTool,
  onRoiToolToggle,
  onClearRoi,
  hasRoi,
  onZoomIn,
  onZoomOut,
  onFitWindow,
  onGoHome,
  disabled,
}: ToolbarProps) {
  useI18n()
  const info = useViewportInfo()

  return (
    <div
      role="toolbar"
      aria-label={t("查看器工具条")}
      aria-orientation="vertical"
      className="flex w-full shrink-0 gap-1 overflow-x-auto border-b border-white/10 bg-canvas px-1 py-1.5 lg:w-14 lg:flex-col lg:overflow-y-auto lg:border-b-0 lg:border-r lg:py-3"
    >
      <ToolButton
        label={t("原始切片")}
        hint="原始切片（不叠加结果）"
        icon={<ScanEye className="h-4 w-4" />}
        active={viewMode === 'original'}
        disabled={disabled}
        onClick={() => onViewModeChange('original')}
      />
      <ToolButton
        label={t("结果叠加")}
        hint="结果叠加"
        icon={<Layers className="h-4 w-4" />}
        active={viewMode === 'overlay'}
        disabled={disabled}
        onClick={() => onViewModeChange('overlay')}
      />
      <ToolButton
        label={t("滑动对比")}
        hint="滑动对比（左原图 / 右结果）"
        icon={<Columns2 className="h-4 w-4" />}
        active={viewMode === 'compare'}
        disabled={disabled}
        onClick={() => onViewModeChange('compare')}
      />

      <span className="mx-1 h-6 w-px shrink-0 self-center bg-white/10 lg:mx-auto lg:my-1 lg:h-px lg:w-8" />

      <ToolButton
        label={t("框选 ROI")}
        hint="框选 ROI（Esc 退出）"
        icon={<Scan className="h-4 w-4" />}
        active={roiTool}
        disabled={disabled}
        onClick={onRoiToolToggle}
      />
      <ToolButton
        label={t("清除 ROI")}
        hint="清除 ROI"
        icon={<Eraser className="h-4 w-4" />}
        disabled={disabled || !hasRoi}
        onClick={onClearRoi}
      />

      <span className="mx-1 h-6 w-px shrink-0 self-center bg-white/10 lg:mx-auto lg:my-1 lg:h-px lg:w-8" />

      <ToolButton
        label={t("放大")}
        hint="放大（+）"
        icon={<ZoomIn className="h-4 w-4" />}
        disabled={disabled}
        onClick={onZoomIn}
      />
      <ToolButton
        label={t("缩小")}
        hint="缩小（-）"
        icon={<ZoomOut className="h-4 w-4" />}
        disabled={disabled}
        onClick={onZoomOut}
      />
      <ToolButton
        label={t("适应窗口")}
        hint="适应窗口"
        icon={<Maximize2 className="h-4 w-4" />}
        disabled={disabled}
        onClick={onFitWindow}
      />
      <ToolButton
        label={t("回到全片")}
        hint="回到全片（0）"
        icon={<Home className="h-4 w-4" />}
        disabled={disabled}
        onClick={onGoHome}
      />

      <div
        className="flex w-14 shrink-0 flex-col items-center gap-0.5 rounded-xl bg-white/5 px-1 py-2 text-[10px] leading-tight text-sand-300"
        aria-label={t("当前倍率")}
      >
        <span className="font-mono text-xs tabular-nums text-sand-100">
          {t(info ? `${info.pxPerLevel0.toFixed(info.pxPerLevel0 < 1 ? 2 : 1)}×` : '—')}
        </span>
        <span>{t("倍率")}</span>
      </div>
    </div>
  )
}
