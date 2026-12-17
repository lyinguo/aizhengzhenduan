/** 阅片工具条：视图模式、ROI 工具、缩放与帮助。 */
import {
  Columns2,
  Eraser,
  Eye,
  Undo2,
  Home,
  Layers,
  Maximize2,
  Minimize2,
  CircleHelp,
  Scan,
  ScanEye,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useViewportInfo } from './viewportStore'
import { formatMagnification } from './format'
import type { ViewMode } from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


interface ToolbarProps {
  viewMode: ViewMode
  onViewModeChange: (mode: ViewMode) => void
  roiTool: boolean
  onRoiToolToggle: () => void
  onClearRoi: () => void
  onUndoRoi?: () => void
  hasRoi: boolean
  showAnnotations?: boolean
  onToggleAnnotations?: () => void
  onExitPartial?: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onGoHome: () => void
  fullscreen: boolean
  onFullscreenToggle: () => void
  onHelp: () => void
  disabled?: boolean
}

interface ToolButtonProps {
  label: string
  hint?: string
  icon: React.ReactNode
  active?: boolean
  disabled?: boolean
  onClick: () => void
  compact?: boolean
}

function ToolButton({ label, hint, icon, active, disabled, onClick, compact }: ToolButtonProps) {
  useI18n()
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t(hint || label)}
      aria-pressed={active}
      disabled={disabled}
      title={t(hint || label)}
      className={`flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs leading-tight transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        active ? 'bg-pine-600 text-white' : 'text-ink-500 hover:bg-pine-50 hover:text-pine-700'
      }`}
    >
      {t(icon)}
      <span className={compact ? 'sr-only' : undefined}>{t(label)}</span>
    </button>
  )
}

export default function Toolbar({
  viewMode,
  onViewModeChange,
  roiTool,
  onRoiToolToggle,
  onClearRoi,
  onUndoRoi,
  hasRoi,
  showAnnotations,
  onToggleAnnotations,
  onExitPartial,
  onZoomIn,
  onZoomOut,
  onGoHome,
  fullscreen,
  onFullscreenToggle,
  onHelp,
  disabled,
}: ToolbarProps) {
  useI18n()
  const info = useViewportInfo()

  return (
    <div
      role="toolbar"
      aria-label={t("查看器工具条")}
      aria-orientation="horizontal"
      className="flex w-full shrink-0 flex-wrap items-center gap-1 border-b border-sand-300 bg-white/65 px-3 py-2"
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

      <span className="mx-1 h-5 w-px shrink-0 bg-sand-300" />

      <ToolButton
        label={t("框选区域")}
        hint="框选 ROI（Esc 退出）"
        icon={<Scan className="h-4 w-4" />}
        active={roiTool}
        disabled={disabled}
        onClick={onRoiToolToggle}
      />
      {onExitPartial && <ToolButton label={t('退出局部结果')} icon={<ScanEye className="h-4 w-4" />}
        disabled={disabled} onClick={onExitPartial} />}
      {hasRoi && !onExitPartial ? <ToolButton
        label={t("删除选区")}
        hint="清除 ROI"
        icon={<Eraser className="h-4 w-4" />}
        disabled={disabled || !hasRoi}
        onClick={onClearRoi}
      /> : null}
      {onUndoRoi && <ToolButton label={t('撤销')} hint="撤销选区操作" icon={<Undo2 className="h-4 w-4" />}
        disabled={disabled} onClick={onUndoRoi} />}
      {onToggleAnnotations && <ToolButton label={t(showAnnotations ? '隐藏标注' : '显示标注')}
        active={showAnnotations} icon={<Eye className="h-4 w-4" />} disabled={disabled} onClick={onToggleAnnotations} />}

      <span className="mx-1 h-5 w-px shrink-0 bg-sand-300" />

      <ToolButton
        label={t("放大")}
        compact
        hint="放大（+）"
        icon={<ZoomIn className="h-4 w-4" />}
        disabled={disabled}
        onClick={onZoomIn}
      />
      <ToolButton
        label={t("缩小")}
        compact
        hint="缩小（-）"
        icon={<ZoomOut className="h-4 w-4" />}
        disabled={disabled}
        onClick={onZoomOut}
      />
      <ToolButton
        label={t("复位")}
        hint="复位到全片视野（R / 0）"
        icon={<Home className="h-4 w-4" />}
        disabled={disabled}
        onClick={onGoHome}
      />

      <ToolButton
        label={t(fullscreen ? '退出全屏' : '全屏查看')}
        hint={fullscreen ? '退出全屏（Esc）' : '全屏查看'}
        icon={fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
        active={fullscreen}
        disabled={disabled}
        onClick={onFullscreenToggle}
      />
      <ToolButton
        label={t('使用指南')}
        compact
        icon={<CircleHelp className="h-4 w-4" />}
        onClick={onHelp}
      />
      <div
        className="ml-auto flex shrink-0 items-center gap-2 rounded-lg bg-pine-50 px-3 py-2 text-xs text-ink-400"
        aria-label={t("当前倍率")}
      >
        <span className="font-mono text-xs tabular-nums text-pine-700">
          {t(info ? `${formatMagnification(info.pxPerLevel0)}×` : '—')}
        </span>
        <span>{t("倍率")}</span>
      </div>
    </div>
  )
}
