/**
 * 矢量层：细胞核实例多边形 / 相似图块矩形。
 * 用绝对定位 SVG 覆盖画布，viewBox 直接取当前视口的 level 0 像素范围，
 * 因此视口变化时只需更新 viewBox（几何元素不重绘），描边用 non-scaling-stroke 保持屏幕像素宽度。
 */
import { memo, useMemo } from 'react'
import {
  isNucleiVector,
  isSimilarVector,
  type NucleiVector,
  type SimilarMatch,
  type SimilarVector,
  type VectorPayload,
  type ViewportInfo,
} from './types'
// localized-interface-v1
import { t, useI18n } from "../lib/i18n"
import { selectVisibleNuclei } from './layerSelection'


/** 细胞核实例绘制上限（与后端 MAX_INSTANCES 一致）。 */
export const MAX_NUCLEI = 3000

interface VectorLayerProps {
  svgRef: React.RefObject<SVGSVGElement>
  info: ViewportInfo | null
  vector: VectorPayload | null
  visible: boolean
  visibleClasses: string[]
  /** 相似图块检索的查询 ROI（level 0 像素） */
  query?: { x: number; y: number; size: number } | null
  onSelectMatch?: (match: SimilarMatch) => void
}

const NucleiGeometry = memo(function NucleiGeometry({ vector, visibleClasses }: { vector: NucleiVector; visibleClasses: string[] }) {
  useI18n()
  const colorByType = useMemo(() => {
    const map = new Map<string, string>()
    vector.types.forEach((type) => map.set(type.key, type.color))
    return map
  }, [vector.types])

  const polygons = useMemo(
    () =>
      selectVisibleNuclei(vector.instances, visibleClasses).slice(0, MAX_NUCLEI).map((instance, index) => ({
        key: index,
        type: instance.type,
        color: colorByType.get(instance.type) || '#9CCC65',
        points: instance.points.map((point) => `${point[0]},${point[1]}`).join(' '),
      })),
    [vector.instances, colorByType, visibleClasses],
  )

  return (
    <g>
      {t(polygons.map((polygon) => (
        <polygon
          key={polygon.key}
          data-cell-type={polygon.type}
          points={polygon.points}
          fill={polygon.color}
          fillOpacity={0.16}
          stroke={polygon.color}
          strokeWidth={1.1}
          vectorEffect="non-scaling-stroke"
        />
      )))}
    </g>
  )
})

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
              fill="#20B8AE"
              fillOpacity={0.1}
              stroke="#20B8AE"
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
  info,
  vector,
  visible,
  visibleClasses,
  query,
  onSelectMatch,
}: VectorLayerProps) {
  useI18n()
  if (!info || !visible || !vector) return null
  const { bounds, pxPerLevel0, width, height } = info
  const nuclei = isNucleiVector(vector) ? vector : null
  const similar = isSimilarVector(vector) ? vector : null

  return (
    <svg
      ref={svgRef}
      xmlns="http://www.w3.org/2000/svg"
      className="pointer-events-none absolute inset-0 h-full w-full"
      width={width}
      height={height}
      viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {t(nuclei ? <NucleiGeometry vector={nuclei} visibleClasses={visibleClasses} /> : null)}
      {t(similar ? (
        <SimilarGeometry vector={similar} scale={pxPerLevel0} query={query} onSelectMatch={onSelectMatch} />
      ) : null)}
    </svg>
  )
}
