/** 缩略导航图：显示切片缩略图与当前视口矩形，点击或拖动可跳转。 */
import CachedThumbnail from '../components/CachedThumbnail'
import { useRef } from 'react'
import { clamp } from './format'
import type { ViewerSlide, ViewportInfo } from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


const MAX_WIDTH = 176
const MAX_HEIGHT = 132

interface MinimapProps {
  info: ViewportInfo | null
  slide: ViewerSlide
  thumbnailUrl: string
  onJump: (x: number, y: number) => void
}

export default function Minimap({ info, slide, thumbnailUrl, onJump }: MinimapProps) {
  useI18n()
  const boxRef = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)

  const scale = Math.min(MAX_WIDTH / slide.width, MAX_HEIGHT / slide.height)
  const width = Math.max(24, Math.round(slide.width * scale))
  const height = Math.max(24, Math.round(slide.height * scale))

  const jumpFromEvent = (clientX: number, clientY: number) => {
    const element = boxRef.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const x = clamp(((clientX - rect.left) / rect.width) * slide.width, 0, slide.width)
    const y = clamp(((clientY - rect.top) / rect.height) * slide.height, 0, slide.height)
    onJump(x, y)
  }

  const bounds = info?.bounds
  const viewportRect = bounds
    ? {
        left: clamp((bounds.x / slide.width) * width, 0, width),
        top: clamp((bounds.y / slide.height) * height, 0, height),
        width: clamp((bounds.width / slide.width) * width, 4, width),
        height: clamp((bounds.height / slide.height) * height, 4, height),
      }
    : null

  return (
    <div className="absolute bottom-3 right-3 z-10 rounded-xl border border-sand-300/40 bg-canvas/80 p-1.5 shadow-panel">
      <div
        ref={boxRef}
        role="button"
        tabIndex={0}
        aria-label={t("缩略导航图，点击跳转到对应位置")}
        onPointerDown={(event) => {
          dragging.current = true
          event.currentTarget.setPointerCapture(event.pointerId)
          jumpFromEvent(event.clientX, event.clientY)
        }}
        onPointerMove={(event) => {
          if (dragging.current) jumpFromEvent(event.clientX, event.clientY)
        }}
        onPointerUp={(event) => {
          dragging.current = false
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
          }
        }}
        onKeyDown={(event) => {
          if (!info) return
          const step = Math.max(50, info.bounds.width * 0.2)
          const center = { x: info.bounds.x + info.bounds.width / 2, y: info.bounds.y + info.bounds.height / 2 }
          if (event.key === 'ArrowLeft') onJump(center.x - step, center.y)
          else if (event.key === 'ArrowRight') onJump(center.x + step, center.y)
          else if (event.key === 'ArrowUp') onJump(center.x, center.y - step)
          else if (event.key === 'ArrowDown') onJump(center.x, center.y + step)
          else return
          event.preventDefault()
        }}
        className="relative cursor-pointer overflow-hidden rounded-lg bg-ink"
        style={{ width, height }}
      >
        <CachedThumbnail
          src={thumbnailUrl}
          alt={t("切片缩略图")}
          className="h-full w-full select-none object-cover"
          draggable={false}
        />
        {t(viewportRect ? (
          <div
            className="pointer-events-none absolute border-2 border-amber-400 bg-amber-400/10"
            style={{
              left: viewportRect.left,
              top: viewportRect.top,
              width: viewportRect.width,
              height: viewportRect.height,
            }}
          />
        ) : null)}
      </div>
    </div>
  )
}
