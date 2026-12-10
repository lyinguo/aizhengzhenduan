/** 比例尺：按 mpp_x 与当前缩放换算屏幕像素对应的物理长度；无 mpp 时退化为像素刻度。 */
import { formatMicrons, pickNiceLength } from './format'
import type { ViewportInfo } from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"


const MAX_BAR_PX = 140

interface ScaleBarProps {
  info: ViewportInfo | null
  mpp: number | null
}

export default function ScaleBar({ info, mpp }: ScaleBarProps) {
  useI18n()
  if (!info || !Number.isFinite(info.pxPerLevel0) || info.pxPerLevel0 <= 0) return null

  let barPx: number
  let label: string
  if (mpp && mpp > 0) {
    // 每个屏幕像素对应的物理长度（µm）
    const umPerScreenPx = mpp / info.pxPerLevel0
    const length = pickNiceLength(MAX_BAR_PX * umPerScreenPx)
    barPx = length / umPerScreenPx
    label = formatMicrons(length)
  } else {
    const length = pickNiceLength(MAX_BAR_PX / info.pxPerLevel0)
    barPx = length * info.pxPerLevel0
    label = `${length} px`
  }

  return (
    <div className="pointer-events-none absolute bottom-3 left-3 z-10 select-none">
      <div className="mb-1 font-mono text-[11px] text-sand-100">{t(label)}</div>
      <div
        className="h-2 border-x-2 border-b-2 border-sand-100/90"
        style={{ width: `${Math.max(8, Math.round(barPx))}px` }}
        aria-label={t(`比例尺 ${label}`)}
      />
    </div>
  )
}
