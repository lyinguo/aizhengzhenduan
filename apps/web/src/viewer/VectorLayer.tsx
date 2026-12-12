/**
 * 可交互矢量层：相似图块矩形。密集细胞轮廓由nucleiCanvas直接绘入OSD画布。
 * 用绝对定位 SVG 覆盖画布，viewBox 直接取当前视口的 level 0 像素范围，
 * 因此视口变化时只需更新 viewBox（几何元素不重绘），描边用 non-scaling-stroke 保持屏幕像素宽度。
 */
import { useId, useLayoutEffect } from 'react'
import type OpenSeadragon from 'openseadragon'
import { bindVectorCamera } from './vectorCamera'
import {
  isSimilarVector,
  type SimilarMatch,
  type SimilarVector,
  type VectorPayload,
  type ViewportInfo,
} from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"

interface VectorLayerProps {
  svgRef: React.RefObject<SVGSVGElement>
  viewer: OpenSeadragon.Viewer | null
  roi?: { x: number; y: number; width: number; height: number } | null
  info: ViewportInfo | null
  vector: VectorPayload | null
  visible: boolean
  /** 相似图块检索的查询 ROI（level 0 像素） */
  query?: { x: number; y: number; size: number } | null
  onSelectMatch?: (match: SimilarMatch) => void
}

interface SimilarGeometryProps {
  vector: SimilarVector
  scale: number
  query?: { x: number; y: number; size: number } | null
  onSelectMatch?: (match: SimilarMatch) => void
}

function SimilarGeometry({ vector, scale, query, onSelectMatch }: SimilarGeometryProps) {
  useI18n()
  const unit = 1 / scale
  const labelHeight = 16 * unit
  return (
    <g>
      {t(query ? (
        <rect
          x={query.x}
          y={query.y}
          width={query.size}
          height={query.size}
          fill="#D9603F"
          fillOpacity={0.08}
          stroke="#D9603F"
          strokeWidth={2}
          strokeDasharray="6 4"
          vectorEffect="non-scaling-stroke"
        />
      ) : null)}
      {t(query ? (
        <g transform={`translate(${query.x}, ${query.y})`}>
          <rect x={0} y={-labelHeight} width={86 * unit} height={labelHeight} fill="#D9603F" />
          <text
            x={5 * unit}
            y={-4 * unit}
            fontSize={11 * unit}
            fontFamily="JetBrains Mono, Menlo, Consolas, monospace"
            fill="#FBFAF6"
          >
            {t("查询 ROI")}</text>
        </g>
      ) : null)}
      {t(vector.matches.map((match, index) => {
        const label = match.similarity.toFixed(3)
        const labelWidth = (label.length * 7 + 10) * unit
        return (
          <g key={`${match.slide_id}-${match.x}-${match.y}-${index}`}>
            <rect
              x={match.x}
              y={match.y}
              width={match.size}
              height={match.size}
              fill="var(--lamina-primary)"
              fillOpacity={0.1}
              stroke="var(--lamina-primary)"
              strokeWidth={1.6}
              vectorEffect="non-scaling-stroke"
              pointerEvents="visiblePainted"
              className="cursor-pointer"
              onClick={() => onSelectMatch?.(match)}
            />
            <g transform={`translate(${match.x}, ${match.y})`} pointerEvents="none">
              <rect x={0} y={-labelHeight} width={labelWidth} height={labelHeight} fill="#141B20" fillOpacity={0.86} />
              <text
                x={5 * unit}
                y={-4 * unit}
                fontSize={11 * unit}
                fontFamily="JetBrains Mono, Menlo, Consolas, monospace"
                fill="#FBFAF6"
              >
                {t(label)}
              </text>
            </g>
          </g>
        )
      }))}
    </g>
  )
}

export default function VectorLayer({
  svgRef,
  viewer,
  roi,
  info,
  vector,
  visible,
  query,
  onSelectMatch,
}: VectorLayerProps) {
  useI18n()
  const clipId = 'nuclei-roi-' + useId().replace(/:/g, '')
  const ready = !!info && visible && !!vector
  useLayoutEffect(() => {
    if (!viewer || !ready) return
    const camera = bindVectorCamera(viewer, () => svgRef.current)
    return camera.dispose
  }, [viewer, ready, svgRef])
  if (!info || !visible || !vector) return null
  const { pxPerLevel0 } = info
  const similar = isSimilarVector(vector) ? vector : null

  return (
    <svg
      ref={svgRef}
      xmlns="http://www.w3.org/2000/svg"
      className="pointer-events-none absolute inset-0 h-full w-full"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {roi ? <defs><clipPath id={clipId} clipPathUnits="userSpaceOnUse"><rect x={roi.x} y={roi.y} width={roi.width} height={roi.height} /></clipPath></defs> : null}
      <g clipPath={roi ? `url(#${clipId})` : undefined}>
      {t(similar ? (
        <SimilarGeometry vector={similar} scale={pxPerLevel0} query={query} onSelectMatch={onSelectMatch} />
      ) : null)}
      </g>
    </svg>
  )
}
