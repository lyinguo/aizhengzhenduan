/**
 * ROI 层：显示当前 ROI（level 0 像素）并提供框选交互。
 * 框选时在画布上拖拽出矩形，松开后换算为 level 0 坐标；Esc 由页面统一处理（退出框选工具）。
 */
import { useEffect, useRef, useState } from 'react'
import { clamp, formatAreaMm2 } from './format'
import type { RoiRect, ViewerApi, ViewerSlide, ViewportInfo } from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


interface RoiLayerProps {
  svgRef: React.RefObject<SVGSVGElement>
  info: ViewportInfo | null
  roi: RoiRect | null
  roiTool: boolean
  slide: ViewerSlide
  apiRef: React.MutableRefObject<ViewerApi | null>
  onRoiChange: (roi: RoiRect | null) => void
}

interface Draft {
  x0: number
  y0: number
  x1: number
  y1: number
}

export default function RoiLayer({ svgRef, info, roi, roiTool, slide, apiRef, onRoiChange }: RoiLayerProps) {
  useI18n()
  const surfaceRef = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState<Draft | null>(null)

  useEffect(() => {
    if (!roiTool) setDraft(null)
  }, [roiTool])

  /** 画布元素内的 CSS 像素 → level 0 像素 */
  const toImageLocal = (x: number, y: number) => apiRef.current?.toImage(x, y) ?? null

  const toImage = (clientX: number, clientY: number) => {
    const element = surfaceRef.current
    if (!element) return null
    const rect = element.getBoundingClientRect()
    return toImageLocal(clientX - rect.left, clientY - rect.top)
  }

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!roiTool || event.button !== 0) return
    const element = surfaceRef.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    element.setPointerCapture(event.pointerId)
    setDraft({ x0: x, y0: y, x1: x, y1: y })
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draft) return
    const element = surfaceRef.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    setDraft((current) =>
      current
        ? { ...current, x1: event.clientX - rect.left, y1: event.clientY - rect.top }
        : current,
    )
  }

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draft) return
    const element = surfaceRef.current
    if (element?.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId)
    const start = toImageLocal(draft.x0, draft.y0)
    const end = toImage(event.clientX, event.clientY)
    setDraft(null)
    if (!start || !end) return
    const minX = clamp(Math.min(start.x, end.x), 0, slide.width)
    const maxX = clamp(Math.max(start.x, end.x), 0, slide.width)
    const minY = clamp(Math.min(start.y, end.y), 0, slide.height)
    const maxY = clamp(Math.max(start.y, end.y), 0, slide.height)
    // 过小的拖拽视为误触，保持原 ROI
    if (maxX - minX < 4 || maxY - minY < 4) return
    onRoiChange({ x: minX, y: minY, width: maxX - minX, height: maxY - minY })
  }

  const draftRect = draft
    ? {
        left: Math.min(draft.x0, draft.x1),
        top: Math.min(draft.y0, draft.y1),
        width: Math.abs(draft.x1 - draft.x0),
        height: Math.abs(draft.y1 - draft.y0),
      }
    : null

  return (
    <>
      {t(info && roi ? (
        <svg
          ref={svgRef}
          xmlns="http://www.w3.org/2000/svg"
          className="pointer-events-none absolute inset-0 h-full w-full"
          width={info.width}
          height={info.height}
          viewBox={`${info.bounds.x} ${info.bounds.y} ${info.bounds.width} ${info.bounds.height}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <rect
            x={roi.x}
            y={roi.y}
            width={roi.width}
            height={roi.height}
            fill="#D9603F"
            fillOpacity={0.07}
            stroke="#F2A03D"
            strokeWidth={2}
            strokeDasharray="7 4"
            vectorEffect="non-scaling-stroke"
          />
          <g transform={`translate(${roi.x}, ${roi.y})`}>
            <rect
              x={0}
              y={-18 / info.pxPerLevel0}
              width={148 / info.pxPerLevel0}
              height={18 / info.pxPerLevel0}
              fill="#141B20"
              fillOpacity={0.88}
            />
            <text
              x={5 / info.pxPerLevel0}
              y={-5 / info.pxPerLevel0}
              fontSize={11 / info.pxPerLevel0}
              fontFamily="JetBrains Mono, Menlo, Consolas, monospace"
              fill="#FBFAF6"
            >
              {t(`ROI ${Math.round(roi.width)}×${Math.round(roi.height)} px`)}
            </text>
          </g>
        </svg>
      ) : null)}

      <div
        ref={surfaceRef}
        role="application"
        aria-label={t("框选 ROI 区域")}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => setDraft(null)}
        onLostPointerCapture={() => setDraft(null)}
        style={{ touchAction: roiTool ? 'none' : undefined }}
        className={`absolute inset-0 z-10 ${roiTool ? 'cursor-crosshair' : 'pointer-events-none'}`}
      >
        {t(draftRect ? (
          <div
            className="pointer-events-none absolute border-2 border-dashed border-amber-400 bg-amber-400/10"
            style={{
              left: draftRect.left,
              top: draftRect.top,
              width: draftRect.width,
              height: draftRect.height,
            }}
          />
        ) : null)}
      </div>

      {t(roi && info ? (
        <div className="pointer-events-none absolute left-3 top-3 z-20 flex items-center gap-2 rounded-lg bg-canvas/85 px-2.5 py-1 font-mono text-[11px] text-sand-100">
          {t(`ROI ${Math.round(roi.width)}×${Math.round(roi.height)} px · ${formatAreaMm2(
            roi.width * roi.height,
            slide.mpp_x,
          )}`)}
          <button type="button" aria-label={t('删除选区')} title={t('删除选区')}
            className="pointer-events-auto rounded px-1.5 text-lg leading-6 hover:bg-white/20"
            onClick={() => onRoiChange(null)}>×</button>
        </div>
      ) : null)}
    </>
  )
}
