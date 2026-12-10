/**
 * 滑动对比分割线：左侧原图、右侧结果。
 * 实际图层由 ViewerCanvas 管理（在同一 viewer 顶部叠加一份仅原图的裁剪图层），
 * 这里只负责可拖动、可键盘操作的分割线。
 */
import { useRef } from 'react'
import { MoveHorizontal } from 'lucide-react'
import { clamp } from './format'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


interface CompareDividerProps {
  split: number
  onSplitChange: (value: number) => void
  stageRef: React.RefObject<HTMLDivElement>
}

export default function CompareDivider({ split, onSplitChange, stageRef }: CompareDividerProps) {
  useI18n()
  const dragging = useRef(false)

  const updateFromClientX = (clientX: number) => {
    const element = stageRef.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    if (!rect.width) return
    const percent = clamp(((clientX - rect.left) / rect.width) * 100, 0, 100)
    onSplitChange(Math.round(percent * 10) / 10)
  }

  return (
    <div className="pointer-events-none absolute inset-y-0 z-20" style={{ left: `${split}%` }}>
      <div className="h-full w-px -translate-x-1/2 bg-sand-100/90" />
      <span className="absolute left-0 top-3 -translate-x-full pr-2 font-mono text-[11px] uppercase tracking-wider text-sand-100/80">
        {t("原图")}</span>
      <span className="absolute left-0 top-3 pl-2 font-mono text-[11px] uppercase tracking-wider text-teal">
        {t("结果")}</span>
      <button
        type="button"
        role="slider"
        aria-label={t("滑动对比分割线")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(split)}
        aria-valuetext={`${Math.round(split)}%`}
        onPointerDown={(event) => {
          dragging.current = true
          event.currentTarget.setPointerCapture(event.pointerId)
          updateFromClientX(event.clientX)
        }}
        onPointerMove={(event) => {
          if (dragging.current) updateFromClientX(event.clientX)
        }}
        onPointerUp={(event) => {
          dragging.current = false
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') onSplitChange(clamp(split - 2, 0, 100))
          else if (event.key === 'ArrowRight') onSplitChange(clamp(split + 2, 0, 100))
          else if (event.key === 'Home') onSplitChange(0)
          else if (event.key === 'End') onSplitChange(100)
          else return
          event.preventDefault()
        }}
        className="pointer-events-auto absolute left-0 top-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize items-center justify-center rounded-full border border-sand-300/70 bg-canvas text-sand-100 shadow-panel"
      >
        <MoveHorizontal className="h-4 w-4" />
      </button>
    </div>
  )
}
